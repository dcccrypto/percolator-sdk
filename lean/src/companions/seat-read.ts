/** The seat of a wallet in a pool that takes signed orders: making it, and reading it the one way. */
import type { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import type { Market, Portfolio } from "../core2/accounts.js";
import { PORTFOLIO_SIZE } from "../core2/constants.js";
import { createProgramAccount, rentExempt } from "../core2/create.js";
import { withdrawable, type Withdrawable } from "../core2/health.js";
import { STATUS } from "../core2/constants.js";
import { marginFor } from "../core2/math.js";
import { sideOfMarket, simulateRefresh, simulateTrade, termsOf, type Markets } from "../core2/simulate.js";
import { MAX_ONE_READ, listAccounts, noOlderThan, readSnapshot, readTogether, type Reader, type Snapshot } from "../core2/snapshot.js";
import { crank, paceRoom, parseRelayCfg } from "./feedrelay.js";
import { FEED_SIZE, parseFeed } from "./pushfeed.js";
import { baseImr, closeCap, deriveRcPda, effCeil, isUserMarket, parseRiskCfg, type FeedProof, type RiskCfg } from "./risk.js";
import { ALL, ASK_LIFE, PUSH_AGE, PUSH_DELAY, PUSH_LIFE, SEAT_MAGIC, SEAT_SIZE, askClose, closeLineBps, closeUnder, closeWinner, deriveSeat, look, markWaits, needsLook, openSeat, parseSeat, prepareSeatIxs, seatFields, seatRecord, dropClose, fresh, settleClose, type Pool, type Seat } from "./orders.js";

export type FoundSeat = Seat & { address: PublicKey; /** all that a withdrawal, a close or `buildExit` names, out of the pool's own cfg */ pool: Pool; riskCfg: RiskCfg };
/**
 * Every seat of a wallet, with its pool: where its money is. It asks nothing of the market, so it also finds what lies in the pool of a market that has ended and
 * was closed. `skipped`: a seat that cannot be read, and why.
 */
export async function findSeats(conn: Connection, program: PublicKey, wallet: PublicKey, skipped?: (address: PublicKey, why: string) => void): Promise<FoundSeat[]> {
  const magic = Buffer.alloc(4); magic.writeUInt32LE(SEAT_MAGIC);
  const rows = await listAccounts(conn, program, [{ dataSize: SEAT_SIZE }, { memcmp: { offset: 0, bytes: bs58.encode(magic) } }, { memcmp: { offset: 16, bytes: wallet.toBase58() } }]), out: FoundSeat[] = [];
  for (let i = 0; i < rows.length; i += MAX_ONE_READ) {
    const part = rows.slice(i, i + MAX_ONE_READ).flatMap(({ pubkey: address, account }) => {
      try {
        const s = seatFields(program, account);
        if (!s.wallet.equals(wallet) || !deriveSeat(program, s.rcfg, wallet)[0].equals(address)) throw new Error("not a seat of this wallet");
        return [{ ...s, address }];
      } catch (e) { skipped?.(address, (e as Error).message); return []; }
    });
    const r = await readTogether(conn, part.map((s) => s.rcfg));
    for (const s of part) try {
      const a = r.account(s.rcfg);
      if (!a?.owner.equals(program)) throw new Error("its pool is gone");
      const riskCfg = parseRiskCfg(a.data), { percolator, dex, market, lpPortfolio } = riskCfg;
      out.push({ ...s, riskCfg, pool: { program, cfg: s.rcfg, percolator, dex, market, lpPortfolio, rcPda: deriveRcPda(program, s.rcfg)[0] } });
    } catch (e) { skipped?.(s.address, (e as Error).message); }
  }
  return out;
}

/** The margin, in bps of the position's worth, under which anybody may close a seat against its pool: on a user's market a quarter of the way from the maintenance to the initial margin. There a seat with Core's maintenance margin is left alone while the pushers' price is more than 1 % from the market's. */
export const closeLine = (m: Pick<Market, "imBps" | "mmBps" | "maxMoveBps">): bigint => closeLineBps({ book: isUserMarket(m), imBps: m.imBps, mmBps: m.mmBps });

/**
 * Null when the wallet has no seat in this pool (also while only its empty account is being prepared). Throws when what is there is not this wallet's
 * seat of this pool. `slot`: of the read, to judge how long a trading key lasts (`mayTrade`).
 */
export async function readSeat(conn: Reader, pool: Pick<Pool, "program" | "cfg">, wallet: PublicKey): Promise<(Seat & { address: PublicKey; slot: bigint }) | null> {
  const [address] = deriveSeat(pool.program, pool.cfg, wallet);
  const r = await readTogether(conn, [address]), a = r.account(address);
  // before OpenSeat the address holds nothing, somebody's lamports, or the zeros of PrepareSeat
  if (!a || !a.owner.equals(pool.program) || a.data.every((b) => b === 0)) return null;
  return { ...parseSeat(pool as Pool, wallet, address, a), address, slot: r.slot };
}

/**
 * A seat for `wallet`, with its trading account at the new address `portfolio` and the pool's record of it: one transaction, signed by both, with room for
 * the first deposit. `key`: a trading key that may trade until slot `keyEnd` and can never withdraw; without one the wallet signs every order.
 */
export const newSeatIxs = (pool: Pool, a: { wallet: PublicKey; portfolio: PublicKey; key?: PublicKey; keyEnd?: bigint }): TransactionInstruction[] => [
  ...prepareSeatIxs(pool, { wallet: a.wallet, payer: a.wallet, lamports: rentExempt(SEAT_SIZE) }),
  createProgramAccount({ payer: a.wallet, account: a.portfolio, programId: pool.percolator, space: PORTFOLIO_SIZE }),
  openSeat(pool, a), seatRecord(pool, { payer: a.wallet, portfolio: a.portfolio }),
];

/** The leverage (x100) that a pool allows at `slot`: its own ceiling, or that of a risk report that still holds (Lean `lInForce`). */
export function leverageInForce(c: Pick<RiskCfg, "ceilX100" | "repSlot" | "reportTtl" | "repLCap" | "lTier">, slot: bigint): bigint {
  const holds = c.repSlot !== 0n && slot >= c.repSlot && slot - c.repSlot <= c.reportTtl && c.repLCap !== 0n;
  if (!holds) return c.ceilX100;
  const floor = c.lTier < 200n ? c.lTier : 200n, cap = c.repLCap < floor ? floor : c.repLCap;
  return cap < c.ceilX100 ? cap : c.ceilX100;
}
type SeatRef = Pick<FoundSeat, "pool" | "portfolio" | "address">;
/** the seat, its trading account and its pool out of one read. The market only if there is a position: an empty one may be closed */
async function readWithMoney(conn: Reader, { pool, portfolio, address }: SeatRef, proof?: FeedProof) {
  const s = await readSnapshot(conn, { core: pool.percolator, dex: pool.dex }, { portfolios: [portfolio, ...(proof ? [pool.lpPortfolio] : [])], also: [pool.cfg, address, ...(proof ? [proof.relayCfg, proof.feed] : [])] });
  const cfg = s.account(pool.cfg), record = s.account(address);
  if (!cfg?.owner.equals(pool.program) || !record) throw new Error("no such seat in this pool");
  const own = seatFields(pool.program, record);
  if (!own.rcfg.equals(pool.cfg) || !own.portfolio.equals(portfolio)) throw new Error("the trading account, the seat and the pool do not belong together: take them from findSeats");
  return { s, cfg, own };
}
/** how long a wish of the owner is left alone before it is asked anew: twice the time in which a keeper fills it */
const ASK_PATIENCE = 100n;
/** controller c30 writes this into a seat that the pool closes, for "as much as the pool holds". It pays nothing out meanwhile */
const OLD_FORCED = (1n << 63n) - 1n;
/** slots without a crank after which a user sends one: a keeper that runs is quicker */
const CRANK_PATIENCE = 2n;
/** what a position can be closed for, in contracts */
const worthOf = (m: Market, raw: bigint, long: boolean) => closeCap(raw, long ? m.oiLong : m.oiShort, long ? m.rawBasisLong : m.rawBasisShort);
/** `stands`: does the market's price stand still because its pool is at its stop, and which way can it not go (`markWaits`)? That holds once somebody has looked: with `looks` a `look` goes before every crank, for the pool held something at the last one, and somebody may have cut that in Core. A controller from before has no such word, and refuses a `look`. `cfg`: the pool's account */
function waiting(s: Snapshot, pool: Pool, cfg: Buffer): { stands: "up" | "down" | null; looks: boolean } {
  const m = s.market(pool.market), r = simulateRefresh(s.portfolio(pool.lpPortfolio), s.markets, s.slot), flat = { maxMoveBps: m.maxMoveBps, mark: m.markPrice, slot: s.slot, equity: 0n, position: 0n }, looks = needsLook(cfg, flat); if (!r.ok) return { stands: null, looks };
  const { capital, totalLockedMm, legs } = r.portfolio, l = legs.find((x) => x.market.equals(pool.market) && x.rawBasis > 0n), long = l?.sideName === "long", held = l ? worthOf(m, l.rawBasis, long) : 0n;
  return { looks, stands: markWaits(cfg, { ...flat, equity: capital + totalLockedMm, owed: l?.posPnl ?? 0n, position: long ? held : -held }) };
}
/** seats in one transaction, each kind, without a lookup table */
const MARK_AT_ONCE = 6, SETTLE_AT_ONCE = 3, UNDER_AT_ONCE = 7;
/** every seat of a pool. `mine`: one that has to be among them, else the node does not know them all */
async function seatsIn(conn: Pick<Connection, "getProgramAccounts">, pool: Pool, mine?: PublicKey) {
  const magic = Buffer.alloc(4); magic.writeUInt32LE(SEAT_MAGIC);
  const rows = await listAccounts(conn, pool.program, [{ dataSize: SEAT_SIZE }, { memcmp: { offset: 0, bytes: bs58.encode(magic) } }, { memcmp: { offset: 48, bytes: pool.cfg.toBase58() } }]);
  if (mine && !rows.some((x) => x.pubkey.equals(mine))) throw new Error("its list leaves out this very seat");
  return rows.map(({ pubkey: seat, account }) => ({ seat, ...seatFields(pool.program, account) }));
}
/** money, and the gains on record that are not paid yet: a loss is taken off those first, and the market then owes less in all, which it pays all or not at all */
const worthOfAll = (p: Portfolio): bigint => p.legs.reduce((sum, l) => sum + l.posPnl, p.capital + p.totalLockedMm);
/** Core's Refresh of the other seats that have lost most since theirs, and the market after it: a gain is paid out of what they pay in. Null: nobody owes anything that a Refresh takes */
async function payIn(conn: Reader & Pick<Connection, "getProgramAccounts">, pool: Pool, mine: PublicKey): Promise<{ ixs: TransactionInstruction[]; markets: Markets } | null> {
  const seats = await seatsIn(conn, pool, mine), owes: { portfolio: PublicKey; loss: bigint; then: (now: Markets) => Markets }[] = []; let markets: Markets = new Map();
  for (let i = 0; i < seats.length; i += MAX_ONE_READ - 2) {
    const part = seats.slice(i, i + MAX_ONE_READ - 2), s = await readSnapshot(conn, { core: pool.percolator, dex: pool.dex }, { portfolios: part.map((x) => x.portfolio), markets: [{ market: pool.market }] }); markets = s.markets;
    for (const { seat, portfolio } of part) {
      const p = s.portfolio(portfolio), r = simulateRefresh(p, s.markets, s.slot), loss = r.ok ? worthOfAll(p) - worthOfAll(r.portfolio) : 0n;
      if (loss > 0n && !seat.equals(mine)) owes.push({ portfolio, loss, then: (now) => { const x = simulateRefresh(p, now, s.slot); return x.ok ? x.markets : now; } });
    }
  }
  const most = owes.sort((a, b) => (a.loss < b.loss ? 1 : -1)).slice(0, MARK_AT_ONCE);
  return most.length ? { ixs: most.map((x) => fresh(pool, x.portfolio)), markets: most.reduce((now, x) => x.then(now), markets) } : null;
}
/**
 * The market's price waits while its pool is at its stop (`markWaits`), until the seats that win against the pool are closed. A keeper does that. This is what anybody can send in place of one: the next transaction for it, or null when no
 * seat wins against the pool. Call it about every second, crank in between, and ignore a refusal. First every seat is marked (`closeWinner`), then each is closed (`settleClose`), before its mark runs out. Last those that are broke at the market's price, by `closeUnder`: when the market's buffer cannot pay for one, that ends the market, and everybody leaves at its last price (`riskExit.buildExit`).
 */
export async function endWait(conn: Reader & Pick<Connection, "getProgramAccounts">, pool: Pool, proof: FeedProof, /** a seat that has to be in the node's list, else it throws */ mine?: PublicKey): Promise<TransactionInstruction[] | null> {
  const seats = await seatsIn(conn, pool, mine), broke: typeof seats = [], open: typeof seats = [], marked: typeof seats = []; let now = 0n;
  for (let i = 0; i < seats.length; i += MAX_ONE_READ - 3) {
    const part = seats.slice(i, i + MAX_ONE_READ - 3), s = await readSnapshot(conn, { core: pool.percolator, dex: pool.dex }, { portfolios: [pool.lpPortfolio, ...part.map((x) => x.portfolio)], markets: [{ market: pool.market }] });
    const leg = (k: PublicKey) => s.portfolio(k).legs.find((l) => l.market.equals(pool.market) && l.rawBasis > 0n), m = s.market(pool.market), own = leg(pool.lpPortfolio), pools = own?.sideName; if (!own || worthOf(m, own.rawBasis, pools === "long") === 0n || m.status !== STATUS.ACTIVE) return null;
    now = s.slot;
    for (const x of part) { const l = leg(x.portfolio); if (!l || l.sideName === pools || worthOf(m, l.rawBasis, l.sideName === "long") === 0n) continue; // units without a contract: nothing to close
      const r = simulateRefresh(s.portfolio(x.portfolio), s.markets, s.slot); (!r.ok ? broke : x.forced && s.slot - x.askSlot <= PUSH_LIFE ? marked : open).push(x); }
  }
  marked.sort((a, b) => Number(a.askSlot - b.askSlot));
  if (open.length && !(marked.length && now - marked[0].askSlot > PUSH_LIFE / 2n)) return open.slice(0, MARK_AT_ONCE).map((x) => closeWinner(pool, x));
  if (marked.length) return [fresh(pool, pool.lpPortfolio), ...marked.slice(0, SETTLE_AT_ONCE).flatMap((x) => [fresh(pool, x.portfolio), settleClose(pool, { seat: x.seat, portfolio: x.portfolio, relayCfg: proof.relayCfg, price: proof.feed })])];
  return broke.length ? [closeUnder(pool, { relayCfg: proof.relayCfg, source: proof.feed, seats: broke.slice(0, UNDER_AT_ONCE) })] : null;
}
/**
 * What a user can send when no keeper does, in a market of our own pushers. A close goes at the worse of the pushers' price and the market's own. `crank` moves the market's own towards the pushers' price, once for each new agreement of theirs: by a 1500th for each slot since the
 * crank that was paid last, 25 of them at most, and by 0.9 % at most: so it is there only when it helps this user, and when a close needs it and is not past their `worst`: the price is `far` against them, Core would refuse their side of the close (`refuses`; `short`: while it still owes them a gain), or the market is `old`, without a price for `maxStaleness` (not when the pool's own close goes there at once, at the market's price). Never when this seat's money does not pay the way to that price at all (`pays`): then each step only takes from it. So a crank that goes against the user waits until
 * the wish could be filled but for that (`stops`). `shut`: the close needs it, and the market's price waits for its pool (`endWait`).
 * `settle` is SettleClose of the wish on the seat, once the price is late enough for it: not there as long as the program would refuse it (1052), or would end the wish without a close, because the price is past its `worst` or `far`.
 */
function byHand(s: Snapshot, own: Seat, worst: bigint, m: Market, long: boolean, cfg: Buffer, { pool, portfolio, address }: SeatRef, proof?: FeedProof): { hand: { crank?: TransactionInstruction[]; settle?: TransactionInstruction[] }; shut: boolean; short: boolean; why?: string; enough: (markets: Markets) => boolean } | null {
  const at = proof && s.account(proof.relayCfg), there = proof && s.account(proof.feed);
  if (!at || there?.data.length !== FEED_SIZE) return null; // on Pyth's prices each one is an account of its own
  const feed = parseFeed(there.data), { price, conf, limPrice, publishSlot, aggTime } = feed, relay = parseRelayCfg(at.data), most = relay.maxSourceAge, mark = m.markPrice, px = long === price < mark ? price : mark;
  const still = s.slot - m.lastOracleSlot, halted = relay.halt !== 0, old = still > m.maxStaleness;
  /** how old the price is, in slots, or in seconds when the chain stood still. The relay and the pool's own close take it up to `most`, the owner's wish up to PUSH_AGE, and only one that was made late enough after it */
  const slots = s.slot - publishSlot, secs = aggTime === 0n ? 0n : s.unixTime - aggTime, age = slots > secs ? slots : secs, lives = own.forced && s.slot - own.askSlot <= PUSH_LIFE;
  if (price === 0n || age > most || (halted && old)) return null;
  if (conf * 10_000n > price * relay.maxConfBps) return { hand: {}, shut: false, short: false, enough: () => true }; // the pushers are not sure of it: the next one
  /** where a crank goes. A relay from before the mark's own speed (`paceSlot` is 0) goes to the feed's limited price */
  const paced = relay.paceSlot !== 0n, aim = paced ? price : limPrice, wait = waiting(s, pool, cfg), stands = paced && wait.stands === (aim > mark ? "up" : "down");
  /** does a crank move the market's price? Only an agreement of the pushers that has not paid yet pays for a move */
  const moves = !stands && (!paced || paceRoom(relay, mark, feed, s.slot) > 0n), helps = moves && (long ? price > mark && aim > mark : price < mark && aim < mark), hurts = !stands && (long ? aim < mark : aim > mark);
  /** The pool closes what it holds of the other side at any price. The rest only as near to the market's price as Core trades (10 % with the usual margins), and beside or after its own close never further than 10 %. Its own close waits for no crank as long as it can be filled: each one would make it worse */
  const band = m.imBps - m.mmBps, width = (own.forced || own.near) && band > 1_000n ? 1_000n : band, worth = (of: PublicKey, isLong: boolean) => { const l = s.portfolio(of).legs.find((x) => x.market.equals(pool.market) && (x.sideName === "long") === isLong); return l ? worthOf(m, l.rawBasis, isLong) : 0n; }, ours = worth(pool.lpPortfolio, !long), mine = worth(portfolio, long);
  const gap = long ? mark - px : px - mark, wide = gap * 10_000n > mark * width, far = wide && (own.near || (own.forced && !lives) || ours === 0n);
  const least = (a: bigint, b: bigint) => (a < b ? a : b), asked = own.asked && own.askQty !== 0n ? least(mine, own.askQty) : mine, legOf = (p: Portfolio) => p.legs.find((x) => x.market.equals(pool.market))!;
  /** the pool and this seat after their Refresh, which `settle` begins with */
  const both = (markets: Markets) => { const lp = simulateRefresh(s.portfolio(pool.lpPortfolio), markets, s.slot), me = simulateRefresh(s.portfolio(portfolio), lp.ok ? lp.markets : markets, s.slot); return { lp, me }; };
  /** the pool's own close takes no more from the seat than it is worth above the margin of what stays open. Is it worth no more than that, it goes at the market's own price */
  const atMark = (p: Portfolio) => { const l = legOf(p); return p.capital + p.totalLockedMm + l.posPnl <= marginFor(termsOf(m), sideOfMarket(m, l.side), l.rawBasis, mine - least(mine, ours), m.mmBps); };
  /** `worst` (of the wish, or of the one that is asked for next) does not hold for the part that the pool closes, which waits for nothing. But `far` with the pool's close on the seat says that the pool holds nothing for it */
  const over = worst !== 0n && (long ? px < worst : px > worst), due = own.asked && age <= PUSH_AGE && publishSlot >= own.ownSlot + PUSH_DELAY && !over;
  /**
   * Would Core refuse this seat's side of what the program would close now (107, 108)? The way from the market's price to `px` is paid out of money that is settled, and what stays open has to keep its margin. Core's own rule says it (`simulateTrade`), against a pool that can pay everything. What the program tries:
   * the pool's own close goes at most a tenth from the market's price (`width`), and never further than the seat is worth with its gains, less the margin of the rest: Core refuses it only while it owes those, and does so whenever that limits the price and leaves a way. `wide`: only what the pool holds. Else all of the wish, or if the pool's money does not carry that, less, but at least what it holds.
   * `sure`: refused whatever the pool takes. Else also when it may be, with a tenth of the money less, for the price moves until the transaction lands
   */
  const refuses = ({ lp, me }: ReturnType<typeof both>, sure: boolean, asks = asked): boolean => {
    if (!lp.ok || !me.ok) return false;
    const p = me.portfolio, leg = legOf(p), money = p.capital + p.totalLockedMm, cut = sure ? 0n : money / 10n, free = least(p.capital, cut), rest = least(cut - free, leg.lockedMm);
    const x = { ...p, capital: p.capital - free, totalLockedMm: p.totalLockedMm - rest, legs: p.legs.map((l) => (l === leg ? { ...l, lockedMm: l.lockedMm - rest } : l)) }, rich = 1n << 60n;
    const no = (seat: Portfolio, other: Portfolio, qty: bigint, at: bigint) => { const t = simulateTrade({ buyer: long ? other : seat, seller: long ? seat : other, markets: me.markets, slot: old ? m.lastOracleSlot : s.slot /* that the market is old is `stops` */, orders: [{ market: pool.market, qty, price: at }] }); return !t.ok && (t.code === 107 || t.code === 108); };
    const mineNo = (qty: bigint, at = px) => no(x, { ...lp.portfolio, capital: rich }, qty, at);
    const carried = !no({ ...x, capital: rich }, lp.portfolio, asks, mark); // the pool has the money to take all of it, without what this seat pays it for the way
    if (lives) {
      const qty = least(mine, ours); if (qty === 0n || leg.posPnl === 0n || (due && own.askQty !== 0n && !wide && carried && !mineNo(asks))) return false; // what the owner asked for goes with it when their money pays for that
      if (atMark(p)) return false;
      const off = least(gap, (mark * width) / 10_000n); return mineNo(qty, long ? mark - off : mark + off);
    }
    if (wide) return mineNo(ours > 0n ? least(asks, ours) : asks);
    return mineNo(carried || sure ? asks : ours > 0n ? ours : asks / 100n + 1n); // so near to the market's price, less is harder for the seat than all: the rest keeps its margin
  };
  const now = both(s.markets), { me } = now, enough = (markets: Markets) => !refuses(both(markets), false), no = refuses(now, false), owed = me.ok ? legOf(me.portfolio).posPnl : 0n;
  /** would it be refused with the gain paid as well? Then the gain does not hold it up */
  const hopeless = me.ok && refuses({ ...now, me: { ...me, portfolio: { ...me.portfolio, capital: me.portfolio.capital + owed, legs: me.portfolio.legs.map((l) => ({ ...l, posPnl: 0n })) } } }, true), short = no && owed > 0n && !hopeless;
  /** A step of the market's price takes from the seat what it takes off the way to `px`. So steps help only a seat that is worth that way */
  const pays = me.ok ? (me.portfolio.capital + me.portfolio.totalLockedMm + owed) * 1_000_000n > gap * mine : me.code !== 107, thin = no && !short && wide && pays;
  const needs = (far || thin || short) && pays && !over;
  /** can something be filled now? Without anything on the other side the pool's close ends at least, and the owner's own wish stands alone */
  const fills = lives || (due && s.slot <= own.ownSlot + PUSH_LIFE && !far && !(wide && own.forced));
  /** an old market trades at its own price alone, and only what the pool holds on the other side: for more it needs a crank first. But not for a seat that is broke, or a wish that its money would not pay for after it */
  const stops = old && (lives ? px !== mark && !(me.ok && atMark(me.portfolio)) : px !== mark || ours < (own.askQty < mine ? own.askQty : mine));
  const steps = still > CRANK_PATIENCE && !halted && (helps || (needs && moves) || (old && (!hurts || (fills && stops && (lives ? me.ok : pays)))));
  const why = !me.ok && me.code === 107 ? "at the market's price this seat has lost more than it has: `closeUnder` closes it" : over || short ? undefined
    : refuses(now, true) && !thin || (far && !pays) ? !refuses(now, true, mine) && !wide ? "what stays open would not have its margin: a close of all of the position would go" : "this seat's money does not pay for this close at the token's price: it waits until that comes back"
    : thin ? `the token's price is too far from the market's for this seat's margin: ${steps ? "`crank` moves the market's" : "the market's has to move first"}` : undefined;
  return { shut: stands && needs && !halted, short: short && !over, why, enough, hand: {
    ...(steps && { crank: [...(wait.looks ? [look(pool)] : []), crank(at.owner, { cfg: proof.relayCfg, market: pool.market, source: proof.feed, relayPda: m.oracleAuth, percolator: pool.percolator, pool })] }),
    ...(fills && !stops && { settle: [...[portfolio, pool.lpPortfolio].filter((p) => s.portfolio(p).legs.length > 0).map((p) => fresh(pool, p)), settleClose(pool, { seat: address, portfolio, relayCfg: proof.relayCfg, price: proof.feed })] }),
  } };
}
/**
 * Closing a seat's whole position without the price servers: what to send now, if anything. Call it about every second until `open` is false, and send `ixs` when there are any (refused with
 * 1042 or 1052: the seat has changed in between, go on). Once is not enough: a fill closes what the pool can take, and anybody may have the pool close a winner (`closeWinner`; `forced`: it does so now),
 * which closes only what the pool holds of the other side and what the owner asked for. `worst` holds for all that is asked for here, not for the pool's own part, which goes at up to 10 % from the
 * market's price. `open` stays true as long as a wish is on the seat, for it holds the money too.
 * A keeper fills the wish. With `feedProof` (of `getRiskPool`; users' tokens only) you can do without one: send `crank` (the market's price has stood still: it is behind, and a close goes at the worse price) and `settle` (the wish can be filled)
 * when they are there, after `ixs`, each in a transaction of its own, and ignore a refusal: somebody was first, or it needs the next price. While `crank` is there, waiting with `settle` can bring the rest of a gain. Only `crank`, round after round: the market gets no price.
 * When the price is too far from the market's for this close and the market's waits for its pool, `crank` closes the seats that it waits for (`endWait`). When Core still owes this seat a gain and its settled money does not pay the way to that price (107, 108), `crank` is Core's Refresh of the seats that have lost it, with a step of the market's price when what they pay in is too little.
 * Both need a node that lists accounts (`getProgramAccounts`). Is the token's price too far from the market's for this seat's margin, and no gain owed, `crank` moves the market's price. Is the seat's money less than the way to the token's price, nothing helps but that price, and there is no `crank` for it. `why` says what holds the close up, and when this node does not list the seats, or not this one: ask another node, or leave it to a keeper. Without `feedProof`, without a price that can be used, or with the price past `worst`, there is neither. `settle` can land and change nothing: read the seat, not the transaction.
 * Throws when no wish can be filled: the market is ending, nothing is left of the position, no price.
 */
export async function closeStep(conn: Reader & Partial<Pick<Connection, "getProgramAccounts">>, seat: SeatRef, a: { /** the wallet or a trading key */ signer: PublicKey; worst: bigint; feedProof?: FeedProof }): Promise<{ open: boolean; forced: boolean; ixs: TransactionInstruction[]; crank?: TransactionInstruction[]; settle?: TransactionInstruction[]; /** with `feedProof`: what holds the close up besides the wait for a price, if that is known */ why?: string }> {
  const { pool, portfolio, address } = seat, { s, cfg, own } = await readWithMoney(conn, seat, a.feedProof), leg = s.portfolio(portfolio).legs.find((l) => l.market.equals(pool.market) && l.rawBasis > 0n);
  /** the pool closes the seat, and that can still be filled; beside it, or alone, a wish of the owner with a time of its own */
  const forced = own.forced && s.slot - own.askSlot <= PUSH_LIFE, wish = own.asked && own.askQty !== 0n;
  const who = { seat: address, signer: a.signer }, say = (...ixs: TransactionInstruction[]) => ({ open: true, forced, ixs });
  if (!leg) { // a wish can land when an order has closed the position already. The program lets go of it after its time
    const over = !forced && !(wish && s.unixTime <= own.askTime + ASK_LIFE);
    if (own.asked) return say(...(over ? [dropClose(pool, who)] : []));
    noOlderThan(conn, s.slot); // somebody else has closed it: what is read next is not from before that
    return { open: false, forced, ixs: [] };
  }
  const m = s.market(pool.market), long = leg.sideName === "long";
  if (m.status !== STATUS.ACTIVE) throw new Error("the market is ending: riskExit.buildExit closes the position, without an order");
  if (worthOf(m, leg.rawBasis, long) === 0n) throw new Error("nothing is left of this position: riskExit.buildExit clears it away");
  const by = byHand(s, own, wish ? own.askWorst : a.worst, m, long, cfg.data, seat, a.feedProof), hand: NonNullable<typeof by>["hand"] & { why?: string } | undefined = by?.hand;
  /** what needs the pool's seats: is there something to send? Null: this node does not list them, and that is no reason to say nothing */
  const ask = async (what: (c: Connection) => Promise<TransactionInstruction[] | null>, why: string) => {
    try { if (!conn.getProgramAccounts) throw new Error("no getProgramAccounts"); const ixs = await what(conn as Connection); if (ixs) Object.assign(hand!, { crank: ixs, why: `${why}: \`crank\` does that` }); return ixs !== null; }
    catch (e) { hand!.why = `${why}, and this node did not show them: ask another node, or wait for a keeper (${e instanceof Error ? e.message : String(e)})`; return null; }
  };
  /** a Refresh of the losers alone when that pays the gain. Else with the step of the market's price that is there: each one helps, and small losers must not take its place. The step comes last: before them it could make one of them broke, whose Refresh Core refuses, and the step with it */
  const refresh = async (c: Connection) => { const r = await payIn(c, pool, address); return r && [...r.ixs, ...(by!.enough(r.markets) ? [] : hand!.crank ?? [])]; };
  const paid = by?.short ? await ask(refresh, "Core owes this seat a gain until the seats that lost it are refreshed") : false; // that comes before the price
  if (by?.short && !hand!.why) hand!.why = "Core owes this seat a gain, and in this node's list there is nobody whom a Refresh would make pay: the seat that lost it is broke (`closeUnder` closes it), or the list is not whole (ask another node as well)";
  if (by?.why) hand!.why = by.why;
  if (by?.shut && paid === false && !hand!.crank) await ask((c) => endWait(c, pool, a.feedProof!, address), "the market's price waits until its pool has closed other seats"); // an old market needs its price first
  if (wish && (s.slot - own.ownSlot <= ASK_PATIENCE || hand?.settle)) return { ...say(), ...hand };
  if (s.slot - m.lastOracleSlot > m.maxStaleness) if (hand?.crank) return { ...say(), ...hand }; else if (!hand) throw new Error("this market has had no price for a long time, and a close needs one. " + (a.feedProof ? "" : "With `feedProof` (of `getRiskPool`), `crank` can bring one. ") + "If none comes any more, what is left is client.startWindDown({ market }), which ends the market for everybody, at its last price, and then riskExit.buildExit");
  return { ...say(...(wish ? [dropClose(pool, who)] : []), askClose(pool, { ...who, qty: ALL, worst: a.worst })), ...(hand?.crank && { crank: hand.crank }), ...(hand?.why && { why: hand.why }) };
}

/**
 * What SeatWithdraw pays at most now, after the refresh in front of it. An open position keeps its margin at the pool's leverage, which is more than Core asks
 * (`client.getWithdrawable` knows only Core). Without a position it is everything.
 */
export async function seatWithdrawable(conn: Reader, seat: SeatRef): Promise<Withdrawable> {
  const { pool, portfolio } = seat, { s, cfg, own } = await readWithMoney(conn, seat);
  /** the pool's close pays out meanwhile. After its time an own wish that came later stands alone, and holds the money like any other */
  const pays = own.forced && own.askQty !== OLD_FORCED && (s.slot - own.askSlot <= PUSH_LIFE || s.slot - own.ownSlot > PUSH_LIFE);
  if (own.asked && !pays) return { amount: 0n, reason: own.askQty === OLD_FORCED
    ? "the pool closes this position at the next price: wait for that, or close it yourself (a reduce-only order)"
    : "you asked for a close: wait until it is filled, or take it back (dropClose) after ASK_LIFE seconds" };
  const p = s.portfolio(portfolio), core = withdrawable(p, s.markets, s.slot), r = simulateRefresh(p, s.markets, s.slot);
  const leg = r.ok ? r.portfolio.legs.find((l) => l.market.equals(pool.market) && l.rawBasis > 0n) : undefined;
  if (!r.ok || !leg) return core;
  const m = r.markets.get(pool.market.toBase58())!, long = leg.sideName === "long";
  const contracts = effCeil(leg.rawBasis, long ? m.oiLong : m.oiShort, long ? m.rawBasisLong : m.rawBasisShort);
  const need = marginFor(termsOf(m), sideOfMarket(m, leg.side), leg.rawBasis, contracts, baseImr(m.imBps, leverageInForce(parseRiskCfg(cfg.data), s.slot)));
  const has = r.portfolio.capital + r.portfolio.totalLockedMm, free = has > need ? has - need : 0n;
  if (free >= core.amount) return core;
  return { amount: free, reason: free === 0n ? "nothing is free above the margin that the pool asks for the open position" : null };
}
