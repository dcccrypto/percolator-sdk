/**
 * Leverage <-> IMR conversions (the trade form's max-leverage margin path) vs percolator-prog
 * feat/v22-rc23-2026-10-22 c7442467, src/growth_v19.rs (read with `git show`, no cargo; file last
 * changed in 178fedc4):
 *
 * ```rust
 * // :35  pub const MAX_IMR_BPS: u64 = 10_000;
 * // :37  pub const LEVERAGE_X100_ONE: u16 = 100;
 * // :66
 * pub fn imr_bps_for_leverage_x100(l_x100: u16) -> Option<u64> {
 *     if l_x100 < LEVERAGE_X100_ONE { return None; }
 *     let l = l_x100 as u64;
 *     Some(1_000_000u64.div_ceil(l))
 * }
 * // :77
 * pub fn leverage_x100_for_imr_bps(imr_bps: u64) -> Option<u16> {
 *     if imr_bps == 0 || imr_bps > MAX_IMR_BPS { return None; }
 *     let l = 1_000_000u64 / imr_bps;
 *     Some(if l > u16::MAX as u64 { u16::MAX } else { l as u16 })
 * }
 * // :91
 * pub fn ceiling_imr_bps(engine_imr_bps: u64, l_ceil_x100: u16) -> Option<u64> {
 *     if engine_imr_bps > MAX_IMR_BPS { return None; }
 *     let c = imr_bps_for_leverage_x100(l_ceil_x100)?;
 *     Some(if c > engine_imr_bps { c } else { engine_imr_bps })
 * }
 * // :342 leg_im_req: max(ceil(notional * imr / 1e4), min_nonzero) — the margin the gate requires.
 * ```
 *
 * SDK side: src/abi/growth-v19.ts imrBpsForLeverageX100 :367, leverageX100ForImrBps :384,
 * ceilingImrBps :403; quoteMaxLeverage shows `leverageX100ForImrBps(imr)` as the max leverage.
 *
 * Domain: Rust takes `l_x100: u16` and `imr_bps: u64`. SDK inputs outside those types have no
 * program counterpart; the SDK must fail closed (null) or throw, never return a usable number.
 */
import { describe, it, expect } from "vitest";
import { imrBpsForLeverageX100, leverageX100ForImrBps, ceilingImrBps } from "../src/abi/growth-v19.js";

const U16_MAX = 0xffffn;
const U64_MAX = (1n << 64n) - 1n;
const MAX_IMR_BPS = 10_000n;

// ---- literal Rust ports (inputs must already be in the Rust type's range) ----
function rsImrForLev(l: bigint): bigint | null {
  if (l < 0n || l > U16_MAX) throw new Error("not a u16");
  if (l < 100n) return null;
  return (1_000_000n + l - 1n) / l; // u64::div_ceil
}
function rsLevForImr(imr: bigint): bigint | null {
  if (imr < 0n || imr > U64_MAX) throw new Error("not a u64");
  if (imr === 0n || imr > MAX_IMR_BPS) return null;
  const l = 1_000_000n / imr;
  return l > U16_MAX ? U16_MAX : l;
}
function rsCeilingImr(e: bigint, l: bigint): bigint | null {
  if (e < 0n || e > U64_MAX) throw new Error("not a u64");
  if (e > MAX_IMR_BPS) return null;
  const c = rsImrForLev(l);
  if (c === null) return null;
  return c > e ? c : e;
}
// ---- hoisted once per file: the Rust ceil table over every u16 and a seeded sampler ----
/** rsImrForLev for every u16 (read-only after init). Building it once keeps the sweeps below off BigInt division. */
const RS_IMR_FOR_LEV: Array<bigint | null> = [];
for (let l = 0n; l <= U16_MAX; l++) RS_IMR_FOR_LEV.push(rsImrForLev(l));
/** Per-test ceiling so a loaded CI box (load 25-30) does not trip vitest's 5 s default. Work is ~1 s alone. */
const SWEEP_TIMEOUT_MS = 60_000;
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Fixed boundaries (u16 edges, 1x, 1x+1) plus `n` seeded values in 1..65535. Deterministic. */
function sampleL(n: number, seed: number): number[] {
  const out = new Set<number>([1, 99, 100, 101, 102, 65_533, 65_534, 65_535]);
  const rnd = mulberry32(seed);
  while (out.size < n + 8) out.add(1 + Math.floor(rnd() * 65_535));
  return [...out];
}

/** leg_im_req (:342) without the min_nonzero floor: ceil(notional * imr / 1e4). */
const rsLegIm = (notional: bigint, imr: bigint): bigint => (notional * imr + 9_999n) / 10_000n;

