/** The seat of a wallet in a pool that takes signed orders: making it, and reading it the one way. */
import type { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import type { Market } from "../core2/accounts.js";
import { PORTFOLIO_SIZE } from "../core2/constants.js";
import { createProgramAccount, rentExempt } from "../core2/create.js";
import { withdrawable, type Withdrawable } from "../core2/health.js";
import { STATUS } from "../core2/constants.js";
import { marginFor } from "../core2/math.js";
import { sideOfMarket, simulateRefresh, termsOf } from "../core2/simulate.js";
import { MAX_ONE_READ, listAccounts, readSnapshot, readTogether, type Reader } from "../core2/snapshot.js";
import { baseImr, deriveRcPda, effCeil, isUserMarket, parseRiskCfg, type RiskCfg } from "./risk.js";
import { ALL, ASK_LIFE, PUSH_DELAY, PUSH_LIFE, SEAT_MAGIC, SEAT_SIZE, askClose, closeLineBps, deriveSeat, openSeat, parseSeat, prepareSeatIxs, seatFields, seatRecord, dropClose, type Pool, type Seat } from "./orders.js";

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

/** The margin, in bps of the position's worth, under which anybody may close a seat against its pool: on a user's market a quarter of the way from the maintenance to the initial margin. */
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
export const newSeatIxs = (pool: Pool, a: { wallet: PublicKey; portfolio: PublicKey; key?: PublicKey; keyEnd?: bigint }): TransactionInstruction[] => {
  if (!a.key !== !a.keyEnd) throw new Error("newSeatIxs: `key` and `keyEnd`, its last slot, belong together");
  return [
    ...prepareSeatIxs(pool, { wallet: a.wallet, payer: a.wallet, lamports: rentExempt(SEAT_SIZE) }),
    createProgramAccount({ payer: a.wallet, account: a.portfolio, programId: pool.percolator, space: PORTFOLIO_SIZE }),
    openSeat(pool, a), seatRecord(pool, { payer: a.wallet, portfolio: a.portfolio }),
  ];
};

/** The leverage (x100) that a pool allows at `slot`: its own ceiling, or that of a risk report that still holds (Lean `lInForce`). */
export function leverageInForce(c: Pick<RiskCfg, "ceilX100" | "repSlot" | "reportTtl" | "repLCap" | "lTier">, slot: bigint): bigint {
  const holds = c.repSlot !== 0n && slot >= c.repSlot && slot - c.repSlot <= c.reportTtl && c.repLCap !== 0n;
  if (!holds) return c.ceilX100;
  const floor = c.lTier < 200n ? c.lTier : 200n, cap = c.repLCap < floor ? floor : c.repLCap;
  return cap < c.ceilX100 ? cap : c.ceilX100;
}
type SeatRef = Pick<FoundSeat, "pool" | "portfolio" | "address">;
/** the seat, its trading account and its pool out of one read. The market only if there is a position: an empty one may be closed */
async function readWithMoney(conn: Reader, { pool, portfolio, address }: SeatRef) {
  const s = await readSnapshot(conn, { core: pool.percolator, dex: pool.dex }, { portfolios: [portfolio], also: [pool.cfg, address] });
  const cfg = s.account(pool.cfg), record = s.account(address);
  if (!cfg?.owner.equals(pool.program) || !record) throw new Error("no such seat in this pool");
  const own = seatFields(pool.program, record);
  if (!own.rcfg.equals(pool.cfg) || !own.portfolio.equals(portfolio)) throw new Error("the trading account, the seat and the pool do not belong together: take them from findSeats");
  return { s, cfg, own };
}
/** how long a wish of the owner is left alone before it is asked anew: twice the time in which a keeper fills it */
const ASK_PATIENCE = 100n;
/**
 * Closing a seat's whole position without the price servers: what to send now, if anything. Call it about every second until `open` is false, and send `ixs` when there are any (refused with
 * 1042 or 1052: the seat has changed in between, go on). Once is not enough: anybody may have the pool close a winner (`closeWinner`), and that closes only what
 * the pool holds of the other side, and what the owner asked for before. With `forcedAll` all of it is asked for then, at any price, which the pool's close keeps within 10 % of the market's; only as long as that close cannot have been filled yet, for on
 * a free seat such a wish has no limit. `forced`: the pool is closing it now. `open` stays true as long as a wish is on the seat, for it holds the money too. Throws when no such wish can be filled: the market is ending, nothing is left of the position, no price.
 */
export async function closeStep(conn: Reader, seat: SeatRef, a: { /** the wallet or a trading key */ signer: PublicKey; /** the worst price of a wish on a free seat. The pool's own close does not know it */ worst: bigint; /** true: while the pool closes the seat, all of it may go, at up to 10 % from the market's price. false: only the part that the pool closes, the rest later within `worst`; a stranger can then have the pool close it again before that, and so keep you waiting */ forcedAll: boolean }): Promise<{ open: boolean; forced: boolean; ixs: TransactionInstruction[] }> {
  const { pool, portfolio, address } = seat, { s, own } = await readWithMoney(conn, seat), leg = s.portfolio(portfolio).legs.find((l) => l.market.equals(pool.market) && l.rawBasis > 0n);
  const who = { seat: address, signer: a.signer }, say = (forced: boolean, ...ixs: TransactionInstruction[]) => ({ open: true, forced, ixs });
  if (!leg) { // a wish can land when an order has closed the position already. The program lets go of it after its time
    const over = own.forced ? s.slot > own.askSlot + PUSH_LIFE : s.unixTime > own.askTime + ASK_LIFE;
    return own.asked ? say(own.forced, ...(over ? [dropClose(pool, who)] : [])) : { open: false, forced: false, ixs: [] };
  }
  const m = s.market(pool.market), long = leg.sideName === "long";
  if (m.status !== STATUS.ACTIVE) throw new Error("the market is ending: riskExit.buildExit closes the position, without an order");
  if (effCeil(leg.rawBasis, long ? m.oiLong : m.oiShort, long ? m.rawBasisLong : m.rawBasisShort) === 0n) throw new Error("nothing is left of this position: riskExit.buildExit clears it away");
  const age = s.slot - own.askSlot;
  if (own.asked && age <= (own.forced ? PUSH_LIFE : ASK_PATIENCE)) {
    // the older controller writes 2^63 - 1 for "as much as the pool holds" and takes no wish beside it
    const all = !own.forced || own.askQty >= (1n << 63n) - 1n;
    return all || !a.forcedAll || age >= PUSH_DELAY - 5n ? say(own.forced) : say(true, askClose(pool, { ...who, qty: ALL }));
  }
  if (s.slot - m.lastOracleSlot > m.maxStaleness) throw new Error("this market has had no price for a long time, and a close needs one. If none comes any more, what is left is client.startWindDown({ market }), which ends the market for everybody, at its last price, and then riskExit.buildExit");
  return say(false, ...(own.asked ? [dropClose(pool, who)] : []), askClose(pool, { ...who, qty: ALL, worst: a.worst }));
}

/**
 * What SeatWithdraw pays at most now, after the refresh in front of it. An open position keeps its margin at the pool's leverage, which is more than Core asks
 * (`client.getWithdrawable` knows only Core). Without a position it is everything.
 */
export async function seatWithdrawable(conn: Reader, seat: SeatRef): Promise<Withdrawable> {
  const { pool, portfolio } = seat, { s, cfg, own } = await readWithMoney(conn, seat);
  if (own.asked) return { amount: 0n, reason: own.forced
    ? "the pool closes this position at the next price: wait for that, or close it yourself (a reduce-only order, or closeStep without the price servers)"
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
