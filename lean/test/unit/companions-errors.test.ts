import { describe, it, expect } from "vitest";
import { describeCompanionError, describeError, describeLeanError, COMPANION_ERROR_BANDS, COMPANION_OPS } from "../../src/index.js";
import { FIXTURE_NAMES, loadCompanionFixture } from "../helpers/companions.js";

describe("companion error bands", () => {
  it("bands are disjoint, inside 900-1089, and every named code lies in its own band", () => {
    const bands = Object.entries(COMPANION_ERROR_BANDS).sort((a, b) => a[1].lo - b[1].lo);
    for (let i = 1; i < bands.length; i++) expect(bands[i][1].lo).toBeGreaterThan(bands[i - 1][1].hi);
    for (const [c, b] of bands) {
      expect(b.lo).toBeGreaterThanOrEqual(900); expect(b.hi).toBeLessThanOrEqual(1089);
      for (const [n, v] of Object.entries(b.names)) expect(v >= b.lo && v <= b.hi, `${c}.${n}=${v}`).toBe(true);
    }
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
