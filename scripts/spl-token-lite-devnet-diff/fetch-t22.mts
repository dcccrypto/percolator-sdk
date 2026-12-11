// Token-2022 top-up for out/accounts.json (fetch.mts's getTokenLargestAccounts was 429'd 4/4).
// Fixed list: largest holders of the devnet Token-2022 mint(s) (1 call each, long back-off) plus the
// Token-2022 ATAs of the same v2.2 wallets for those mints. Then keeps the snapshot at <=300 token accounts
// by dropping the newest lp-holder-ata rows.
import { Connection, PublicKey } from "@solana/web3.js";
import * as spl from "@solana/spl-token";
import { readFileSync, writeFileSync } from "node:fs";
const conn = new Connection(process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const snap = JSON.parse(readFileSync("out/accounts.json", "utf8"));
const ck = JSON.parse(readFileSync("out/selection-checkpoint.json", "utf8"));
const T22 = spl.TOKEN_2022_PROGRAM_ID;
const MINTS = (process.env.T22_MINTS ?? "CXk2AMBfi3TwaEL2468s6zP8xq9NxTXjp9gjMgzeUynM").split(",");
const want = new Map<string, string>();
for (const m of MINTS) {
  for (let t = 0; t < 5; t++) {
    await sleep(15000 * (t + 1));
    try { const r = await conn.getTokenLargestAccounts(new PublicKey(m)); for (const x of r.value) want.set(x.address.toBase58(), "t22-largest-holder"); console.error(`largest ${m}: ${r.value.length}`); break; }
    catch (e: any) { console.error(`largest retry ${t}: ${String(e?.message).slice(0, 60)}`); }
  }
  const wallets: string[] = [...new Set([...ck.marketauths, ...ck.wallets.map((w: any) => w[0])])];
  for (const w of wallets) if (PublicKey.isOnCurve(new PublicKey(w).toBytes()))
    { const a = spl.getAssociatedTokenAddressSync(new PublicKey(m), new PublicKey(w), false, T22).toBase58(); if (!want.has(a)) want.set(a, "t22-wallet-ata"); }
}
const keys = [...want.keys()].filter((k) => !snap.rows.some((r: any) => r.address === k));
const got: any[] = [];
for (let i = 0; i < keys.length; i += 100) {
  const batch = keys.slice(i, i + 100);
  let r: any = null;
  for (let t = 0; t < 6 && !r; t++) { try { r = await conn.getMultipleAccountsInfoAndContext(batch.map((k) => new PublicKey(k))); } catch { await sleep(5000 * (t + 1)); } }
  if (!r) throw new Error("gma failed");
  snap.minSlot = Math.min(snap.minSlot, r.context.slot); snap.maxSlot = Math.max(snap.maxSlot, r.context.slot); snap.calls++;
  r.value.forEach((a: any, j: number) => { if (a && a.owner.equals(T22) && a.data.length >= 165) got.push({ address: batch[j], slot: r.context.slot, owner: a.owner.toBase58(),
    lamports: a.lamports, executable: a.executable, rentEpoch: a.rentEpoch, dataB64: Buffer.from(a.data).toString("base64"), reasons: [want.get(batch[j])] }); });
  await sleep(1500);
}
const isTok = (r: any) => r.dataB64 && Buffer.from(r.dataB64, "base64").length >= 165;
let tok = snap.rows.filter(isTok), neg = snap.rows.filter((r: any) => !isTok(r));
const drop = Math.max(0, tok.length + got.length - 300);
const lpIdx = tok.map((r: any, i: number) => (r.reasons.includes("lp-holder-ata") ? i : -1)).filter((i: number) => i >= 0).slice(-drop || tok.length);
const dropSet = new Set(drop ? lpIdx : []);
tok = [...tok.filter((_: any, i: number) => !dropSet.has(i)), ...got];
snap.rows = [...tok, ...neg];
snap.counts = { ...snap.counts, tokenAccounts: tok.length, t22Added: got.length, lpHolderDropped: dropSet.size };
writeFileSync("out/accounts.json", JSON.stringify(snap));
console.error(`t22: probed ${keys.length}, found ${got.length}; token accounts now ${tok.length}; slots ${snap.minSlot}..${snap.maxSlot}`);
