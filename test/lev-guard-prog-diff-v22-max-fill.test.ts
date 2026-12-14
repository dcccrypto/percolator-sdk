/**
 * Differential test: the margin-path leverage guard in src/abi/lev-guard-limits-v22.ts vs a test-only transcription of the program
 * (test/lev-guard-prog-ref-v22.ts, percolator-prog feat/v22-rc23-2026-10-22 @ c7442467). 2 000 seeded cases per function (20 000 with SDK_HEAVY=1), shared
 * generator in test/lev-guard-prog-diff-v22-kit.ts. The seven functions are split over six test files so the gate runs them in
 * parallel; every file keeps its own seeds and case count. This file: levGuardMaxFillQV22.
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
  it("levGuardMaxFillQV22 = the largest fill lev_trade_post accepts (size, W1 round, short; leverage excluded)", () => {
    const r = rng(0xf111);
    for (let k = 0; k < N; k++) {
      const c = genCase(r);
      const small = k % 10 === 0; // every 10th case (200 by default, 2 000 with SDK_HEAVY=1) small enough to brute-force every fill
      const bk = genBook(r, c, small);
      const tr = R.refTrace(c.mk);
      const lim = levGuardOpenLimitsV22(c.sdk);
      const dir = r.chance(0.5) ? "long" : "short";
      const sg = dir === "long" ? 1n : -1n;
      const acc = (f: bigint): boolean => R.refTradePost(c.mk, fillOf(bk, sg * f, null), tr) === null;
      const F = levGuardMaxFillQV22(lim, c.sdk, dir, bk.T)!;
      // Past this every fill is risk-increasing and grows |LP| beyond max(|LP before|, n_eff): refused.
      const fMax = abs(bk.T) + 2n * abs(bk.b) + tr.nEff + 2n;
      let want: bigint;
      if (small) {
        want = -1n;
        for (let f = fMax; f >= 0n; f--) if (acc(f)) { want = f; break; }
        // and every smaller fill is accepted too (a "max fill" must not hide a refused gap below it)
        let gap = -1n;
        for (let f = 0n; f <= F && gap < 0n; f++) if (!acc(f)) gap = f;
        tally("levGuardMaxFillQV22 [0, F] all accepted (brute-force slice)", gap < 0n, () => j({ dir, bk, F, gap }));
      } else {
        // over-quote: F itself refused; under-quote: a larger accepted fill among the probes.
        const probes = [F + 1n, F + 2n, abs(bk.T), abs(bk.T) + 1n, abs(bk.b), 2n * abs(bk.b), tr.nEff, tr.nEff + abs(bk.b), fMax];
        for (let p = 0; p < 24; p++) probes.push(F + 1n + r.upTo(fMax > F ? fMax - F : 0n));
        want = acc(F) ? F : -1n;
        for (const p of probes) if (p > (want < 0n ? -1n : want) && acc(p)) want = p;
        if (want < 0n) want = -2n; // F refused and nothing found: still a mismatch
      }
      if (F !== want) tally(F > want ? "levGuardMaxFillQV22 over-quote" : "levGuardMaxFillQV22 under-quote", false, () => "");
      tally("levGuardMaxFillQV22", F === want, () => j({ dir, bk, nEff: tr.nEff, roundLive: tr.roundLive, blocked: tr.blocked, F, want }));
    }
    expect(report("levGuardMaxFillQV22")).toMatchObject({ cases: N, mismatches: 0 });
    expect(report("levGuardMaxFillQV22 [0, F] all accepted (brute-force slice)")).toMatchObject({ cases: N / 10, mismatches: 0 });
  });
});
