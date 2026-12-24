/**
 * Differential test: the venue tier that picks a market's max leverage, SDK vs Rust.
 *
 * SDK: src/abi/growth-v19.ts (feat/v22-sdk-growth @ 6ab989c4) tierThresholdsE6 :1133, depthTierFor :1154,
 * attestedMaxTierEff :1164, venueTier :1183, combinedTier :1259, tierLeverage :1276 (+ lTableX100).
 *
 * Rust: percolator-prog `feat/v22-rc23-2026-10-22` @ c7442467, src/growth_v19.rs (read with `git show`, no cargo).
 * The helpers below (`rs*`) are line-by-line ports with u8 / u32 / u16 / u64 domains made explicit:
 *
 *   :1137 TIER_THRESHOLD_DEFAULT_USD = [25_000, 100_000, 500_000]
 *   :1140 TIER_LEVERAGE_DEFAULT_X100 = [500, 1_000, 2_000]
 *   :1142 ATTESTED_MAX_TIER_DEFAULT = 1;  :1144 MAX_TIER = 3
 *   :1085-1106 DEPTH_SOURCE_NONE 0 / ATTESTED 1 / DEX 2, DEPTH_SOURCE_MASK 0x03, DEPTH_DEX_PINNED 0x40
 *   :1168 depth_source_of(b) = b & DEPTH_SOURCE_MASK
 *   :1594 MAX_COLLATERAL_DECIMALS = 12
 *   :1600 whole_token_atoms(d: u8) = 10u64.saturating_pow(d.min(12))
 *   :1608 tier_thresholds(stored: [u32; 3], d: u8): (stored[i] == 0 ? default[i] : stored[i]) as u64 .saturating_mul(unit)
 *   :1628 depth_tier_for(depth: u64, t: [u64; 3]): met(t) = t != u64::MAX && depth >= t;
 *         depth == 0 -> 0, met(t3) -> 3, met(t2) -> 2, met(t1) -> 1, else 0
 *   :1644 attested_max_tier_eff(s: u8): 0 -> 1, > 3 -> 3, else s
 *   :1657 venue_tier(eff: u64, byte: u8, t: [u64; 3], amt: u8): raw = depth_tier_for(eff, t);
 *         match depth_source_of(byte) { DEX => raw, ATTESTED => min(raw, attested_max_tier_eff(amt)), _ => 0 }
 *   :1746 combined_tier(v, b) = if v < b { v } else { b }
 *   :1758 tier_leverage(stored: [u16; 3], launch: u16, l_tier: u16): launch' = min(launch, l_tier); t = [launch'; 4];
 *         prev = launch'; for i: v = stored[i] == 0 ? default[i] : stored[i]; v = min(v, l_tier); v = max(v, prev); t[i+1] = v; prev = v
 *   :1783 l_table_x100(tier: u8, table) = table[min(tier, 3)]
 *
 * Note: DEPTH_DEX_PINNED (0x40) is not a source bit; venue_tier ignores it (depth_source_of masks it out). The pin only changes which
 * PushAuthMark depth is applied (depth_push_mode_allowed), not how a stored byte is tiered. Rows include it to prove both sides agree.
 */
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  attestedMaxTierEff,
  combinedTier,
  depthTierFor,
  lTableX100,
  tierLeverage,
  tierThresholdsE6,
  venueTier,
  type Triple,
} from "../src/abi/growth-v19.js";

// ---------------------------------------------------------------- Rust port (growth_v19.rs @ c7442467)
const RS_U64_MAX = (1n << 64n) - 1n;
const RS_TIER_THRESHOLD_DEFAULT_USD = [25_000n, 100_000n, 500_000n] as const; // :1137
const RS_TIER_LEVERAGE_DEFAULT_X100 = [500, 1_000, 2_000] as const; // :1140
const RS_ATTESTED_MAX_TIER_DEFAULT = 1; // :1142
const RS_MAX_TIER = 3; // :1144
const RS_DEPTH_SOURCE_ATTESTED = 1; // :1088
const RS_DEPTH_SOURCE_DEX = 2; // :1091
const RS_DEPTH_SOURCE_MASK = 0x03; // :1093
const RS_MAX_COLLATERAL_DECIMALS = 12; // :1594

const u8 = (x: number): number => {
  if (!Number.isInteger(x) || x < 0 || x > 0xff) throw new Error(`not u8: ${x}`);
  return x;
};
const u16 = (x: number): number => {
  if (!Number.isInteger(x) || x < 0 || x > 0xffff) throw new Error(`not u16: ${x}`);
  return x;
};
const u32 = (x: number): bigint => {
  if (!Number.isInteger(x) || x < 0 || x > 0xffff_ffff) throw new Error(`not u32: ${x}`);
  return BigInt(x);
};
const u64 = (x: bigint): bigint => {
  if (x < 0n || x > RS_U64_MAX) throw new Error(`not u64: ${x}`);
  return x;
};
const satMulU64 = (a: bigint, b: bigint): bigint => (a * b > RS_U64_MAX ? RS_U64_MAX : a * b);

