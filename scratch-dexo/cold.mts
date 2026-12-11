// Cold-path-only driver: same seeded meteora(10_000) pool set as bench/dex-oracle.bench.ts.
// Usage: node [--cpu-prof] --import tsx scratch-dexo/cold.mts [calls=2000000] [maxStep=10000]
// DEXO_MOD=../src/solana/dex-oracle-cache2048.scratch.ts swaps in a patched copy.
const { computeDexSpotPriceE6 } = (await import(process.env.DEXO_MOD ?? "../src/solana/dex-oracle.js")) as typeof import("../src/solana/dex-oracle.js");

const CALLS = Number(process.argv[2] ?? 2_000_000);
const MAX_STEP = Number(process.argv[3] ?? 10_000);
const POOL = 1024;
let s = 0x9e3779b9;
const u32 = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
const int = (lo: number, hi: number) => lo + (u32() % (hi - lo + 1));
const fill = (b: Uint8Array) => { for (let i = 0; i < b.length; i++) b[i] = u32() & 0xff; };

// Burn the same draws the bench makes before its cold set (pumpswap/raydium/hot sets) is not needed:
// the distribution, not the exact seed, decides hit/miss. Steps are uniform 1..MAX_STEP.
const cs: { pool: Uint8Array; d: { base: number; quote: number }; step: number }[] = [];
while (cs.length < POOL) {
  const pool = new Uint8Array(904);
  fill(pool);
  const step = int(1, MAX_STEP);
  const maxId = Math.min(500_000, Math.floor(30 / Math.log10(1 + step / 10_000)));
  const dv = new DataView(pool.buffer);
  dv.setUint16(73, step, true);
  dv.setUint16(80, step, true);
  dv.setInt32(76, int(-maxId, maxId), true);
  const d = { base: int(0, 12), quote: int(0, 12) };
  try { computeDexSpotPriceE6("meteora-dlmm", pool, undefined, d); cs.push({ pool, d, step }); } catch { /* redraw */ }
}
console.log(`distinct binSteps in set: ${new Set(cs.map((c) => c.step)).size}`);
let sink = 0n;
const c0 = process.cpuUsage(); const t0 = process.hrtime.bigint();
for (let i = 0; i < CALLS; i++) {
  const c = cs[i % POOL];
  sink ^= computeDexSpotPriceE6("meteora-dlmm", c.pool, undefined, c.d);
}
const ns = Number(process.hrtime.bigint() - t0); const cu = process.cpuUsage(c0); const cpuNs = (cu.user + cu.system) * 1000;
console.log(`calls ${CALLS}  mean ${(ns / CALLS).toFixed(0)} ns/call  cpu ${(cpuNs / CALLS).toFixed(0)} ns/call  ${Math.round(CALLS / (ns / 1e9)).toLocaleString()} ops/s  sink ${sink & 1n}`);
