/** The seat of a wallet in a pool that takes signed orders: making it, and reading it the one way. */
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { PORTFOLIO_SIZE } from "../core2/constants.js";
import { createProgramAccount, rentExempt } from "../core2/create.js";
import { readTogether, type Reader } from "../core2/snapshot.js";
import { SEAT_SIZE, deriveSeat, openSeat, parseSeat, prepareSeatIxs, seatRecord, type Pool, type Seat } from "./orders.js";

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