/** :1600 */
function rsWholeTokenAtoms(decimals: number): bigint {
  const d = Math.min(u8(decimals), RS_MAX_COLLATERAL_DECIMALS);
  let r = 1n;
  for (let i = 0; i < d; i++) r = satMulU64(r, 10n); // saturating_pow
  return r;
}
/** :1608 */
function rsTierThresholds(stored: Triple<number>, decimals: number): [bigint, bigint, bigint] {
  const unit = rsWholeTokenAtoms(decimals);
  const t: [bigint, bigint, bigint] = [0n, 0n, 0n];
  for (let i = 0; i < 3; i++) {
    const s = u32(stored[i] as number);
    const v = s === 0n ? (RS_TIER_THRESHOLD_DEFAULT_USD[i] as bigint) : s;
    t[i] = satMulU64(v, unit);
  }
  return t;
}
/** :1628 */
function rsDepthTierFor(depth: bigint, t: Triple<bigint>): number {
  u64(depth);
  const met = (x: bigint): boolean => x !== RS_U64_MAX && depth >= x;
  if (depth === 0n) return 0;
  if (met(t[2])) return 3;
  if (met(t[1])) return 2;
  if (met(t[0])) return 1;
  return 0;
}
/** :1644 */
function rsAttestedMaxTierEff(stored: number): number {
  const s = u8(stored);
  if (s === 0) return RS_ATTESTED_MAX_TIER_DEFAULT;
  if (s > RS_MAX_TIER) return RS_MAX_TIER;
  return s;
}
/** :1657 venue_tier */
function rsVenueTier(eff: bigint, byte: number, t: Triple<bigint>, amtStored: number): number {
  const raw = rsDepthTierFor(eff, t);
  switch (u8(byte) & RS_DEPTH_SOURCE_MASK) {
    case RS_DEPTH_SOURCE_DEX:
      return raw;
    case RS_DEPTH_SOURCE_ATTESTED: {
      const m = rsAttestedMaxTierEff(amtStored);
      return raw > m ? m : raw;
    }
    default:
      return 0;
  }
}
/** :1746 */
function rsCombinedTier(venue: number, book: number): number {
  return venue < book ? venue : book;
}
/** :1758 */
function rsTierLeverage(stored: Triple<number>, launch: number, lTier: number): [number, number, number, number] {
  const l0 = u16(launch) < u16(lTier) ? launch : lTier;
  const t: [number, number, number, number] = [l0, l0, l0, l0];
  let prev = l0;
  for (let i = 0; i < 3; i++) {
    const s = u16(stored[i] as number);
    let v = s === 0 ? (RS_TIER_LEVERAGE_DEFAULT_X100[i] as number) : s;
    v = v > lTier ? lTier : v;
    v = v < prev ? prev : v;
    t[i + 1] = v;
    prev = v;
  }
  return t;
}
/** :1783 */
function rsLTable(tier: number, table: readonly [number, number, number, number]): number {
  return table[u8(tier) > RS_MAX_TIER ? RS_MAX_TIER : tier] as number;
}

// ---------------------------------------------------------------- row sets
const U32_MAX = 0xffff_ffff;
/** Stored threshold configs: defaults, floors, explicit valid, equal, descending (invalid), partial zeros, tiny, saturating. */
const STORED_CONFIGS: Triple<number>[] = [
  [0, 0, 0],
  [5_000, 20_000, 100_000],
  [25_000, 100_000, 500_000],
  [10_000, 50_000, 250_000],
  [1, 2, 3],
  [7, 7, 7], // equal
  [100_000, 100_000, 100_000], // equal
  [500_000, 100_000, 25_000], // descending (invalid)
  [3, 2, 1], // descending (invalid)
  [0, 1, 0], // T2 below default T1, zeros read as defaults
  [600_000, 0, 0], // T1 above default T3
  [U32_MAX, U32_MAX, U32_MAX], // saturates at high decimals
  [1, U32_MAX, 2], // middle huge, T3 tiny
  [U32_MAX, 50_000, 1], // descending to 1
];
/** Collateral decimals: 0, 6, 9, 12 (cap), 13, the invalid 19 / 20 (would saturate 10^19 without the clamp) and 255. */
const DECIMALS = [0, 6, 9, 12, 13, 19, 20, 255];
/** Source bytes: every source 0..3 with and without DEX_PINNED (0x40), and with PREV_REAL|EVER (0x84) noise. */
const SOURCE_BYTES: number[] = [];
for (const src of [0, 1, 2, 3]) for (const flags of [0x00, 0x40, 0x84, 0xc4]) SOURCE_BYTES.push(src | flags);
const AMT_ALL = Array.from({ length: 256 }, (_, i) => i);
const AMT_SMALL = [0, 1, 2, 3, 4, 255];

