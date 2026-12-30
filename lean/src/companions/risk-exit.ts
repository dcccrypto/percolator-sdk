/**
 * Transactions of Companions.RiskController for a holder: open (or change) a position, and leave a market. Both return the instructions
 * of ONE transaction, without the compute budget.
 *
 * Leaving, by the state of the market (the program decides; this only picks the way):
 *   - ACTIVE, the position is worth at least one contract: the program's reduce-only Trade. What the holder's record covers (opened against
 *     the pool) fills at the mark, for free, whatever the LP holds: Core lets the LP close, take over and drop dust in one fill. A part
 *     held against other traders (P2P) is not in the record. An order that reaches into such a part gets the pool's spread on ALL of it
 *     (at most the edge of Core's band) and must pass the pool's size gate and LP lock (1031, 1035). So the covered part goes first, as an
 *     order of its own, and `rest` says what is left: send that, read again and call this again. The transactions are not joined,
 *     because a refusal of the second would take the free one with it.
 *     The part that no record covers is an opening for the pool: it needs the price check (`priceGate`), and throws while that would refuse.
 *   - ACTIVE, the position is worth no contract (a liquidation has cut its side): Core ClearPosition, then SyncRec for the record.
 *   - ACTIVE, the price is too old: who only closes at the mark needs no young price, so what the record covers still goes by a Trade, as
 *     much as the LP can close itself, and `rest` says what is left. When nothing can go that way: Core StartWindDown (anybody may call
 *     it), then as below.
 *   - WINDDOWN: no order. Core ClearPosition, then SyncRec. No counterparty is needed; the whole position goes (a smaller `qty` is ignored).
 * A Core RefreshPortfolio of the holder comes first wherever Core asks for settled positions: before ClearPosition, and before a Trade
 * if the portfolio has a place in another market.
 *
 * A pool of version 8 takes signed orders only (orders.ts) and refuses the program's Trade (1040): `orderIxs`, `buildTrade` and `priceGate` throw
 * there, and so does `buildExit` wherever its way would be that Trade. The ways through Core, which nobody has to sign, stay.
 *
 * `EXIT_WINDOW_TEXT` is the wording for users. It promises little on purpose; what the risk window is, and what happens past it,
 * is written in percolator-lean, docs/risk-spec-2.11.md, only.
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { STATUS, clearDeadLeg, marketsOf, ownedData, readSnapshot, refreshPortfolio, startWindDown, type Leg, type Market, type Portfolio, type Reader, type Snapshot } from "../core2/index.js";
import { deriveRelayPda, parseRelayCfg, SOURCE_PUSH, SOURCE_PYTH_V2 } from "./feedrelay.js";
import { pythLegE6 } from "./launcher.js";
import { FEED_SIZE, parseFeed } from "./pushfeed.js";
import * as rc from "./risk.js";

export type { Reader };
export type PoolKeys = { program: PublicKey; cfg: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey; rcPda: PublicKey;
  /** the market's relay cfg and the price account it names: for every order that can open, and for the part of an exit that no record covers */ feedProof?: rc.FeedProof };
export type ExitCtx = PoolKeys & {
  holderPortfolio: PublicKey; holderOwner: PublicKey;
  /** the worst price taken, in every order that is sent; a price that is past it already throws. Without it any price inside Core's band is taken: a close
   *  must always be possible. What leaves by a wind-down has no limit: it goes at the market's own last price */
  limitPx?: bigint;
  /** a part that no record covers cannot be traded while the holder has a position in another market whose price is too old (106). True: wind
   *  those markets down in the same transaction, which ends them for everybody. Else this throws and names them */
  windDownOthers?: boolean;
};
/** `free`: at exactly the mark, because the record covers it */
export type ExitStep = { op: "record" } | { op: "refresh" } | { op: "feedCheck" } | { op: "trade"; buys: boolean; qty: bigint; free: boolean } | { op: "windDown"; market: PublicKey } | { op: "clear" } | { op: "syncRec" };
export interface Exit {
  steps: ExitStep[]; ixs: TransactionInstruction[]; desc: string[];
  /** contracts of what was asked that these instructions leave open (0 = all of it goes) */
  rest: bigint;
}
export const MAXQ = rc.U64_MAX;
const SIGNED_ONLY = "this pool takes signed orders only: companions.poolOrders";
const signedOnly = (cfg: Pick<rc.RiskCfg, "version">) => cfg.version === rc.RC_CFG_ORDERS;

