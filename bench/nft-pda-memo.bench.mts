// deriveNftPda memo policy bench (perf report J-20261210-SDK-PERF-REPORT-NFTPDAMEMOCLEAR).
// Standalone tsx script, not a vitest bench, so each run gets a fresh cache and exact timings.
// Usage: node --expose-gc --import tsx bench/nft-pda-memo.bench.mts <devnet-keys.json> [reps=5] [sizes=5000,20000]
//
// Policies (all 4096 entries, same key string as src/abi/nft.ts memoPda):
//   clear  - current code: Map, clear() when size reaches 4096
//   lru    - Map, delete+re-set on hit, evict oldest (first) key when full
//   gen2   - two Maps: cur fills to 4096 then becomes old; lookups check cur then old (promote on old hit).
//            Holds up to 8192 entries.
//   gen2h  - gen2 with 2048 per generation (same 4096 total resident cap as clear/lru)
//   none   - no cache (findProgramAddressSync each call), reference
// Workloads over N real-mix keys (devnet portfolio pubkeys x market ids):
//   scan1  - every key once (cold indexer scan)
//   scan2  - two full scans back to back (indexer re-poll), whole thing timed
//   triple - each key derived 3x in a row (app: list row + mint/burn ix + display)
import { PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { deriveNftPda, NFT_PROGRAM_ID } from "../src/abi/nft.ts";

type Res = [PublicKey, number];
interface Cache { get(k: string): Res | undefined; set(k: string, v: Res): void; size(): number }
const MAX = 4096;

function clearCache(): Cache {
  const m = new Map<string, Res>();
  return { get: (k) => m.get(k), set: (k, v) => { if (m.size >= MAX) m.clear(); m.set(k, v); }, size: () => m.size };
}
function lruCache(): Cache {
  const m = new Map<string, Res>();
  return {
    get: (k) => { const v = m.get(k); if (v) { m.delete(k); m.set(k, v); } return v; },
    set: (k, v) => { if (m.size >= MAX) m.delete(m.keys().next().value as string); m.set(k, v); },
    size: () => m.size,
  };
}
function gen2Cache(max = MAX): Cache {
  let cur = new Map<string, Res>();
  let old = new Map<string, Res>();
  const put = (k: string, v: Res) => { if (cur.size >= max) { old = cur; cur = new Map(); } cur.set(k, v); };
  return {
    get: (k) => { let v = cur.get(k); if (v) return v; v = old.get(k); if (v) put(k, v); return v; },
    set: put,
    size: () => cur.size + old.size,
  };
}
function noCache(): Cache { return { get: () => undefined, set: () => {}, size: () => 0 }; }

const TEXT = new TextEncoder();
function u64(v: bigint): Uint8Array { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, v, true); return b; }
// Mirrors src/abi/nft.ts memoPda + deriveNftPda exactly except the cache object.
function makeDerive(c: Cache, counters: { miss: number }) {
  return (portfolio: PublicKey, marketId: bigint, programId: PublicKey = NFT_PROGRAM_ID): Res => {
    const a = portfolio.toBytes();
    const b = u64(marketId);
    const key = "n" + String.fromCharCode(...programId.toBytes()) + String.fromCharCode(...a) + String.fromCharCode(...b);
    const hit = c.get(key);
    if (hit) return [hit[0], hit[1]];
    counters.miss++;
    const res = PublicKey.findProgramAddressSync([TEXT.encode("position_nft"), a, b], programId);
    c.set(key, res);
    return [res[0], res[1]];
  };
}

const POLICIES: Record<string, () => Cache> = { clear: clearCache, lru: lruCache, gen2: () => gen2Cache(MAX), gen2h: () => gen2Cache(MAX / 2), none: noCache };
const keysPath = process.argv[2] ?? "reports/nft-pda-memo/devnet-keys.json";
const REPS = Number(process.argv[3] ?? 5);
const SIZES = (process.argv[4] ?? "5000,20000").split(",").map(Number);
const POL = (process.env.POLICIES ?? "clear,lru,gen2,gen2h").split(",");
const WL = (process.env.WORKLOADS ?? "scan1,scan2,triple").split(",");
const raw = JSON.parse(readFileSync(keysPath, "utf8"));
const portfolios: PublicKey[] = [
  ...new Set<string>([...raw.nft.map((n: any) => n.portfolio), ...raw.portfolios.map((p: any) => p.addr)]),
].map((s) => new PublicKey(s));
// Real NFT (portfolio, marketId) pairs first, then every real portfolio x market id 1..K (devnet NFTs all have id 1).
function keySet(n: number): [PublicKey, bigint][] {
  const out: [PublicKey, bigint][] = raw.nft.map((x: any) => [new PublicKey(x.portfolio), BigInt(x.marketId)]);
  const seen = new Set(out.map(([p, m]) => p.toBase58() + m));
  for (let m = 1n; out.length < n; m++) for (const p of portfolios) {
    if (out.length >= n) break;
    const id = p.toBase58() + m; if (seen.has(id)) continue; seen.add(id); out.push([p, m]);
  }
  return out;
}
function seq(keys: [PublicKey, bigint][], wl: string): [PublicKey, bigint][] {
  if (wl === "scan1") return keys;
  if (wl === "scan2") return [...keys, ...keys];
  if (wl === "triple") return keys.flatMap((k) => [k, k, k]);
  throw new Error(wl);
}
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const gc = (globalThis as any).gc as (() => void) | undefined;

