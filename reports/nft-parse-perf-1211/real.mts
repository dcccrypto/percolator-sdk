// Parse real devnet PositionNft accounts with the SDK; timing, pages, retained heap per parse.
// Usage: node --expose-gc --import tsx reports/nft-parse-perf-1211/real.mts /tmp/nftbench/raw.json [mode]
//   mode = all (default) | prof (hot loop only, for --cpu-prof)
import { readFileSync } from "node:fs";
import { parsePositionNftAccount } from "../../src/abi/nft.js";

const raw = JSON.parse(readFileSync(process.argv[2] ?? "/tmp/nftbench/raw.json", "utf8"));
const mode = process.argv[3] ?? "all";
const MAGIC_HEX = "0054464e43524550";
const real: { pubkey: string; data: Uint8Array; prog: string }[] = [];
let nonNft = 0;
for (const p of raw.programs) for (const a of p.accounts) {
  const d = new Uint8Array(Buffer.from(a.data, "base64"));
  if (Buffer.from(d.subarray(0, 8)).toString("hex") !== MAGIC_HEX) { nonNft++; continue; }
  real.push({ pubkey: a.pubkey, data: d, prog: p.label });
}

// Synthetic v3 (239 B) built from a real legacy account: same bytes, version 3, tail filled. Only used
// because the v2.2 program owns 0 accounts, so a v3 page cannot be measured on live data.
function toV3(d: Uint8Array, seed: number): Uint8Array {
  const o = new Uint8Array(239);
  o.set(d.subarray(0, 199));
  o[8] = 3;
  for (let i = 199; i < 239; i++) o[i] = (i * 13 + seed) & 0xff;
  return o;
}

const ns = () => Number(process.hrtime.bigint());
const pct = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

if (mode === "prof") {
  const page = Array.from({ length: 1000 }, (_, i) => (i % 2 ? toV3(real[i % real.length].data, i) : real[i % real.length].data));
  let sink = 0;
  const t0 = ns();
  while (ns() - t0 < 8e9) for (let i = 0; i < page.length; i++) sink += parsePositionNftAccount(page[i]).assetIndex;
  console.log("sink", sink);
  process.exit(0);
}

console.log(`fetched ${raw.at} slot ${raw.slot}`);
for (const p of raw.programs) console.log(`  ${p.label} ${p.pid}: ${p.accounts.length} accounts`);
console.log(`PositionNft accounts: ${real.length} (non-NFT skipped: ${nonNft}); lens ${[...new Set(real.map((r) => r.data.length))]}`);

// 1) Cold: first-ever parse of each real account in this process (what a fresh indexer/app tab pays).
const cold: number[] = [];
let errors = 0;
const tCold0 = ns();
for (const r of real) {
  const t = ns();
  try { parsePositionNftAccount(r.data); } catch (e) { errors++; console.log("DECODE ERROR", r.pubkey, String(e)); }
  cold.push(ns() - t);
}
const tCold = ns() - tCold0;
console.log(`cold: total ${(tCold / 1e6).toFixed(3)} ms for ${real.length}; per-account ${cold.map((x) => (x / 1e3).toFixed(1) + "us").join(" ")}; errors ${errors}`);

// 2) Warm per-account: 2000 interleaved rounds, each account timed individually.
for (let w = 0; w < 20000; w++) parsePositionNftAccount(real[w % real.length].data);
const per: number[] = [];
for (let round = 0; round < 2000; round++) for (const r of real) { const t = ns(); parsePositionNftAccount(r.data); per.push(ns() - t); }
console.log(`warm per-account (n=${per.length}): p50 ${pct(per, 0.5)} ns  p95 ${pct(per, 0.95)} ns  p99 ${pct(per, 0.99)} ns`);
// hrtime call overhead, to subtract mentally
const oh: number[] = [];
for (let i = 0; i < 16000; i++) { const t = ns(); oh.push(ns() - t); }
console.log(`hrtime overhead p50 ${pct(oh, 0.5)} ns`);

// 3) Pages of 100 / 1000: legacy (real bytes cycled) and v3 (synthetic from real), median of 31 runs, interleaved.
const pages: Record<string, Uint8Array[]> = {};
for (const n of [100, 1000]) {
  pages[`legacy${n}`] = Array.from({ length: n }, (_, i) => real[i % real.length].data);
  pages[`v3_${n}`] = Array.from({ length: n }, (_, i) => toV3(real[i % real.length].data, i));
  pages[`b64v3_${n}`] = pages[`v3_${n}`]; // with base64 decode, as an RPC JSON client sees it
}
const b64: Record<string, string[]> = {};
for (const n of [100, 1000]) b64[n] = pages[`v3_${n}`].map((d) => Buffer.from(d).toString("base64"));
const res: Record<string, number[]> = {};
for (const k of Object.keys(pages)) res[k] = [];
for (let round = 0; round < 31; round++) {
  for (const k of Object.keys(pages)) {
    const pg = pages[k];
    if (k.startsWith("b64")) {
      const n = pg.length; const src = b64[n];
      const t = ns();
      for (let i = 0; i < n; i++) parsePositionNftAccount(Buffer.from(src[i], "base64"));
      res[k].push(ns() - t);
    } else {
      const t = ns();
      for (let i = 0; i < pg.length; i++) parsePositionNftAccount(pg[i]);
      res[k].push(ns() - t);
    }
  }
}
for (const k of Object.keys(res)) {
  const n = pages[k].length;
  console.log(`page ${k}: median ${(pct(res[k], 0.5) / 1e6).toFixed(3)} ms  p95 ${(pct(res[k], 0.95) / 1e6).toFixed(3)} ms  (${(pct(res[k], 0.5) / n).toFixed(0)} ns/parse)`);
}

// 4) Retained heap per parse (results kept alive), --expose-gc.
const g = (globalThis as any).gc as (() => void) | undefined;
if (!g) console.log("no gc: run with --expose-gc");
else {
  for (const [label, src] of [["legacy", pages.legacy1000], ["v3", pages.v3_1000]] as const) {
    const N = 50000;
    const keep: unknown[] = new Array(N);
    g(); g();
    const h0 = process.memoryUsage().heapUsed;
    for (let i = 0; i < N; i++) keep[i] = parsePositionNftAccount(src[i % src.length]);
    g(); g();
    const h1 = process.memoryUsage().heapUsed;
    console.log(`retained heap per parse (${label}, N=${N}): ${((h1 - h0) / N).toFixed(0)} B`);
    keep.length = 0;
  }
  // Allocation rate (garbage included): heap delta with GC suppressed as much as possible over a short burst.
  for (const [label, src] of [["legacy", pages.legacy1000], ["v3", pages.v3_1000]] as const) {
    g(); g();
    const h0 = process.memoryUsage().heapUsed;
    const N = 2000;
    let s = 0;
    for (let i = 0; i < N; i++) s += parsePositionNftAccount(src[i % src.length]).assetIndex;
    const h1 = process.memoryUsage().heapUsed;
    console.log(`allocated (incl. garbage) per parse (${label}, N=${N}, no gc between): ${((h1 - h0) / N).toFixed(0)} B  [sink ${s & 1}]`);
  }
}
