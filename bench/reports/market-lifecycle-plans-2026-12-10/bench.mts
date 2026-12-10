// Perf report harness for src/solana/market-lifecycle.ts (read-only; no tx).
// Usage: SDK_DIR=<sdk checkout> npx tsx bench.mts <out/raw.json> [jsonOut]
// Measures per-call cost of every exported planner on real devnet v2.2 markets/portfolios and a 10k synthetic
// resolve-sweep batch; counts PDA searches per call; checks candidate patches for identical outputs.
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { cpus, loadavg } from "node:os";

const SDK = process.env.SDK_DIR!;
const S = SDK + "/src";
const ML = await import(`${S}/solana/market-lifecycle.ts`);
const slab = await import(`${S}/solana/slab.ts`);
const pda = await import(`${S}/solana/pda.ts`);
const lay = await import(`${S}/abi/layout.ts`);
const cfp = await import(`${S}/solana/creator-fee-payee-v22.ts`);
const cfpAbi = await import(`${S}/abi/creator-fee-payee-v22.ts`);
const aux = await import(`${S}/solana/close-slab-aux-v22.ts`);
const ins = await import(`${S}/abi/instructions.ts`);
const acc = await import(`${S}/abi/accounts.ts`);
const cand = await import("./candidate.mts");

const raw = JSON.parse(readFileSync(process.argv[2] ?? "out/raw.json", "utf8"));
const out: any = { node: process.version, cpu: cpus()[0]?.model, loadStart: loadavg()[0], slot: raw.slot, fetchedAt: raw.at, results: {} };

// ---------------------------------------------------------------- PDA counter
let pdaCount = 0;
const origFind = PublicKey.findProgramAddressSync.bind(PublicKey);
(PublicKey as any).findProgramAddressSync = (seeds: any, pid: any) => { pdaCount++; return origFind(seeds, pid); };
function countPda<T>(fn: () => T): [T, number] { const c0 = pdaCount; const r = fn(); return [r, pdaCount - c0]; }

// ---------------------------------------------------------------- timing
function nsPerOp(fn: () => unknown, iters: number, rounds = 11): { med: number; p95: number } {
  for (let i = 0; i < Math.max(50, iters >> 2); i++) fn();
  const xs: number[] = [];
  for (let r = 0; r < rounds; r++) {
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) fn();
    xs.push(((performance.now() - t0) * 1e6) / iters);
  }
  xs.sort((a, b) => a - b);
  return { med: Math.round(xs[xs.length >> 1]), p95: Math.round(xs[Math.min(xs.length - 1, Math.floor(xs.length * 0.95))]) };
}
// One op over a set of inputs: rotates through all of them (so PDA bump search varies like real markets).
function nsOverSet<T>(inputs: T[], fn: (x: T) => unknown, passes = 5, rounds = 11) {
  let k = 0;
  const iters = inputs.length * passes;
  return nsPerOp(() => fn(inputs[k++ % inputs.length]), iters, rounds);
}

