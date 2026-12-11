// SUPPLEMENT (ONLY=<comma list> restricts to those markets and simulates all of them; writes <outDir>/census.json).
// Read-only devnet census + CloseSlab (tag 13) simulations with the SDK aux tail (close-slab-aux-v22.ts).
// No keys, nothing signed or sent: simulateTransaction with sigVerify false, replaceRecentBlockhash true.
// For every v2.2 (header v19 kind 1) market on 6kpg and 5NGg:
//   - decode closability (mode == 1 Resolved, c_tot == 0, materialized_portfolio_count == 0, live marketauth),
//   - run fetchCloseSlabAuxTailV22 on the REAL path (no marketData) through a counting connection,
//   - for every closable market and 30 non-closable controls: simulate CloseSlab built by planCloseSlabAttempt with
//     (A) the SDK tail, (B) every derived aux address (closeSlabAuxAccountsV22), (C) no tail when A != [].
// Usage: SDK_DIR=<sdk checkout with node_modules> ./node_modules/.bin/tsx census.mts <outDir>
import { Connection, PublicKey, TransactionMessage, VersionedTransaction, ComputeBudgetProgram } from "@solana/web3.js";
import { writeFileSync, mkdirSync } from "node:fs";
const S = (process.env.SDK_DIR ?? "/Users/khubair/agent-work/wt/J-20261210-SDK-REPORT-CLOSESLABAUXDEVNETSIM") + "/src";
const cfg = await import(`${S}/config/program-id-strings.ts`);
const aux = await import(`${S}/solana/close-slab-aux-v22.ts`);
const ml = await import(`${S}/solana/market-lifecycle.ts`);
const lay = await import(`${S}/abi/layout.ts`);
const slab = await import(`${S}/solana/slab.ts`);
const wd = await import(`${S}/solana/stake-wind-down.ts`);
const pda = await import(`${S}/solana/pda.ts`);
const spl = await import(`${S}/solana/spl-token-lite.ts`);
const wire = await import(`${S}/abi/v22-wire.ts`);
const cfp = await import(`${S}/abi/creator-fee-payee-v22.ts`);
const errs = await import(`${S}/abi/errors.ts`);