export const EXIT_WINDOW_TEXT =
  "While the pool is inside its risk window and your own position is solvent, you can close your whole position with no " +
  "deposit from anyone. Outside the window, for example in extreme moves, you may have to wait, trade peer-to-peer, or use wind-down.";

const openLeg = (p: Portfolio, market: PublicKey): Leg | undefined => p.legs.find((l) => l.market.equals(market) && l.side !== 0);
const totalsOf = (m: Market, l: Leg) => (l.sideName === "long" ? { oi: m.oiLong, raw: m.rawBasisLong } : { oi: m.oiShort, raw: m.rawBasisShort });
/** contracts a position is worth, rounded down: the most its holder can trade away */
export const worthOf = (m: Market, l: Leg | undefined): bigint => (l ? rc.closeCap(l.rawBasis, totalsOf(m, l).oi, totalsOf(m, l).raw) : 0n);
export const priceIsOld = (m: Market, slot: bigint): boolean => slot > m.lastOracleSlot && slot - m.lastOracleSlot > m.maxStaleness;
/** Contracts of the position that go for free: the most whose units the record covers (Lean `burnOf`, `quoteExit`). */
export function coveredOf(m: Market, l: Leg | undefined, rec: Pick<rc.TakerRec, "isLong" | "mag"> | null): bigint {
  const worth = worthOf(m, l);
  if (!l || !rec || worth === 0n || rec.mag === 0n || rec.isLong !== (l.sideName === "long")) return 0n;
  if (rec.mag >= l.rawBasis) return worth;
  const { oi, raw } = totalsOf(m, l), q = (rec.mag * oi) / raw;   // the last contract takes all units with it, so a part stays below it
  return q < worth ? q : worth - 1n;
}

const signed = (m: Market, l: Leg | undefined): bigint => (l && l.sideName === "short" ? -worthOf(m, l) : worthOf(m, l));
/** Open interest of the larger side after the pool sold (`buys`: the taker buys) `qty` contracts to the taker: what the cap of a user market is compared with. */
export function oiAfter(market: PublicKey, m: Market, taker: Portfolio, lp: Portfolio, buys: boolean, qty: bigint): bigint {
  const d = buys ? qty : -qty, up = (x: bigint) => (x > 0n ? x : 0n), t = signed(m, openLeg(taker, market)), p = signed(m, openLeg(lp, market));
  const long = m.oiLong + up(t + d) - up(t) + up(p - d) - up(p), short = m.oiShort + up(-t - d) - up(-t) + up(d - p) - up(-p);
  return long > short ? long : short;
}

