/**
 * Differential test: the margin-path leverage guard in src/abi/lev-guard-limits-v22.ts vs a test-only transcription of the program
 * (test/lev-guard-prog-ref-v22.ts, percolator-prog feat/v22-rc23-2026-10-22 @ c7442467). 20 000 seeded cases per function, shared
 * generator in test/lev-guard-prog-diff-v22-kit.ts. The seven functions are split over five test files so the gate runs them in
 * parallel; every file keeps its own seeds and case count. This file: levGuardMaxPositionQV22.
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
  it("levGuardMaxPositionQV22 = the largest |after| the leverage block admits (bisection on the monotone Rust gate)", () => {
    const r = rng(0x3a9f);
    for (let k = 0; k < N; k++) {
      const c = genCase(r);
      const tr = R.refTrace(c.mk);
      const lim = levGuardOpenLimitsV22(c.sdk);
      const eq = r.pick([0n, 1n, r.upTo(10n ** 12n), r.upTo(10n ** 22n)]);
      // reference: notional_atoms overflows (refused) above U128_MAX / price, so search [0, that].
      let lo = 0n;
      let hi = R.U128_MAX / c.mk.price;
      if (!R.refLeverageOk(c.mk, tr, eq, 0n)) hi = 0n;
      while (lo < hi) {
        const mid = (lo + hi + 1n) / 2n;
        if (R.refLeverageOk(c.mk, tr, eq, mid)) lo = mid;
        else hi = mid - 1n;
      }
      const got = levGuardMaxPositionQV22(lim, eq, c.mk.price);
      tally("levGuardMaxPositionQV22", got === lo, () => j({ eq, price: c.mk.price, imr: tr.imr, blocked: tr.blocked, got, want: lo }));
    }
    expect(report("levGuardMaxPositionQV22")).toMatchObject({ cases: N, mismatches: 0 });
  });

});
