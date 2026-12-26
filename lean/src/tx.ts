/** Minimal transaction plumbing: a legacy transaction with a compute budget, and sign + send + confirm. */
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, TransactionInstruction, type SignatureStatus } from "@solana/web3.js";
import bs58 from "bs58";
import { noOlderThan } from "./core2/snapshot.js";
import { inTime } from "./core2/wait.js";

export function buildLegacyTx(ixs: TransactionInstruction[], o: { payer: PublicKey; blockhash: string; computeUnits?: number }): Transaction {
  const tx = new Transaction();
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: o.computeUnits ?? 1_000_000 }));
  tx.add(...ixs);
  tx.feePayer = o.payer;
  tx.recentBlockhash = o.blockhash;
  return tx;
}
/** what a transaction may have at most, signatures included */
export const MAX_TX_BYTES = 1_232;
/** bytes of a signed legacy transaction made of `ixs` (with the compute budget) and paid for by `payer` */
export function legacySize(ixs: TransactionInstruction[], payer: PublicKey): number {
  const all = buildLegacyTx(ixs, { payer, blockhash: PublicKey.default.toBase58() });
  const keys = new Map<string, boolean>([[payer.toBase58(), true]]);
  for (const ix of all.instructions) {
    if (!keys.has(ix.programId.toBase58())) keys.set(ix.programId.toBase58(), false);
    for (const k of ix.keys) keys.set(k.pubkey.toBase58(), (keys.get(k.pubkey.toBase58()) ?? false) || k.isSigner);
  }
  const len = (n: number) => (n < 128 ? 1 : 2), signers = [...keys.values()].filter(Boolean).length;
  return len(signers) + 64 * signers + 3 + len(keys.size) + 32 * keys.size + 32 + len(all.instructions.length)
    + all.instructions.reduce((n, ix) => n + 1 + len(ix.keys.length) + ix.keys.length + len(ix.data.length) + ix.data.length, 0);
}
/** every distinct key that must sign a transaction made of `ixs` (the fee payer is added by the caller) */
export function signersOf(ixs: TransactionInstruction[]): PublicKey[] {
  const out = new Map<string, PublicKey>();
  for (const ix of ixs) for (const k of ix.keys) if (k.isSigner) out.set(k.pubkey.toBase58(), k.pubkey);
  return [...out.values()];
}
/** ms between two questions; the block height only with every eighth. A blockhash lives for about a minute */
const POLL_MS = 500, HEIGHT_EVERY = 8, GIVE_UP_MS = 180_000, /** slots after which a node cannot be on a fork any more that the others have left */ FORK_SLOTS = 32;
const orNull = <T>(ask: Promise<T>): Promise<T | null> => inTime(ask).catch(() => null);
/** The node's word on a transaction, over HTTP alone: many nodes and proxies have no websocket, and there `confirmTransaction` calls a transaction expired that has landed. Who sends it again pays twice. */
async function landed(conn: Connection, sig: string, lastValidBlockHeight: number): Promise<SignatureStatus> {
  let over: number | null = null; // the blockhash no longer counted long before this slot
  for (let i = 1, end = Date.now() + GIVE_UP_MS; Date.now() < end; i++) {
    const all = await orNull(conn.getSignatureStatuses([sig], { searchTransactionHistory: over !== null })), it = all?.value[0];
    if (it && it.confirmationStatus !== "processed") return it;
    if (all && !it && over !== null && all.context.slot >= over) throw new Error(`transaction ${sig} has expired: it has not landed and no longer can`);
    if (over === null && i % HEIGHT_EVERY === 0) { const now = await orNull(conn.getEpochInfo("confirmed")); if (now?.blockHeight && now.blockHeight > lastValidBlockHeight) over = now.absoluteSlot + FORK_SLOTS; }
    await new Promise((ok) => { setTimeout(ok, POLL_MS); });
  }
  throw new Error(`the node does not say whether transaction ${sig} has landed: look it up before you send anything again`);
}
/** Sign, send, confirm. What is read over `conn` afterwards is not older than the transaction. Throws the RPC error unchanged (use customErrorCode / explainLeanError on it). */
export async function sendIxs(conn: Connection, payer: Keypair, ixs: TransactionInstruction[], extraSigners: Keypair[] = [], o: { computeUnits?: number; skipPreflight?: boolean } = {}): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await inTime(conn.getLatestBlockhash("confirmed"));
  const tx = buildLegacyTx(ixs, { payer: payer.publicKey, blockhash, computeUnits: o.computeUnits });
  tx.sign(payer, ...extraSigners.filter((k) => !k.publicKey.equals(payer.publicKey)));
  const sent = conn.sendRawTransaction(tx.serialize(), { skipPreflight: o.skipPreflight ?? false, preflightCommitment: "confirmed" }).then((sig) => ({ sig }), (e: unknown) => ({ e }));
  // a node that takes the transaction and does not answer can still pass it on, so it is looked up all the same: its signature is known here
  const said = await inTime(sent).catch(() => ({ sig: bs58.encode(tx.signature!) }));
  if ("e" in said) throw said.e;
  const { sig } = said;
  const it = await landed(conn, sig, lastValidBlockHeight);
  if (it.err) throw new Error(`transaction ${sig} failed: ${JSON.stringify(it.err)}`);
  noOlderThan(conn, BigInt(it.slot));
  return sig;
}

/**
 * How long a slot takes on this network now, in milliseconds, from the node's own samples (about the last ten minutes). It differs
 * between networks (400 is the plan; devnet has run at 240), so a wait that is shown has to be worked out with it.
 */
export async function readSlotMs(conn: Pick<Connection, "getRecentPerformanceSamples">): Promise<number> {
  const all = await inTime(conn.getRecentPerformanceSamples(10)), slots = all.reduce((n, x) => n + x.numSlots, 0), secs = all.reduce((n, x) => n + x.samplePeriodSecs, 0);
  if (!(slots > 0 && secs > 0)) throw new Error("the node has no samples of its slot time");
  return (secs * 1000) / slots;
}
/** a number of slots as words. `msPerSlot`: what a slot takes on the network in use (`readSlotMs`) */
export function slotsToText(slots: bigint, msPerSlot: number): string {
  if (!(Number.isFinite(msPerSlot) && msPerSlot > 0)) throw new RangeError(`slotsToText: msPerSlot must be above 0, got ${msPerSlot} (see readSlotMs)`);
  const s = (Number(slots > 0n ? slots : 0n) * msPerSlot) / 1000;
  return s < 90 ? `${Math.ceil(s)} s` : s < 5400 ? `${Math.ceil(s / 60)} min` : s < 172_800 ? `${(s / 3600).toFixed(1)} h` : s < 3.2e9 ? `${(s / 86_400).toFixed(1)} days` : "more than 100 years";
}
