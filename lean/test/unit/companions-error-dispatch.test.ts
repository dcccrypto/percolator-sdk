import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import {
  describeCompanionError, describeError, COMPANION_ERROR_BANDS, resolveCompanionError, companionForProgram, failingProgramOf, describeTxFailure,
  type CompanionDeployment,
} from "../../src/index.js";

/** Tables shaped like the head companion clients (companions-int/client): FeedRelay and PositionCustody both use 980/981. */
const HEAD_BANDS = {
  launcher: { ranges: [[900, 919], [1090, 1099], [1130, 1135]] as [number, number][], names: { notAuthorized: 919, newA: 1095, newB: 1131 } },
  betaGate: { ranges: [[920, 939]] as [number, number][], names: { gateX: 925 } },
  feedRelay: { ranges: [[960, 979], [980, 981]] as [number, number][], names: { progMismatch: 960, notUpgradeAuth: 980, notPinnable: 981 } },
  positionCustody: { ranges: [[980, 999]] as [number, number][], names: { progMismatch: 980, dexMismatch: 981, notHolder: 982 } },
  earnTranche: { ranges: [[1000, 1019], [1100, 1115]] as [number, number][], names: { coverViolated: 1007, late: 1105 } },
  riskController: { ranges: [[1020, 1039]] as [number, number][], names: { oiLock: 1029 } },
  longTailVault: { ranges: [[1040, 1059], [1120, 1127]] as [number, number][], names: { ltvLate: 1122 } },
  bufferTranche: { ranges: [[1060, 1089]] as [number, number][], names: { bt: 1061 } },
};

describe("companion error dispatch by program", () => {
  it("980 / 981 mean different things for FeedRelay and PositionCustody", () => {
    expect(resolveCompanionError(HEAD_BANDS, 980, "feedRelay")).toEqual({ companion: "feedRelay", code: 980, name: "notUpgradeAuth" });
    expect(resolveCompanionError(HEAD_BANDS, 980, "positionCustody")).toEqual({ companion: "positionCustody", code: 980, name: "progMismatch" });
    expect(resolveCompanionError(HEAD_BANDS, 981, "feedRelay")?.name).toBe("notPinnable");
    expect(resolveCompanionError(HEAD_BANDS, 981, "positionCustody")?.name).toBe("dexMismatch");
  });
  it("without a companion, a shared code is explicitly ambiguous, never silently one of them", () => {
    const r = resolveCompanionError(HEAD_BANDS, 980)!;
    expect(r.name).toBe("ambiguous: feedRelay.notUpgradeAuth | positionCustody.progMismatch");
    expect(r.companion).toBeNull();
    expect(r.candidates?.map((c) => c.companion)).toEqual(["feedRelay", "positionCustody"]);
  });
  it("a code only one companion defines resolves without a companion", () => {
    expect(resolveCompanionError(HEAD_BANDS, 982)).toEqual({ companion: "positionCustody", code: 982, name: "notHolder" });
    expect(resolveCompanionError(HEAD_BANDS, 962)?.companion).toBe("feedRelay");
  });
  it("non-contiguous ranges resolve to the right companion", () => {
    for (const [code, who] of [[1095, "launcher"], [1131, "launcher"], [1105, "earnTranche"], [1122, "longTailVault"]] as const) {
      expect(resolveCompanionError(HEAD_BANDS, code)?.companion).toBe(who);
    }
    expect(resolveCompanionError(HEAD_BANDS, 1090)?.companion).toBe("launcher");
    expect(resolveCompanionError(HEAD_BANDS, 1099)?.companion).toBe("launcher");
    expect(resolveCompanionError(HEAD_BANDS, 1115)?.companion).toBe("earnTranche");
    expect(resolveCompanionError(HEAD_BANDS, 1127)?.companion).toBe("longTailVault");
    expect(resolveCompanionError(HEAD_BANDS, 1135)?.companion).toBe("launcher");
  });
  it("a code outside the companion's own ranges is null when a companion is given; unknown code is null", () => {
    expect(resolveCompanionError(HEAD_BANDS, 1007, "feedRelay")).toBeNull();
    expect(resolveCompanionError(HEAD_BANDS, 104)).toBeNull();
    expect(resolveCompanionError(HEAD_BANDS, 950)).toBeNull();
    expect(resolveCompanionError(HEAD_BANDS, 1136)).toBeNull();
    expect(resolveCompanionError(HEAD_BANDS, 1116)).toBeNull();
  });
  it("the shipped table covers every non-contiguous range and exposes the 980/981 overlap", () => {
    const r = (c: keyof typeof COMPANION_ERROR_BANDS) => COMPANION_ERROR_BANDS[c].ranges;
    expect(r("launcher")).toEqual([[900, 919], [1090, 1099], [1130, 1135]]);
    expect(r("earnTranche")).toEqual([[1000, 1019], [1100, 1115]]);
    expect(r("longTailVault")).toEqual([[1040, 1059], [1120, 1127]]);
    expect(r("bufferTranche")).toEqual([[1060, 1089]]);
    expect(describeCompanionError(980, "positionCustody")?.name).toBe("progMismatch");
    expect(describeCompanionError(980, "feedRelay")?.companion).toBe("feedRelay");
    expect(describeCompanionError(980)?.name).toMatch(/^ambiguous: /);
    expect(describeError(980)).toMatch(/^ambiguous: /);
    expect(describeError(980, "positionCustody")).toBe("positionCustody.progMismatch");
    expect(describeCompanionError(1095)?.companion).toBe("launcher");
    expect(describeCompanionError(1105)?.companion).toBe("earnTranche");
    expect(describeCompanionError(1122)?.companion).toBe("longTailVault");
    expect(describeCompanionError(1131)?.companion).toBe("launcher");
    expect(describeCompanionError(104)).toBeNull();
  });
});

