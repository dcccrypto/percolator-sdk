// Token-2022 top-up, route 2: getTokenLargestAccounts is 429'd on public devnet, so take the token accounts
// named in postTokenBalances of the last <=40 transactions touching fixed Token-2022 mints (1 getSignatures
// + <=40 getTransaction), fetch them with getMultipleAccountsInfo, and swap them into out/accounts.json
// in place of the newest lp-holder-ata rows (snapshot stays <=300 token accounts).
import { Connection, PublicKey } from "@solana/web3.js";
import * as spl from "@solana/spl-token";
import { readFileSync, writeFileSync } from "node:fs";
const conn = new Connection(process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const T22 = spl.TOKEN_2022_PROGRAM_ID.toBase58();
const MINTS = (process.env.T22_MINTS ?? "CXk2AMBfi3TwaEL2468s6zP8xq9NxTXjp9gjMgzeUynM").split(",");
const MAX_T22 = Number(process.env.MAX_T22 ?? 40);
async function tryN<T>(f: () => Promise<T>, n = 5): Promise<T | null> {
  for (let t = 0; t < n; t++) { try { return await f(); } catch (e: any) { console.error(`retry ${t}: ${String(e?.message).slice(0, 50)}`); await sleep(4000 * (t + 1)); } }
  return null;
}
const want = new Map<string, string>();
for (const m of MINTS) {
  const sigs = (await tryN(() => conn.getSignaturesForAddress(new PublicKey(m), { limit: 40 }))) ?? [];
  console.error(`${m}: ${sigs.length} sigs`);
  for (const s of sigs) {
    if (want.size >= MAX_T22) break;
    await sleep(1200);
    const tx = await tryN(() => conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }), 3);
    if (!tx?.meta) continue;
    const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? undefined });
    for (const b of tx.meta.postTokenBalances ?? []) if (b.programId === T22) want.set(keys.get(b.accountIndex)!.toBase58(), `t22-tx-account(${b.mint.slice(0, 6)})`);
  }
}
const snap = JSON.parse(readFileSync("out/accounts.json", "utf8"));
const keys = [...want.keys()].filter((k) => !snap.rows.some((r: any) => r.address === k));
const got: any[] = [];
for (let i = 0; i < keys.length; i += 100) {
  const batch = keys.slice(i, i + 100);
  const r: any = await tryN(() => conn.getMultipleAccountsInfoAndContext(batch.map((k) => new PublicKey(k))), 6);
  if (!r) throw new Error("gma failed");
  snap.minSlot = Math.min(snap.minSlot, r.context.slot); snap.maxSlot = Math.max(snap.maxSlot, r.context.slot); snap.calls++;
  r.value.forEach((a: any, j: number) => { if (a && a.owner.toBase58() === T22 && a.data.length > 165) got.push({ address: batch[j], slot: r.context.slot, owner: T22,
    lamports: a.lamports, executable: a.executable, rentEpoch: a.rentEpoch, dataB64: Buffer.from(a.data).toString("base64"), reasons: [want.get(batch[j])] }); });
}
const isTok = (r: any) => r.dataB64 && Buffer.from(r.dataB64, "base64").length >= 165 && r.reasons.every((x: string) => x !== "t22-mint");
let tok = snap.rows.filter(isTok); const neg = snap.rows.filter((r: any) => !isTok(r));
const drop = Math.max(0, tok.length + got.length - 300);
const lp = tok.map((r: any, i: number) => (r.reasons.includes("lp-holder-ata") ? i : -1)).filter((i: number) => i >= 0);
const dropSet = new Set(drop ? lp.slice(-drop) : []);
tok = [...tok.filter((_: any, i: number) => !dropSet.has(i)), ...got];
snap.rows = [...tok, ...neg];
snap.counts = { ...snap.counts, tokenAccounts: tok.length, nonAccountRows: neg.length, t22Added: got.length, lpHolderDropped: dropSet.size };
writeFileSync("out/accounts.json", JSON.stringify(snap));
console.error(`t22 via tx: ${want.size} named, ${got.length} fetched; token accounts ${tok.length} + ${neg.length} other rows; slots ${snap.minSlot}..${snap.maxSlot}`);
