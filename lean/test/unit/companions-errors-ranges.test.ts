import { describe, it, expect } from "vitest";
import { describeCompanionError, COMPANION_ERROR_BANDS, companions, type CompanionName } from "../../src/index.js";

/** Ranges required by the re-vendored clients; names come from the vendored tables, so a code that moves in a client fails here. */
const REQUIRED: Record<CompanionName, [number, number][]> = {
  launcher: [[900, 919], [1090, 1099], [1130, 1135]], betaGate: [[920, 939]], feedRelay: [[960, 981]], positionCustody: [[980, 999]],
  earnTranche: [[1000, 1019], [1100, 1115]], riskController: [[1020, 1039]], longTailVault: [[1040, 1059], [1120, 1127]], bufferTranche: [[1060, 1089]],
};
const covers = (ranges: readonly (readonly [number, number])[], code: number) => ranges.some(([lo, hi]) => code >= lo && code <= hi);
const TABLES: Record<CompanionName, Record<string, number>> = {
  launcher: companions.launcher.LERR, betaGate: companions.betaGate.GERR, feedRelay: companions.feedRelay.RERR, positionCustody: companions.positionCustody.CERR,
  earnTranche: companions.earnTranche.TERR, riskController: companions.riskController.RERR, longTailVault: companions.longTailVault.LERR, bufferTranche: companions.bufferTranche.BERR,
};

describe("companion error ranges vs the vendored tables", () => {
  it.each(Object.entries(REQUIRED) as [CompanionName, [number, number][]][])("%s: the bands contain the required ranges", (c, req) => {
    for (const [lo, hi] of req) for (const code of [lo, hi]) expect(covers(COMPANION_ERROR_BANDS[c].ranges, code), `${c} ${code}`).toBe(true);
  });
  it.each(Object.keys(TABLES) as CompanionName[])("%s: every code of its vendored table resolves, with the program given, to a name from that table", (c) => {
    for (const [name, code] of Object.entries(TABLES[c])) {
      const e = describeCompanionError(code, c);
      expect(e, `${c}.${name}=${code}`).not.toBeNull();
      expect(e!.name.split(" | "), `${c}.${code}`).toContain(name);
    }
  });
  it("the new bands name their codes (not unnamed): launcher 1090-1099/1130-1135, earn 1100-1115, ltv 1120-1127, btranche 1084-1089, relay 974-981, custody 993-997, risk 1032-1038", () => {
    for (const [c, ranges] of [["launcher", [[1090, 1099], [1130, 1135]]], ["earnTranche", [[1100, 1115]]], ["longTailVault", [[1120, 1127]]], ["bufferTranche", [[1084, 1089]]],
      ["feedRelay", [[974, 981]]], ["positionCustody", [[993, 997]]], ["riskController", [[1032, 1038]]]] as [CompanionName, [number, number][]][]) {
      const defined = new Set(Object.values(TABLES[c]));
      for (const [lo, hi] of ranges) {
        const named = [...defined].filter((v) => v >= lo && v <= hi);
        expect(named.length, `${c} ${lo}-${hi} has no named code in the vendored table`).toBeGreaterThan(0);
        for (const code of named) expect(describeCompanionError(code, c)!.name.startsWith("unnamed")).toBe(false);
      }
    }
  });
  it("980 and 981 stay ambiguous without the failing program and resolve with it", () => {
    for (const code of [980, 981]) {
      const amb = describeCompanionError(code)!;
      expect(amb.companion).toBeNull(); expect(amb.candidates?.map((x) => x.companion).sort()).toEqual(["feedRelay", "positionCustody"]);
      expect(describeCompanionError(code, "feedRelay")!.companion).toBe("feedRelay");
      expect(describeCompanionError(code, "positionCustody")!.companion).toBe("positionCustody");
    }
  });
});