describe("program id -> companion", () => {
  const k = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
  const dep: CompanionDeployment = { programs: { feedRelay: k(1), positionCustody: k(2) }, launcherCfgs: [], gateCfg: null };
  it("companionForProgram maps a program id through the deployment", () => {
    expect(companionForProgram(dep, k(1))).toBe("feedRelay");
    expect(companionForProgram(dep, k(2).toBase58())).toBe("positionCustody");
    expect(companionForProgram(dep, k(9))).toBeNull();
  });
  it("failingProgramOf reads the failing program from the logs; describeTxFailure dispatches on it", () => {
    const logs = [`Program ${k(1).toBase58()} invoke [1]`, `Program ${k(1).toBase58()} failed: custom program error: 0x3d4`];
    expect(failingProgramOf({ logs })).toBe(k(1).toBase58());
    expect(describeTxFailure({ logs }, dep)).toMatch(/^feedRelay\./);
    const logs2 = [`Program ${k(2).toBase58()} failed: custom program error: 0x3d4`];
    expect(describeTxFailure({ logs: logs2 }, dep)).toBe("positionCustody.progMismatch");
    expect(describeTxFailure({ logs: ["Program 111 failed: custom program error: 0x3d4"] }, dep)).toMatch(/^ambiguous: /);
    expect(describeTxFailure(new Error("boom"), dep)).toBeNull();
  });
});

describe("the shipped (re-vendored) name tables", () => {
  it("feedRelay+980 -> notUpgradeAuth, feedRelay+981 -> notPinnable, custody+980 -> progMismatch, custody+981 -> dexMismatch; a bare code stays ambiguous", () => {
    expect(describeCompanionError(980, "feedRelay")).toEqual({ companion: "feedRelay", code: 980, name: "notUpgradeAuth" });
    expect(describeCompanionError(981, "feedRelay")).toEqual({ companion: "feedRelay", code: 981, name: "notPinnable" });
    expect(describeCompanionError(980, "positionCustody")).toEqual({ companion: "positionCustody", code: 980, name: "progMismatch" });
    expect(describeCompanionError(981, "positionCustody")).toEqual({ companion: "positionCustody", code: 981, name: "dexMismatch" });
    for (const code of [980, 981]) {
      const bare = describeCompanionError(code)!;
      expect(bare.companion).toBeNull();
      expect(bare.candidates?.map((c) => c.companion)).toEqual(["feedRelay", "positionCustody"]);
      expect(bare.name).not.toMatch(/unnamed/);
    }
    expect(describeError(980, "feedRelay")).toBe("feedRelay.notUpgradeAuth");
    expect(describeError(981, "positionCustody")).toBe("positionCustody.dexMismatch");
  });
});

describe("which program failed: the origin of the error, not a caller that passed it on", () => {
  const k = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
  const dep: CompanionDeployment = { programs: { feedRelay: k(1), positionCustody: k(2), launcher: k(3) }, launcherCfgs: [], gateCfg: null };
  const id = (n: number) => k(n).toBase58();
  it("a CPI chain logs the inner program's failure first and the caller's after it with the same code: 980 belongs to the inner program", () => {
    // PositionCustody (outer) invoked FeedRelay (inner) that refused with 980; the runtime then fails the outer instruction with the same code
    const logs = [
      `Program ${id(2)} invoke [1]`, `Program ${id(1)} invoke [2]`,
      `Program ${id(1)} failed: custom program error: 0x3d4`, `Program ${id(2)} failed: custom program error: 0x3d4`,
    ];
    expect(failingProgramOf({ logs })).toBe(id(1));
    expect(describeTxFailure({ logs }, dep)).toBe("feedRelay.notUpgradeAuth");
  });
  it("an outer program that turns an inner failure into its own code is named for the code it returned", () => {
    // Launcher called a program that failed with 0x6b (107); the launcher swallowed it and returned its own 900 (0x384)
    const logs = [
      `Program ${id(3)} invoke [1]`, `Program ${id(9)} invoke [2]`,
      `Program ${id(9)} failed: custom program error: 0x6b`, `Program ${id(3)} failed: custom program error: 0x384`,
    ];
    const e = { message: "Transaction simulation failed: Error processing Instruction 0: custom program error: 0x384", logs };
    expect(failingProgramOf(e)).toBe(id(3));
    expect(describeTxFailure(e, dep)).toBe("launcher.progMismatch");
  });
  it("a single failing program is unchanged", () => {
    expect(failingProgramOf({ logs: [`Program ${id(2)} failed: custom program error: 0x3d4`] })).toBe(id(2));
  });
});
