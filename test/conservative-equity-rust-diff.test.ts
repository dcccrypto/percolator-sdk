/**
 * Differential: SDK `conservativeEquity` (src/abi/growth-v19.ts) vs a line-by-line port of
 * percolator-prog feat/v22-rc23-2026-10-22 (c7442467) src/vault_lp_v18.rs:361
 * `conservative_equity(capital: u128, pnl: i128, fee_credits: i128) -> Option<u128>`.
 *
 * The program maps `None` to EngineArithmeticOverflow at every gate call site
 * (e.g. v16_program.rs:47551 matcher caps, :49796 trade preflight N_cap, :50893 routed growth
 * fee), so the trade fails closed. The SDK must say so too (null), not show an equity.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conservativeEquity, decodeAssetGrowthRecordV19, quoteMaxLeverage, previewGrowthOpenFee } from "../src/index.js";
import type { AssetGrowthV19 } from "../src/index.js";

const I128_MIN = -(1n << 127n);
const I128_MAX = (1n << 127n) - 1n;
const U128_MAX = (1n << 128n) - 1n;

/** i128 checked_add: None when the exact sum leaves [i128::MIN, i128::MAX]. */
function checkedAddI128(a: bigint, b: bigint): bigint | null {
  const s = a + b;
  return s < I128_MIN || s > I128_MAX ? null : s;
}

/** Line-by-line port of vault_lp_v18.rs:361-367 (null = Rust None). */
function rustConservativeEquity(capital: bigint, pnl: bigint, feeCredits: bigint): bigint | null {
  if (capital < 0n || capital > U128_MAX) throw new Error("capital not u128");
  if (pnl < I128_MIN || pnl > I128_MAX || feeCredits < I128_MIN || feeCredits > I128_MAX) throw new Error("not i128");
  // :362  let cap = i128::try_from(capital).ok()?;
  if (capital > I128_MAX) return null;
  const cap = capital;
  // :363-365  let e = cap.checked_add(if pnl < 0 { pnl } else { 0 })?.checked_add(if fee_credits < 0 { fee_credits } else { 0 })?;
  const e1 = checkedAddI128(cap, pnl < 0n ? pnl : 0n);
  if (e1 === null) return null;
  const e = checkedAddI128(e1, feeCredits < 0n ? feeCredits : 0n);
  if (e === null) return null;
  // :366  Some(if e <= 0 { 0 } else { e as u128 })
  return e <= 0n ? 0n : e;
}

/** splitmix64 (bigint), seeded, so every run sees the same rows. */
function rng(seed: bigint): () => bigint {
  let s = seed & ((1n << 64n) - 1n);
  return () => {
    s = (s + 0x9e3779b97f4a7c15n) & ((1n << 64n) - 1n);
    let z = s;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & ((1n << 64n) - 1n);
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & ((1n << 64n) - 1n);
    return z ^ (z >> 31n);
  };
}

const CAP_EDGES = [0n, 1n, I128_MAX, I128_MAX + 1n, U128_MAX];
const SIGNED_EDGES = [I128_MIN, -1n, 0n, 1n, I128_MAX];

type Row = [bigint, bigint, bigint];

function buildRows(n: number): Row[] {
  const rows: Row[] = [];
  for (const c of CAP_EDGES) for (const p of SIGNED_EDGES) for (const f of SIGNED_EDGES) rows.push([c, p, f]);
  // neighbours of the edges (+-1 / +-2, clamped to the type)
  const near = (v: bigint, lo: bigint, hi: bigint): bigint[] =>
    [v - 2n, v - 1n, v, v + 1n, v + 2n].filter((x) => x >= lo && x <= hi);
  const capNear = [...new Set(CAP_EDGES.flatMap((v) => near(v, 0n, U128_MAX)))];
  const sNear = [...new Set(SIGNED_EDGES.flatMap((v) => near(v, I128_MIN, I128_MAX)))];
  const r = rng(0x1209_cee0n);
  const pick = <T>(a: T[]): T => a[Number(r() % BigInt(a.length))];
  const bits = (): bigint => {
    const w = Number(r() % 129n); // 0..128 bits
    const x = (r() << 64n) | r();
    return w === 0 ? 0n : x & ((1n << BigInt(w)) - 1n);
  };
  const capRand = (): bigint => {
    const k = Number(r() % 4n);
    if (k === 0) return pick(capNear);
    if (k === 1) return bits() & U128_MAX;
    if (k === 2) return r(); // u64-sized, the realistic range
    return I128_MAX + 1n + (bits() >> 1n); // upper half of u128
  };
  const sRand = (): bigint => {
    const k = Number(r() % 4n);
    if (k === 0) return pick(sNear);
    if (k === 1) {
      const m = bits() >> 1n; // < 2^127
      return r() & 1n ? -m - (r() & 1n) : m; // -2^127 reachable
    }
    if (k === 2) return BigInt.asIntN(64, r());
    return I128_MIN + (bits() >> 2n); // deep negative
  };
  while (rows.length < n) rows.push([capRand(), sRand(), sRand()]);
  return rows;
}

const fmt = (v: bigint | null): string => (v === null ? "None" : v.toString());

