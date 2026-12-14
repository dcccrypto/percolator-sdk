/**
 * Differential test: the margin-path leverage guard in src/abi/lev-guard-limits-v22.ts vs a test-only transcription of the program
 * (test/lev-guard-prog-ref-v22.ts, percolator-prog feat/v22-rc23-2026-10-22 @ c7442467). 2 000 seeded cases per function (20 000 with SDK_HEAVY=1), shared
 * generator in test/lev-guard-prog-diff-v22-kit.ts. The seven functions are split over six test files so the gate runs them in
 * parallel; every file keeps its own seeds and case count. This file: levGuardOpenLimitsV22.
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
  it("levGuardOpenLimitsV22 = lev_trade_post's taker-independent values (v16_program.rs:47908-47970)", () => {
    const r = rng(0x0e11);
    const seen = new Set<string>();
    for (let k = 0; k < N; k++) {
      const c = genCase(r);
      const tr = R.refTrace(c.mk);
      const lim = levGuardOpenLimitsV22(c.sdk);
      const wantBlocked = tr.blocked === "guard_required" ? "guard-missing" : tr.blocked === "age_under_6h" ? "age-under-6h" : null;
      seen.add(`blocked:${wantBlocked}`);
      if (wantBlocked === null) {
        seen.add(`band:${BAND_NAME(tr.band)}`).add(`roundLive:${tr.roundLive}`).add(`frozen:${tr.frozen}`).add(`mOracle:${tr.mOracle}`);
        seen.add(`imr:${tr.imr === null ? "null" : "set"}`);
      }
      let ok = lim.applies && lim.blocked === wantBlocked;
      if (ok && wantBlocked === null) {
        ok = lim.band === BAND_NAME(tr.band) && lim.roundLive === tr.roundLive && lim.frozen === tr.frozen && lim.mOracle === tr.mOracle &&
          BigInt(lim.lEffX100) === tr.lEff && lim.imrBps === tr.imr && lim.nEffQ === tr.nEff &&
          j([lim.overlay!.jDumpBps, lim.overlay!.mIndBps, lim.overlay!.lCapX100, lim.overlay!.nMultBps].map(BigInt)) === j([tr.overlay.j, tr.overlay.m, tr.overlay.l, tr.overlay.n]);
      }
      tally("levGuardOpenLimitsV22", ok, () => j({ mk: c.mk, lim: { ...lim, guard: undefined }, tr }));
    }
    expect(report("levGuardOpenLimitsV22")).toMatchObject({ cases: N, mismatches: 0 });
    // the default (smaller) run still reaches every verdict, every open band and both sides of each flag
    expect([...seen].sort()).toEqual([
      "band:Day", "band:Mature", "band:Month", "band:Week", "blocked:age-under-6h", "blocked:guard-missing", "blocked:null",
      "frozen:false", "frozen:true", "imr:null", "imr:set", "mOracle:false", "mOracle:true", "roundLive:false", "roundLive:true",
    ]);
  });

});
