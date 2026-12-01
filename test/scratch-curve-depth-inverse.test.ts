// SCRATCH (not committed): property sweep of curveDepthForLeverageX100 (the depth-for-leverage inverse).
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  curveAnchors,
  curveDepthForLeverageX100,
  curveU64,
  log2Q16,
  tierLeverage,
  tierThresholdsE6,
  TIER_THRESHOLD_FLOOR_USD,
} from "../src/abi/growth-v19.js";

const U64_MAX = (1n << 64n) - 1n;
type T3 = [bigint, bigint, bigint];
type L4 = [number, number, number, number];

// mulberry32
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Independent oracle: segment-wise closed form for the needed num, then the smallest d in the segment whose log2Q16 reaches it. */
function oracle(want: bigint, th: T3, t: [bigint, bigint, bigint, bigint]): bigint | null {
  if (t[0] >= want) return 0n;
  const a = curveAnchors(th);
  const met = (x: bigint) => x !== U64_MAX && x !== 0n;
  // walk segments 1..4 in depth order; each segment starts at its anchor (only valid when anchors are met / rising).
  for (let seg = 1; seg <= 4; seg++) {
    const start = a[seg - 1] as bigint;
    if (!met(start)) continue;
    if (seg === 4) return t[3] >= want ? start : null;
    const lo = t[seg - 1] as bigint;
    const hi = t[seg] as bigint;
    const end = a[seg] as bigint;
    if (lo >= want) return start;
    if (!met(end) || end <= start || hi === lo) {
      if (!met(end)) return null; // flat to u64::MAX at lo < want
      continue;
    }
    if (hi < want) continue;
    // need lo + floor((hi-lo)*num/den) >= want  <=>  num >= ceil((want-lo)*den/(hi-lo))
    const llo = BigInt(log2Q16(start)!);
    const den = BigInt(log2Q16(end)!) - llo;
    if (den === 0n) continue; // equal log2 anchors: curvePos den 0, flat at lo
    const need = ((want - lo) * den + (hi - lo) - 1n) / (hi - lo);
    // smallest d in [start, end] with log2Q16(d) - llo >= need (log2Q16 monotone); at d = end the next segment starts at t[seg] >= want.
    let L = start - 1n;
    let H = end;
    while (H - L > 1n) {
      const m = L + (H - L) / 2n;
      if (BigInt(log2Q16(m)!) - llo >= need) H = m;
      else L = m;
    }
    return H;
  }
  return null;
}

function genCase(r: () => number): { th: T3; lt: L4; label: string } {
  const pick = r();
  let th: T3;
  if (pick < 0.15) {
    // small raw atoms (unit-test style), strictly rising, T1 may be < 4
    const t1 = BigInt(1 + Math.floor(r() * 50_000));
    const t2 = t1 + 1n + BigInt(Math.floor(r() * 500_000));
    const t3 = t2 + 1n + BigInt(Math.floor(r() * 5_000_000));
    th = [t1, t2, t3];
  } else {
    // wrapper-valid: whole tokens >= floors, strictly rising, u32; decimals 0..12 (may saturate at u64::MAX)
    const dec = Math.floor(r() * 13);
    const span = r() < 0.5 ? 1_000_000 : 0xffff_ffff;
    const t1 = TIER_THRESHOLD_FLOOR_USD[0] + Math.floor(r() * span);
    const t2 = Math.max(t1 + 1, TIER_THRESHOLD_FLOOR_USD[1]) + Math.floor(r() * span);
    const t3 = Math.max(t2 + 1, TIER_THRESHOLD_FLOOR_USD[2]) + Math.floor(r() * span);
    const cl = (v: number) => Math.min(v, 0xffff_ffff);
    th = tierThresholdsE6([cl(t1), cl(t2), cl(t3)], dec);
  }
  const lTier = 1 + Math.floor(r() * 0xffff);
  const launch = 1 + Math.floor(r() * 0xffff);
  const st = (): number => (r() < 0.2 ? 0 : Math.floor(r() * 0xffff));
  const lt = tierLeverage([st(), st(), st()], launch, lTier);
  return { th, lt, label: pick < 0.15 ? "raw" : "tokens" };
}

