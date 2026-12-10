/**
 * K-5 (2026-10-10): the TRACKED dist/ must match src/. A git pin (`github:dcccrypto/percolator-sdk#<sha>`) installs the
 * committed dist as-is (package.json has no prepare/build step), so a stale dist ships stale code: at e8c4421 the
 * committed dist lacked the stake floor helpers (stakeRealLpSupply, ...) that src exported.
 */
import { describe, expect, it } from "vitest";
import * as src from "../src/index.js";
import * as dist from "../dist/index.js";

describe("tracked dist/ is not stale", () => {
  it("dist exports exactly the runtime names src exports", () => {
    const s = Object.keys(src).sort();
    const d = Object.keys(dist).sort();
    const stale = s.filter((k) => !d.includes(k));
    const extra = d.filter((k) => !s.includes(k));
    // The assertion message is the fix instruction: an author who sees this should not have to guess.
    const fix = "tracked dist/ is stale vs src/. Fix: run `pnpm build` and commit the dist/ changes (git add dist).";
    expect(stale, `${fix} In src but missing from dist: ${stale.join(", ")}`).toEqual([]);
    expect(extra, `${fix} In dist but no longer in src: ${extra.join(", ")}`).toEqual([]);
  });
  it("the stake floor helpers and the NFT override resolver are in dist", () => {
    for (const k of ["stakeRealLpSupply", "stakeHasRealLpHolders", "decodeStakePoolV5", "lotExpOfMarketV22", "resolveNftProgramOverride"]) {
      expect(typeof (dist as Record<string, unknown>)[k], k).toBe("function");
    }
  });
});