describe("imrBpsForLeverageX100 vs imr_bps_for_leverage_x100 (:66)", () => {
  it("every integer leverageX100 in 1..100000 (number and bigint forms)", () => {
    let mismatches = 0;
    let outOfU16 = 0;
    const first: string[] = [];
    for (let l = 1; l <= 100_000; l++) {
      const lb = BigInt(l);
      const want = lb > U16_MAX ? null : rsImrForLev(lb); // > u16: no Rust input; SDK must fail closed
      if (lb > U16_MAX) outOfU16++;
      for (const got of [imrBpsForLeverageX100(l), imrBpsForLeverageX100(lb)]) {
        if (got !== want) {
          mismatches++;
          if (first.length < 5) first.push(`l=${l} sdk=${got} rust=${want}`);
        }
      }
    }
    expect(outOfU16).toBe(100_000 - 65_535);
    expect(first).toEqual([]);
    expect(mismatches).toBe(0);
  }, SWEEP_TIMEOUT_MS);

  it("u16 boundaries", () => {
    expect(imrBpsForLeverageX100(99)).toBeNull();
    expect(imrBpsForLeverageX100(100)).toBe(10_000n);
    expect(imrBpsForLeverageX100(550)).toBe(1_819n);
    expect(imrBpsForLeverageX100(65_535)).toBe(16n);
    expect(imrBpsForLeverageX100(65_536)).toBeNull(); // would be 100 (=1x) if truncated to u16
  });
});

describe("leverageX100ForImrBps vs leverage_x100_for_imr_bps (:77)", () => {
  it("every imrBps in 0..10000 (number and bigint forms), plus 10001..20000", () => {
    let mismatches = 0;
    const first: string[] = [];
    for (let imr = 0; imr <= 20_000; imr++) {
      const want = rsLevForImr(BigInt(imr));
      for (const got of [leverageX100ForImrBps(imr), leverageX100ForImrBps(BigInt(imr))]) {
        if (got !== want) {
          mismatches++;
          if (first.length < 5) first.push(`imr=${imr} sdk=${got} rust=${want}`);
        }
      }
    }
    expect(first).toEqual([]);
    expect(mismatches).toBe(0);
  });

  it("saturation and u64 edges", () => {
    expect(leverageX100ForImrBps(1)).toBe(U16_MAX); // 1_000_000 saturates
    expect(leverageX100ForImrBps(15)).toBe(U16_MAX); // 66_666 saturates
    expect(leverageX100ForImrBps(16)).toBe(62_500n);
    expect(leverageX100ForImrBps(10_000)).toBe(100n);
    expect(leverageX100ForImrBps(U64_MAX)).toBeNull();
    expect(leverageX100ForImrBps(U64_MAX + 1n)).toBeNull();
    // u64 values that would wrap to a valid IMR under truncation still fail closed
    expect(leverageX100ForImrBps((1n << 64n) + 1_000n)).toBeNull();
  });
});

describe("ceilingImrBps vs ceiling_imr_bps (:91)", () => {
  it("every engine IMR 0..10001 against L boundary set; every L 1..65535 against per-L boundary engine IMRs", () => {
    const lSet = [0n, 1n, 99n, 100n, 101n, 550n, 999n, 1_000n, 1_001n, 2_000n, 10_000n, 33_333n, 62_500n, 65_534n, 65_535n];
    const fixedE = [0n, 1n, 15n, 16n, 17n, 100n, 1_819n, 5_000n, 9_999n, 10_000n, 10_001n];
    let mismatches = 0;
    let checked = 0;
    const first: string[] = [];
    const check = (e: bigint, l: bigint, numberForm: boolean) => {
      const want = rsCeilingImr(e, l);
      checked++;
      const gots = numberForm ? [ceilingImrBps(e, l), ceilingImrBps(Number(e), Number(l))] : [ceilingImrBps(e, l)];
      for (const got of gots) {
        if (got !== want) {
          mismatches++;
          if (first.length < 5) first.push(`e=${e} l=${l} sdk=${got} rust=${want}`);
        }
      }
    };
    // all engine IMRs x boundary L, both input forms
    for (let e = 0n; e <= 10_001n; e++) for (const l of lSet) check(e, l, true);
    // every u16 L (bigint form) x the engine IMRs that sit on the max() flip: c-1, c, c+1 (c = ceil IMR for L), plus 0 / 10_000 / 10_001
    for (let l = 1n; l <= U16_MAX; l++) {
      const c = RS_IMR_FOR_LEV[Number(l)];
      const es = c === null ? [0n, 1n, 10_000n, 10_001n] : [c - 1n, c, c + 1n, 0n, 10_000n, 10_001n];
      for (const e of es) if (e >= 0n) check(e, l, false);
    }
    // number form (and the fixed edge set) on boundaries + a seeded sample of L
    for (const ln of sampleL(4_000, 0x1a2b3c)) for (const e of fixedE) check(e, BigInt(ln), true);
    expect(checked).toBeGreaterThan(500_000);
    expect(first).toEqual([]);
    expect(mismatches).toBe(0);
  }, SWEEP_TIMEOUT_MS);

  it("out-of-type inputs fail closed", () => {
    expect(ceilingImrBps(1_000n, 65_536n)).toBeNull();
    expect(ceilingImrBps(-1n, 1_000n)).toBeNull();
    expect(ceilingImrBps(U64_MAX + 1n, 1_000n)).toBeNull();
    expect(ceilingImrBps(1_000n, -1n)).toBeNull();
  });
});