// ---------------------------------------------------------------- real accounts
type Pf = { key: PublicKey; prog: PublicKey; data: Uint8Array; wrapper: string };
type Mk = { key: PublicKey; prog: PublicKey; data: Uint8Array; wrapper: string };
const pfs: Pf[] = []; const mks: Mk[] = [];
for (const p of raw.programs) {
  const prog = new PublicKey(p.pid);
  const w = p.label.slice(0, 4);
  for (const [k, b] of Object.entries(p.portfolios)) pfs.push({ key: new PublicKey(k), prog, data: new Uint8Array(Buffer.from(b as string, "base64")), wrapper: w });
  for (const [k, b] of Object.entries(p.markets)) mks.push({ key: new PublicKey(k), prog, data: new Uint8Array(Buffer.from(b as string, "base64")), wrapper: w });
}
const okPfs: Pf[] = []; const errs: Record<string, number> = {};
for (const p of pfs) {
  try { slab.parsePortfolioV17(p.data); okPfs.push(p); }
  catch (e: any) { const m = `${p.wrapper}: ${String(e.message).slice(0, 90)}`; errs[m] = (errs[m] ?? 0) + 1; }
}
const lens: Record<string, number> = {};
for (const p of pfs) lens[`${p.wrapper} ${p.data.length}B`] = (lens[`${p.wrapper} ${p.data.length}B`] ?? 0) + 1;
let activeLegs = 0; const legHist: Record<number, number> = {};
for (const p of okPfs) { const n = slab.parsePortfolioV17(p.data).legs.filter((l: any) => l.active && l.basisPosQ !== 0n).length; activeLegs += n; legHist[n] = (legHist[n] ?? 0) + 1; }
out.census = { portfolios: pfs.length, parseable: okPfs.length, parseErrors: errs, lens, markets: mks.length, activeLegs, legHist, legCount: okPfs[0] ? lay.resolvePortfolioLayout(okPfs[0].data, { parser: "x" }).portfolio.legCount : null };
console.log("census", JSON.stringify(out.census));

// ---------------------------------------------------------------- planReduceOnlyExit (real)
const owner = new PublicKey("11111111111111111111111111111112");
const market = mks[0].key;
const r: any = out.results;
const pfAsset: { p: Pf; a: number }[] = [];
for (const p of okPfs) {
  const legs = slab.parsePortfolioV17(p.data).legs.filter((l: any) => l.active && l.basisPosQ !== 0n);
  for (const a of new Set([0, ...legs.map((l: any) => l.assetIndex)])) pfAsset.push({ p, a });
}
r.planReduceOnlyExit_real = nsOverSet(pfAsset, ({ p, a }) => ML.planReduceOnlyExit(p.prog, owner, market, p.key, p.data, a));
r.parsePortfolioV17_real = nsOverSet(okPfs, (p) => slab.parsePortfolioV17(p.data));
r.buildRebalanceReduceIx = nsPerOp(() => ML.buildRebalanceReduceIx({ programId: okPfs[0].prog, owner, market, portfolio: okPfs[0].key, portfolioId: 7n, positionEpoch: 3n, assetIndex: 0, reduceQ: 12345n }), 20000);
r.planReduceOnlyExit_lean_real = nsOverSet(pfAsset, ({ p, a }) => cand.planReduceOnlyExitLean(p.prog, owner, market, p.key, p.data, a));
r.isClosedMarketTombstone_real = nsOverSet(mks, (m) => ML.isClosedMarketTombstone(m.data), 200);
r.pda_planReduceOnlyExit = countPda(() => ML.planReduceOnlyExit(okPfs[0].prog, owner, market, okPfs[0].key, okPfs[0].data, 0))[1];

