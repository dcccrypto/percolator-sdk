// Killers for mutants of the dynamic-fee helpers in src/math/trading.ts
// (computeDynamicFeeBps / computeDynamicTradingFee, lines 144-170) that survived
// `tsx test/dynamic-fees.test.ts` plus the vitest importers
// (trading-math-behaviour, trading-parity, trading-preliq-fee-mut-killers) at 01bf91c3.
//
// Program reference: percolator-prog feat/v22-rc23-2026-10-22 @ b7d02011,
// src/v16_program.rs:14067-14073 `two_sided_trade_fee_paid_cap`:
//   let one_side = notional.checked_mul(fee_bps as u128)?.checked_add(9_999)? / 10_000;
// i.e. the wrapper models the per-side fee as ceil(notional * bps / 10_000). The tier schedule itself has no
// rc23 counterpart (rc23 prices fees by `dynamic_fee_bps_with_externality_floor`), so the
// tier rate below is the SDK contract and only the rounding is pinned to Rust.
import { describe, it, expect } from "vitest";
import { computeDynamicTradingFee, computeDynamicFeeBps, type FeeTierConfig } from "../src/math/trading";

/** Rust `two_sided_trade_fee_paid_cap` one_side, v16_program.rs:14068-14071. */
function rustOneSide(notional: bigint, feeBps: bigint): bigint {
  if (notional === 0n || feeBps === 0n) return 0n;
  return (notional * feeBps + 9_999n) / 10_000n;
}

const flat = (baseBps: bigint): FeeTierConfig => ({
  baseBps,
  tier2Bps: 0n,
  tier3Bps: 0n,
  tier2Threshold: 0n,
  tier3Threshold: 0n,
});

describe("computeDynamicTradingFee ceiling matches Rust one_side", () => {
  it("rounds up a remainder of exactly 1 (kills: ceil bias 9999 -> 9998)", () => {
    // 6_667 * 3 = 20_001 -> ceil 3 (bias 9998 gives 2)
    expect(rustOneSide(6_667n, 3n)).toBe(3n);
    expect(computeDynamicTradingFee(6_667n, flat(3n))).toBe(3n);
    // Tier 2 path: 7_143 * 7 = 50_001 -> ceil 6 (bias 9998 gives 5)
    const tiered: FeeTierConfig = { baseBps: 3n, tier2Bps: 7n, tier3Bps: 0n, tier2Threshold: 1_000n, tier3Threshold: 0n };
    expect(computeDynamicFeeBps(7_143n, tiered)).toBe(7n);
    expect(computeDynamicTradingFee(7_143n, tiered)).toBe(6n);
  });

  it("equals Rust one_side at remainders 0, 1 and 9999 across tiers", () => {
    const cfg: FeeTierConfig = { baseBps: 3n, tier2Bps: 7n, tier3Bps: 9n, tier2Threshold: 10_000n, tier3Threshold: 1_000_000n };
    const rows: string[] = [];
    // n * bps == k * 10_000 + r for r in {0, 1, 9_999}
    // base 3 bps: 6_667 (r1), 3_333 (r9999); tier2 7 bps: 10_000 (r0), 17_143 (r1), 142_857 (r9999);
    // tier3 9 bps: 1_000_000 (r0), 1_008_889 (r1), 1_111_111 (r9999)
    const cases: bigint[] = [6_667n, 3_333n, 10_000n, 17_143n, 142_857n, 1_000_000n, 1_008_889n, 1_111_111n];
    for (const n of cases) {
      const bps = computeDynamicFeeBps(n, cfg);
      const sdk = computeDynamicTradingFee(n, cfg);
      const rust = rustOneSide(n, bps);
      if (sdk !== rust) rows.push(`n=${n} bps=${bps} sdk=${sdk} rust=${rust}`);
    }
    expect(rows).toEqual([]);
    // Spot values so a shared mistake in rustOneSide cannot hide.
    expect(computeDynamicTradingFee(6_667n, cfg)).toBe(3n); // 20_001 / 10_000 up
    expect(computeDynamicTradingFee(17_143n, cfg)).toBe(13n); // 120_001 -> 13
    expect(computeDynamicTradingFee(1_008_889n, cfg)).toBe(909n); // 9_080_001 -> 909
    expect(computeDynamicTradingFee(1_111_111n, cfg)).toBe(1_000n); // 9_999_999 -> 1_000
  });
});

describe("computeDynamicTradingFee never returns a negative fee (rebate sign)", () => {
  it("large negative notional is 0, not a negative 'rebate' (kills: drop notional <= 0 guard)", () => {
    // Rust takes notional as u128, so a fee is never negative. Without the guard
    // (-1_000_000 * 10 + 9_999) / 10_000 truncates to -999. The existing -5n case
    // rounds to 0 on the mutant too, so it cannot catch this.
    expect(computeDynamicTradingFee(-1_000_000n, flat(10n))).toBe(0n);
  });
});

describe("computeDynamicTradingFee uses the tier rate for its zero-fee guard", () => {
  it("base 0 bps does not zero a tier-2 fee (kills: guard on baseBps instead of tier rate)", () => {
    const cfg: FeeTierConfig = { baseBps: 0n, tier2Bps: 20n, tier3Bps: 0n, tier2Threshold: 1_000n, tier3Threshold: 0n };
    expect(computeDynamicTradingFee(999n, cfg)).toBe(0n); // tier 1 really is free
    // 5_000 * 20 = 100_000 -> 10 per side, same as Rust one_side
    expect(computeDynamicTradingFee(5_000n, cfg)).toBe(rustOneSide(5_000n, 20n));
    expect(computeDynamicTradingFee(5_000n, cfg)).toBe(10n);
  });
});