const outDir = process.argv[2] ?? "out";
mkdirSync(outDir, { recursive: true });
const rpc = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(rpc, { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function retry<T>(f: () => Promise<T>, what: string, n = 6): Promise<T> {
  for (let t = 0; ; t++) {
    try { return await f(); } catch (e: any) {
      process.stderr.write(`retry ${what} #${t}: ${String(e?.message ?? e).slice(0, 120)}\n`);
      if (t >= n) throw new Error(`${what}: ${String(e?.message ?? e).slice(0, 200)}`);
      await sleep(/429/.test(String(e?.message)) ? 15000 : 3000 * (t + 1));
    }
  }
}
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(bytes: number[]): string {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ""; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = "1" + s; else break; }
  return s;
}
const ZERO = PublicKey.default.toBase58();
const NATIVE = "So11111111111111111111111111111111111111112";
const PROGRAMS: [string, string][] = [
  ["6kpg (SDK PROGRAM_IDS_DEVNET_V22.percolator, prog aca02ba6)", cfg.PROGRAM_IDS_DEVNET_V22.percolator],
  ["5NGg (live v2.2, prog 30081c90)", "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"],
];
async function getMany(keys: PublicKey[]) {
  const out: any[] = [];
  for (let i = 0; i < keys.length; i += 100) { out.push(...(await retry(() => conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed"), "getMany"))); await sleep(600); }
  return out;
}

// Program upgrade slots (ProgramData.slot at bytes 4..12), to tell which build is live.
const upgrades: any = {};
for (const [, pid] of [["", "6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM"], ["", "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"]]) {
  const p = await retry(() => conn.getAccountInfo(new PublicKey(pid), "confirmed"), "prog");
  const pd = new PublicKey(p!.data.subarray(4, 36));
  const d = await retry(() => conn.getAccountInfo(pd, { commitment: "confirmed", dataSlice: { offset: 0, length: 45 } } as any), "pd");
  upgrades[pid.slice(0, 4)] = { programData: pd.toBase58(), lastDeploySlot: Number(Buffer.from(d!.data).readBigUInt64LE(4)) };
  await sleep(1000);
}
process.stderr.write(`upgrades ${JSON.stringify(upgrades)}\n`);
const slotStart = await retry(() => conn.getSlot("confirmed"), "getSlot");
const report: any = { rpcHost: new URL(rpc).host, at: new Date().toISOString(), slotStart, sdkHead: process.env.SDK_HEAD ?? null, programs: [], upgrades };
const all: any[] = [];

for (const [label, pid] of PROGRAMS) {
  const programId = new PublicKey(pid);
  let keys: { pubkey: PublicKey }[]; let discovery = "getProgramAccounts memcmp@8 [19,0,1]";
  try {
    if (process.env.ONLY) { keys = process.env.ONLY_PID === pid ? process.env.ONLY.split(",").map((k) => ({ pubkey: new PublicKey(k) })) : []; discovery = "ONLY list (from main census markersNonZero)"; throw "skip"; }
    if (process.env.FORCE_FALLBACK === "1") throw new Error("forced");
    keys = [...(await retry(() => conn.getProgramAccounts(programId, { commitment: "confirmed", dataSlice: { offset: 0, length: 0 },
      filters: [{ memcmp: { offset: 8, bytes: b58([19, 0, 1]) } }] }), `gPA ${pid}`, 3))];
  } catch (e: any) {
    if (e === "skip") { /* ONLY mode */ } else {
    // Public RPC throttles gPA; fall back to the 2026-12-10 VaultLpExt census market list (slot 531569741).
    const { readFileSync } = await import("node:fs");
    const prev = JSON.parse(readFileSync(process.env.MARKETS_FALLBACK ?? "/Users/khubair/agent-work/J-20261210-SDK-REPORT-VAULTLPEXTDEVNETCENSUS-census/out/census.json", "utf8"));
    keys = prev.programs.find((p: any) => p.pid === pid).markets.map((m: any) => ({ pubkey: new PublicKey(m.market) }));
    discovery = `fallback: 12-10 VaultLpExt census list (gPA: ${String(e?.message).slice(0, 60)})`;
  } }
  await sleep(2500);
  process.stderr.write(`gPA ${pid.slice(0, 4)}: ${keys.length}\n`);
  const ONLY = new Set((process.env.ONLY ?? "").split(",").filter(Boolean));
  const mkts = keys.map((k) => k.pubkey).filter((k) => !ONLY.size || ONLY.has(k.toBase58())).sort((a, b) => a.toBase58().localeCompare(b.toBase58()));
  const infos = await getMany(mkts);
  const insKeys = mkts.map((m) => wire.deriveInsuranceUnitsV22(programId, m)[0]);
  const regKeys = mkts.map((m) => pda.deriveLpVaultRegistry(programId, m)[0]);
  const insInfos = await getMany(insKeys);
  const regInfos = await getMany(regKeys);
  const P: any = { label, pid, gpa: mkts.length, discovery };
  report.programs.push(P);
  for (let i = 0; i < mkts.length; i++) {
    const market = mkts[i]; const info = infos[i];
    const m: any = { program: pid.slice(0, 4), programId: pid, market: market.toBase58() };
    all.push(m);
    if (i % 10 === 0) process.stderr.write(`decode ${pid.slice(0, 4)} ${i}/${mkts.length}\n`);
    if (!info) { m.error = "vanished"; continue; }
    const d = new Uint8Array(info.data);
    m.len = d.length; m.lamports = info.lamports;
    try {
      const g = lay.resolveMarketGeometry(d, { parser: "census", strictLength: false });
      m.layout = g.layout.name; m.slots = g.slotCount;
      const wc = slab.parseWrapperConfigV17(d);
      const cap = wd.decodeTerminalInsuranceCapacity(d, 0);
      const seq = slab.parseAssetControlSequencesV17(d, g.slotOff(0));
      const prof0 = slab.parseAssetOracleProfileV17(d, g.slotOff(0) + g.layout.wrapperSlot.oracleProfile);
      const markerOff = g.slotOff(0) + g.layout.wrapperSlot.oracleProfile + aux.AUX_RENT_MARKER_PROFILE_OFF_V22;
      Object.assign(m, {
        marketauth: wc.marketauth.toBase58(), collateralMint: wc.collateralMint.toBase58(),
        secondaryMint: wc.secondaryCollateralMint.toBase58() !== ZERO ? wc.secondaryCollateralMint.toBase58() : null,
        insuranceAuthority0: prof0.insuranceAuthority.toBase58(),
        mode: cap.mode, cTot: cap.cTot.toString(), materialized: cap.materializedPortfolioCount.toString(), insurance: cap.insurance.toString(),
        authorityEpoch0: seq.authorityEpoch.toString(),
        markerRaw: Array.from(d.subarray(markerOff, markerOff + 8)),
        marker: aux.readAuxRentMarkerV22(d),
        insUnits: insKeys[i].toBase58(), insUnitsLive: !!insInfos[i] && insInfos[i].owner.equals(programId) && insInfos[i].lamports > 0,
        registry: regKeys[i].toBase58(), registryLive: !!regInfos[i] && regInfos[i].owner.equals(programId) && regInfos[i].lamports > 0,
        registryLamports: regInfos[i]?.lamports ?? 0, insUnitsLamports: insInfos[i]?.lamports ?? 0,
      });
      const reasons: string[] = [];
      if (m.mode !== 1) reasons.push(`mode ${m.mode} (not Resolved)`);
      if (m.cTot !== "0") reasons.push("c_tot != 0");
      if (m.materialized !== "0") reasons.push(`materialized ${m.materialized}`);
      if (m.marketauth === ZERO) reasons.push("marketauth burned");
      m.stateClosable = reasons.length === 0; m.notClosableBecause = reasons;
    } catch (e: any) { m.error = `${e?.constructor?.name}: ${String(e?.message ?? e).slice(0, 160)}`; continue; }
    // Real-path tail fetch with a counting connection.
    const calls: string[] = [];
    const counting = {
      getAccountInfo: async (k: PublicKey, c?: any) => { calls.push("getAccountInfo"); await sleep(400); return retry(() => conn.getAccountInfo(k, c), "gai"); },
      getMultipleAccountsInfo: async (ks: PublicKey[], c?: any) => { calls.push(`getMultipleAccountsInfo(${ks.length})`); await sleep(400); return retry(() => conn.getMultipleAccountsInfo(ks, c), "gmai"); },
    };
    try {
      const t = await aux.fetchCloseSlabAuxTailV22(counting as any, programId, market, { commitment: "confirmed" });
      const ins = wire.deriveInsuranceUnitsV22(programId, market)[0].toBase58();
      const reg = pda.deriveLpVaultRegistry(programId, market)[0].toBase58();
      const payees = new Map<string, number>();
      for (let a = 0; a < (m.slots ?? 0); a++) payees.set(cfp.deriveCreatorFeePayeeV22(programId, market, a)[0].toBase58(), a);
      m.tail = t.metas.map((x: any) => { const k = x.pubkey.toBase58(); return k === ins ? "insUnits" : k === reg ? "registry" : payees.has(k) ? `payee[${payees.get(k)}]` : `?${k}`; });
      m.tailWritable = t.metas.every((x: any) => x.isWritable && !x.isSigner);
      m.tailMarkerEcho = t.marker; m.missingCreatorFeePayees = t.missingCreatorFeePayees;
      m.fetchCalls = calls; m.fetchRounds = calls.length;
      m._tailKeys = t.metas.map((x: any) => x.pubkey.toBase58());
    } catch (e: any) { m.tailError = String(e?.message ?? e).slice(0, 200); m.fetchCalls = calls; m.fetchRounds = calls.length; }
  }
}

const dump = () => { report.markets = all.map(({ _tailKeys, ...rest }) => rest); writeFileSync(`${outDir}/census.json`, JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)); };
dump();
// Pick sims: every stateClosable market + 30 non-closable controls spread over both programs and reasons.
const closable = all.filter((m) => !m.error && m.stateClosable);
const nonc = all.filter((m) => !m.error && !m.stateClosable);
const stride = Math.max(1, Math.floor(nonc.length / 30));
const controls = process.env.ONLY ? nonc : nonc.filter((_m, i) => i % stride === 0).slice(0, 30);
for (const m of controls) m.control = true;
report.counts = { markets: all.length, decodeErrors: all.filter((m) => m.error).length, closable: closable.length, nonClosable: nonc.length, controls: controls.length };

const lamportCache = new Map<string, number>();
async function lamportsOf(k: string) {
  if (!lamportCache.has(k)) { const i = await retry(() => conn.getAccountInfo(new PublicKey(k), "confirmed"), "lam"); lamportCache.set(k, i?.lamports ?? 0); await sleep(400); }
  return lamportCache.get(k)!;
}
// Fee payer fallback: the funded marketauth with most lamports (sigVerify off, so any funded system account works).
let fallbackPayer: string | null = null;
for (const m of [...closable, ...controls]) {
  if (m.marketauth && m.marketauth !== ZERO && (await lamportsOf(m.marketauth)) > 50_000_000) { fallbackPayer = m.marketauth; break; }
}
report.fallbackPayer = fallbackPayer;

function errCode(err: any): { code: number | null; name: string | null; ixIndex: number | null; raw: any } {
  if (!err) return { code: null, name: null, ixIndex: null, raw: null };
  const ie = err?.InstructionError;
  if (ie) {
    const [idx, e] = ie;
    if (e && typeof e === "object" && "Custom" in e) return { code: e.Custom, name: errs.getErrorName(e.Custom), ixIndex: idx, raw: err };
    return { code: null, name: typeof e === "string" ? e : JSON.stringify(e), ixIndex: idx, raw: err };
  }
  return { code: null, name: JSON.stringify(err), ixIndex: null, raw: err };
}

async function sim(m: any, tailKeys: string[]) {
  const programId = new PublicKey(m.programId);
  const market = new PublicKey(m.market);
  const closer = new PublicKey(m.marketauth);
  const mint = new PublicKey(m.collateralMint);
  const [vaultAuth] = pda.deriveVaultAuthority(programId, market);
  const vaultToken = spl.getAssociatedTokenAddressSync(mint, vaultAuth, true);
  const destAta = spl.getAssociatedTokenAddressSync(mint, closer, true);
  const sec = m.secondaryMint ? new PublicKey(m.secondaryMint) : null;
  const native = m.collateralMint === NATIVE;
  const plan = ml.planCloseSlabAttempt({
    programId, market, vaultToken, closer, closerDestToken: destAta, closeAuthorityEpoch: BigInt(m.authorityEpoch0), hasLpVault: false,
    secondaryCollateral: sec ? { vault: spl.getAssociatedTokenAddressSync(sec, vaultAuth, true), destAta: spl.getAssociatedTokenAddressSync(sec, closer, true) } : undefined,
    residueMint: mint,
    residueEscheatDest: native ? spl.getAssociatedTokenAddressSync(mint, new PublicKey(m.insuranceAuthority0), true) : undefined,
    auxAccounts: tailKeys.map((k) => new PublicKey(k)),
  });
  const close = plan[plan.length - 1];
  const payerKey = (await lamportsOf(m.marketauth)) > 5_000_000 ? closer : new PublicKey(fallbackPayer ?? m.marketauth);
  const pre = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })];
  pre.push(spl.createAssociatedTokenAccountIdempotentInstruction(payerKey, destAta, closer, mint, spl.TOKEN_PROGRAM_ID));
  if (sec) pre.push(spl.createAssociatedTokenAccountIdempotentInstruction(payerKey, spl.getAssociatedTokenAddressSync(sec, closer, true), closer, sec, spl.TOKEN_PROGRAM_ID));
  const msg = new TransactionMessage({ payerKey, recentBlockhash: "11111111111111111111111111111111", instructions: [...pre, close] }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  const r = await retry(() => conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { addresses: [m.market], encoding: "base64" } } as any), "sim");
  await sleep(1200);
  const e = errCode(r.value.err);
  const closeIx = pre.length;
  return {
    ok: !r.value.err, closeIxIndex: closeIx, errAtClose: e.ixIndex === closeIx, code: e.code, name: e.name,
    postMarketLen: r.value.accounts?.[0] ? Buffer.from((r.value.accounts[0] as any).data[0], "base64").length : null,
    tombstone: r.value.accounts?.[0] ? Buffer.from((r.value.accounts[0] as any).data[0], "base64").length === 16 : null,
    units: r.value.unitsConsumed ?? null, closeKeys: close.keys.length, payer: payerKey.toBase58() === m.marketauth ? "marketauth" : "fallback",
    slot: r.context.slot, logsTail: (r.value.logs ?? []).filter((l: string) => /Program log|failed|consumed|error/i.test(l)).slice(-6),
  };
}

