/**
 * Differential test: the margin-path leverage guard in src/abi/lev-guard-limits-v22.ts vs a test-only transcription of the program
 * (test/lev-guard-prog-ref-v22.ts, percolator-prog feat/v22-rc23-2026-10-22 @ c7442467). 2 000 seeded cases per function (20 000 with SDK_HEAVY=1), shared
 * generator in test/lev-guard-prog-diff-v22-kit.ts. The seven functions are split over six test files so the gate runs them in
 * parallel; every file keeps its own seeds and case count. This file: levGuardLeverageOkV22.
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
  it("levGuardLeverageOkV22 = the leverage block (v16_program.rs:47948-47959; vault_lp_v18.rs:344), incl. zero equity", () => {
    const r = rng(0x1e7e);
    for (let k = 0; k < N; k++) {
      const c = genCase(r);
      const tr = R.refTrace(c.mk);
      const lim = levGuardOpenLimitsV22(c.sdk);
      const eq = r.pick([0n, 1n, r.upTo(10n ** 12n), r.upTo(10n ** 22n)]);
      let q = r.pick([0n, 1n, r.upTo(MAX_POS), r.upTo(10n ** 30n)]);
      if (tr.imr !== null && r.chance(0.4)) {
        // land on the edge: the largest q the gate admits, +/- 1
        const edge = (eq * 10_000n * R.POS_SCALE) / tr.imr / c.mk.price;
        q = subSat(edge + r.upTo(R.POS_SCALE), r.upTo(R.POS_SCALE));
      }
      const want = R.refLeverageOk(c.mk, tr, eq, q);
      const got = levGuardLeverageOkV22(lim, eq, q, c.mk.price);
      tally("levGuardLeverageOkV22", got === want, () => j({ eq, q, price: c.mk.price, imr: tr.imr, blocked: tr.blocked, got, want }));
    }
    expect(report("levGuardLeverageOkV22")).toMatchObject({ cases: N, mismatches: 0 });
  });

});