describe("scratch: curveDepthForLeverageX100 property", () => {
  it("50,000 seeded tuples + edges", () => {
    const r = rng(0xc0ffee);
    const bad: unknown[] = [];
    let n = 0, nulls = 0, zeros = 0, interior = 0, monoChecks = 0;
    const s = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));
    const check = (target: number, th: T3, lt: L4, kind: string) => {
      n++;
      const t: [bigint, bigint, bigint, bigint] = [BigInt(lt[0]), BigInt(lt[1]), BigInt(lt[2]), BigInt(lt[3])];
      const want = BigInt(target);
      const d = curveDepthForLeverageX100(target, th, lt);
      const maxCurve = curveU64(U64_MAX, th, t);
      const o = oracle(want, th, t);
      if (d !== o) bad.push({ why: "oracle", kind, target, th, lt, d, o });
      if (d === null) {
        nulls++;
        if (maxCurve >= want) bad.push({ why: "null-but-reachable", kind, target, th, lt });
        // anchors too (in case curve is non-monotone)
        for (const x of curveAnchors(th)) if (x > 0n && curveU64(x, th, t) >= want) bad.push({ why: "null-but-anchor-reaches", kind, target, th, lt, x });
      } else {
        if (d === 0n) zeros++; else interior++;
        if (curveU64(d, th, t) < want) bad.push({ why: "not-reached", kind, target, th, lt, d });
        if (d > 0n && curveU64(d - 1n, th, t) >= want) bad.push({ why: "not-minimal", kind, target, th, lt, d });
        // local monotonicity of the curve around d (non-monotone curve would break the binary search)
        for (const k of [2n, 3n, 10n, 1000n]) if (d > k && curveU64(d - k, th, t) >= want) bad.push({ why: "not-minimal-far", kind, target, th, lt, d, k });
      }
      // monotone in target
      const d1 = curveDepthForLeverageX100(target + 1, th, lt);
      monoChecks++;
      if (d !== null && d1 !== null && d1 < d) bad.push({ why: "non-monotone", kind, target, th, lt, d, d1 });
      if (d === null && d1 !== null) bad.push({ why: "null-then-nonnull", kind, target, th, lt, d1 });
    };
    for (let i = 0; i < 50_000; i++) {
      const { th, lt } = genCase(r);
      const lo = lt[0], hi = lt[3];
      const u = r();
      let target: number;
      if (u < 0.6) target = lo + Math.floor(r() * (hi - lo + 1)); // in table range
      else if (u < 0.7) target = lt[Math.floor(r() * 4)] as number; // at an anchor value
      else if (u < 0.8) { const k = Math.floor(r() * 3); target = Math.floor(((lt[k] as number) + (lt[k + 1] as number)) / 2) + (r() < 0.5 ? 1 : 0); } // between
      else if (u < 0.9) target = hi + 1 + Math.floor(r() * 100); // above max
      else target = Math.max(0, lo - Math.floor(r() * 100)); // at/below launch
      check(target, th, lt, "random");
      if (i % 50 === 0) {
        // full edge set for this tuple
        for (const v of lt) { check(v, th, lt, "anchor"); check(v + 1, th, lt, "anchor+1"); if (v > 0) check(v - 1, th, lt, "anchor-1"); }
        check(hi + 1, th, lt, "above-max");
        check(0, th, lt, "zero");
      }
    }
    // fixed edges: defaults, saturated thresholds
    const fixed: Array<[T3, L4]> = [
      [tierThresholdsE6([0, 0, 0]), [500, 500, 1_000, 2_000]],
      [[25_000n, 100_000n, 500_000n], [500, 500, 1_000, 2_000]],
      [tierThresholdsE6([0xffff_fffd, 0xffff_fffe, 0xffff_ffff], 12), [100, 200, 300, 400]],
      [tierThresholdsE6([5_000, 0xffff_fffe, 0xffff_ffff], 9), [100, 200, 300, 400]],
      [[1n, 2n, 3n], [100, 200, 300, 400]],
      [[3n, 4n, 5n], [100, 100, 100, 100]],
      [[U64_MAX / 4n, U64_MAX / 2n, U64_MAX - 1n], [1, 2, 3, 65_535]],
    ];
    for (const [th, lt] of fixed) for (let tg = 0; tg <= lt[3] + 2; tg += Math.max(1, Math.floor(lt[3] / 400))) check(tg, th, lt, "fixed");
    writeFileSync("/tmp/cdi-scratch-result.json", s({ n, nulls, zeros, interior, monoChecks, badCount: bad.length, bad: bad.slice(0, 50) }));
    expect(bad).toEqual([]);
  }, 600_000);

  it("curveU64 is non-decreasing in depth (the binary search's precondition): 5,000 tuples x 64 sorted depths + anchor neighbourhoods", () => {
    const r = rng(0xbeef);
    const bad: unknown[] = [];
    let pairs = 0;
    for (let i = 0; i < 5_000; i++) {
      const { th, lt } = genCase(r);
      const t: [bigint, bigint, bigint, bigint] = [BigInt(lt[0]), BigInt(lt[1]), BigInt(lt[2]), BigInt(lt[3])];
      const ds: bigint[] = [0n, 1n, U64_MAX - 1n, U64_MAX];
      for (const a of curveAnchors(th)) for (const k of [-2n, -1n, 0n, 1n, 2n]) { const x = a + k; if (x >= 0n && x <= U64_MAX) ds.push(x); }
      const top = th[2] < U64_MAX / 2n ? th[2] * 2n : U64_MAX;
      for (let j = 0; j < 64; j++) ds.push((top * BigInt(Math.floor(r() * 2 ** 30))) >> 30n);
      ds.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      let prev = -1n;
      for (const d of ds) { const v = curveU64(d, th, t); pairs++; if (v < prev) bad.push({ th: th.map(String), lt, d: String(d), v: String(v), prev: String(prev) }); prev = v; }
    }
    writeFileSync("/tmp/cdi-scratch-mono.json", JSON.stringify({ pairs, badCount: bad.length, bad: bad.slice(0, 20) }));
    expect(bad).toEqual([]);
  }, 600_000);
});