export interface Gate {
  refusal: rc.Refusal | null; text: string; source: rc.SourceNow; mark: bigint; gapBps: bigint;
  /** the most that the pool asks on top of the mark for an opening, bps: its spread and its highest crowd fee. A `limitPx` has to leave room for it */
  maxCostBps: bigint;
}
/** FeedCheck on what was read (`Companions.RiskController`, `handleFeedCheck`), and whether Core takes an opening in this market at all. Throws when the two accounts are not this market's (the program: 1033). */
function gateOf(s: Snapshot, market: PublicKey, m: Market, cfg: rc.RiskCfg, proof: rc.FeedProof, oi: bigint): Gate {
  const no = (why: string) => new Error(`feedProof: ${why}`), at = s.account(proof.relayCfg), there = s.account(proof.feed);
  if (!at) throw no("there is no relay account at relayCfg");
  const relay = parseRelayCfg(at.data), user = rc.isUserMarket(m);
  if (!deriveRelayPda(at.owner, proof.relayCfg)[0].equals(m.oracleAuth) || !relay.market.equals(market)) throw no("relayCfg is not the relay of this market");
  if (!relay.sourceAccount.equals(proof.feed)) throw no(`the relay reads ${relay.sourceAccount.toBase58()}, not ${proof.feed.toBase58()}`);
  // no price: the feed was closed (and somebody sent lamports to its address), or it was made again under other pushers than the relay was set up with
  const own = there?.owner.equals(relay.sourceOwner) ? there : null, f = own && user && own.data.length === FEED_SIZE && !parseFeed(own.data).set.toBuffer().equals(relay.sourceFeedId) ? null : own;
  if (relay.sourceType !== (user ? SOURCE_PUSH : SOURCE_PYTH_V2) || (f && user && f.data.length !== FEED_SIZE)) throw no("the price account is not of the kind that this market needs");
  let source: rc.SourceNow = { price: 0n, old: false, halted: relay.halt !== 0 };
  if (f && user) {
    const x = parseFeed(f.data);
    source = { ...source, price: x.price, old: x.price !== 0n && (x.publishSlot > s.slot || s.slot - x.publishSlot > rc.FEED_AGE), capUsd: x.capUsd };
  } else if (f) {
    const pin = { key: relay.sourceAccount, owner: relay.sourceOwner, feedId: relay.sourceFeedId.equals(Buffer.alloc(32)) ? null : relay.sourceFeedId };
    const read = (age: bigint) => pythLegE6({ key: proof.feed, owner: f.owner, data: f.data }, pin, age, relay.maxConfBps, s.unixTime, s.slot), p = read(relay.maxSourceAge < rc.PYTH_AGE_SECS ? relay.maxSourceAge : rc.PYTH_AGE_SECS);
    source = { ...source, price: typeof p === "bigint" ? p : 0n, old: typeof p !== "bigint" && typeof read(1n << 40n) === "bigint" };
  }
  // the cap is told in dollars, and Core has it in contracts, fixed when the market was made (114): below that price the contracts are what binds
  const refusal = m.status !== STATUS.ACTIVE ? "ended" : rc.openRefusal(source, m.markPrice, cfg.spreadBps, oi) ?? (priceIsOld(m, s.slot) ? "asleep" : oi > m.maxOi ? "cap" : null);
  return { refusal, text: refusal ? rc.REFUSAL_TEXT[refusal] : "", source, mark: m.markPrice, gapBps: rc.gapBps(cfg.spreadBps), maxCostBps: cfg.spreadBps + cfg.utilMaxBps };
}

type Rec = Parameters<typeof rc.recordFirst>[2];
const recordFor = (program: PublicKey, rec: { owner: PublicKey; data?: Buffer } | null | undefined): rc.TakerRec | null => (rec && rec.data && rc.isRecord(program, rec) ? rc.parseTakerRec(rec.data) : null);
/** An order against a pool of version 7, with the refresh that a taker with other markets needs. Not reduce-only: `limitPx` or `rc.NO_LIMIT`, and `feedProof`. The price
 *  check is put before the order when the program wants it: a reduce-only order that the record covers goes without, and so at any time.
 *  `riskCfg`: the pool's parsed cfg. `m`, `taker`, `rec` (the account at the taker's record address, null = none): from one read. `first`: instructions before all others, for example the relay's crank. */