describe("Num edge forms: never a usable number for a non-Rust input", () => {
  const bad: unknown[] = [-1, -100, -1n, -(1n << 70n), 1.5, 550.5, 0.1, NaN, Infinity, -Infinity, 2 ** 64, 1e21, U64_MAX + 1n, 1n << 200n, Number.MAX_SAFE_INTEGER + 2];
  const fns: Array<[string, (v: never) => bigint | null]> = [
    ["imrBpsForLeverageX100", imrBpsForLeverageX100 as (v: never) => bigint | null],
    ["leverageX100ForImrBps", leverageX100ForImrBps as (v: never) => bigint | null],
    ["ceilingImrBps(e, x)", ((v: never) => ceilingImrBps(1_000n, v)) as (v: never) => bigint | null],
    ["ceilingImrBps(x, l)", ((v: never) => ceilingImrBps(v, 1_000n)) as (v: never) => bigint | null],
  ];
  for (const [name, f] of fns) {
    it(`${name}: negative / non-integer / NaN / > u64 -> null or throw`, () => {
      const leaked: string[] = [];
      for (const v of bad) {
        let r: bigint | null = null;
        try {
          r = f(v as never);
        } catch {
          continue;
        }
        if (r !== null) leaked.push(`${String(v)} -> ${r}`);
      }
      expect(leaked).toEqual([]);
    });
  }

  it("non-integer numbers and strings throw (no silent coercion)", () => {
    for (const v of [1.5, NaN, Infinity, "550", "0x226", "550n", ""]) {
      expect(() => imrBpsForLeverageX100(v as never)).toThrow();
      expect(() => leverageX100ForImrBps(v as never)).toThrow();
      expect(() => ceilingImrBps(1_000n, v as never)).toThrow();
      expect(() => ceilingImrBps(v as never, 1_000n)).toThrow();
    }
  });

  it("-0 is 0: IMR 0 fails closed, leverage 0 is below 1x", () => {
    expect(leverageX100ForImrBps(-0)).toBeNull();
    expect(imrBpsForLeverageX100(-0)).toBeNull();
  });
});

describe("round trip never shows a leverage the program refuses", () => {
  /**
   * The program admits leverage L (x100) at IMR `imr` iff a position of notional = equity * L / 100
   * passes `equity >= leg_im_req(notional, imr)`. Checked at equity = 1e6 * 100 atoms so the notional
   * is exact; equivalent to L * imr <= 1e6. Scope: the three pure conversions only. The
   * min_nonzero_im_req floor, risk_notional_ceil rounding (:337) and the cross-margin cert form can
   * refuse an order sized exactly at the shown max by about one atom; that is the order sizer's job.
   */
  const admits = (lX100: bigint, imr: bigint): boolean => {
    const equity = 100_000_000n;
    return rsLegIm((equity * lX100) / 100n, imr) <= equity;
  };

  it("leverage -> imr -> leverage: shown <= input and admitted, for every L in 100..65535", () => {
    let overstated = 0;
    let refused = 0;
    for (let l = 100n; l <= U16_MAX; l++) {
      const imr = imrBpsForLeverageX100(l)!;
      const shown = leverageX100ForImrBps(imr)!;
      if (shown > l) overstated++;
      if (!admits(shown, imr)) refused++;
      // the shown leverage maps back to an IMR no looser than the one in force (Rust doc :75)
      if (rsImrForLev(shown)! < imr) refused++;
    }
    expect({ overstated, refused }).toEqual({ overstated: 0, refused: 0 });
  });

  it("imr -> shown leverage: admitted and never looser, for every imr in 1..10000", () => {
    let refused = 0;
    let looser = 0;
    let notMax = 0;
    for (let imr = 1n; imr <= MAX_IMR_BPS; imr++) {
      const shown = leverageX100ForImrBps(imr)!;
      if (!admits(shown, imr)) refused++;
      if (rsImrForLev(shown)! < imr) looser++;
      // tight: one more x100 step would be refused (except where u16 saturation caps the display)
      if (shown < U16_MAX && admits(shown + 1n, imr)) notMax++;
    }
    expect({ refused, looser, notMax }).toEqual({ refused: 0, looser: 0, notMax: 0 });
  });

  it("ceiling path: shown max from ceilingImrBps(e, L) is <= L and <= the engine-IMR max", () => {
    let overstated = 0;
    const run = (e: bigint, l: bigint) => {
      const engineMax = rsLevForImr(e)!;
      const base = ceilingImrBps(e, l)!;
      const shown = leverageX100ForImrBps(base)!;
      if (shown > l || shown > engineMax || !admits(shown, base) || !admits(shown, e)) overstated++;
    };
    // every u16 L >= 1x for three engine IMRs (low, mid, 1x edge); the other engine IMRs on boundaries + a seeded L sample
    for (const e of [16n, 1_819n, 10_000n]) for (let l = 100n; l <= U16_MAX; l++) run(e, l);
    for (const e of [1n, 100n, 500n, 1_000n, 3_333n, 5_000n]) for (const ln of sampleL(3_000, 0x5eed)) if (ln >= 100) run(e, BigInt(ln));
    expect(overstated).toBe(0);
  }, SWEEP_TIMEOUT_MS);
});