// ---------------------------------------------------------------- close plans (real markets)
const vaultMint = new PublicKey("So11111111111111111111111111111111111111112");
const dummy = (i: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, j) => (i * 31 + j * 7 + 1) & 0xff));
const routes: Record<string, number> = {}; let markerNonEmpty = 0; let markerPayees = 0; const slotCounts: Record<number, number> = {};
type CArgs = Parameters<typeof ML.planCloseSlabAttempt>[0];
const realArgs: CArgs[] = []; const heavyArgs: CArgs[] = []; const graceArgs: CArgs[] = [];
for (const m of mks) {
  let g: any; try { g = lay.resolveMarketGeometry(m.data, { parser: "bench", strictLength: false }); } catch { continue; }
  slotCounts[g.slotCount] = (slotCounts[g.slotCount] ?? 0) + 1;
  const cfg = slab.parseWrapperConfigV17(m.data, slab.V17_HEADER_LEN);
  const legs: any[] = [];
  for (let i = 0; i < g.slotCount; i++) {
    const s = cfp.readCreatorFeeClaimStateV22(m.data, i);
    routes[`${s.route}${s.owed > 0n ? "+owed" : ""}`] = (routes[`${s.route}${s.owed > 0n ? "+owed" : ""}`] ?? 0) + 1;
    legs.push({ assetIndex: i, route: s.route, owed: s.owed, authorityEpoch: s.authorityEpoch, payee: dummy(i), vaultMint });
  }
  try { const mk = aux.readAuxRentMarkerV22(m.data); if (!aux.isAuxRentMarkerEmptyV22(mk)) markerNonEmpty++; markerPayees += mk.creatorFeePayeeOpen; } catch { /* */ }
  const base: CArgs = { programId: m.prog, market: m.key, vaultToken: dummy(90), closer: cfg.marketauth, closerDestToken: dummy(91), closeAuthorityEpoch: 4n,
    protocolFee: { authority: dummy(92), destToken: dummy(93), authorityEpoch: 1n, owed: 1000n }, hasLpVault: false };
  // "real": devnet creator-fee legs as read; AdminSigned owed legs would throw (route needs the live admin), so keep feeBackingAtoms 0n for those.
  const anyAdminOwed = legs.some((l) => l.route === "AdminSigned" && l.owed > 0n);
  realArgs.push({ ...base, creatorFees: legs, ...(anyAdminOwed ? { feeBackingAtoms: 0n } : {}) });
  heavyArgs.push({ ...base, insuranceRecredit: { authority: dummy(94), destToken: dummy(95), amount: 5n, ledger: dummy(96) },
    creatorFees: [0, 1, 2, 3].map((i) => ({ assetIndex: i, route: "Payee" as const, owed: 10n + BigInt(i), authorityEpoch: 2n, payee: dummy(100 + i), vaultMint })),
    residueMint: vaultMint, residueEscheatDest: dummy(97), auxAccounts: [dummy(98), dummy(99), dummy(110)] });
  graceArgs.push({ ...base, creatorFees: [{ assetIndex: 0, route: "Payee", owed: 50n, authorityEpoch: 2n, payee: dummy(120), vaultMint }] });
}
out.closeCensus = { routes, markerNonEmpty, markerPayees, slotCounts, realPlannable: realArgs.length };
console.log("closeCensus", JSON.stringify(out.closeCensus));
r.planCloseSlabAttempt_real = nsOverSet(realArgs, (a) => ML.planCloseSlabAttempt(a));
r.planCloseSlabAttempt_heavy4payee = nsOverSet(heavyArgs, (a) => ML.planCloseSlabAttempt(a), 2);
r.planPayeeGraceCloseSequenceV22 = nsOverSet(graceArgs, (a) => ML.planPayeeGraceCloseSequenceV22(a));
r.cand_planCloseSlabAttempt_real = nsOverSet(realArgs, (a) => cand.planCloseSlabAttemptShared(a));
r.cand_planCloseSlabAttempt_heavy4payee = nsOverSet(heavyArgs, (a) => cand.planCloseSlabAttemptShared(a), 2);
r.cand_planPayeeGraceCloseSequenceV22 = nsOverSet(graceArgs, (a) => cand.planPayeeGraceCloseSequenceShared(a));
r.deriveVaultAuthority_real = nsOverSet(mks, (m) => pda.deriveVaultAuthority(m.prog, m.key));
r.deriveCreatorFeePayeeV22_real = nsOverSet(mks, (m) => cfpAbi.deriveCreatorFeePayeeV22(m.prog, m.key, 0));
r.creatorFeePayeeDestinationV22 = nsOverSet(mks, (m) => cfpAbi.creatorFeePayeeDestinationV22(m.key, vaultMint));
r.pda_planCloseSlabAttempt_real = countPda(() => ML.planCloseSlabAttempt(realArgs[0]))[1];
r.pda_planCloseSlabAttempt_heavy4payee = countPda(() => ML.planCloseSlabAttempt(heavyArgs[0]))[1];
r.pda_planPayeeGraceCloseSequenceV22 = countPda(() => ML.planPayeeGraceCloseSequenceV22(graceArgs[0]))[1];
r.pda_cand_heavy4payee = countPda(() => cand.planCloseSlabAttemptShared(heavyArgs[0]))[1];
r.pda_cand_grace = countPda(() => cand.planPayeeGraceCloseSequenceShared(graceArgs[0]))[1];