export function orderIxs(a: PoolKeys & { riskCfg: Pick<rc.RiskCfg, "version">; m: Market; taker: Portfolio; rec: (NonNullable<Rec> & { data: Buffer }) | null; takerPortfolio: PublicKey; takerOwner: PublicKey; buys: boolean; qty: bigint; limitPx?: rc.LimitPx; reduceOnly?: boolean; first?: TransactionInstruction[] }): TransactionInstruction[] {
  if (a.rec === undefined) throw new Error("orderIxs: read the account at the taker's record address (null = none): without it a stranger who sent lamports there makes the first order fail");
  if (!a.riskCfg) throw new Error("orderIxs: pass the pool's parsed risk cfg (riskCfg): a pool of signed orders only takes no order from here");
  if (signedOnly(a.riskCfg)) throw new Error(SIGNED_ONLY);
  const held = marketsOf(a.taker), others = held.some((h) => !h.market.equals(a.market)), leg = openLeg(a.taker, a.market), worth = worthOf(a.m, leg);
  const free = !!a.reduceOnly && !!leg && (leg.sideName === "long") !== a.buys && coveredOf(a.m, leg, recordFor(a.program, a.rec)) >= (a.qty < worth ? a.qty : worth);
  if (!free && !a.feedProof) throw new Error("an order that the taker's record does not cover needs the market's price accounts (feedProof)");
  return [
    ...(a.first ?? []),
    ...rc.recordFirst(a.program, { cfg: a.cfg, payer: a.takerOwner, takerPortfolio: a.takerPortfolio }, a.rec),
    ...(others ? [refreshPortfolio(a.percolator, { dex: a.dex, portfolio: a.takerPortfolio, markets: held.map((h) => h.market) })] : []),
    ...(free ? [] : [rc.feedCheck(a.program, { cfg: a.cfg, market: a.market, ...a.feedProof! })]),
    rc.trade(a.program, { cfg: a.cfg, percolator: a.percolator, dex: a.dex, market: a.market, marketId: a.m.marketId, lpPortfolio: a.lpPortfolio, rcPda: a.rcPda,
      takerPortfolio: a.takerPortfolio, takerOwner: a.takerOwner, takerBuys: a.buys, qty: a.qty, limitPx: a.limitPx, reduceOnly: a.reduceOnly, held }),
  ];
}
/** The pool, the trader (if any), the LP, their markets, the record and the price accounts, checked against each other and out of one read.
 *  `dead`: the pool is of an earlier market at this address. Only an exit may go on with that (`orDead`), and only through Core. */
async function readPool(conn: Reader, a: Omit<PoolKeys, "rcPda">, portfolio?: PublicKey, orDead = false) {
  const at = portfolio && rc.deriveTakerRec(a.program, a.cfg, portfolio)[0];
  const s = await readSnapshot(conn, { core: a.percolator, dex: a.dex }, { portfolios: [...(portfolio ? [portfolio] : []), a.lpPortfolio], markets: [{ market: a.market }],
    also: [a.cfg, ...(at ? [at] : []), ...(a.feedProof ? [a.feedProof.relayCfg, a.feedProof.feed] : [])] });
  const m = s.market(a.market), cfg = rc.parseRiskCfg(ownedData(s.account(a.cfg), a.cfg, a.program, "risk cfg", "RiskController"));
  const dead = cfg.marketId !== m.marketId;
  rc.assertCfgBound(cfg, { percolator: a.percolator, dex: a.dex, market: a.market, marketId: orDead ? cfg.marketId : m.marketId });
  if (!cfg.lpPortfolio.equals(a.lpPortfolio)) throw new Error(`the pool of this RiskCfg is ${cfg.lpPortfolio.toBase58()}, not ${a.lpPortfolio.toBase58()}`);
  return { s, m, lp: s.portfolio(a.lpPortfolio), cfg, dead, rec: at ? s.account(at) : null };
}
/** Is the pool open for new positions at the price of now, and if not, why (`text` is for the user)? This is the price check and the market's cap, not the whole order: whether
 *  the pool is large enough for it (1024, 1025, 1031, 1035) and the trader's money suffices (107, 108) only the chain says, before anything is signed for good if the order is
 *  simulated first (`sendIxs` does). `order`: what the cap is judged with (without it: the open interest of now). `far` and `asleep` often end with the next crank of the relay: put it before the order (`first`). The program decides again when the order lands. */
