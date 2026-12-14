/**
 * Differential test: the margin-path leverage guard in src/abi/lev-guard-limits-v22.ts vs a test-only transcription of the program
 * (test/lev-guard-prog-ref-v22.ts, percolator-prog feat/v22-rc23-2026-10-22 @ c7442467). 20 000 seeded cases per function, shared
 * generator in test/lev-guard-prog-diff-v22-kit.ts. The seven functions are split over five test files so the gate runs them in
 * parallel; every file keeps its own seeds and case count. This file: levBurstDecayV22, levObservePriceV22.
 * Set LEV_PROG_DIFF_OUT=<file> to write the per-function mismatch counts (merged across files; run with --maxWorkers=1 to avoid races).
 */
import { describe, expect, it } from "vitest";
import {
  levBurstDecayV22,
  levGuardLeverageOkV22,
  levGuardMaxFillQV22,
  levGuardMaxPositionQV22,
  levGuardOpenLimitsV22,
  levGuardShortCapOkV22,
  levObservePriceV22,
} from "../src/abi/lev-guard-limits-v22.js";
import * as R from "./lev-guard-prog-ref-v22.js";
import { BAND_NAME, DAY, HL, HOUR, MAX_POS, MAX_PRICE, N, U32_MAX, abs, fillOf, genBook, genCase, j, moved, neg, pos, report, rng, slotBack, subSat, tally } from "./lev-guard-prog-diff-v22-kit.js";

describe("lev guard margin path: SDK vs program transcription (20 000 seeded cases per function)", { timeout: 600_000 }, () => {
  it("levBurstDecayV22 = burst_decay (lev_guard_v22.rs:342)", () => {
    const r = rng(0xbd01);
    for (let k = 0; k < N; k++) {
      const peak = r.pick([0n, 1n, U32_MAX, r.upTo(U32_MAX)]);
      const el = r.pick([0n, 1n, HL - 1n, HL, HL + 1n, 31n * HL, 32n * HL - 1n, 32n * HL, (1n << 64n) - 1n, r.upTo(40n * HL), r.upTo(HL)]);
      const want = R.burstDecay(peak, el);
      const got = BigInt(levBurstDecayV22(Number(peak), el));
      tally("levBurstDecayV22", got === want, () => j({ peak, el, got, want }));
    }
    expect(report("levBurstDecayV22")).toMatchObject({ cases: N, mismatches: 0 });
  });

  it("levObservePriceV22 = observe_price (lev_guard_v22.rs:416), incl. u64::MAX prices / slots and sigma null", () => {
    const r = rng(0x0b5e);
    const U64 = R.U64_MAX;
    for (let k = 0; k < N; k++) {
      const top = r.chance(0.15);
      const now = top ? U64 - r.upTo(2n * DAY) : 300_000_000n + r.upTo(100_000_000n);
      const p0 = r.pick([1n, MAX_PRICE, U64, r.upTo(U64), 1_000_000n + r.upTo(1_000_000n)]);
      const b: R.PriceBand = {
        lastPx: r.chance(0.08) ? 0n : moved(r, p0) > U64 ? U64 : moved(r, p0),
        lastSlot: slotBack(r, now, HOUR),
        refPx: r.chance(0.05) ? 0n : p0,
        refSlot: slotBack(r, now, HOUR),
        freezeUntil: r.pick([0n, now, now + 1n, U64, r.upTo(U64)]),
        oracleUntil: r.pick([0n, now, now + 1n, U64, r.upTo(U64)]),
      };
      let px = r.chance(0.05) ? 0n : r.pick([moved(r, b.lastPx || p0), moved(r, b.refPx || p0), U64, 1n]);
      if (px > U64) px = U64;
      const sigma = r.chance(0.3) ? null : r.pick([0n, 1n, U64, U64 / 4n, U64 / 4n + 1n, r.upTo(5_000n), r.upTo(U64)]);
      const [wb, wt] = R.observePrice(b, px, now, sigma);
      const got = levObservePriceV22(b, px, now, sigma);
      if (!top) tally("levObservePriceV22 (slots below u64::MAX - 2 days)", got.trip === wt && j(got.band) === j(wb), () => "");
      tally("levObservePriceV22", got.trip === wt && j(got.band) === j(wb), () => j({ b, px, now, sigma, got, want: { band: wb, trip: wt } }));
    }
    expect(report("levObservePriceV22")).toMatchObject({ cases: N, mismatches: 0 });
  });
});
