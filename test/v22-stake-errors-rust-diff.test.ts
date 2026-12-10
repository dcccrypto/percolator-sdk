// Differential test: SDK stake error names (STAKE_ERROR_NAMES 0..32, STAKE_ERRORS_V5 33..50) vs the
// Rust `pub enum StakeError` on the v2.2 stake CI line.
//
// Reference: percolator-stake b3c9d1c439c40634f29b51510c42f7e110dba90b (origin/ci/v22-stake-workflow-1208),
// src/error.rs blob ec7111453795ba90116700342d71648b214049b1 (sha256 a60d6020…3087). fb8fb6e
// (fix/v22-stake-310-313-combined) has the same blob. Every `Name = N,` line inside the enum is
// snapshotted below as [code, rust name, error.rs line]; the enum is 5..180, last variant
// `InsuranceAuthorityFrozen = 50` at :179.
//
// test/v22-stake-errors-v5-vs-rust.test.ts pins the earlier e5792f6 copy; the only difference is the
// doc comment above code 49 (one line longer here), so code 50 moves from :178 to :179. Codes and names match.
//
// Allowed difference: Rust's dead-code `_` prefix on 11 and 12 (`_DeprecatedAdmin…`). The SDK drops
// it, and the test lists exactly those two codes, so any other name change fails.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { STAKE_ERRORS_V5, STAKE_ERROR_NAMES } from "../src/abi/v22-stake-errors.js";

const STAKE_COMMIT = "b3c9d1c439c40634f29b51510c42f7e110dba90b";
const ERROR_RS_BLOB = "ec7111453795ba90116700342d71648b214049b1";

/** [code, Rust variant name, 1-based line in src/error.rs @ b3c9d1c]. */
const RUST_STAKE_ERRORS: ReadonlyArray<readonly [number, string, number]> = [
  [0, "AlreadyInitialized", 7], [1, "NotInitialized", 9], [2, "Unauthorized", 11],
  [3, "CooldownNotElapsed", 13], [4, "InsufficientLpTokens", 15], [5, "ZeroAmount", 17],
  [6, "Overflow", 19], [7, "InvalidMint", 21], [8, "MarketResolved", 23],
  [9, "DepositCapExceeded", 25], [10, "InvalidPda", 27],
  [11, "_DeprecatedAdminAlreadyTransferred", 29], [12, "_DeprecatedAdminNotTransferred", 31],
  [13, "InsufficientVaultBalance", 33], [14, "InvalidPercolatorProgram", 35], [15, "CpiFailed", 37],
  [16, "InvalidAccount", 39], [17, "InvalidPoolMode", 41], [18, "WithdrawalBelowHwmFloor", 43],
  [19, "TrancheNotEnabled", 45], [20, "JuniorBalanceInsufficient", 47], [21, "WrongTranche", 49],
  [22, "ZeroSharesMinted", 54], [23, "NoPendingAdmin", 57], [24, "InsuranceLossOutstanding", 71],
  [25, "CooldownIncreaseRequiresTimelock", 76], [26, "TimelockNotElapsed", 79],
  [27, "NoPendingCooldownProposal", 82], [28, "DepositBelowMinimumLiquidity", 88],
  [29, "NoRealLpHolders", 94], [30, "MarketNotTerminal", 100], [31, "NothingToRecover", 104],
  [32, "UnsupportedWrapperLayout", 110], [33, "ConsentRequired", 114], [34, "DeprecatedV5", 117],
  [35, "InsuranceUnitsInvalid", 121], [36, "LiquidityBufferExhausted", 124],
  [37, "SyncCooldownActive", 126], [38, "InvalidDeployConfig", 129], [39, "NotProtocolAuthority", 132],
  [40, "NoPendingDeployTarget", 134], [41, "NotSupportedOnFirstLoss", 137],
  [42, "AssetAdminNotBurned", 140], [43, "NothingToSync", 142], [44, "InsuranceReadingsDiverged", 147],
  [45, "InsuranceUnitsMismatch", 150], [46, "CreatorAccountRequired", 153],
  [47, "InsuranceCustodyNotBound", 157], [48, "MultiAssetMarketNotSupported", 165],
  [49, "PendingCloseoutGrowth", 173], [50, "InsuranceAuthorityFrozen", 179],
];

/** Codes where the SDK name is the Rust name without its leading `_`. */
const UNDERSCORE_DROPPED = [11, 12];

type Row = { code: number; rust: string; sdk: string | undefined; line: number };

/** SDK name per code, from both tables; throws if the two tables share a code. */
function sdkNames(
  names: Readonly<Record<number, string>>,
  v5: Readonly<Record<number, { name: string }>>,
): Map<number, string> {
  const out = new Map<number, string>();
  for (const [c, n] of Object.entries(names)) out.set(Number(c), n);
  for (const [c, info] of Object.entries(v5)) {
    if (out.has(Number(c))) throw new Error(`code ${c} in both STAKE_ERROR_NAMES and STAKE_ERRORS_V5`);
    out.set(Number(c), info.name);
  }
  return out;
}

