/** The seat of a wallet in a pool that takes signed orders, read the one way. */
import type { PublicKey } from "@solana/web3.js";
import { readTogether, type Reader } from "../core2/snapshot.js";
import { deriveSeat, parseSeat, type Pool, type Seat } from "./orders.js";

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
