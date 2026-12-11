// Fixed-list fetch (no discovery scans): addresses come from the prior job's selection checkpoint
// (derived from 105 v2.2 slab headers on 6kpg+5NGg and 60 stake pools). Only getMultipleAccountsInfo
// (100/call) plus getTokenLargestAccounts on 1-2 Token-2022 mints. Hard 20-minute deadline.
import { Connection, PublicKey } from "@solana/web3.js";
import * as spl from "@solana/spl-token";
import { readFileSync, writeFileSync } from "node:fs";
const DEADLINE = Date.now() + 20 * 60_000;
const conn = new Connection(process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ck = JSON.parse(readFileSync("out/selection-checkpoint.json", "utf8"));
const TOKEN = spl.TOKEN_PROGRAM_ID, T22 = spl.TOKEN_2022_PROGRAM_ID;
let minSlot = Infinity, maxSlot = 0, calls = 0;
const raw = new Map<string, any>();
async function gma(keys: string[]) {
  const out: (any | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) {
    if (Date.now() > DEADLINE) throw new Error("fetch deadline");
    const batch = keys.slice(i, i + 100);
    let r: any = null;
    for (let t = 0; t < 6 && !r; t++) {
      try { r = await conn.getMultipleAccountsInfoAndContext(batch.map((k) => new PublicKey(k))); calls++; }
      catch (e: any) { console.error(`gma retry ${t}: ${String(e?.message).slice(0, 80)}`); await sleep(5000 * (t + 1)); }
    }
    if (!r) throw new Error("gma failed");
    minSlot = Math.min(minSlot, r.context.slot); maxSlot = Math.max(maxSlot, r.context.slot);
    r.value.forEach((a: any, j: number) => {
      const row = { address: batch[j], slot: r.context.slot, owner: a?.owner.toBase58() ?? null, lamports: a?.lamports ?? null,
        executable: a?.executable ?? null, rentEpoch: a?.rentEpoch ?? null, dataB64: a ? Buffer.from(a.data).toString("base64") : null };
      raw.set(batch[j], row); out.push(row);
    });
    await sleep(1500);
  }
  return out;
}
const reasons = new Map<string, Set<string>>();
const tag = (k: string, why: string) => { if (!reasons.has(k)) reasons.set(k, new Set()); reasons.get(k)!.add(why); };
// 1. fixed list from checkpoint: vaults (token accounts) + LP/insurance/collateral mints (non-account negatives)
for (const [k, v] of ck.sel) for (const r of v) tag(k, r.replace(/\(([^,)]*).*$/, "($1)"));
await gma([...reasons.keys()]);
const isTok = (row: any) => row?.dataB64 && (row.owner === TOKEN.toBase58() || row.owner === T22.toBase58()) && Buffer.from(row.dataB64, "base64").length >= 165;
const isMint = (row: any) => row?.dataB64 && (row.owner === TOKEN.toBase58() || row.owner === T22.toBase58()) && Buffer.from(row.dataB64, "base64").length === 82;
const mints = [...reasons.keys()].filter((k) => isMint(raw.get(k)));
const lpMints = mints.filter((k) => [...reasons.get(k)!].some((r) => /lp-mint/.test(r)));
const collat = mints.filter((k) => [...reasons.get(k)!].some((r) => /collateral/.test(r)));
console.error(`step1: ${reasons.size} addrs, ${[...reasons.keys()].filter((k) => isTok(raw.get(k))).length} token accts, ${mints.length} mints (lp ${lpMints.length}, collateral ${collat.length})`);
// 2. holder ATAs: known v2.2 wallets (market authorities, portfolio owners, stake admins) x (collateral + LP mints with supply > 0)
const supply = (k: string) => Buffer.from(raw.get(k).dataB64, "base64").readBigUInt64LE(36);
const liveLp = lpMints.filter((k) => supply(k) > 0n);
const wallets: string[] = [...new Set([...ck.marketauths, ...ck.wallets.map((w: any) => w[0])])].filter((w) => PublicKey.isOnCurve(new PublicKey(w).toBytes()));
const cand: [string, string][] = [];
for (const w of wallets) for (const m of [...collat, ...liveLp]) {
  const prog = new PublicKey(raw.get(m).owner);
  cand.push([spl.getAssociatedTokenAddressSync(new PublicKey(m), new PublicKey(w), false, prog).toBase58(), collat.includes(m) ? "collateral-holder-ata" : "lp-holder-ata"]);
}
const MAX_PROBE = Number(process.env.MAX_PROBE ?? 6000);
console.error(`step2: ${wallets.length} wallets x ${collat.length + liveLp.length} mints = ${cand.length} ATAs, probing ${Math.min(cand.length, MAX_PROBE)}`);
// wallets outer (market authorities first) so a cap still covers every mint
const probe = cand.filter((_, i) => i < MAX_PROBE).map((c) => c[0]);
const why = new Map(cand);
try { await gma(probe.filter((k) => !raw.has(k))); } catch (e: any) { console.error(`step2 stopped: ${e.message}`); }
for (const k of probe) if (isTok(raw.get(k))) tag(k, why.get(k)!);
// 3. Token-2022 accounts with extensions: largest holders of fixed devnet Token-2022 mints
const T22_MINTS = (process.env.T22_MINTS ?? "CXk2AMBfi3TwaEL2468s6zP8xq9NxTXjp9gjMgzeUynM").split(",");
for (const m of T22_MINTS) {
  tag(m, "t22-mint");
  for (let t = 0; t < 4; t++) {
    try { const r = await conn.getTokenLargestAccounts(new PublicKey(m)); calls++; for (const x of r.value) tag(x.address.toBase58(), "t22-largest-holder"); break; }
    catch (e: any) { console.error(`largest retry ${t}: ${String(e?.message).slice(0, 80)}`); await sleep(8000 * (t + 1)); }
  }
  await sleep(2000);
}
await gma([...reasons.keys()].filter((k) => !raw.has(k)));
// final: <=300 token accounts (vaults first, then T22, then holder ATAs) + all mint/negative rows from step 1/3
const all = [...reasons.keys()];
const pri = (k: string) => { const r = [...reasons.get(k)!].join(); return /vault/.test(r) ? 0 : /t22/.test(r) ? 1 : 2; };
const tok = all.filter((k) => isTok(raw.get(k))).sort((a, b) => pri(a) - pri(b)).slice(0, 300);
const neg = all.filter((k) => !isTok(raw.get(k)));
const rows = [...tok, ...neg].map((k) => ({ ...raw.get(k), reasons: [...reasons.get(k)!] }));
writeFileSync("out/accounts.json", JSON.stringify({ rpcHost: "api.devnet.solana.com(public)", at: new Date().toISOString(), minSlot, maxSlot, calls,
  counts: { tokenAccounts: tok.length, nonAccountRows: neg.length, holderAtasFound: probe.filter((k) => isTok(raw.get(k))).length, probed: probe.length }, rows }));
console.error(`done: ${tok.length} token accounts + ${neg.length} other rows, slots ${minSlot}..${maxSlot}, ${calls} rpc calls`);
