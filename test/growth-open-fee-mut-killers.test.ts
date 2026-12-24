/**
 * Killers for the previewGrowthOpenFee / quoteMaxLeverage / N_cap / utilisation-fee mutants that the open-fee tests let through
 * (SDK-REPORT-GROWTHOPENFEEMUT, base feat/v22-sdk-growth 34ee809).
 *
 * Wrapper refs, percolator-prog feat/v22-rc23-2026-10-22 @ 37045813:
 * - v16_program.rs:51558 `growth_util_fee_for_fill_bps`: `utilisation_fee_bps(..).unwrap_or(0)` -> a `None` fee charges 0, never the max.
 * - growth_v19.rs:696 `utilisation_fee_bps`: `if lhs <= rhs || max_fee_bps == 0 { return Some(0) }` runs BEFORE the zero-denominator
 *   `None` at kink 10_000.
 */
import { describe, it, expect } from "vitest";
import {
  ASSET_GROWTH_LEN, decodeAssetGrowthRecordV19, nCapG8Q, previewGrowthOpenFee, quoteMaxLeverage, utilisationFeeBps,
} from "../src/index.js";
import type { AssetGrowthV19, QuoteMaxLeverageInput } from "../src/index.js";

const M = 1_000_000n;
function rec(o: { lambda?: number; kink?: number; utilMax?: number } = {}): AssetGrowthV19 {
  const b = new Uint8Array(ASSET_GROWTH_LEN);
  const v = new DataView(b.buffer);
  b[39] = 0x03;
  v.setUint32(16, o.lambda ?? 10_000, true);
  v.setUint16(20, 500, true); v.setUint16(22, 2_000, true); v.setUint16(24, 500, true);
  v.setUint16(26, 5_000, true);
  v.setUint16(28, 3445, true); // r_gap: clamp-enforced at band 1000
  b[38] = 1;
  b[46] = 7;
  return { ...decodeAssetGrowthRecordV19(b)!, kinkBps: o.kink ?? 5_000, utilFeeMaxBps: o.utilMax ?? 0 };
}
function inp(g: AssetGrowthV19, o: Partial<QuoteMaxLeverageInput> = {}): QuoteMaxLeverageInput {
  return {
    engineImrBps: 500n, growth: g, lpCapital: 100_000n * M, lpPnl: 0n, lpFeeCredits: 0n, lpEffectivePositionQ: 0n, assetBound: true,
    oiEffLongQ: 0n, oiEffShortQ: 0n, priceE6: M, bankruptcyHlockActive: false,
    v22: { bandBps: 1_000, nowSlot: 1_000n, vol: { liquidationFeeBps: 0n, bandMaxEpochSlots: 600n } },
    ...o,
  };
}

// growth_v19.rs:2307 / :2491 `lam = min(stored λ, λ_depth)`; a stored λ below 1x (lambda_bps >= 1 is valid, :834) is the binding side.
describe("stored λ below λ_depth binds the G8 N_cap", () => {
  it("stored λ 0.5x at tier 0: N_cap 5e10, fee ceil(500 * 1e9 / 5e10) = 10 bps, not 5", () => {
    const i = inp(rec({ lambda: 5_000, kink: 0 }));
    expect(quoteMaxLeverage(i, "long").nCapQ).toBe(50_000n * M);
    const p = previewGrowthOpenFee(i, 0n, 1_000n * M, 30n);
    expect(p.utilFeeBps).toBe(10);
    expect(p.minSignedFeeBpsExMatcher).toBe(40n);
  });
});

// growth_v19.rs `n_cap_g8_q_dials` (what the program reads since 71681f01): λ_eff = min(stored λ, SMOOTHED λ_depth), not the tier step.
describe("nCapG8Q reads the smoothed λ_depth dial", () => {
  it("dial λ_depth 1.5x at step tier 0 (1x): N_cap 1.5e11 with stored 3x", () => {
    const base = { clamp: true, cM: 100_000n * M, lambdaBps: 30_000, tier: 0, capDepth: null, priceE6: M };
    expect(nCapG8Q(base)).toBe(100_000n * M); // step: λ_depth(0) = 1x
    expect(nCapG8Q({ ...base, dials: { kappaBps: 5_000, lambdaDepthBps: 15_000 } })).toBe(150_000n * M);
    expect(nCapG8Q({ ...base, lambdaBps: 12_000, dials: { kappaBps: 5_000, lambdaDepthBps: 15_000 } })).toBe(120_000n * M);
  });
  it("off the clamp the stored λ is used whole (n_cap_g8_q_dials :2303), not clipped to λ_depth", () => {
    expect(nCapG8Q({ clamp: false, cM: 100_000n * M, lambdaBps: 30_000, tier: 0, capDepth: null, priceE6: M })).toBe(300_000n * M);
  });
});

