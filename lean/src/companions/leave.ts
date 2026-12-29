/** Out of a pool while its price servers are away: one call that does all of it. Everything it goes by is read from the chain in each round, so it can be stopped anywhere and called again. */
import type { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { SIDE, STATUS } from "../core2/constants.js";
import { legCloseCapU64, portfolioHealth } from "../core2/health.js";
import { readSnapshot } from "../core2/snapshot.js";
import { customErrorCode, explainLeanError } from "../core2/errors.js";
import { sendIxs } from "../tx.js";
import { describeCompanionError, orderErrorText } from "./errors.js";
import { crank, deriveRelayPda, parseRelayCfg } from "./feedrelay.js";
import { ALL, ASK_LIFE, PUSH_AGE, PUSH_DELAY, PUSH_LIFE, askClose, dropClose, fresh, look, seatFields, settleClose } from "./orders.js";
import { parseFeed } from "./pushfeed.js";
import { buildExit, type PoolKeys } from "./risk-exit.js";
import { isUserMarket } from "./risk.js";
import { readSeat } from "./seat-read.js";

export type LeaveArgs = {
  /** the owner of the seat. It signs and pays the fees */ wallet: Keypair;
  /** from `getRiskPool`: it names the accounts of the price */ pool: PoolKeys;
  /** how long it tries; five minutes. Then it takes its wish back, which it has to wait for until the program lets it and the node answers */ ms?: number;
  /** how much worse than the price at the time of a wish its fill may be: 500n, five percent. It is counted anew for each wish, so over the whole call it is no limit */ gapBps?: bigint;
  /** the limit for the whole call: the least a long takes for a contract, the most a short pays. Not for a market that is ending (there is one price left, its last), nor for what the pool closes itself. A wish of before with a looser limit is taken back first; until the program lets that, somebody else can still fill it. Without it: none */ worst?: bigint;
  /** every step in words */ log?: (line: string) => void;
};
export type LeaveResult = {
  /** no position any more. What is free lies in the seat (`seatWithdrawable`, `seatWithdraw`); a gain can still be owed to it */ out: boolean;
  /** the contracts that are still open */ open: bigint;
  /** your wish to close still stands on the chain. The next call goes on with it or takes it back. False is what the chain says: one that a failing node has passed on all the same can land up to a minute later. Call again when a withdrawal is refused (1042) */ asked: boolean;
  /** when `out` is false: what it is waiting for, in words */ why: string | null;
  /** when `out` is false: the number of the program's last refusal */ code: number | null;
};

const BPS = 10_000n, /** a market's price within this of the pushers' counts as being there */ NEAR = 100n, ROUND_MS = 2_000, /** after `ms`, for the wish to be taken back */ LAST_MS = 40_000,
  /** so many new prices without a step of the market's price towards them: it does not go there now */ STUCK = 4;
const words = (code: number): string => orderErrorText(code) ?? describeCompanionError(code)?.name ?? explainLeanError({}, null, `custom program error: 0x${code.toString(16)}`).line;
const usd = (x: bigint) => `${Number(x) / 1e6}`;
const pause = () => new Promise<void>((ok) => { setTimeout(ok, ROUND_MS); });

/** not a matter of trying again */
class No extends Error {}
/** the seat, its position, the pool, the market and its price, all of one moment */
async function see(conn: Connection, pool: PoolKeys & Required<Pick<PoolKeys, "feedProof">>, seat: PublicKey, portfolio: PublicKey) {
  const { relayCfg, feed: source } = pool.feedProof, s = await readSnapshot(conn, { core: pool.percolator, dex: pool.dex }, { portfolios: [portfolio, pool.lpPortfolio], markets: [{ market: pool.market }], also: [seat, relayCfg, source] });
  const m = s.market(pool.market), p = s.portfolio(portfolio), record = s.account(seat), relay = s.account(relayCfg), feed = s.account(source);
  if (!isUserMarket(m)) throw new No("leaveWithoutServers is not for Pyth markets yet: nothing was sent");
  if (!record) throw new No("the seat is gone");
  if (!relay || !feed || !m.oracleAuth.equals(deriveRelayPda(relay.owner, relayCfg)[0]) || !parseRelayCfg(relay.data).sourceAccount.equals(source)) throw new No("pool.feedProof does not price this market: take the pool from getRiskPool");
  const leg = p.legs.find((l) => l.market.equals(pool.market) && l.side !== SIDE.FLAT), long = leg?.side === SIDE.LONG;
  return { slot: s.slot, time: s.unixTime, m, seat: seatFields(pool.program, record), relayProgram: relay.owner, feed: parseFeed(feed.data), leg, long,
    open: leg ? legCloseCapU64(leg.rawBasis, long ? m.oiLong : m.oiShort, long ? m.rawBasisLong : m.rawBasisShort) : 0n, equity: portfolioHealth(p, s.markets, s.slot).equity, poolHolds: s.portfolio(pool.lpPortfolio).legs.length > 0 };
}

/**
 * Closes the whole position of a seat without the price servers, on a market of our own pushers ("user"; it throws on a Pyth market before it sends anything). It writes the wish to close on the chain, fills it itself at the next price that is let,
 * writes it anew when its time or its limit is over, and brings the market the pushers' price when that lags. A close goes at the worse one of the two prices: when the pushers' is more than 1 % better for you, the market's is brought there first, for at most half of `ms`.
 * In a market that is ending it leaves at the last price. Stop it whenever you like and call it again: it goes on from what is on the chain. Money is not taken out: `seatWithdraw`.
 * It does not end a market for you: when there has been no price for more than `maxStaleness` slots, `buildExit` leaves at the last one and ends the market for everybody.
 * Throws when there is no seat, when the node does not answer at the beginning (five tries), and when it does not answer to the end.
 */
export async function leaveWithoutServers(conn: Connection, a: LeaveArgs): Promise<LeaveResult> {
  const { wallet, ms = 300_000, gapBps = 500n, worst: limit, log = () => {} } = a, { feedProof, ...rest } = a.pool, me = wallet.publicKey;
  if (!feedProof) throw new Error("leaveWithoutServers: the pool has no feedProof: take it from getRiskPool");
  if (!(ms >= 0) || gapBps < 0n || gapBps >= BPS || (limit !== undefined && limit <= 0n)) throw new RangeError("leaveWithoutServers: ms from 0, gapBps from 0n to 9999n, worst above 0n");
  type Refused = { code: number | null; text: string } | null;
  const pool = { ...rest, feedProof }, begin = Date.now(), end = begin + ms;
  let own: Awaited<ReturnType<typeof readSeat>> = null, seen: Awaited<ReturnType<typeof see>> | null = null, misses = 0;
  let refused: Refused = null, /** the exit from a market that is ending: refused */ stays: Refused = null, tried = false, over = false, agreed = -1n, markThen = 0n, stuck = 0, cranked = -1n, /** what was open when a fill landed */ filled = -1n, missed = false;
  /** false: refused, or nobody knows. The next round reads what has become of it. The last refusal is kept until something closes: it is the reason that is given at the end */
  const send = async (what: string, make: () => TransactionInstruction[] | Promise<TransactionInstruction[]>, closes = false): Promise<boolean> => {
    try { await sendIxs(conn, wallet, await make()); log(what); if (closes || refused?.code === null) refused = null; return true; } catch (e) {
      const code = customErrorCode(e), text = code === null ? (e as Error).message : words(code);
      refused = { code, text }; log(`${what}: not now (${code === null ? "" : `${code}, `}${text})`); return false;
    }
  };
  for (; ; await pause()) {
    try {
      own ??= await readSeat(conn, pool, me);
      if (!own) throw new No("this wallet has no seat in this pool");
      seen = await see(conn, pool, own.address, own.portfolio);
    } catch (e) {
      if (e instanceof No || (!seen && ++misses === 5)) throw e;
      if (!seen || Date.now() < end + LAST_MS) continue;
      throw new Error(`the node does not answer (${(e as Error).message}). What has become of the close is on the chain: call this again`, { cause: e });
    }
    const { address, portfolio } = own, who = { seat: address, signer: me }, x = seen;
    const { slot, m, seat, feed, leg, long, open } = x, mark = m.markPrice, wish = seat.asked && seat.askQty !== 0n, now = Date.now(), late = over || now >= end;
    /** `ASK_LIFE` seconds after the wish the program gives it back */
    const free = x.time > seat.askTime + ASK_LIFE, drop = () => dropClose(pool, who);
    // for the seat: `real` is the pushers' price, `base` the worse one of it and the market's, at which a close goes; `gain` how much better the pushers' is than the market's
    const real = feed.price > 0n ? feed.price : mark, gain = long ? real - mark : mark - real, base = gain < 0n ? real : mark, away = (gain < 0n ? -gain : gain) * BPS > mark * NEAR;
    const worse = (p: bigint, than: bigint) => (long ? p < than : p > than), past = limit !== undefined && worse(base, limit);
    const dead = slot - m.lastOracleSlot > m.maxStaleness, /** the way to the pushers' price costs more than the seat has */ short = gain < 0n && x.equity < (-gain * open) / 1_000_000n;
    if (!leg && !wish) { log("out"); return { out: true, open: 0n, asked: false, why: null, code: null }; }
    if (filled >= 0n) { missed = open === filled; filled = -1n; }
    const ended = m.status !== STATUS.ACTIVE;
    if (late && (!wish || now >= end + LAST_MS) && (!leg || !ended || tried)) {
      const no = (ended ? stays : refused) as Refused, silent = slot - feed.publishSlot;
      const why = !leg ? null : no && no.code === null ? no.text : ended ? `the market is ending, and Core does not let this seat go: ${no?.text ?? "call it again"}` : past ? `the price, ${usd(base)}, is past your limit of ${usd(limit!)}`
        : dead ? "nobody has priced this market for long, and a close needs a new price. If none comes, riskExit.buildExit leaves at the last one, and ends the market for everybody"
        : silent > PUSH_AGE ? `the pushers have said no new price for ${silent} slots, and a close needs one that is made after it was asked` : short ? `at the pushers' price, ${usd(real)}, this seat has lost more than it has: a better price closes it, or more money in the seat`
        : no ? no.text : missed ? "the program ended the wish without a fill: the price had gone past the limit of the wish (a larger gapBps gives it more room), or too far from the market's" : "there was not time enough: call it again";
      return { out: !leg, open, asked: wish, why, code: leg ? (no?.code ?? null) : null };
    }
    if (!leg) { if (free) await send("the wish is taken back", () => [drop()]); continue; }
    if (ended || open === 0n) {
      tried ||= ended; // no order there: everybody leaves at the last price. And a position that was cut down to nothing is cleared away
      if (!(await send("left at the market's last price", async () => (await buildExit(conn, { ...pool, holderPortfolio: portfolio, holderOwner: address })).ixs)) && ended) { stays = refused as Refused; over = stays?.code === 107; } // that price does not change any more
      if (wish && free) await send("the wish is taken back", () => [drop()]);
      continue;
    }
    if (agreed !== feed.aggCount) { stuck = markThen === mark ? stuck + 1 : 0; agreed = feed.aggCount; markThen = mark; }
    const hold = away && gain > 0n && stuck < STUCK && now < begin + ms / 2 && !late;
    const settle = (poolPart = false) => send(poolPart ? "sent the fill of the pool's part" : `sent the fill, at about ${usd(base)}`, () => [fresh(pool, portfolio), ...(x.poolHolds ? [fresh(pool, pool.lpPortfolio)] : []), settleClose(pool, { seat: address, portfolio, relayCfg: feedProof.relayCfg, price: feedProof.feed, poolPart })], true);
    /** the pool closes this seat itself: that waits for nothing and does not ask for a limit */
    const forced = seat.forced && slot <= seat.askSlot + PUSH_LIFE;
    /** a price that you do not want could fill it */
    const loose = wish && limit !== undefined && (seat.askWorst === 0n || worse(seat.askWorst, limit));
    if (forced && ((!past && !loose && (await settle())) || (await settle(true)))) continue;
    // a step of the market's price towards a worse one is paid by the seat, and in a market without a price for long it takes away the exit at the last one. It is taken when it leads out
    if (!late && (dead || away) && (gain > 0n || !(short || past)) && cranked !== feed.aggCount &&
      (await send("the market has the pushers' price, or is a step nearer to it", () => [look(pool), crank(x.relayProgram, { cfg: feedProof.relayCfg, market: pool.market, source: feedProof.feed, relayPda: m.oracleAuth, percolator: pool.percolator, pool })]))) cranked = feed.aggCount;
    const worst = ((w: bigint) => (limit !== undefined && worse(w, limit) ? limit : w > 0n ? w : 1n))((base * (long ? BPS - gapBps : BPS + gapBps)) / BPS);
    const ask = !late && !past && !short && !dead && !hold ? [askClose(pool, { ...who, qty: ALL, worst })] : [], asking = `asked to close ${usd(open)} contracts at ${usd(worst)} or better`;
    if (!wish) { if (ask.length) await send(asking, () => ask); continue; }
    /** one whose own limit is missed the program ends at the next fill */
    const done = loose || slot > seat.ownSlot + PUSH_LIFE;
    if (done && free) { await send(ask.length ? `the old wish is taken back, ${asking}` : "the wish is taken back", () => [drop(), ...ask]); continue; }
    if (!past && !loose && !hold && !forced && feed.publishSlot >= seat.ownSlot + PUSH_DELAY && (await settle())) { filled = open; continue; }
    if (late && free) await send("the wish is taken back", () => [drop()]);
  }
}
