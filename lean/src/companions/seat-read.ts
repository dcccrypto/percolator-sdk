/** The seat of a wallet in a pool that takes signed orders: making it, and reading it the one way. */
import type { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import type { Market } from "../core2/accounts.js";
import { PORTFOLIO_SIZE } from "../core2/constants.js";
import { createProgramAccount, rentExempt } from "../core2/create.js";
import { MAX_ONE_READ, listAccounts, readTogether, type Reader } from "../core2/snapshot.js";
import { deriveRcPda, isUserMarket, parseRiskCfg, type RiskCfg } from "./risk.js";
import { SEAT_MAGIC, SEAT_SIZE, closeLineBps, deriveSeat, openSeat, parseSeat, prepareSeatIxs, seatFields, seatRecord, type Pool, type Seat } from "./orders.js";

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