// v16_program.rs `growth_clip_n_cap_view` passes the market's clamp predicate: a v2.2 market with no band (clamp off) prices on the
// stored λ, so a 3x stored λ is NOT cut to λ_depth. (Reachable when the band is dropped after λ was raised; growth_dials_ok caps λ at 1x off-clamp only at the setter.)
describe("v22 input on a market without the clamp", () => {
  it("band 0, stored λ 3x: N_cap 3e11, fee ceil(500 * (2e9 + 1) / 3e11) = 4 bps, not 11", () => {
    const i = inp(rec({ lambda: 30_000, kink: 0 }), { v22: { bandBps: 0, nowSlot: 1_000n, vol: { liquidationFeeBps: 0n, bandMaxEpochSlots: 600n } } });
    expect(quoteMaxLeverage(i, "long").nCapQ).toBe(300_000n * M);
    const p = previewGrowthOpenFee(i, 0n, 2_000n * M + 1n, 30n);
    expect(p.utilFeeBps).toBe(4);
    expect(p.minSignedFeeBpsExMatcher).toBe(34n);
  });
});

// The quote's marginal fee reads the users OI of ITS side (users_side_oi_q on oi_eff_long_q for a long), like the preview.
describe("quoteMaxLeverage: utilisation fee and headroom per side", () => {
  it("users long 80% of N_cap, short 0: long quotes 300 bps, short 0", () => {
    const i = inp(rec({ kink: 5_000 }), { oiEffLongQ: 80_000n * M, oiEffShortQ: 0n });
    const long = quoteMaxLeverage(i, "long");
    const short = quoteMaxLeverage(i, "short");
    expect(long.nCapQ).toBe(100_000n * M);
    expect(long.utilisationFeeBps).toBe(300); // ceil(500 * (0.8 - 0.5) / 0.5)
    expect(long.headroomQ).toBe(20_000n * M);
    expect(short.utilisationFeeBps).toBe(0);
    expect(short.headroomQ).toBe(100_000n * M);
    expect(previewGrowthOpenFee(i, 0n, 1n, 30n).utilFeeBps).toBe(301); // any open pushes u up: ceil(300.00000001)
  });
  it("the THIN side above its kink still quotes the fee (the wrapper charges every bound open, crowd or not)", () => {
    // LP long 10k => longs are the thin side; users long = 90k - 10k = 80k of N_cap 100k
    const i = inp(rec({ kink: 5_000 }), { lpEffectivePositionQ: 10_000n * M, oiEffLongQ: 90_000n * M, oiEffShortQ: 10_000n * M });
    const long = quoteMaxLeverage(i, "long");
    expect(long.crowd).toBe(false);
    expect(long.utilisationFeeBps).toBe(300);
    expect(previewGrowthOpenFee(i, 0n, 1n, 30n).utilFeeBps).toBe(301);
  });
});

// growth_v19.rs:2707 `util_fee_dial_ok_for(band_on = true, ..)` admits any dial 0..=2000 on a clamp (band) market, and the wrapper charges
// with `util_fee_max_effective_bps(stored)` (v16_program.rs:51759): a stored 100 is 100, not raised to the 500 default.
describe("a band-market dial below the default prices at the stored max", () => {
  it("stored util max 100: ceil(100 * (2e9 + 1) / 1e11) = 3 bps, not 11", () => {
    const i = inp(rec({ kink: 0, utilMax: 100 }));
    expect(quoteMaxLeverage(i, "long").nCapQ).toBe(100_000n * M);
    const p = previewGrowthOpenFee(i, 0n, 2_000n * M + 1n, 30n);
    expect(p.utilFeeBps).toBe(3);
    expect(p.minSignedFeeBpsExMatcher).toBe(33n);
  });
});

describe("kink 10_000: a None utilisation fee charges 0 (wrapper unwrap_or(0))", () => {
  it("an open that leaves users OI above N_cap on a kink-100% market previews 0, not the max", () => {
    const i = inp(rec({ kink: 10_000 }), { oiEffLongQ: 100_000n * M - 1n });
    const nCap = quoteMaxLeverage(i, "long").nCapQ!;
    expect(nCap).toBe(100_000n * M);
    const p = previewGrowthOpenFee(i, 0n, 2n * M, 30n);
    expect(p.usersOiAfterQ).toBeGreaterThan(nCap);
    expect(utilisationFeeBps(p.usersOiAfterQ, nCap, 10_000, 500)).toBeNull(); // Rust None
    expect(p.utilFeeBps).toBe(0); // unwrap_or(0); the max would be 500
    expect(p.minSignedFeeBpsExMatcher).toBe(30n);
    expect(p.batchAllowed).toBe(true); // batchAllowed is util-fee-only; the room gate refuses this over-N_cap open separately
  });
  it("max fee 0 returns Some(0) before the kink-100% None", () => {
    expect(utilisationFeeBps(2n, 1n, 10_000, 0)).toBe(0);
    expect(utilisationFeeBps(2n, 1n, 10_000, 500)).toBeNull();
  });
});