// Default: seeded 2k-row prefix of the same stream (all 125 edge rows + 1,875 random/near-edge rows),
// generated once in beforeAll. CONSERVATIVE_EQUITY_FULL=1 runs the original 20k rows.
const ROWS = process.env.CONSERVATIVE_EQUITY_FULL ? 20_000 : 2_000;

describe(`conservativeEquity vs vault_lp_v18.rs:361 (${ROWS} seeded rows)`, () => {
  let rows: Row[] = [];
  beforeAll(() => {
    rows = buildRows(ROWS);
  });

  it("port sanity: the rust unit-level cases", () => {
    expect(rustConservativeEquity(1_000n, -200n, -50n)).toBe(750n);
    expect(rustConservativeEquity(1_000n, 500n, 500n)).toBe(1_000n);
    expect(rustConservativeEquity(100n, -500n, 0n)).toBe(0n);
    expect(rustConservativeEquity(I128_MAX + 1n, 0n, 0n)).toBeNull();
    expect(rustConservativeEquity(0n, I128_MIN, -1n)).toBeNull();
    expect(rustConservativeEquity(0n, I128_MIN, 0n)).toBe(0n);
    expect(rustConservativeEquity(I128_MAX, I128_MAX, I128_MAX)).toBe(I128_MAX);
  });

  it("SDK matches the Rust reference on every row (null where Rust is None)", () => {
    expect(rows.length).toBeGreaterThanOrEqual(ROWS);
    const mismatches: string[] = [];
    let none = 0;
    let shownPositive = 0; // SDK shows equity > 0 where the program fails closed
    for (const [c, p, f] of rows) {
      const want = rustConservativeEquity(c, p, f);
      if (want === null) none++;
      const got = conservativeEquity(c, p, f) as bigint | null;
      if (got !== want && got !== null && got > 0n) shownPositive++;
      if (got !== want) mismatches.push(`capital=${c} pnl=${p} fee=${f} sdk=${fmt(got)} rust=${fmt(want)}`);
    }
    writeFileSync(
      join(tmpdir(), "conservative-equity-rust-diff.txt"),
      `rows=${rows.length} rustNone=${none} mismatches=${mismatches.length} sdkPositive=${shownPositive}\n${mismatches.filter((m) => !m.includes(" sdk=0 ")).slice(0, 10).join("\n")}\n${mismatches.slice(0, 40).join("\n")}\n`,
    );
    expect(none).toBeGreaterThan(0);
    expect(mismatches.length, mismatches.slice(0, 5).join("\n")).toBe(0);
  });
});

describe("callers fail closed when Rust conservative_equity is None", () => {
  const rec = new Uint8Array(120);
  const v = new DataView(rec.buffer);
  v.setBigUint64(0, 5_000_000_000n, true); v.setBigUint64(8, 123_456_789n, true); v.setUint32(16, 10_000, true);
  v.setUint16(20, 1_000, true); v.setUint16(22, 1_000, true); v.setUint16(24, 1_000, true);
  v.setUint16(26, 5_000, true); v.setUint16(28, 500, true); rec[38] = 1;
  const growth = decodeAssetGrowthRecordV19(rec) as AssetGrowthV19;
  const base = {
    engineImrBps: 1_000n, growth, lpCapital: 1_000_000_000n, lpPnl: 0n, lpFeeCredits: 0n, priceE6: 1_000_000n,
    bankruptcyHlockActive: false, assetBound: true, lpEffectivePositionQ: 0n, oiEffLongQ: 0n, oiEffShortQ: 0n,
  };

  it("control: the same market with a sane LP is open", () => {
    expect(quoteMaxLeverage(base, "long")).toMatchObject({ closed: false });
    expect(previewGrowthOpenFee(base, 0n, 100_000_000n, 30n).openingQ).toBe(100_000_000n);
  });

  it("quoteMaxLeverage: capital > i128::MAX (program: EngineArithmeticOverflow) quotes closed, no N_cap", () => {
    for (const side of ["long", "short"] as const) {
      const q = quoteMaxLeverage({ ...base, lpCapital: I128_MAX + 1n }, side);
      expect(q).toMatchObject({ closed: true, closedReason: "invalid-config", maxLeverageX100: 0, nCapQ: null, headroomQ: 0n });
    }
  });

  it("quoteMaxLeverage: pnl + fee below i128::MIN (program: None) quotes closed", () => {
    const q = quoteMaxLeverage({ ...base, lpCapital: 0n, lpPnl: I128_MIN, lpFeeCredits: -1n }, "short");
    expect(q).toMatchObject({ closed: true, closedReason: "invalid-config", maxLeverageX100: 0 });
  });

  it("previewGrowthOpenFee: an open against an LP whose equity overflows throws (the program refuses the trade)", () => {
    expect(() => previewGrowthOpenFee({ ...base, lpCapital: U128_MAX }, 0n, 100_000_000n, 30n)).toThrow(/conservative equity/);
    // a pure close opens nothing, so the preview never reads the LP equity
    expect(previewGrowthOpenFee({ ...base, lpCapital: U128_MAX }, 100_000_000n, -100_000_000n, 30n).openingQ).toBe(0n);
  });
});
