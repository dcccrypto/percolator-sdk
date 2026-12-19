import { describe, it, expect } from "vitest";
import { describeCompanionError, describeError, describeLeanError, COMPANION_ERROR_BANDS, COMPANION_OPS } from "../../src/index.js";
import { FIXTURE_NAMES, loadCompanionFixture } from "../helpers/companions.js";

describe("companion error bands", () => {
  it("each companion's ranges are well-formed, inside 900-1135, and every named code lies in one of its own ranges; only FeedRelay/PositionCustody (980-981) and Launcher/BufferTranche (1090) overlap", () => {
    const bands = Object.entries(COMPANION_ERROR_BANDS);
    for (const [c, b] of bands) {
      for (const [lo, hi] of b.ranges) { expect(lo).toBeGreaterThanOrEqual(900); expect(hi).toBeLessThanOrEqual(1135); expect(lo).toBeLessThanOrEqual(hi); }
      for (const [n, v] of Object.entries(b.names)) expect(b.ranges.some(([lo, hi]) => v >= lo && v <= hi), `${c}.${n}=${v}`).toBe(true);
    }
    const overlaps = new Set<string>();
    for (let i = 0; i < bands.length; i++) for (let j = i + 1; j < bands.length; j++) {
      for (const [a, b] of bands[i][1].ranges) for (const [x, y] of bands[j][1].ranges) {
        if (a <= y && x <= b) overlaps.add(`${[bands[i][0], bands[j][0]].sort().join("+")}:${Math.max(a, x)}-${Math.min(b, y)}`);
      }
    }
    expect([...overlaps].sort()).toEqual(["bufferTranche+launcher:1090-1090", "feedRelay+positionCustody:980-981"]);
  });
  it("1090 is Launcher.oracleTerms and BufferTranche.priceGuard: ambiguous without the program, exact with it", () => {
    const amb = describeCompanionError(1090);
    expect(amb?.companion).toBeNull();
    expect(amb?.candidates?.map((c) => `${c.companion}.${c.name}`).sort()).toEqual(["bufferTranche.priceGuard", "launcher.oracleTerms"]);
    expect(describeCompanionError(1090, "bufferTranche")).toEqual({ companion: "bufferTranche", code: 1090, name: "priceGuard" });
    expect(describeCompanionError(1090, "launcher")).toEqual({ companion: "launcher", code: 1090, name: "oracleTerms" });
  });
  it("BufferTranche InitTranche inlines Launcher.verifiedNow: its Launcher codes are named when the program is BufferTranche, and only then", () => {
    expect(describeCompanionError(904, "bufferTranche")).toEqual({ companion: "bufferTranche", code: 904, name: "launcher.cfgMismatch" });
    expect(describeCompanionError(1092, "bufferTranche")).toEqual({ companion: "bufferTranche", code: 1092, name: "launcher.badVersion" });
    expect(describeCompanionError(1131, "bufferTranche")).toEqual({ companion: "bufferTranche", code: 1131, name: "launcher.notPinnable" });
    expect(describeCompanionError(913, "bufferTranche")?.name).toMatch(/^launcher\.(badAdapter|badRelay)( \| launcher\.(badAdapter|badRelay))?$/);
    expect(describeError(904, "bufferTranche")).toBe("bufferTranche.launcher.cfgMismatch");
    // a Launcher code that verifiedNow cannot raise stays unnamed for BufferTranche; other companions get no borrowed names
    expect(describeCompanionError(905, "bufferTranche")).toBeNull();
    expect(describeCompanionError(904, "riskController")).toBeNull();
    // the borrowed set is exactly the Launcher-defined codes verifiedNow can raise (Launcher.lean verifiedNow -> checkCfg, oracleReadNowInto -> legReadInto): no more, no fewer names (its OracleAdapter codes 302/304/305 are named by the fallback table)
    expect(Object.keys(COMPANION_ERROR_BANDS.bufferTranche.alsoRaises!.names).sort()).toEqual(["badAdapter", "badRelay", "badVersion", "cfgMismatch", "notPinnable"]);
    expect(Object.values(COMPANION_ERROR_BANDS.bufferTranche.alsoRaises!.names).every((v) => Number.isInteger(v))).toBe(true);
    expect(describeCompanionError(900, "bufferTranche")).toBeNull();   // progMismatch: not on that path
    expect(describeCompanionError(913, "bufferTranche")?.name).toBe("launcher.badAdapter | launcher.badRelay");
    // without the failing program a bare code is still the Launcher's
    expect(describeCompanionError(904)).toEqual({ companion: "launcher", code: 904, name: "cfgMismatch" });
  });
  it("covers every companion of COMPANION_OPS", () => {
    expect(Object.keys(COMPANION_ERROR_BANDS).sort()).toEqual(Object.keys(COMPANION_OPS).sort());
  });
  it("names a code, joins aliases, and falls back to Toly's table outside the bands", () => {
    expect(describeCompanionError(915)).toEqual({ companion: "launcher", code: 915, name: "alreadyActive" });
    expect(describeCompanionError(913)?.name).toBe("badAdapter | badRelay"); // two names, one code in the client
    expect(describeCompanionError(1007)).toEqual({ companion: "earnTranche", code: 1007, name: "coverViolated" });
    expect(describeCompanionError(104)).toBeNull();
    expect(describeCompanionError(950)).toBeNull(); // stake-buffer band: no on-chain program
    expect(describeError(1029)).toBe("riskController.oiLock");
    expect(describeError(104)).toBe(describeLeanError(104));
  });
  it("every refusal code captured from the companion e2e runs maps to a named companion error or one of Toly's", () => {
    const codes = new Map<number, number>();
    for (const n of FIXTURE_NAMES) for (const c of loadCompanionFixture(n).calls) if (c.chain.ok === false && typeof c.chain.code === "number") codes.set(c.chain.code, (codes.get(c.chain.code) ?? 0) + 1);
    expect(codes.size).toBeGreaterThan(20);
    const bad: number[] = [];
    for (const code of codes.keys()) {
      const c = describeCompanionError(code);
      if (c ? c.name.startsWith("unnamed") : describeLeanError(code).startsWith("custom:")) bad.push(code);
    }
    expect(bad).toEqual([]);
    expect([...codes.keys()].filter((k) => describeCompanionError(k)).length).toBeGreaterThan(15);
  });
});
