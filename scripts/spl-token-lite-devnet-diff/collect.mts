// Read-only devnet selection of token accounts that matter to v2.2, for the spl-token-lite vs @solana/spl-token diff.
// Usage: SDK_DIR=<sdk checkout> npx tsx collect.mts <outDir>   (PERCOLATOR_RPC_URL optional; default public devnet RPC)
// Writes <outDir>/accounts.json: every selected address with its raw account (base64), owner program, the
// selection reasons, and the context slot of the getMultipleAccountsInfo batch it was read in.
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
const S = (process.env.SDK_DIR ?? "/Users/khubair/agent-work/wt/J-20261210-SDK-DIFF-REPORT-SPLTOKENLITEDEVNETACCTS") + "/src";
const cfg = await import(`${S}/config/program-id-strings.ts`);
const lay = await import(`${S}/abi/layout.ts`);
const pda = await import(`${S}/solana/pda.ts`);
const st = await import(`${S}/solana/stake.ts`);
const v5 = await import(`${S}/abi/v22-stake.ts`);

const outDir = process.argv[2] ?? "/tmp/spltl-census/out";
mkdirSync(outDir, { recursive: true });
const rpc = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(rpc, { commitment: "confirmed" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const T22 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const MAX_HOLDERS_PER_MINT = Number(process.env.MAX_HOLDERS_PER_MINT ?? 600);

async function retry<T>(f: () => Promise<T>, what: string): Promise<T | null> {
  for (let t = 0; t < 5; t++) {
    try { return await f(); } catch (e: any) {
      console.error(`retry ${t} ${what}: ${String(e?.message ?? e).slice(0, 160)}`);
      await sleep(10000 * (t + 1));
    }
  }
  return null;
}

const sel = new Map<string, Set<string>>(); // address -> reasons
const add = (k: PublicKey | string, why: string) => {
  const s = typeof k === "string" ? k : k.toBase58();
  if (!sel.has(s)) sel.set(s, new Set());
  sel.get(s)!.add(why);
};

const CK = `${outDir}/selection-checkpoint.json`;
const RESUME = process.env.RESUME === "1" && existsSync(CK);
const save = (phase: string) => writeFileSync(CK, JSON.stringify({ phase, sel: [...sel].map(([k, v]) => [k, [...v]]),
  collateralMints: [...collateralMints].map(([k, v]) => [k, [...v]]), marketauths: [...marketauths], wallets: [...wallets],
  lpMints: [...lpMints], t22Mints: [...t22Mints], counts }));
// 1. v2.2 markets: vault authority PDA -> every token account it owns (canonical vault, insurance ATAs, ...),
//    canonical vault, insurance LP mint, collateral mints.
const WRAPPERS: [string, string][] = [
  ["6kpg", cfg.PROGRAM_IDS_DEVNET_V22.percolator],
  ["5NGg", "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"],
];
const collateralMints = new Map<string, Set<string>>();
const marketauths = new Set<string>();
const wallets = new Map<string, string>(); // wallet -> why
const counts: any = { markets: {}, stakePools: {} };
const lpMints = new Set<string>();
const t22Mints = new Set<string>();
let ck: any = RESUME ? JSON.parse(readFileSync(CK, 'utf8')) : null;
if (ck) {
  for (const [k, v] of ck.sel) sel.set(k, new Set(v));
  for (const [k, v] of ck.collateralMints) collateralMints.set(k, new Set(v));
  ck.marketauths.forEach((x: string) => marketauths.add(x)); for (const [k, v] of ck.wallets) wallets.set(k, v);
  ck.lpMints.forEach((x: string) => lpMints.add(x)); ck.t22Mints.forEach((x: string) => t22Mints.add(x)); Object.assign(counts, ck.counts);
  console.error(`resumed from ${CK} phase ${ck.phase}: ${sel.size} selected`);
}
const skipTo3 = !!ck;
for (const [label, pid] of skipTo3 ? [] : WRAPPERS) {
  const prog = new PublicKey(pid);
  const accts = await retry(() => conn.getProgramAccounts(prog, { commitment: "confirmed" }), `gpa ${label}`);
  await sleep(2000);
  if (!accts) { counts.markets[label] = "error"; continue; }
  let n = 0;
  for (const { pubkey, account } of accts) {
    const d = Buffer.from(account.data);
    try { lay.resolveMarketGeometry(d, { parser: "census", strictLength: false }); } catch {
      // not a market: portfolio-like accounts carry provenance owner @80 and owner @116 (slab.ts PF_*_OWNER_OFF)
      if (d.length >= 148) for (const o of [80, 116]) {
        const k = new PublicKey(d.subarray(o, o + 32));
        if (!k.equals(PublicKey.default) && PublicKey.isOnCurve(k.toBytes())) wallets.set(k.toBase58(), `portfolio-owner(${label})`);
      }
      continue;
    }
    n++;
    const cm = new PublicKey(d.subarray(48, 80));
    const cm2 = new PublicKey(d.subarray(80, 112));
    marketauths.add(new PublicKey(d.subarray(16, 48)).toBase58());
    for (const m of [cm, cm2]) {
      if (m.equals(PublicKey.default)) continue;
      if (!collateralMints.has(m.toBase58())) collateralMints.set(m.toBase58(), new Set());
      collateralMints.get(m.toBase58())!.add(label);
      add(m, `collateral-mint(${label})`);
      add(pda.deriveCanonicalVault(prog, pubkey, m)[0], `canonical-vault(${label})`);
    }
    const [va] = pda.deriveVaultAuthority(prog, pubkey);
    add(pda.deriveInsuranceLpMint(prog, pubkey)[0], `insurance-lp-mint(${label})`);
    for (const tp of [TOKEN, T22]) {
      const r = await retry(() => conn.getTokenAccountsByOwner(va, { programId: tp }), `tabo ${pubkey.toBase58()}`);
      for (const x of r?.value ?? []) add(x.pubkey, `vault-authority-owned(${label},${tp.equals(TOKEN) ? "spl" : "t22"})`);
      await sleep(600);
    }
  }
  counts.markets[label] = n;
  console.error(`${label}: ${n} markets`);
}

// 2. Stake pools: vault + LP mint (+ LP mint holders below).
const STAKES: [string, string][] = [["7Jrg(sdk v22)", cfg.PROGRAM_IDS_DEVNET_V22.vault], ["A6DV(5NGg)", "A6DVNubvzMMETQinK6bipekkaTTrkUu2RMw2kBoJrdkE"]];
for (const [label, pid] of skipTo3 ? [] : STAKES) {
  const accts = await retry(() => conn.getProgramAccounts(new PublicKey(pid), { commitment: "confirmed" }), `gpa ${label}`);
  await sleep(2000);
  let n = 0;
  for (const { account } of accts ?? []) {
    const d = Buffer.from(account.data);
    let g: any;
    try { g = st.decodeStakePool(d); } catch { try { g = v5.decodeStakePoolV5(d); } catch { continue; } }
    n++;
    add(g.vault, `stake-vault(${label})`);
    add(g.lpMint, `stake-lp-mint(${label})`);
    if (g.admin && PublicKey.isOnCurve(g.admin.toBytes())) wallets.set(g.admin.toBase58(), `stake-admin(${label})`);
    lpMints.add(g.lpMint.toBase58());
  }
  counts.stakePools[label] = n;
  console.error(`${label}: ${n} pools`);
}

// 3. Wallets that use v2.2 (market authorities, portfolio owners, stake admins): every token account they hold,
//    both programs. (Public devnet RPC refuses getProgramAccounts on both token programs, so holders are found
//    by owner, plus getTokenLargestAccounts per mint below.)
for (const w of marketauths) if (PublicKey.isOnCurve(new PublicKey(w).toBytes())) wallets.set(w, "marketauth");
const MAX_WALLETS = Number(process.env.MAX_WALLETS ?? 400);
let wi = 0;
if (!skipTo3) save("after-stake");
for (const [w, why] of skipTo3 ? [] : wallets) {
  if (wi++ >= MAX_WALLETS) break;
  for (const tp of [TOKEN, T22]) {
    const r = await retry(() => conn.getTokenAccountsByOwner(new PublicKey(w), { programId: tp }), `tabo ${w}`);
    await sleep(700);
    for (const x of r?.value ?? []) {
      add(x.pubkey, `wallet-owned(${why.replace(/\(.*/, "")},${tp.equals(TOKEN) ? "spl" : "t22"})`);
      if (tp.equals(T22)) t22Mints.add(new PublicKey(x.account.data.subarray(0, 32)).toBase58());
    }
  }
}
if (!skipTo3) save("after-wallets");
console.error(`wallets ${wallets.size} (scanned ${Math.min(wi, MAX_WALLETS)}), selected so far ${sel.size}`);

// 4. Largest holders of each collateral mint, LP share mint and Token-2022 mint seen above (20 per mint).
for (const m of (process.env.EXTRA_T22_MINTS ?? "").split(",").filter(Boolean)) t22Mints.add(m);
const largestSkipped: string[] = [];
async function largest(mint: string, why: string) {
  let r: any = null;
  try { r = await conn.getTokenLargestAccounts(new PublicKey(mint)); } catch (e: any) { largestSkipped.push(mint); }
  await sleep(2500);
  for (const x of r?.value ?? []) add(x.address, `${why}-largest-holder`);
}
for (const m of collateralMints.keys()) await largest(m, "collateral");
for (const m of lpMints) await largest(m, "lp-share");
for (const m of t22Mints) { add(m, "t22-mint"); await largest(m, "t22-mint"); }

// 5. Fetch everything (raw bytes + slot).
const keys = [...sel.keys()];
const rows: any[] = [];
let minSlot = Infinity, maxSlot = 0;
for (let i = 0; i < keys.length; i += 100) {
  const batch = keys.slice(i, i + 100);
  const r = await retry(() => conn.getMultipleAccountsInfoAndContext(batch.map((k) => new PublicKey(k))), `gmai ${i}`);
  await sleep(1200);
  if (!r) continue;
  minSlot = Math.min(minSlot, r.context.slot); maxSlot = Math.max(maxSlot, r.context.slot);
  r.value.forEach((a, j) => rows.push({
    address: batch[j], reasons: [...sel.get(batch[j])!], slot: r.context.slot,
    owner: a?.owner.toBase58() ?? null, lamports: a?.lamports ?? null, executable: a?.executable ?? null,
    rentEpoch: a?.rentEpoch ?? null, dataB64: a ? Buffer.from(a.data).toString("base64") : null,
  }));
}
writeFileSync(`${outDir}/accounts.json`, JSON.stringify({
  rpcHost: new URL(rpc).host, at: new Date().toISOString(), minSlot, maxSlot, counts,
  collateralMints: Object.fromEntries([...collateralMints].map(([k, v]) => [k, [...v]])),
  lpMints: [...lpMints], t22Mints: [...t22Mints], largestSkipped, rows,
}, null, 0));
console.error(`selected ${keys.length}, fetched ${rows.length}, slots ${minSlot}..${maxSlot}`);
