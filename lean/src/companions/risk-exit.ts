/**
 * Transactions of Companions.RiskController for a holder: open (or change) a position, and leave a market. Both return the instructions
 * of ONE transaction, without the compute budget.
 *
 * Leaving, by the state of the market (the program decides; this only picks the way):
 *   - ACTIVE, the position is worth at least one contract: the program's reduce-only Trade, one order. If the holder's record covers what
 *     goes (what was opened against the pool), it fills at the mark, for free, whatever the LP holds: Core lets the LP close, take over and
 *     drop dust in one fill. A part held against other traders (P2P) is not in the record. An order that reaches into such a part is not
 *     that free exit: the whole order gets the pool's spread (at most the edge of Core's band) and must pass the pool's size gate and LP
 *     lock, so it can be refused (1031, 1035).
 *   - ACTIVE, the position is worth no contract (a liquidation has cut its side): Core ClearPosition, then SyncRec for the record.
 *   - ACTIVE, the price is too old: who only closes at the mark needs no young price, so the Trade still works while the LP can close
 *     as much itself. Otherwise Core StartWindDown (anybody may call it), then as below.
 *   - WINDDOWN: no order. Core ClearPosition, then SyncRec. No counterparty is needed; the whole position goes (a smaller `qty` is ignored).
 * A Core RefreshPortfolio of the holder comes first wherever Core asks for settled positions: before ClearPosition, and before a Trade
 * if the portfolio has a place in another market.
 *
 * `EXIT_WINDOW_TEXT` is the wording for users. It promises little on purpose; what the risk window is, and what happens past it,
 * is written in docs/risk-spec-2.11.md only.
 */
import { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { clearDeadLeg, marketsOf, parseMarket, parsePortfolio, refreshPortfolio, startWindDown, type Leg, type Market, type Portfolio } from "../core2/index.js";
import { FEED_SIZE, parseFeed } from "./pushfeed.js";
import * as rc from "./risk.js";

export type Reader = Pick<Connection, "getAccountInfo" | "getSlot">;
export type PoolKeys = { program: PublicKey; cfg: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey; rcPda: PublicKey;
  /** user markets only (`rc.isUserMarket`): the market's relay cfg and feed */ feedProof?: rc.FeedProof };
export type ExitCtx = PoolKeys & { holderPortfolio: PublicKey; holderOwner: PublicKey; slot?: bigint };
export type ExitStep = { op: "record" } | { op: "refresh" } | { op: "feedCheck" } | { op: "trade"; buys: boolean; qty: bigint } | { op: "windDown" } | { op: "clear" } | { op: "syncRec" };
export const MAXQ = rc.U64_MAX;

export const EXIT_WINDOW_TEXT =
  "While the pool is inside its risk window and your own position is solvent, you can close your whole position with no " +
  "deposit from anyone. Outside the window, for example in extreme moves, you may have to wait, trade peer-to-peer, or use wind-down.";

const read = async (conn: Reader, k: PublicKey) => { const i = await conn.getAccountInfo(k, "confirmed"); if (!i) throw new Error(`missing account ${k.toBase58()}`); return i.data as Buffer; };
const openLeg = (p: Portfolio, market: PublicKey): Leg | undefined => p.legs.find((l) => l.market.equals(market) && l.side !== 0);
/** contracts a position is worth, rounded down: the most its holder can trade away */
export const worthOf = (m: Market, l: Leg | undefined): bigint =>
  !l ? 0n : l.sideName === "long" ? rc.closeCap(l.rawBasis, m.oiLong, m.rawBasisLong) : rc.closeCap(l.rawBasis, m.oiShort, m.rawBasisShort);
export const priceIsOld = (m: Market, slot: bigint): boolean => slot > m.lastOracleSlot && slot - m.lastOracleSlot > m.maxStaleness;

const recordOf = (conn: Reader, a: { program: PublicKey; cfg: PublicKey }, portfolio: PublicKey) => conn.getAccountInfo(rc.deriveTakerRec(a.program, a.cfg, portfolio)[0], "confirmed");
/** An order against the pool, with the refresh that a taker with other markets needs. Not reduce-only: `limitPx` or `rc.NO_LIMIT`.
 *  `rec`: the account at the taker's record address (null = none). Without it a stranger who sent lamports there makes the first order fail (1032). */
export function orderIxs(a: PoolKeys & { rec?: Parameters<typeof rc.recordFirst>[2]; marketId: bigint; taker: Portfolio; takerPortfolio: PublicKey; takerOwner: PublicKey; buys: boolean; qty: bigint; limitPx?: rc.LimitPx; reduceOnly?: boolean }): TransactionInstruction[] {
  const held = marketsOf(a.taker), others = held.some((h) => !h.market.equals(a.market));
  return [
    ...rc.recordFirst(a.program, { cfg: a.cfg, payer: a.takerOwner, takerPortfolio: a.takerPortfolio }, a.rec ?? null),
    ...(others ? [refreshPortfolio(a.percolator, { dex: a.dex, portfolio: a.takerPortfolio, markets: held.map((h) => h.market) })] : []),
    ...(a.feedProof ? [rc.feedCheck(a.program, { cfg: a.cfg, market: a.market, ...a.feedProof })] : []),
    rc.trade(a.program, { cfg: a.cfg, percolator: a.percolator, dex: a.dex, market: a.market, marketId: a.marketId, lpPortfolio: a.lpPortfolio, rcPda: a.rcPda,
      takerPortfolio: a.takerPortfolio, takerOwner: a.takerOwner, takerBuys: a.buys, qty: a.qty, limitPx: a.limitPx, reduceOnly: a.reduceOnly, held }),
  ];
}
/** The same, reading the market and the taker. */
export async function buildTrade(conn: Reader, a: PoolKeys & { takerPortfolio: PublicKey; takerOwner: PublicKey; buys: boolean; qty: bigint; limitPx?: rc.LimitPx; reduceOnly?: boolean }) {
  const m = parseMarket(await read(conn, a.market)), taker = parsePortfolio(await read(conn, a.takerPortfolio));
  if (rc.isUserMarket(m) && !a.feedProof && !a.reduceOnly) throw new Error("a user market needs its price accounts (feedProof)");
  return orderIxs({ ...a, marketId: m.marketId, taker, rec: await recordOf(conn, a, a.takerPortfolio) });
}

/** Leave the market with `qty` contracts (default: everything). No steps = nothing to leave. On an old price a part that the pool cannot
 *  close by itself is refused here (throws): only a whole exit may wind the market down. The order is reduce-only and names no
 *  limit, so that leaving is not refused for a price; a close that no record covers pays at most the edge of Core's band. */
export async function buildExit(conn: Reader, a: ExitCtx, qty: bigint = MAXQ): Promise<{ steps: ExitStep[]; ixs: TransactionInstruction[]; desc: string[] }> {
  const m = parseMarket(await read(conn, a.market)), H = parsePortfolio(await read(conn, a.holderPortfolio));
  const slot = a.slot ?? BigInt(await conn.getSlot("confirmed"));
  const steps: ExitStep[] = [], ixs: TransactionInstruction[] = [], desc: string[] = [];
  const push = (st: ExitStep, ix: TransactionInstruction, d: string) => { steps.push(st); ixs.push(ix); desc.push(d); };
  const leg = openLeg(H, a.market);
  if (!leg) return { steps, ixs, desc };
  if (m.status > 1) throw new Error(`market is ${m.statusName}`); // no position can be open there
  const held = marketsOf(H), long = leg.sideName === "long", worth = worthOf(m, leg);
  const refresh = () => push({ op: "refresh" }, refreshPortfolio(a.percolator, { dex: a.dex, portfolio: a.holderPortfolio, markets: held.map((h) => h.market) }), "Core RefreshPortfolio of the holder");
  const old = m.status === 0 && priceIsOld(m, slot);
  let trade = m.status === 0 && worth > 0n;
  if (trade && old) { // only if the LP can close the same amount
    const lp = openLeg(parsePortfolio(await read(conn, a.lpPortfolio)), a.market);
    trade = !!lp && lp.side !== leg.side && worthOf(m, lp) >= (qty < worth ? qty : worth);
  }
  const rec = await recordOf(conn, a, a.holderPortfolio);
  if (trade) {
    for (const ix of rc.recordFirst(a.program, { cfg: a.cfg, payer: a.holderOwner, takerPortfolio: a.holderPortfolio }, rec)) push({ op: "record" }, ix, "the record's address holds somebody's lamports: make the record first");
    if (held.some((h) => !h.market.equals(a.market))) refresh();
    // a user market: with a good price any close passes. Without one only what the LP can close as well does, and that needs no check
    if (rc.isUserMarket(m) && a.feedProof) {
      const f = await conn.getAccountInfo(a.feedProof.feed, "confirmed");
      if (f && f.data.length === FEED_SIZE && rc.feedRefusal(parseFeed(f.data as Buffer), slot, m.markPrice, 0n) === null)
        push({ op: "feedCheck" }, rc.feedCheck(a.program, { cfg: a.cfg, market: a.market, ...a.feedProof }), "RC FeedCheck (the price is young and near the mark)");
    }
    push({ op: "trade", buys: !long, qty }, rc.trade(a.program, { ...a, marketId: m.marketId, takerPortfolio: a.holderPortfolio, takerOwner: a.holderOwner, takerBuys: !long, qty, reduceOnly: true, held }),
      `RC Trade reduce-only ${qty === MAXQ ? "everything" : `${long ? "sell" : "buy"} ${qty}`}`);
    return { steps, ixs, desc };
  }
  // From here on everything goes and, with an old price, the market ends for everybody: never as the answer to a wish to close a part
  if (old && worth > 0n && qty < worth) throw new Error(`the price is too old and the pool cannot close ${qty} by itself: wait for a price, or close everything (that winds the market down)`);
  if (old && worth > 0n) push({ op: "windDown" }, startWindDown(a.percolator, { market: a.market }), "Core StartWindDown (the price is too old)");
  refresh();
  push({ op: "clear" }, clearDeadLeg(a.percolator, { market: a.market, portfolio: a.holderPortfolio }), "Core ClearPosition");
  if (rc.isRecord(a.program, rec))
    push({ op: "syncRec" }, rc.syncRec(a.program, { cfg: a.cfg, takerPortfolio: a.holderPortfolio, market: a.market }), "RC SyncRec (the record follows)");
  return { steps, ixs, desc };
}
/** Everything: `buildExit` with qty u64::MAX. */
export const buildFullExit = (conn: Reader, a: ExitCtx) => buildExit(conn, a, MAXQ);
