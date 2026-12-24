/** Minimal transaction plumbing: a legacy transaction with a compute budget, and sign + send + confirm. */
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";

export function buildLegacyTx(ixs: TransactionInstruction[], o: { payer: PublicKey; blockhash: string; computeUnits?: number }): Transaction {
  const tx = new Transaction();
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: o.computeUnits ?? 1_000_000 }));
  tx.add(...ixs);
  tx.feePayer = o.payer;
  tx.recentBlockhash = o.blockhash;
  return tx;
}
/** every distinct key that must sign a transaction made of `ixs` (the fee payer is added by the caller) */
export function signersOf(ixs: TransactionInstruction[]): PublicKey[] {
  const out = new Map<string, PublicKey>();
  for (const ix of ixs) for (const k of ix.keys) if (k.isSigner) out.set(k.pubkey.toBase58(), k.pubkey);
  return [...out.values()];
}
/** Sign, send, confirm. Throws the RPC error unchanged (use customErrorCode / explainLeanError on it). */
export async function sendIxs(conn: Connection, payer: Keypair, ixs: TransactionInstruction[], extraSigners: Keypair[] = [], o: { computeUnits?: number; skipPreflight?: boolean } = {}): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = buildLegacyTx(ixs, { payer: payer.publicKey, blockhash, computeUnits: o.computeUnits });
  tx.sign(payer, ...extraSigners.filter((k) => !k.publicKey.equals(payer.publicKey)));
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: o.skipPreflight ?? false, preflightCommitment: "confirmed" });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`transaction ${sig} failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}

/** a number of slots as words, at about 400 ms a slot */
export const slotsToText = (slots: bigint): string => {
  const s = Number(slots > 0n ? slots : 0n) * 0.4;
  return s < 90 ? `${Math.ceil(s)} s` : s < 5400 ? `${Math.ceil(s / 60)} min` : s < 172_800 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86_400).toFixed(1)} days`;
};