export async function priceGate(conn: Reader, a: Omit<PoolKeys, "rcPda" | "feedProof"> & { feedProof: rc.FeedProof }, order?: { takerPortfolio: PublicKey; buys: boolean; qty: bigint }): Promise<Gate> {
  if (!a.feedProof) throw new Error("priceGate needs the market's price accounts (feedProof): the market has no relay, or it is not set up yet");
  const { s, m, lp, cfg } = await readPool(conn, a, order?.takerPortfolio);
  // the check of `gateOf` is not the one of a signed order: its answer would be wrong there
  if (signedOnly(cfg)) throw new Error(`${SIGNED_ONLY}. The price servers say whether an opening is let in`);
  return gateOf(s, a.market, m, cfg, a.feedProof, order ? oiAfter(a.market, m, s.portfolio(order.takerPortfolio), lp, order.buys, order.qty) : m.oiLong > m.oiShort ? m.oiLong : m.oiShort);
}
/** `orderIxs`, reading the pool and the taker. */
export async function buildTrade(conn: Reader, a: PoolKeys & { takerPortfolio: PublicKey; takerOwner: PublicKey; buys: boolean; qty: bigint; limitPx?: rc.LimitPx; reduceOnly?: boolean; first?: TransactionInstruction[] }) {
  const { s, m, rec, cfg } = await readPool(conn, a, a.takerPortfolio);
  return orderIxs({ ...a, riskCfg: cfg, m, taker: s.portfolio(a.takerPortfolio), rec });
}

/** why the pool does not take the part of an exit that no record covers */
const EXIT_REFUSAL: Record<rc.Refusal, string> = {
  far: "the price is catching up, try again in a few seconds", old: "there is no fresh price right now", "no-price": "there is no price right now",
  halted: "the market's price is halted", cap: "the market's open interest is over its cap", ended: "the market is ending", asleep: "the market's price has not been updated for a while",
};
/** Leave the market with `qty` contracts (default: everything). No steps = nothing to leave. `rest` above 0: the covered part goes now, the
 *  rest needs another call after it. On an old price, when no covered part can go, a wish to close a part is refused here (throws): only a
 *  whole exit may wind the market down. The order is reduce-only; a part that no record covers pays the pool's spread, at most the edge of Core's band.
 *  Version 8 pool: throws where an order would be needed; what is left are the ways through Core (ended market, price too old, side cut). */