/** Depths: exactly each threshold, one below, one above, plus 0, 1, u64::MAX - 1, u64::MAX. */
function boundaryDepths(t: Triple<bigint>): bigint[] {
  const s = new Set<bigint>([0n, 1n, RS_U64_MAX - 1n, RS_U64_MAX]);
  for (const x of t) for (const d of [x - 1n, x, x + 1n]) if (d >= 0n && d <= RS_U64_MAX) s.add(d);
  return [...s];
}

/** Deterministic xorshift64*. */
function rng(seed: bigint): () => bigint {
  let x = seed;
  return () => {
    x ^= x >> 12n;
    x ^= (x << 25n) & RS_U64_MAX;
    x ^= x >> 27n;
    return (x * 0x2545f4914f6cdd1dn) & RS_U64_MAX;
  };
}

type Mismatch = Record<string, string | number>;
const REPORT = "/tmp/venue-tier-rust-diff-report.json";

describe("venue tier vs growth_v19.rs:1657 venue_tier (+ thresholds / tier / leverage helpers)", () => {
  const counts: Record<string, number> = {};
  const mismatches: Mismatch[] = [];
  const note = (k: string, n = 1): void => {
    counts[k] = (counts[k] ?? 0) + n;
  };
  const miss = (m: Mismatch): void => {
    if (mismatches.length < 50) mismatches.push(m);
    note("mismatch");
  };

  it("port sanity: literal pins from the Rust doc comments", () => {
    const def6 = rsTierThresholds([0, 0, 0], 6);
    expect(def6).toEqual([25_000_000_000n, 100_000_000_000n, 500_000_000_000n]);
    expect(rsTierThresholds([0, 0, 0], 19)).toEqual(rsTierThresholds([0, 0, 0], 12)); // clamp, no saturation
    expect(rsTierThresholds([U32_MAX, 0, 0], 12)[0]).toBe(RS_U64_MAX); // saturates
    expect(rsVenueTier(25_000_000_000n, 2, def6, 0)).toBe(1);
    expect(rsVenueTier(24_999_999_999n, 2, def6, 0)).toBe(0);
    expect(rsVenueTier(600_000_000_000n, 1, def6, 0)).toBe(1);
    expect(rsVenueTier(600_000_000_000n, 1 | 0x40, def6, 3)).toBe(3);
    expect(rsVenueTier(600_000_000_000n, 3, def6, 3)).toBe(0);
    expect(rsVenueTier(RS_U64_MAX, 2, rsTierThresholds([U32_MAX, U32_MAX, U32_MAX], 12), 0)).toBe(0); // D-L1
    expect(rsTierLeverage([0, 0, 0], 500, 2000)).toEqual([500, 500, 1000, 2000]);
  });

  it("tier_thresholds: every stored config x decimals 0..255", () => {
    for (const stored of STORED_CONFIGS) {
      for (let d = 0; d <= 255; d++) {
        const rs = rsTierThresholds(stored, d);
        const ts = tierThresholdsE6(stored, d);
        note("thresholds");
        if (rs.some((v, i) => v !== ts[i])) miss({ fn: "tier_thresholds", stored: stored.join(","), d, rs: rs.join(","), ts: ts.join(",") });
      }
    }
  });

  it("attested_max_tier_eff: 0..255", () => {
    for (const a of AMT_ALL) {
      note("attested");
      if (rsAttestedMaxTierEff(a) !== attestedMaxTierEff(a)) miss({ fn: "attested_max_tier_eff", a, rs: rsAttestedMaxTierEff(a), ts: attestedMaxTierEff(a) });
    }
  });

  it("depth_tier_for + venue_tier: boundary rows (each threshold exactly and one below / above)", () => {
    for (const stored of STORED_CONFIGS) {
      for (const d of DECIMALS) {
        const tRs = rsTierThresholds(stored, d);
        const tTs = tierThresholdsE6(stored, d);
        for (const depth of boundaryDepths(tRs)) {
          const rawRs = rsDepthTierFor(depth, tRs);
          const rawTs = depthTierFor(depth, tTs);
          note("depthTier");
          if (rawRs !== rawTs) miss({ fn: "depth_tier_for", stored: stored.join(","), d, depth: depth.toString(), rs: rawRs, ts: rawTs });
          for (const byte of SOURCE_BYTES) {
            const amts = byte === 0x01 || byte === 0x41 ? AMT_ALL : AMT_SMALL; // attested, without and with DEX_PINNED: full 0..255
            for (const a of amts) {
              const rs = rsVenueTier(depth, byte, tRs, a);
              const ts = venueTier(depth, byte, tTs, a);
              note("venueBoundary");
              if (rs !== ts) miss({ fn: "venue_tier", stored: stored.join(","), d, depth: depth.toString(), byte, a, rs, ts });
            }
          }
        }
      }
    }
    // The exact-threshold row must lift the tier on a valid ascending config (off-by-one guard, independent of the port).
    const t = tierThresholdsE6([0, 0, 0], 6);
    expect([t[0] - 1n, t[0], t[1] - 1n, t[1], t[2] - 1n, t[2]].map((x) => venueTier(x, 2, t, 0))).toEqual([0, 1, 1, 2, 2, 3]);
    expect([t[0] - 1n, t[0], t[1] - 1n, t[1], t[2] - 1n, t[2]].map((x) => venueTier(x, 1 | 0x40, t, 2))).toEqual([0, 1, 1, 2, 2, 2]);
  }, 120_000);

  it("venue_tier: seeded random rows (depth near and away from thresholds, any byte, any stored tier)", () => {
    const r = rng(0x9e3779b97f4a7c15n);
    for (let i = 0; i < 20_000; i++) {
      const stored: Triple<number> = [0, 1, 2].map(() => {
        const k = Number(r() % 4n);
        return k === 0 ? 0 : k === 1 ? Number(r() % 1_000_000n) : k === 2 ? Number(r() % 0x1_0000_0000n) : U32_MAX;
      }) as unknown as Triple<number>;
      const d = Number(r() % 256n);
      const byte = Number(r() % 256n);
      const a = Number(r() % 256n);
      const tRs = rsTierThresholds(stored, d);
      const tTs = tierThresholdsE6(stored, d);
      const pick = Number(r() % 3n);
      const base = pick === 0 ? r() : (tRs[Number(r() % 3n)] as bigint);
      const off = pick === 0 ? 0n : (r() % 5n) - 2n;
      let depth = base + off;
      if (depth < 0n) depth = 0n;
      if (depth > RS_U64_MAX) depth = RS_U64_MAX;
      const rs = rsVenueTier(depth, byte, tRs, a);
      const ts = venueTier(depth, byte, tTs, a);
      note("venueRandom");
      if (rs !== ts) miss({ fn: "venue_tier(rand)", stored: stored.join(","), d, depth: depth.toString(), byte, a, rs, ts });
    }
  }, 120_000);

  it("max leverage: l_table(combined_tier(venue, book), tier_leverage(..)) across leverage configs", () => {
    const LEV = [0, 1, 499, 500, 501, 1_000, 1_999, 2_000, 2_001, 65_535];
    const LAUNCH = [0, 100, 500, 2_000, 65_535];
    const LTIER = [0, 100, 500, 1_000, 2_000, 65_535];
    for (const l1 of LEV)
      for (const l2 of LEV)
        for (const l3 of LEV)
          for (const launch of LAUNCH)
            for (const lt of LTIER) {
              const stored: Triple<number> = [l1, l2, l3];
              const rsT = rsTierLeverage(stored, launch, lt);
              const tsT = tierLeverage(stored, launch, lt);
              note("tierLeverage");
              if (rsT.some((v, i) => v !== tsT[i])) miss({ fn: "tier_leverage", stored: stored.join(","), launch, lt, rs: rsT.join(","), ts: tsT.join(",") });
            }
    const table = rsTierLeverage([0, 0, 0], 300, 2_000);
    for (let venue = 0; venue <= 3; venue++)
      for (let book = 0; book <= 5; book++) {
        const rs = rsLTable(rsCombinedTier(venue, book), table);
        const ts = lTableX100(combinedTier(venue, book), tierLeverage([0, 0, 0], 300, 2_000));
        note("maxLeverage");
        if (rs !== ts) miss({ fn: "max_leverage", venue, book, rs, ts });
      }
  }, 120_000);

  it("report: >= 30k venue-tier rows, 0 mismatches", () => {
    const venueRows = (counts.venueBoundary ?? 0) + (counts.venueRandom ?? 0);
    writeFileSync(REPORT, JSON.stringify({ counts, venueRows, mismatches }, null, 2));
    expect(venueRows).toBeGreaterThanOrEqual(30_000);
    expect(counts.mismatch ?? 0).toBe(0);
    expect(mismatches).toEqual([]);
  });
});
