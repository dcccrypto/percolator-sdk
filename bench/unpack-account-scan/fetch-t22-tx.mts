// Read-only: Token-2022 token accounts with extensions, collected from the account keys of recent
// transactions touching a Token-2022 mint (GPA and getTokenLargestAccounts are unavailable/limited on public devnet).
// Usage: T22_MINTS=a,b npx tsx bench/unpack-account-scan/fetch-t22-tx.mts <outdir>
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync } from "node:fs";

const out = process.argv[2] ?? "/tmp/unpack-scan";
const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const T22 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
async function retry<T>(f: () => Promise<T>, tag: string): Promise<T | null> {
  for (let i = 0; i < 5; i++) {
    try { return await f(); } catch (e) { console.log("err", tag, i, (e as Error).message.slice(0, 100)); await sleep(12000); }
  }
  return null;
}
const keys = new Set<string>();
for (const mint of (process.env.T22_MINTS ?? "").split(",").filter(Boolean)) {
  const sigs = await retry(() => conn.getSignaturesForAddress(new PublicKey(mint), { limit: Number(process.env.NSIG ?? 40) }), `sigs ${mint}`);
  if (!sigs) continue;
  console.log("sigs", mint, sigs.length);
  for (const s of sigs) {
    await sleep(1200);
    const tx = await retry(() => conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 }), "tx");
    if (!tx) continue;
    for (const k of tx.transaction.message.staticAccountKeys) keys.add(k.toBase58());
  }
}
console.log("candidate keys", keys.size);
const all = [...keys].map((k) => new PublicKey(k));
const t22: { pubkey: string; owner: string; data: string }[] = [];
for (let i = 0; i < all.length; i += 100) {
  await sleep(1500);
  const infos = await retry(() => conn.getMultipleAccountsInfo(all.slice(i, i + 100)), "gma");
  infos?.forEach((ai, j) => {
    // Token accounts only: 165, or > 165 with account-type byte 2 (mints have type 1 at 165).
    if (ai && ai.owner.equals(T22) && ai.data.length >= 165 && ai.data.length !== 355 && (ai.data.length === 165 || ai.data[165] === 2))
      t22.push({ pubkey: all[i + j].toBase58(), owner: ai.owner.toBase58(), data: ai.data.toString("base64") });
  });
}
const sizes = new Map<number, number>();
for (const r of t22) { const n = Buffer.from(r.data, "base64").length; sizes.set(n, (sizes.get(n) ?? 0) + 1); }
console.log("t22 token accounts", t22.length, "sizes", JSON.stringify([...sizes]));
writeFileSync(`${out}/t22.json`, JSON.stringify(t22));