export async function buildExit(conn: Reader, a: ExitCtx, qty: bigint = MAXQ): Promise<Exit> {
  if (qty <= 0n) throw new RangeError(`exit: qty must be above 0, got ${qty}`);
  const { s, m, lp: L, cfg, dead, rec } = await readPool(conn, a, a.holderPortfolio, true), H = s.portfolio(a.holderPortfolio);
  const steps: ExitStep[] = [], ixs: TransactionInstruction[] = [], desc: string[] = [];
  const push = (st: ExitStep, ix: TransactionInstruction, d: string) => { steps.push(st); ixs.push(ix); desc.push(d); };
  const leg = openLeg(H, a.market);
  if (!leg) return { steps, ixs, desc, rest: 0n };
  const held = marketsOf(H), long = leg.sideName === "long", worth = worthOf(m, leg), ask = qty < worth ? qty : worth;
  const refresh = () => push({ op: "refresh" }, refreshPortfolio(a.percolator, { dex: a.dex, portfolio: a.holderPortfolio, markets: held.map((h) => h.market) }), "Core RefreshPortfolio of the holder");
  const mine = !dead && rc.isRecord(a.program, rec), old = m.status === STATUS.ACTIVE && priceIsOld(m, s.slot);
  const covered = dead ? 0n : coveredOf(m, leg, recordFor(a.program, rec));
  if (dead && m.status === STATUS.ACTIVE && worth > 0n && !old) throw new Error("the market was closed and made again at its address: this pool is the old one's, and it takes no order for the new one");
  if (a.limitPx !== undefined && m.status === STATUS.ACTIVE && worth > 0n && (long ? m.markPrice < a.limitPx : m.markPrice > a.limitPx)) throw new Error(`the price is ${m.markPrice}, past your limit of ${a.limitPx}: nothing was built`);
  let trade = m.status === STATUS.ACTIVE && worth > 0n && !dead, most = covered; // what goes at the mark
  if (trade && old) { // only at the mark, and only as much as the LP can close itself; nothing if it owes more than it has (Core: 107)
    const lp = openLeg(L, a.market), can = lp && lp.side !== leg.side && rc.freshState(m, L, a.market).debt === 0n ? worthOf(m, lp) : 0n;
    if (can < most) most = can;
    trade = !signedOnly(cfg) && most > 0n;
  }
  if (trade && signedOnly(cfg)) throw new Error(`${SIGNED_ONLY}. It refuses the reduce-only Trade: a seat closes with a signed reduce-only order, or asks a close on chain (companions.poolOrders.askClose) when the price servers are away`);
  if (trade) {
    const free = covered > 0n, send = !free || most >= ask ? qty : most, rest = !free || most >= ask ? 0n : ask - most;
    if (!free) {
      if (!a.feedProof) throw new Error("this position was not opened against the pool: closing it there needs the market's price accounts (feedProof)");
      const g = gateOf(s, a.market, m, cfg, a.feedProof, oiAfter(a.market, m, H, L, !long, ask));
      if (g.refusal) throw new Error(`this position was not opened against the pool, and the pool takes it only at a good price: ${EXIT_REFUSAL[g.refusal]}`);
    }
    if (!free && (cfg.spreadBps > 0n || m.tradeFeeBps > 0n)) {
      const dead = H.legs.filter((l) => l.side !== 0 && !l.market.equals(a.market) && s.market(l.market).status === STATUS.ACTIVE && priceIsOld(s.market(l.market), s.slot));
      if (dead.length && !a.windDownOthers)
        throw new Error(`this position was not opened against the pool, so Core closes it only while all your other positions have a young price. Too old: market ${dead.map((l) => l.market.toBase58()).join(", ")}. Wait for a price there, or wind that market down first`);
      for (const l of dead) push({ op: "windDown", market: l.market }, startWindDown(a.percolator, { market: l.market }), `Core StartWindDown of the other market ${l.market.toBase58()} (its price is too old)`);
    }
    for (const ix of rc.recordFirst(a.program, { cfg: a.cfg, payer: a.holderOwner, takerPortfolio: a.holderPortfolio }, rec)) push({ op: "record" }, ix, "the record's address holds somebody's lamports: make the record first");
    if (held.some((h) => !h.market.equals(a.market))) refresh();
    if (!free) push({ op: "feedCheck" }, rc.feedCheck(a.program, { cfg: a.cfg, market: a.market, ...a.feedProof! }), "RC FeedCheck (the price is young and the mark near it)");
    push({ op: "trade", buys: !long, qty: send, free }, rc.trade(a.program, { ...a, marketId: m.marketId, takerPortfolio: a.holderPortfolio, takerOwner: a.holderOwner, takerBuys: !long, qty: send, limitPx: a.limitPx, reduceOnly: true, held }),
      `RC Trade reduce-only ${send === MAXQ ? "everything" : `${long ? "sell" : "buy"} ${send}`}, ${free ? "at the mark" : `at the pool's spread (${cfg.spreadBps} bps, at most the edge of Core's band)`}`);
    return { steps, ixs, desc, rest };
  }
  // From here on everything goes and, with an old price, the market ends for everybody: never as the answer to a wish to close a part
  if (old && worth > 0n && qty < worth) throw new Error(`the price is too old and the pool cannot close ${qty} by itself: wait for a price, or close everything (that winds the market down)`);
  if (old && worth > 0n) push({ op: "windDown", market: a.market }, startWindDown(a.percolator, { market: a.market }), "Core StartWindDown (the price is too old)");
  refresh();
  push({ op: "clear" }, clearDeadLeg(a.percolator, { market: a.market, portfolio: a.holderPortfolio }), "Core ClearPosition");
  if (mine) push({ op: "syncRec" }, rc.syncRec(a.program, { cfg: a.cfg, takerPortfolio: a.holderPortfolio, market: a.market }), "RC SyncRec (the record follows)");
  return { steps, ixs, desc, rest: 0n };
}
/** Everything: `buildExit` with qty u64::MAX. */
export const buildFullExit = (conn: Reader, a: ExitCtx) => buildExit(conn, a, MAXQ);
