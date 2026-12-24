/**
 * Keeper tick for Companions.RiskController: the permissionless Crank (op 2), which records bad debt and moves the leverage ceiling.
 * It is optional: no exit depends on it, and every Trade does the same on the way. The caller sends the steps that land.
 */
import { ComputeBudgetProgram, Connection, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { clearDeadLeg, marketsOf, parsePortfolio, refreshPortfolio, type Market } from "../core2/index.js";
import * as rc from "./risk.js";

export type KeeperCtx = { program: PublicKey; cfg: PublicKey; market: PublicKey; lpPortfolio: PublicKey; payer: PublicKey };
export type KeeperStep = { what: "crank"; ixs: TransactionInstruction[]; lands: boolean; note: string };

export async function keeperTick(conn: Connection, k: KeeperCtx): Promise<KeeperStep[]> {
  const ixs = [rc.crank(k.program, { cfg: k.cfg, market: k.market, lpPortfolio: k.lpPortfolio })];
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ...ixs);
  tx.feePayer = k.payer; tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
  return [{ what: "crank", ixs, lands: (await conn.simulateTransaction(tx)).value.err === null, note: "RC Crank" }];
}

/**
 * A side can be wiped out by a takeover or a bankruptcy: units are left, but they are worth no contract. Core then refuses every trade
 * that would add to that side (arithmetic overflow) until those units are gone, so nobody can open. Whoever keeps the market alive
 * clears them: `clearWorthless` for each portfolio with units on such a side, the pool's too. Anybody may, nobody signs, nobody loses.
 */
export const wipedOut = (m: Pick<Market, "oiLong" | "oiShort" | "rawBasisLong" | "rawBasisShort">): { long: boolean; short: boolean } =>
  ({ long: m.oiLong === 0n && m.rawBasisLong > 0n, short: m.oiShort === 0n && m.rawBasisShort > 0n });
export async function clearWorthless(conn: Pick<Connection, "getAccountInfo">, a: { program: PublicKey; cfg: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey }, portfolio: PublicKey): Promise<TransactionInstruction[]> {
  const acc = await conn.getAccountInfo(portfolio, "confirmed"); if (!acc) throw new Error("no such portfolio");
  const rec = rc.deriveTakerRec(a.program, a.cfg, portfolio)[0], hasRec = rc.isRecord(a.program, await conn.getAccountInfo(rec, "confirmed"));
  return [refreshPortfolio(a.percolator, { dex: a.dex, portfolio, markets: marketsOf(parsePortfolio(Buffer.from(acc.data))).map((m) => m.market) }), clearDeadLeg(a.percolator, { market: a.market, portfolio }),
    ...(hasRec ? [rc.syncRec(a.program, { cfg: a.cfg, takerPortfolio: portfolio, market: a.market })] : [])];
}