for (const m of [...closable, ...controls]) {
  if (m.tailError) { m.simA = { skipped: "tail fetch threw" }; continue; }
  try {
    m.simA = await sim(m, m._tailKeys);
    const full = aux.closeSlabAuxAccountsV22(new PublicKey(m.programId), new PublicKey(m.market),
      new Uint8Array((await retry(() => conn.getAccountInfo(new PublicKey(m.market), "confirmed"), "mk"))!.data)).map((k: PublicKey) => k.toBase58());
    m.fullTailLen = full.length;
    m.simB = await sim(m, full);
    if (m._tailKeys.length) m.simC = await sim(m, []);
    const same = (x: any, y: any) => x.ok === y.ok && x.code === y.code && x.name === y.name;
    m.tailIndependent = same(m.simA, m.simB) && (!m.simC || same(m.simA, m.simC));
  } catch (e: any) { m.simError = String(e?.message ?? e).slice(0, 200); }
  dump();
  process.stderr.write(`${m.program} ${m.market.slice(0, 8)} closable=${m.stateClosable} tail=${m.tail?.length} A=${m.simA?.ok ? `OK post=${m.simA.postMarketLen}` : m.simA?.name} B=${m.simB?.ok ? "OK" : m.simB?.name}\n`);
}
const simSlots = all.flatMap((m) => [m.simA?.slot, m.simB?.slot, m.simC?.slot]).filter((x) => typeof x === "number");
report.simSlotRange = simSlots.length ? [Math.min(...simSlots), Math.max(...simSlots)] : null;
try { report.slotEnd = await retry(() => conn.getSlot("confirmed"), "getSlot"); } catch { report.slotEnd = report.simSlotRange?.[1] ?? null; }
dump();
console.log(JSON.stringify({ slotStart: report.slotStart, slotEnd: report.slotEnd, counts: report.counts, fallbackPayer }, null, 0));
