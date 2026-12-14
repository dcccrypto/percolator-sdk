/**
 * Differential test: the margin-path leverage guard in src/abi/lev-guard-limits-v22.ts vs a test-only transcription of the program
 * (test/lev-guard-prog-ref-v22.ts, percolator-prog feat/v22-rc23-2026-10-22 @ c7442467). 2 000 seeded cases per function (20 000 with SDK_HEAVY=1), shared
 * generator in test/lev-guard-prog-diff-v22-kit.ts. The seven functions are split over six test files so the gate runs them in
 * parallel; every file keeps its own seeds and case count. This file: levGuardShortCapOkV22.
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
import { BAND_NAME, DAY, HL, HOUR, MAX_POS, MAX_PRICE, N_FN as N, U32_MAX, abs, fillOf, genBook, genCase, j, moved, neg, pos, report, rng, slotBack, subSat, tally } from "./lev-guard-prog-diff-v22-kit.js";

describe("lev guard margin path: SDK vs program transcription (2 000 seeded cases per function; 20 000 with SDK_HEAVY=1)", { timeout: 600_000 }, () => {
  it("levGuardShortCapOkV22 = the short block (v16_program.rs:47975-47984) on the post-fill OI", () => {
    const r = rng(0x5c0a);
    for (let k = 0; k < N; k++) {
      const c = genCase(r);
      const bk = genBook(r, c);
      const tr = R.refTrace(c.mk);
      const lim = levGuardOpenLimitsV22(c.sdk);
      const s = -r.pick([0n, 1n, abs(bk.T), abs(bk.T) + 1n, r.upTo(1_000n), r.upTo(MAX_POS)]) * (r.chance(0.9) ? 1n : -1n);
      const want = R.refShortCapOk(c.mk, tr, fillOf(bk, s, null));
      const got = levGuardShortCapOkV22(lim, c.sdk, bk.T, s);
      tally("levGuardShortCapOkV22", got === want, () => j({ bk, s, cM: c.mk.cM, price: c.mk.price, band: tr.band, got, want }));
    }
    expect(report("levGuardShortCapOkV22")).toMatchObject({ cases: N, mismatches: 0 });
  });

});
