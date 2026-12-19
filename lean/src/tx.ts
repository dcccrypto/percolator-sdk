/**
 * Minimal transaction plumbing (the upstream src/lean has none: his scripts keep sendTx in scripts/_lean-lib.ts).
 * No policy here: legacy transaction + compute budget, simulate-first send, custom-error extraction.
 */
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { leanErrorName } from "../vendor/percolator-cli/lean/constants.js";

/** The program's custom error number from a thrown error / simulation message / logs, or null. */
export function customErrorCode(e: unknown): number | null {
  const parts: string[] = [];
  if (e && typeof e === "object") {
    const o = e as { message?: unknown; logs?: unknown };
    if (typeof o.message === "string") parts.push(o.message);
    if (Array.isArray(o.logs)) parts.push(...o.logs.map(String));
  } else if (e !== undefined && e !== null) parts.push(String(e));
  const text = parts.join("\n");
  const hex = /custom program error: 0x([0-9a-f]+)/i.exec(text);
  if (hex) return parseInt(hex[1], 16);
  const json = /"Custom"\s*:\s*(\d+)/.exec(text);
  return json ? Number(json[1]) : null;
}
/** Name of a Core / OracleAmm / adapter / reward / insurance-module custom error ("custom:<n>" when unknown). */
export const describeLeanError = (code: number): string => leanErrorName(code);

export function buildLegacyTx(ixs: TransactionInstruction[], o: { payer: PublicKey; blockhash: string; computeUnits?: number }): Transaction {
  const tx = new Transaction();
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: o.computeUnits ?? 1_000_000 }));
  tx.add(...ixs);
  tx.feePayer = o.payer;
  tx.recentBlockhash = o.blockhash;
  return tx;
}

/** Sign + send + confirm. Throws the RPC error unchanged (use customErrorCode on it). */
export async function sendIxs(conn: Connection, payer: Keypair, ixs: TransactionInstruction[], extraSigners: Keypair[] = [], o: { computeUnits?: number; skipPreflight?: boolean } = {}): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = buildLegacyTx(ixs, { payer: payer.publicKey, blockhash, computeUnits: o.computeUnits });
  const signers = [payer, ...extraSigners.filter((k) => !k.publicKey.equals(payer.publicKey))];
  tx.sign(...signers);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: o.skipPreflight ?? false, preflightCommitment: "confirmed" });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`transaction ${sig} failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}
