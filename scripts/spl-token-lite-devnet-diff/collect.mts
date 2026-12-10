// Read-only devnet selection of token accounts that matter to v2.2, for the spl-token-lite vs @solana/spl-token diff.
// Usage: SDK_DIR=<sdk checkout> npx tsx collect.mts <outDir>   (PERCOLATOR_RPC_URL optional; default public devnet RPC)
// Writes <outDir>/accounts.json: every selected address with its raw account (base64), owner program, the
// selection reasons, and the context slot of the getMultipleAccountsInfo batch it was read in.
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync, mkdirSync } from "node:fs";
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

// 1. v2.2 markets: vault authority PDA -> every token account it owns (canonical vault, insurance ATAs, ...),
//    canonical vault, insurance LP mint, collateral mints.
const WRAPPERS: [string, string][] = [
  ["6kpg", cfg.PROGRAM_IDS_DEVNET_V22.percolator],
  ["5NGg", "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"],
];
const collateralMints = new Map<string, Set<string>>();
const marketauths = new Set<string>();
const counts: any = { markets: {}, stakePools: {} };
for (const [label, pid] of WRAPPERS) {
  const prog = new PublicKey(pid);
  const accts = await retry(() => conn.getProgramAccounts(prog, { commitment: "confirmed" }), `gpa ${label}`);
  await sleep(2000);
  if (!accts) { counts.markets[label] = "error"; continue; }
  let n = 0;
  for (const { pubkey, account } of accts) {
    const d = Buffer.from(account.data);
    try { lay.resolveMarketGeometry(d, { parser: "census", strictLength: false }); } catch { continue; }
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
const lpMints = new Set<string>();
const STAKES: [string, string][] = [["7Jrg(sdk v22)", cfg.PROGRAM_IDS_DEVNET_V22.vault], ["A6DV(5NGg)", "A6DVNubvzMMETQinK6bipekkaTTrkUu2RMw2kBoJrdkE"]];
for (const [label, pid] of STAKES) {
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
    lpMints.add(g.lpMint.toBase58());
  }
  counts.stakePools[label] = n;
  console.error(`${label}: ${n} pools`);
}

// 3. Holders of every collateral mint and LP share mint (both token programs; capped per mint).
async function holders(mint: string, why: string) {
  for (const tp of [TOKEN, T22]) {
    const r = await retry(() => conn.getProgramAccounts(tp, {
      commitment: "confirmed",
      dataSlice: { offset: 0, length: 0 },
      filters: [{ memcmp: { offset: 0, bytes: mint } }],
    }), `holders ${mint}`);
    await sleep(1500);
    const list = (r ?? []).slice(0, MAX_HOLDERS_PER_MINT);
    for (const x of list) add(x.pubkey, `${why}-holder(${tp.equals(TOKEN) ? "spl" : "t22"})`);
  }
}
for (const m of collateralMints.keys()) await holders(m, "collateral");
for (const m of lpMints) await holders(m, "lp-share");

// 4. Token-2022 with extensions: Token-2022 accounts held by market authorities (creator wallets), plus every
//    holder of each Token-2022 mint those wallets hold (capped).
const t22Mints = new Set<string>();
for (const w of marketauths) {
  const r = await retry(() => conn.getTokenAccountsByOwner(new PublicKey(w), { programId: T22 }), `t22 ${w}`);
  await sleep(800);
  for (const x of r?.value ?? []) {
    add(x.pubkey, "t22-marketauth-owned");
    t22Mints.add(new PublicKey(x.account.data.subarray(0, 32)).toBase58());
  }
  const r2 = await retry(() => conn.getTokenAccountsByOwner(new PublicKey(w), { programId: TOKEN }), `spl ${w}`);
  await sleep(800);
  for (const x of r2?.value ?? []) add(x.pubkey, "spl-marketauth-owned");
}
for (const m of (process.env.EXTRA_T22_MINTS ?? "").split(",").filter(Boolean)) t22Mints.add(m);
for (const m of t22Mints) { add(m, "t22-mint"); await holders(m, "t22-mint"); }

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
  lpMints: [...lpMints], t22Mints: [...t22Mints], rows,
}, null, 0));
console.error(`selected ${keys.length}, fetched ${rows.length}, slots ${minSlot}..${maxSlot}`);