// ---------------------------------------------------------------- RPC reads of the async input path (fetchCloseSlabAuxTailV22)
function countingConn(byKey: Map<string, Uint8Array>, payeeOwner: PublicKey | null) {
  const c = { getAccountInfo: 0, getMultipleAccountsInfo: 0, keys: 0 };
  return { c, conn: {
    async getAccountInfo(k: PublicKey) { c.getAccountInfo++; const d = byKey.get(k.toBase58()); return d ? { data: Buffer.from(d), owner: PublicKey.default, lamports: 1, executable: false } : null; },
    async getMultipleAccountsInfo(ks: PublicKey[]) { c.getMultipleAccountsInfo++; c.keys += ks.length; return ks.map(() => (payeeOwner ? { data: Buffer.alloc(0), owner: payeeOwner, lamports: 1, executable: false } : null)); },
  } as any };
}
const byKey = new Map(mks.map((m) => [m.key.toBase58(), m.data]));
const rpcRows: any[] = [];
for (const [label, withData] of [["no marketData", false], ["marketData passed", true]] as const) {
  let ga = 0, gm = 0, keys = 0, n = 0;
  for (const m of mks) {
    const { c, conn } = countingConn(byKey, null);
    try { await aux.fetchCloseSlabAuxTailV22(conn, m.prog, m.key, withData ? { marketData: m.data } : {}); } catch { continue; }
    ga += c.getAccountInfo; gm += c.getMultipleAccountsInfo; keys += c.keys; n++;
  }
  rpcRows.push({ label, markets: n, getAccountInfo: ga, getMultipleAccountsInfo: gm, keysRequested: keys });
}
// Synthetic: marker records k payees (the only branch that reads more). Patch byte 1..4 of the marker.
function withPayeeMarker(d: Uint8Array, k: number): Uint8Array {
  const c = Uint8Array.from(d);
  const g = lay.resolveMarketGeometry(c, { parser: "x", strictLength: false });
  const off = g.slotOff(0) + g.layout.wrapperSlot.oracleProfile + aux.AUX_RENT_MARKER_PROFILE_OFF_V22;
  c[off] = 0b11; new DataView(c.buffer).setUint32(off + 1, k, true);
  return c;
}
const mPay = mks.find((m) => { try { return lay.resolveMarketGeometry(m.data, { parser: "x", strictLength: false }).slotCount >= 4; } catch { return false; } }) ?? mks[0];
const dPay = withPayeeMarker(mPay.data, 2);
{
  const { c, conn } = countingConn(byKey, mPay.prog);
  const [, pdas] = await (async () => { const c0 = pdaCount; const t = await aux.fetchCloseSlabAuxTailV22(conn, mPay.prog, mPay.key, { marketData: dPay }); return [t, pdaCount - c0]; })();
  const { c: c2, conn: conn2 } = countingConn(byKey, mPay.prog);
  const c0 = pdaCount; await cand.fetchCloseSlabAuxTailShared(conn2, mPay.prog, mPay.key, { marketData: dPay }); const pdas2 = pdaCount - c0;
  rpcRows.push({ label: `marker: ins+registry+2 payees, slotCount ${lay.resolveMarketGeometry(dPay, { parser: "x", strictLength: false }).slotCount}`, getAccountInfo: c.getAccountInfo, getMultipleAccountsInfo: c.getMultipleAccountsInfo, keysRequested: c.keys, pdaSearches: pdas, candPdaSearches: pdas2, candKeysRequested: c2.keys });
}
out.rpc = rpcRows;
// async timing: aux tail with the payee branch (mock conn, so pure CPU)
{
  const { conn } = countingConn(byKey, mPay.prog);
  const N = 200; const xs: number[] = []; const ys: number[] = [];
  for (let rd = 0; rd < 7; rd++) {
    let t0 = performance.now(); for (let i = 0; i < N; i++) await aux.fetchCloseSlabAuxTailV22(conn, mPay.prog, mPay.key, { marketData: dPay }); xs.push((performance.now() - t0) * 1e6 / N);
    t0 = performance.now(); for (let i = 0; i < N; i++) await cand.fetchCloseSlabAuxTailShared(conn, mPay.prog, mPay.key, { marketData: dPay }); ys.push((performance.now() - t0) * 1e6 / N);
  }
  xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
  r.fetchCloseSlabAuxTailV22_payeeMarker_cpu = { med: Math.round(xs[3]) }; r.cand_fetchCloseSlabAuxTail_payeeMarker_cpu = { med: Math.round(ys[3]) };
}
{ // devnet real markers: CPU of the plain path
  const { conn } = countingConn(byKey, null);
  const N = mks.length * 5; const xs: number[] = [];
  for (let rd = 0; rd < 7; rd++) { const t0 = performance.now(); for (let i = 0; i < N; i++) { const m = mks[i % mks.length]; try { await aux.fetchCloseSlabAuxTailV22(conn, m.prog, m.key, { marketData: m.data }); } catch { /* */ } } xs.push((performance.now() - t0) * 1e6 / N); }
  xs.sort((a, b) => a - b); r.fetchCloseSlabAuxTailV22_real_cpu = { med: Math.round(xs[3]) };
}

