// Estimate only: speed and accuracy of a closed-form float pow vs the SDK's exact Meteora price,
// on the bench's cold set (binStep 1..10_000) and hot set (1..400).
// Usage: node --import tsx scratch-dexo/closedform.mts [calls=1000000]
import { computeDexSpotPriceE6 } from "../src/solana/dex-oracle.js";

const CALLS = Number(process.argv[2] ?? 1_000_000);
let s = 0x9e3779b9;
const u32 = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
const int = (lo: number, hi: number) => lo + (u32() % (hi - lo + 1));
const fill = (b: Uint8Array) => { for (let i = 0; i < b.length; i++) b[i] = u32() & 0xff; };

interface C { pool: Uint8Array; d: { base: number; quote: number }; step: number; id: number }
function set(maxStep: number): C[] {
  const cs: C[] = [];
  while (cs.length < 1024) {
    const pool = new Uint8Array(904);
    fill(pool);
    const step = int(1, maxStep);
    const maxId = Math.min(500_000, Math.floor(30 / Math.log10(1 + step / 10_000)));
    const id = int(-maxId, maxId);
    const dv = new DataView(pool.buffer);
    dv.setUint16(73, step, true); dv.setUint16(80, step, true); dv.setInt32(76, id, true);
    const d = { base: int(0, 12), quote: int(0, 12) };
    try { computeDexSpotPriceE6("meteora-dlmm", pool, undefined, d); cs.push({ pool, d, step, id }); } catch { /* redraw */ }
  }
  return cs;
}
// Closed form in float64: price_e6 = (1 + step/1e4)^id * 10^(base-quote) * 1e6, via exp/log.
const closed = (c: C) => Math.floor(Math.exp(c.id * Math.log1p(c.step / 10_000)) * 10 ** (c.d.base - c.d.quote + 6));

for (const [name, cs] of [["hot 1..400", set(400)], ["cold 1..10000", set(10_000)]] as const) {
  let exact = 0, maxRel = 0, nonzero = 0;
  for (const c of cs) {
    const e = computeDexSpotPriceE6("meteora-dlmm", c.pool, undefined, c.d);
    const f = closed(c);
    if (BigInt(f) === e) exact++;
    if (e >= 1_000_000n) { nonzero++; maxRel = Math.max(maxRel, Math.abs(f - Number(e)) / Number(e)); }
  }
  const time = (fn: (c: C) => unknown) => {
    for (let i = 0; i < 50_000; i++) fn(cs[i & 1023]);
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < CALLS; i++) fn(cs[i & 1023]);
    return Number(process.hrtime.bigint() - t0) / CALLS;
  };
  const tExact = time((c) => computeDexSpotPriceE6("meteora-dlmm", c.pool, undefined, c.d));
  const tClosed = time(closed);
  console.log(`${name.padEnd(14)} exact-equal ${exact}/1024  max rel err (price>=1) ${maxRel.toExponential(2)} over ${nonzero}  sdk ${tExact.toFixed(0)} ns  closed-form ${tClosed.toFixed(0)} ns`);
}
