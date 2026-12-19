/**
 * v8 keeper tick for Companions.RiskController (one LP + two receivers). Everything here is permissionless and optional: no exit
 * depends on it (ExitV8.solo_exit_v8 routes every exit without a keeper).
 *   1. RC Crank (op 2): stress snapshot + ratchet.
 *   2. RC Drain (op 14) of each receiver holding a leg: moves it into the LP (W unchanged; the RC refuses 1035 when the LP lock
 *      would fail after a hand-off). A drain whose case needs Core ClearDeadLeg or a Split lands as a no-op (event 167, 0).
 * Each instruction is returned separately with the result of its own simulation; the caller sends the ones that land.
 */
import { ComputeBudgetProgram, Connection, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { parsePortfolio } from "../percolator-cli/lean/parsers.js";
import * as rc from "./risk.js";

export type KeeperCtx = {
  program: PublicKey; cfg: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey; rxLong: PublicKey; rxShort: PublicKey; rcPda: PublicKey;
  payer: PublicKey;
};
export type KeeperStep = { what: "crank" | "drain"; ixs: TransactionInstruction[]; lands: boolean; note: string };

export async function keeperTick(conn: Connection, k: KeeperCtx): Promise<KeeperStep[]> {
  const get = async (x: PublicKey) => { const i = await conn.getAccountInfo(x, "confirmed"); if (!i) throw new Error(`missing account ${x.toBase58()}`); return i.data as Buffer; };
  const sim = async (ixs: TransactionInstruction[]) => { const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs);
    tx.feePayer = k.payer; tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash; return (await conn.simulateTransaction(tx)).value.err === null; };
  const out: KeeperStep[] = [];
  const crank = [rc.crank(k.program, { cfg: k.cfg, market: k.market, lpPortfolio: k.lpPortfolio })];
  out.push({ what: "crank", ixs: crank, lands: await sim(crank), note: "RC Crank" });
  for (const long of [true, false]) {
    const f = parsePortfolio(await get(long ? k.rxLong : k.rxShort));
    if (!f.legs.some((l) => l.market.equals(k.market) && l.sideName !== "flat" && l.rawBasis > 0n)) continue;
    const ixs = [rc.drain(k.program, { cfg: k.cfg, percolator: k.percolator, dex: k.dex, market: k.market, lpPortfolio: k.lpPortfolio, rxLong: k.rxLong, rxShort: k.rxShort, rcPda: k.rcPda, long })];
    out.push({ what: "drain", ixs, lands: await sim(ixs), note: `RC Drain ${long ? "RX_L" : "RX_S"} into the LP` });
  }
  return out;
}
