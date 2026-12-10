// Read-only: list v2.2 collateral mints (market offset 48) on both devnet v2.2 wrappers, then
// getProgramAccounts(TOKEN_PROGRAM_ID, mint filter) per mint until TARGET accounts are collected.
// Token-2022 GPA is excluded on public devnet, so Token-2022 samples come from getTokenLargestAccounts.
// Usage: npx tsx bench/unpack-account-scan/fetch-all.mts <outdir>
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync, mkdirSync } from "node:fs";
import { TOKEN_PROGRAM_ID } from "../../src/solana/spl-token-lite.js";

const out = process.argv[2] ?? "/tmp/unpack-scan";
mkdirSync(out, { recursive: true });
const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", "confirmed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TARGET = Number(process.env.TARGET ?? 10000);
const WRAPPERS = ["5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe", "6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM"];

const mintCount = new Map<string, number>();
for (const w of WRAPPERS) {
  const rows = await conn.getProgramAccounts(new PublicKey(w), { dataSlice: { offset: 48, length: 32 }, filters: [{ dataSize: 4107 }] }).catch(() => []);
  const rows2 = await conn.getProgramAccounts(new PublicKey(w), { dataSlice: { offset: 48, length: 32 }, filters: [{ dataSize: 4059 }] }).catch(() => []);
  for (const r of [...rows, ...rows2]) {
    const k = new PublicKey(r.account.data).toBase58();
    mintCount.set(k, (mintCount.get(k) ?? 0) + 1);
  }
  console.log("wrapper", w, "markets", rows.length + rows2.length);
  await sleep(2000);
}
const mints = [...mintCount].sort((a, b) => b[1] - a[1]);
console.log("distinct offset-48 keys", mints.length, JSON.stringify(mints.slice(0, 20)));

// Keep only keys that are classic-token mints.
const all: { pubkey: string; owner: string; data: string; mint: string }[] = [];
const perMint: Record<string, number> = {};
for (const [mint] of mints) {
  if (all.length >= TARGET) break;
  const mi = await conn.getAccountInfo(new PublicKey(mint)).catch(() => null);
  if (!mi || !mi.owner.equals(TOKEN_PROGRAM_ID) || mi.data.length !== 82) continue;
  await sleep(1500);
  const rows = await conn.getProgramAccounts(TOKEN_PROGRAM_ID, { filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: mint } }] }).catch((e) => { console.log("gpa fail", mint, (e as Error).message.slice(0, 120)); return []; });
  perMint[mint] = rows.length;
  for (const r of rows) all.push({ pubkey: r.pubkey.toBase58(), owner: r.account.owner.toBase58(), data: r.account.data.toString("base64"), mint });
  console.log("mint", mint, rows.length, "total", all.length);
  await sleep(1500);
}
writeFileSync(`${out}/classic-all.json`, JSON.stringify(all));
writeFileSync(`${out}/classic-per-mint.json`, JSON.stringify(perMint, null, 1));

// Token-2022: largest accounts of given mints, fetched in full.
const t22: { pubkey: string; owner: string; data: string; mint: string }[] = [];
for (const mint of (process.env.T22_MINTS ?? "").split(",").filter(Boolean)) {
  const la = await conn.getTokenLargestAccounts(new PublicKey(mint)).catch((e) => { console.log("largest fail", mint, (e as Error).message.slice(0, 120)); return null; });
  if (!la) continue;
  const keys = la.value.map((v) => v.address);
  const infos = await conn.getMultipleAccountsInfo(keys);
  infos.forEach((ai, i) => { if (ai) t22.push({ pubkey: keys[i].toBase58(), owner: ai.owner.toBase58(), data: ai.data.toString("base64"), mint }); });
  console.log("t22 mint", mint, "accounts", t22.length, "sizes", JSON.stringify(infos.map((a) => a?.data.length)));
  await sleep(1500);
}
writeFileSync(`${out}/t22.json`, JSON.stringify(t22));
