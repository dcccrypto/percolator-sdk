/**
 * Keeper tick for Companions.RiskController: the permissionless Crank (op 2), which records bad debt and moves the leverage ceiling.
 * It is optional: no exit depends on it, and every Trade does the same on the way. The caller sends the steps that land.
 */
import { ComputeBudgetProgram, Connection, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import * as rc from "./risk.js";

export type KeeperCtx = { program: PublicKey; cfg: PublicKey; market: PublicKey; lpPortfolio: PublicKey; payer: PublicKey };
export type KeeperStep = { what: "crank"; ixs: TransactionInstruction[]; lands: boolean; note: string };

export async function keeperTick(conn: Connection, k: KeeperCtx): Promise<KeeperStep[]> {
  const ixs = [rc.crank(k.program, { cfg: k.cfg, market: k.market, lpPortfolio: k.lpPortfolio })];
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ...ixs);
  tx.feePayer = k.payer; tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
  return [{ what: "crank", ixs, lands: (await conn.simulateTransaction(tx)).value.err === null, note: "RC Crank" }];
}