// ---- 1. identity: every policy vs raw findProgramAddressSync vs src deriveNftPda, all keys, all workloads
const maxN = Math.max(...SIZES);
const all = keySet(maxN);
const MEM = !!process.env.MEM_POLICY;
const t0 = performance.now();
const truth = (MEM ? [] : all).map(([p, m]) => {
  const [k, b] = PublicKey.findProgramAddressSync([TEXT.encode("position_nft"), p.toBytes(), u64(m)], NFT_PROGRAM_ID);
  return k.toBase58() + ":" + b;
});
const coldMsPerDerive = (performance.now() - t0) / all.length;
const truthMap = new Map(all.map(([p, m], i) => [p.toBase58() + ":" + m, truth[i]]));
let idChecks = 0, idFail = 0;
if (!MEM) for (const [i, [p, m]] of all.entries()) { const [k, b] = deriveNftPda(p, m); idChecks++; if (k.toBase58() + ":" + b !== truth[i]) idFail++; }
if (!MEM) for (const pol of ["clear", "lru", "gen2", "gen2h"]) for (const wl of ["scan1", "scan2", "triple"]) for (const n of SIZES) {
  const d = makeDerive(POLICIES[pol](), { miss: 0 });
  for (const [p, m] of seq(all.slice(0, n), wl)) {
    const [k, b] = d(p, m); idChecks++;
    if (k.toBase58() + ":" + b !== truthMap.get(p.toBase58() + ":" + m)) idFail++;
  }
}
if (!MEM) console.log(JSON.stringify({ phase: "identity", keys: all.length, uniquePortfolios: portfolios.length, realNftPairs: raw.nft.length, checks: idChecks, mismatches: idFail, coldMsPerDeriveSinglePass: +coldMsPerDerive.toFixed(4) }));

// ---- 2. per-derive cost cold vs hit (clear cache, 4000 keys so nothing is evicted)
if (!MEM) {
  const ks = all.slice(0, 4000);
  const cold: number[] = [], hit: number[] = [];
  for (let r = 0; r < REPS; r++) {
    const d = makeDerive(clearCache(), { miss: 0 });
    let t = performance.now(); for (const [p, m] of ks) d(p, m); cold.push((performance.now() - t) * 1000 / ks.length);
    t = performance.now(); for (const [p, m] of ks) d(p, m); hit.push((performance.now() - t) * 1000 / ks.length);
  }
  // bump distribution: number of findProgramAddress attempts = 256 - bump
  const attempts = truth.map((s) => 256 - Number(s.split(":")[1]));
  const meanAttempts = attempts.reduce((a, b) => a + b, 0) / attempts.length;
  console.log(JSON.stringify({ phase: "cost", usPerDeriveCold: cold.map((x) => +x.toFixed(2)), usPerDeriveHit: hit.map((x) => +x.toFixed(3)), medianColdUs: +median(cold).toFixed(2), medianHitUs: +median(hit).toFixed(3), meanBumpAttempts: +meanAttempts.toFixed(3), maxBumpAttempts: Math.max(...attempts) }));
}

// ---- 3. scans: interleaved rounds (policy order rotates) so load drift hits all policies alike
if (!MEM) for (const n of SIZES) for (const wl of WL) {
  const s = seq(all.slice(0, n), wl);
  const times: Record<string, number[]> = {}, misses: Record<string, number> = {};
  for (let r = 0; r < REPS; r++) {
    const order = POL.slice(r % POL.length).concat(POL.slice(0, r % POL.length));
    for (const pol of order) {
      const c = { miss: 0 }; const d = makeDerive(POLICIES[pol](), c);
      const t = performance.now(); for (const [p, m] of s) d(p, m); const ms = performance.now() - t;
      (times[pol] ??= []).push(ms); misses[pol] = c.miss;
    }
  }
  const row: any = { phase: "scan", n, workload: wl, calls: s.length };
  for (const pol of POL) row[pol] = { medianMs: +median(times[pol]).toFixed(1), runsMs: times[pol].map((x) => +x.toFixed(0)), misses: misses[pol], hitRate: +(1 - misses[pol] / s.length).toFixed(4) };
  console.log(JSON.stringify(row));
}

// ---- 4. memory: retained heap of a full cache (after scan1 of maxN keys)
// Run in a fresh process per policy with MEM_POLICY=clear|lru|gen2|gen2h for clean numbers.
// Fill = 8191 distinct keys: clear peaks at 4096 (holds 4095 after), lru holds 4096, gen2 holds 8191.
// Peak resident entries over a long scan: clear 4096, lru 4096, gen2 8192.
if (gc && process.env.MEM_POLICY) {
  const pol = process.env.MEM_POLICY;
  const holder: Cache[] = [];
  gc(); gc(); const before = process.memoryUsage().heapUsed;
  const c = POLICIES[pol](); holder.push(c);
  const d = makeDerive(c, { miss: 0 });
  for (const [p, m] of all.slice(0, 8191)) d(p, m);
  gc(); gc(); const after = process.memoryUsage().heapUsed;
  console.log(JSON.stringify({ phase: "memory", policy: pol, entries: holder[0].size(), retainedKB: Math.round((after - before) / 1024), bytesPerEntry: Math.round((after - before) / Math.max(1, holder[0].size())) }));
}