/** Every difference between the Rust snapshot and the SDK names. */
function diff(rust: typeof RUST_STAKE_ERRORS, sdk: Map<number, string>) {
  const wrongName: Row[] = [];
  const missing: Row[] = [];
  for (const [code, name, line] of rust) {
    const s = sdk.get(code);
    if (s === undefined) missing.push({ code, rust: name, sdk: s, line });
    else if (s !== name && !(UNDERSCORE_DROPPED.includes(code) && s === name.slice(1) && name.startsWith("_")))
      wrongName.push({ code, rust: name, sdk: s, line });
  }
  const rustCodes = new Set(rust.map(([c]) => c));
  const extra = [...sdk.keys()].filter((c) => !rustCodes.has(c)).sort((a, b) => a - b);
  return { wrongName, missing, extra };
}

/** Parse every `Name = N,` line inside `pub enum StakeError { … }` (used for the live re-check). */
function parseEnum(src: string): Array<[number, string, number]> {
  const lines = src.split("\n");
  const start = lines.findIndex((l) => /^pub enum StakeError\s*\{\s*$/.test(l));
  if (start < 0) throw new Error("pub enum StakeError not found");
  const out: Array<[number, string, number]> = [];
  for (let i = start + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === "}") return out;
    if (t === "" || t.startsWith("//")) continue;
    const m = /^(_?[A-Za-z][A-Za-z0-9]*)\s*=\s*(\d+)\s*,$/.exec(t);
    if (!m) throw new Error(`unparsed enum line ${i + 1}: ${t}`);
    out.push([Number(m[2]), m[1], i + 1]);
  }
  throw new Error("pub enum StakeError not closed");
}

describe(`SDK stake error names vs percolator-stake ${STAKE_COMMIT.slice(0, 7)} src/error.rs`, () => {
  it("snapshot is codes 0..50, each once, in line order", () => {
    expect(RUST_STAKE_ERRORS.map(([c]) => c)).toEqual(Array.from({ length: 51 }, (_, i) => i));
    expect(new Set(RUST_STAKE_ERRORS.map(([, n]) => n)).size).toBe(51);
    const lines = RUST_STAKE_ERRORS.map(([, , l]) => l);
    expect(lines).toEqual([...lines].sort((a, b) => a - b));
  });

  it("every code 0..50 has the same name in the SDK; none missing, none extra", () => {
    const d = diff(RUST_STAKE_ERRORS, sdkNames(STAKE_ERROR_NAMES, STAKE_ERRORS_V5));
    expect(d).toEqual({ wrongName: [], missing: [], extra: [] });
  });

  it("table split: STAKE_ERROR_NAMES is exactly 0..32, STAKE_ERRORS_V5 exactly 33..50", () => {
    expect(Object.keys(STAKE_ERROR_NAMES).map(Number)).toEqual(Array.from({ length: 33 }, (_, i) => i));
    expect(Object.keys(STAKE_ERRORS_V5).map(Number)).toEqual(Array.from({ length: 18 }, (_, i) => i + 33));
  });

  it("money-path refusals keep their names (36 on withdraw, 44 on deposit)", () => {
    expect(STAKE_ERRORS_V5[36].name).toBe("LiquidityBufferExhausted");
    expect(STAKE_ERRORS_V5[44].name).toBe("InsuranceReadingsDiverged");
  });

  it("the only name difference is the dropped `_` on 11 and 12", () => {
    for (const code of UNDERSCORE_DROPPED) {
      const rust = RUST_STAKE_ERRORS.find(([c]) => c === code)![1];
      expect(rust.startsWith("_")).toBe(true);
      expect(STAKE_ERROR_NAMES[code]).toBe(rust.slice(1));
    }
  });

  it("the diff catches a one-code shift, a missing code, an extra code and a wrong name", () => {
    const base = sdkNames(STAKE_ERROR_NAMES, STAKE_ERRORS_V5);
    const shifted = new Map(base);
    shifted.set(44, base.get(45)!);
    shifted.set(45, base.get(44)!);
    expect(diff(RUST_STAKE_ERRORS, shifted).wrongName.map((r) => r.code)).toEqual([44, 45]);

    const missing = new Map(base);
    missing.delete(50);
    expect(diff(RUST_STAKE_ERRORS, missing).missing).toEqual([
      { code: 50, rust: "InsuranceAuthorityFrozen", sdk: undefined, line: 179 },
    ]);

    const extra = new Map(base);
    extra.set(51, "Future");
    expect(diff(RUST_STAKE_ERRORS, extra).extra).toEqual([51]);

    const underscore = new Map(base);
    underscore.set(13, "_InsufficientVaultBalance");
    expect(diff(RUST_STAKE_ERRORS, underscore).wrongName.map((r) => r.code)).toEqual([13]);

    expect(() => sdkNames({ 33: "X" }, { 33: { name: "X" } })).toThrow(/both/);
  });

  // Live re-check against the stake repo when it is checked out next to this one (dev machine only;
  // CI has no stake clone, so the snapshot above is the gate there).
  const stakeRepo = process.env.PERCOLATOR_STAKE_REPO ?? path.join(os.homedir(), "agent-work/percolator-stake");
  const readBlob = (): string | null => {
    if (!fs.existsSync(path.join(stakeRepo, ".git"))) return null;
    try {
      return execFileSync("git", ["-C", stakeRepo, "cat-file", "-p", ERROR_RS_BLOB], { encoding: "utf8" });
    } catch {
      return null;
    }
  };
  const live = readBlob();
  it.skipIf(live === null)("snapshot equals a fresh parse of the error.rs blob", () => {
    expect(parseEnum(live!)).toEqual(RUST_STAKE_ERRORS.map((r) => [...r]));
  });
});