// ---------------------------------------------------------------- 10k synthetic resolve sweep
const tpl = okPfs.find((p) => p.wrapper === "5NGg") ?? okPfs[0];
const L = lay.resolvePortfolioLayout(tpl.data, { parser: "x" }).portfolio;
let seed = 0x1234567;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
function writeI128(d: Uint8Array, off: number, v: bigint) { let x = BigInt.asUintN(128, v); for (let i = 0; i < 16; i++) { d[off + i] = Number(x & 0xffn); x >>= 8n; } }
const batch: Uint8Array[] = [];
const keys: PublicKey[] = [];
for (let i = 0; i < 10000; i++) {
  const d = Uint8Array.from(tpl.data);
  for (let j = 0; j < L.legCount; j++) { const b = L.legsOff + j * L.legStride; d[b + L.leg.active] = 0; }
  const k = rnd() % 5; // 0..4 legs
  for (let j = 0; j < k; j++) {
    const b = L.legsOff + j * L.legStride;
    d[b + L.leg.active] = 1;
    new DataView(d.buffer).setUint32(b + L.leg.assetIndex, j, true);
    writeI128(d, b + L.leg.basisPosQ, (BigInt(rnd()) + 1n) * (rnd() & 1 ? 1n : -1n));
  }
  batch.push(d); keys.push(dummy(i % 250));
}
const ASSETS = 4;
function sweepTime(fn: () => void, rounds = 5) { fn(); const xs: number[] = []; for (let i = 0; i < rounds; i++) { const t0 = performance.now(); fn(); xs.push(performance.now() - t0); } xs.sort((a, b) => a - b); return { medMs: +xs[rounds >> 1].toFixed(1), minMs: +xs[0].toFixed(1), maxMs: +xs[rounds - 1].toFixed(1) }; }
r.sweep10k_perAsset_current = sweepTime(() => { for (let i = 0; i < batch.length; i++) for (let a = 0; a < ASSETS; a++) ML.planReduceOnlyExit(tpl.prog, owner, market, keys[i], batch[i], a); });
r.sweep10k_asset0_current = sweepTime(() => { for (let i = 0; i < batch.length; i++) ML.planReduceOnlyExit(tpl.prog, owner, market, keys[i], batch[i], 0); });
r.sweep10k_parseOnly_x4 = sweepTime(() => { for (let i = 0; i < batch.length; i++) for (let a = 0; a < ASSETS; a++) slab.parsePortfolioV17(batch[i]); });
r.sweep10k_buildIxOnly = sweepTime(() => { for (let i = 0; i < batch.length; i++) for (let a = 0; a < 2; a++) ML.buildRebalanceReduceIx({ programId: tpl.prog, owner, market, portfolio: keys[i], portfolioId: 1n, positionEpoch: 1n, assetIndex: a, reduceQ: 5n }); });
r.sweep10k_perAsset_lean = sweepTime(() => { for (let i = 0; i < batch.length; i++) for (let a = 0; a < ASSETS; a++) cand.planReduceOnlyExitLean(tpl.prog, owner, market, keys[i], batch[i], a); });
r.sweep10k_allLegs_oneParse = sweepTime(() => { for (let i = 0; i < batch.length; i++) cand.planReduceOnlyExitsAll(tpl.prog, owner, market, keys[i], batch[i]); });
r.sweep10k_asset0_lean = sweepTime(() => { for (let i = 0; i < batch.length; i++) cand.planReduceOnlyExitLean(tpl.prog, owner, market, keys[i], batch[i], 0); });

// ---------------------------------------------------------------- identity checks
function ixSig(ix: TransactionInstruction) { return ix.programId.toBase58() + "|" + ix.keys.map((k) => `${k.pubkey.toBase58()}:${+k.isSigner}${+k.isWritable}`).join(",") + "|" + Buffer.from(ix.data).toString("hex"); }
function planSig(f: () => any): string {
  try { const p = f(); if (p === null) return "null"; if (Array.isArray(p)) return JSON.stringify(p.map((x: any) => (Array.isArray(x) ? x.map(ixSig) : ixSig(x)))); return `${ixSig(p.ix)}#${p.reduceQ}#${p.side}`; }
  catch (e: any) { return `THROW ${e?.constructor?.name}: ${e?.message}`; }
}
const id: any = { reduceExit: { cases: 0, mismatches: 0, throwsCurrent: 0 }, allLegs: { cases: 0, mismatches: 0 }, close: { cases: 0, mismatches: 0, throws: 0 }, grace: { cases: 0, mismatches: 0, throws: 0 } };
const fuzzPf: Uint8Array[] = [];
for (const p of pfs) {
  fuzzPf.push(p.data, p.data.subarray(0, p.data.length - 1), p.data.subarray(0, 200), p.data.subarray(0, 600));
  for (let t = 0; t < 20; t++) { const c = Uint8Array.from(p.data); for (let q = 0; q < 8; q++) c[rnd() % c.length] = rnd() & 0xff; fuzzPf.push(c); }
  for (const cut of [L.legsOff + L.legStride * 3, L.legsOff + L.legStride * 3 + 40, p.data.length - 40]) fuzzPf.push(p.data.subarray(0, cut));
}
for (const d of [...fuzzPf, ...batch]) {
  for (let a = 0; a < 6; a++) {
    const x = planSig(() => ML.planReduceOnlyExit(tpl.prog, owner, market, tpl.key, d, a));
    const y = planSig(() => cand.planReduceOnlyExitLean(tpl.prog, owner, market, tpl.key, d, a));
    id.reduceExit.cases++; if (x.startsWith("THROW")) id.reduceExit.throwsCurrent++;
    if (x !== y) { id.reduceExit.mismatches++; if (id.reduceExit.mismatches < 4) console.log("MISMATCH", x.slice(0, 200), "\n   vs", y.slice(0, 200)); }
  }
  // all-legs helper == per-asset calls for every asset with an active leg (first match wins)
  let all: any; try { all = cand.planReduceOnlyExitsAll(tpl.prog, owner, market, tpl.key, d); } catch (e: any) { all = `THROW ${e?.constructor?.name}: ${e?.message}`; }
  if (typeof all === "string") { id.allLegs.cases++; if (planSig(() => ML.planReduceOnlyExit(tpl.prog, owner, market, tpl.key, d, 0)) !== all) id.allLegs.mismatches++; continue; }
  for (const [a, plan] of all as Map<number, any>) { id.allLegs.cases++; if (planSig(() => ML.planReduceOnlyExit(tpl.prog, owner, market, tpl.key, d, a)) !== planSig(() => plan)) id.allLegs.mismatches++; }
  for (let a = 0; a < 6; a++) if (!(all as Map<number, any>).has(a)) { id.allLegs.cases++; if (planSig(() => ML.planReduceOnlyExit(tpl.prog, owner, market, tpl.key, d, a)) !== "null") id.allLegs.mismatches++; }
}
const closeVariants = (a: CArgs): CArgs[] => [a, { ...a, feeBackingAtoms: 3n }, { ...a, feeBackingAtoms: 0n }, { ...a, feeBackingAtoms: -1n }, { ...a, hasLpVault: true }, { ...a, payeeGraceOver: true },
  { ...a, tokenProgram: dummy(5) }, { ...a, residueEscheatDest: dummy(6) }, { ...a, protocolFee: undefined }, { ...a, creatorFees: [{ assetIndex: 1, route: "AdminSigned", owed: 9n, authorityEpoch: 0n }] },
  { ...a, creatorFees: [{ assetIndex: 2, route: "Payee", owed: 9n, authorityEpoch: 0n }] }, { ...a, creatorFees: [{ assetIndex: 2, route: "Payee", owed: 9n, authorityEpoch: 0n, payee: dummy(7), vaultMint, amount: 0n }] },
  { ...a, secondaryCollateral: { vault: dummy(8), destAta: dummy(9) }, auxAccounts: [{ pubkey: dummy(10), isSigner: true, isWritable: false }] }];
for (const a of [...realArgs, ...heavyArgs, ...graceArgs]) for (const v of closeVariants(a)) {
  const x = planSig(() => ML.planCloseSlabAttempt(v)); const y = planSig(() => cand.planCloseSlabAttemptShared(v));
  id.close.cases++; if (x.startsWith("THROW")) id.close.throws++; if (x !== y) { id.close.mismatches++; if (id.close.mismatches < 4) console.log("CLOSE MISMATCH", x.slice(0, 160), "\n   vs", y.slice(0, 160)); }
  const g1 = planSig(() => ML.planPayeeGraceCloseSequenceV22(v)); const g2 = planSig(() => cand.planPayeeGraceCloseSequenceShared(v));
  id.grace.cases++; if (g1.startsWith("THROW")) id.grace.throws++; if (g1 !== g2) { id.grace.mismatches++; if (id.grace.mismatches < 4) console.log("GRACE MISMATCH", g1.slice(0, 160), "\n   vs", g2.slice(0, 160)); }
}
// aux tail identity: every real market x marker variants x payee-present patterns
id.aux = { cases: 0, mismatches: 0 };
for (const m of mks) for (const k of [-1, 0, 1, 2, 3]) for (const own of [null, m.prog, dummy(3)]) {
  let d: Uint8Array; try { d = k < 0 ? m.data : withPayeeMarker(m.data, k); } catch { continue; }
  const sig = async (f: any) => { try { const t = await f(); return JSON.stringify({ m: t.metas.map((x: any) => x.pubkey.toBase58() + x.isWritable + x.isSigner), mk: t.marker, miss: t.missingCreatorFeePayees }); } catch (e: any) { return "THROW " + e.message; } };
  const { conn: c1, c: n1 } = countingConn(byKey, own); const { conn: c2, c: n2 } = countingConn(byKey, own);
  const x = await sig(() => aux.fetchCloseSlabAuxTailV22(c1, m.prog, m.key, { marketData: d }));
  const y = await sig(() => cand.fetchCloseSlabAuxTailShared(c2, m.prog, m.key, { marketData: d }));
  id.aux.cases++; if (x !== y || n1.keys !== n2.keys || n1.getMultipleAccountsInfo !== n2.getMultipleAccountsInfo) id.aux.mismatches++;
}
out.identity = id;
out.loadEnd = loadavg()[0];
console.log(JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1));
if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1));
