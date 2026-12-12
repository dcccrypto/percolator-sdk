// Differential test: src/solana/stake-errors.ts (STAKE_ERRORS hint text, STAKE_PROGRAM_IDS) vs the stake
// program the v2.2 devnet runs.
//
// Reference: percolator-stake f5bbd6c5659443244be5d81524cd22dff62de364 (origin/devnet/v22-fresh-ids-growth),
// fixtures in test/fixtures/stake/v22-growth-f5bbd6c/ (byte copies, sha256 pinned below):
//   error.rs.txt                         = src/error.rs (blob 14cba82a), `pub enum StakeError` 0..46 + `error_hint()`
//   processor-dispatch-425-470.rs.txt    = src/processor.rs:425-470, the dispatch arms that return DeprecatedV5
//   processor-accrue-mode-2955-2969.rs.txt = src/processor.rs:2955-2969, AccrueFees' pool-mode gate (refuses only mode > 1)
//   lib-declare-id-99-101.rs.txt         = src/lib.rs:99-101, the devnet `declare_id!`
//   wrapper-v16-program-1237-1239.rs.txt = percolator-prog 8dbcd47af0a5fd0cb322e86d0ff6ac82dffaa086
//                                          (origin/devnet/v22-fresh-ids-growth) src/v16_program.rs:1237-1239,
//                                          the devnet wrapper's pinned STAKE_PROGRAM_ID. The live 5NGg build
//                                          (prog 30081c90, v16_program.rs:1329-1331) pins the same id.
//
// What this checks, per StakeError code:
//   1. parseErrorFromLogs on a stake-program log line returns the Rust variant name and the SDK hint, and
//      which table that hint comes from (STAKE_ERRORS_V5 first, then STAKE_ERRORS; the two key sets are disjoint).
//   2. Each STAKE_ERRORS hint opens with the same phrase as the program's own `error_hint()` text, except the
//      listed codes where the SDK deliberately differs (reason given per code).
//   3. No SDK hint tells the user to call an instruction this program always refuses with DeprecatedV5,
//      unless the same sentence says it is pre-v5.
//   4. Code 17 (InvalidPoolMode) does not cite AccrueFees on an insurance pool as its example: AccrueFees accepts mode 0.
//   5. STAKE_PROGRAM_IDS.devnet == the stake `declare_id!` == the wrapper's pinned STAKE_PROGRAM_ID.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { STAKE_ERRORS, STAKE_PROGRAM_IDS } from "../src/solana/stake-errors.js";
import { STAKE_ERRORS_V5, STAKE_ERROR_NAMES } from "../src/abi/v22-stake-errors.js";
import { parseErrorFromLogs } from "../src/abi/errors.js";
import { PROGRAM_IDS_DEVNET_V22 } from "../src/config/program-id-strings.js";

const STAKE_COMMIT = "f5bbd6c5659443244be5d81524cd22dff62de364";
const DIR = path.join(__dirname, "fixtures/stake/v22-growth-f5bbd6c");
const FIXTURE_SHA256: Record<string, string> = {
  "error.rs.txt": "cfd8fea3d37555d8b0d69a39b3331d0d67a77de946f0fdcd8a42b6261c7df10d",
  "processor-dispatch-425-470.rs.txt": "9cbac3f10a1dd56181e3a3c1af0b2b576758bef5522286e94b43750e8e5491a6",
  "processor-accrue-mode-2955-2969.rs.txt": "f37918a23152db54d837955066b80d7b0e2b5e8b652f28e267661b3efa3bddeb",
  "lib-declare-id-99-101.rs.txt": "3c03b3400d1b5ad740b33e11ca77d0632bc6d2807fdf013366f36c3b6ffa22a2",
  "wrapper-v16-program-1237-1239.rs.txt": "743bed42c35663c91e94ea4a002baf577b6a1c5b8f7fabe69f2238bc376d4d73",
};
const read = (f: string) => fs.readFileSync(path.join(DIR, f), "utf8");

/** `Name = N,` lines inside `pub enum StakeError { ... }`. */
function parseEnum(src: string): Map<number, string> {
  const lines = src.split("\n");
  const start = lines.findIndex((l) => /^pub enum StakeError \{$/.test(l));
  if (start < 0) throw new Error("pub enum StakeError not found");
  const out = new Map<number, string>();
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l === "}") return out;
    if (l === "" || l.startsWith("//")) continue;
    const m = /^(_?[A-Za-z0-9]+) = (\d+),$/.exec(l);
    if (!m) throw new Error(`unparsed enum line ${i + 1}: ${l}`);
    const code = Number(m[2]);
    if (out.has(code)) throw new Error(`duplicate code ${code}`);
    out.set(code, m[1]);
  }
  throw new Error("enum not closed");
}

/** `N => "text",` arms of `pub fn error_hint(code: u32)`. */
function parseErrorHint(src: string): Map<number, string> {
  const body = src.slice(src.indexOf("pub fn error_hint(code: u32)"));
  const out = new Map<number, string>();
  for (const m of body.matchAll(/^\s*(\d+) => "((?:[^"\\]|\\.)*)",$/gm)) out.set(Number(m[1]), m[2]);
  return out;
}

/** Text before the first " — " (or ":"), lower-cased, parenthesised tags and articles dropped. */
function lead(hint: string): string {
  const head = hint.split(/ — |: /)[0];
  return head
    .replace(/\([^)]*\)/g, "")
    .toLowerCase()
    .replace(/\b(a|an|the)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Codes whose SDK opening phrase deliberately differs from the program's error_hint(). */
const LEAD_DIFFERS: Record<number, string> = {
  // The variants are `_DeprecatedAdminAlreadyTransferred` / `_DeprecatedAdminNotTransferred`; the program's
  // error_hint() still carries the pre-deprecation text. The SDK follows the variant.
  11: "deprecated",
  12: "deprecated",
  // Same meaning, SDK reworded as a sentence (variant NoRealLpHolders).
  29: "no real lp holders yet",
};

const enumText = read("error.rs.txt");
const VARIANTS = parseEnum(enumText);
const RUST_HINTS = parseErrorHint(enumText);
const sdkName = (rust: string) => rust.replace(/^_/, "");
const logLine = (programId: string, code: number) =>
  `Program ${programId} failed: custom program error: 0x${code.toString(16)}`;

describe(`stake-errors.ts vs percolator-stake ${STAKE_COMMIT.slice(0, 7)} (v2.2 devnet)`, () => {
  it("fixtures are the pinned byte copies", () => {
    for (const [f, sha] of Object.entries(FIXTURE_SHA256)) {
      expect(crypto.createHash("sha256").update(fs.readFileSync(path.join(DIR, f))).digest("hex"), f).toBe(sha);
    }
  });

  it("enum parses to contiguous codes 0..46 and error_hint() covers each", () => {
    expect([...VARIANTS.keys()]).toEqual(Array.from({ length: 47 }, (_, i) => i));
    expect(VARIANTS.get(46)).toBe("CreatorAccountRequired");
    expect([...RUST_HINTS.keys()].sort((a, b) => a - b)).toEqual([...VARIANTS.keys()]);
  });

  it("the two SDK tables do not overlap and together cover every Rust code", () => {
    const legacy = Object.keys(STAKE_ERRORS).map(Number);
    const v5 = Object.keys(STAKE_ERRORS_V5).map(Number);
    expect(legacy.filter((c) => v5.includes(c))).toEqual([]);
    for (const code of VARIANTS.keys()) {
      expect(STAKE_ERRORS[code] !== undefined || STAKE_ERRORS_V5[code] !== undefined, `code ${code}`).toBe(true);
    }
    // 47..50 come from later stake lines (c731b21 / e5792f6), past this enum.
    expect(v5.filter((c) => !VARIANTS.has(c))).toEqual([47, 48, 49, 50]);
    expect(legacy.filter((c) => !VARIANTS.has(c))).toEqual([]);
  });

  for (const [code, variant] of VARIANTS) {
    it(`code ${code} ${variant}: parser returns the variant name and the matching table's hint`, () => {
      const parsed = parseErrorFromLogs([logLine(STAKE_PROGRAM_IDS.devnet, code)]);
      expect(parsed?.program).toBe("stake");
      expect(parsed?.code).toBe(code);
      expect(parsed?.name).toBe(sdkName(variant));
      const v5 = STAKE_ERRORS_V5[code];
      if (v5) {
        expect(v5.name).toBe(sdkName(variant));
        expect(parsed?.hint).toBe(v5.hint);
      } else {
        expect(STAKE_ERROR_NAMES[code]).toBe(sdkName(variant));
        expect(parsed?.hint).toBe(STAKE_ERRORS[code]);
      }
    });
  }

  for (const code of Object.keys(STAKE_ERRORS).map(Number)) {
    it(`code ${code} ${VARIANTS.get(code)}: STAKE_ERRORS opens like the program's error_hint()`, () => {
      const expected = LEAD_DIFFERS[code] ?? lead(RUST_HINTS.get(code)!);
      expect(lead(STAKE_ERRORS[code])).toBe(expected);
    });
  }

  it("no hint sends the user to an instruction the v2.2 program refuses with DeprecatedV5", () => {
    const dispatch = read("processor-dispatch-425-470.rs.txt");
    const removed = [...dispatch.matchAll(/StakeInstruction::(\w+) \{ \.\. \} => Err\(StakeError::DeprecatedV5\.into\(\)\)/g)].map(
      (m) => m[1],
    );
    expect(removed).toEqual(["FlushToInsurance", "RecoverFlushedInsurance"]);
    const bad: string[] = [];
    const hints: [number, string][] = [
      ...Object.entries(STAKE_ERRORS).map(([c, h]) => [Number(c), h] as [number, string]),
      ...Object.entries(STAKE_ERRORS_V5).map(([c, i]) => [Number(c), i.hint] as [number, string]),
    ];
    for (const [code, hint] of hints) {
      for (const sentence of hint.split(/(?<=[.;])\s+/)) {
        for (const ix of removed) {
          if (sentence.includes(ix) && !/pre-v5/i.test(sentence)) bad.push(`${code}: ${ix}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("code 17 InvalidPoolMode does not name AccrueFees on an insurance pool (the program accepts it)", () => {
    const gate = read("processor-accrue-mode-2955-2969.rs.txt");
    expect(gate).toContain("// Modes 0 (insurance pool) and 1 (trading LP) both accrue fees.");
    expect(gate).toMatch(/if pool\.pool_mode > 1 \{\n\s*msg!\("AccrueFees: unknown pool mode"\);\n\s*return Err\(StakeError::InvalidPoolMode\.into\(\)\);/);
    expect(VARIANTS.get(17)).toBe("InvalidPoolMode");
    expect(STAKE_ERRORS[17]).not.toMatch(/AccrueFees on (an )?insurance pool/i);
  });

  it("STAKE_PROGRAM_IDS.devnet is the stake declare_id and the v2.2 devnet wrapper's pinned STAKE_PROGRAM_ID", () => {
    const declared = /^#\[cfg\(feature = "devnet"\)\]\nsolana_program::declare_id!\("(\w+)"\);/m.exec(read("lib-declare-id-99-101.rs.txt"))?.[1];
    const pinned = /#\[cfg\(feature = "devnet"\)\]\n\s*pub const STAKE_PROGRAM_ID: solana_program::pubkey::Pubkey =\n\s*solana_program::pubkey!\("(\w+)"\);/.exec(
      read("wrapper-v16-program-1237-1239.rs.txt"),
    )?.[1];
    expect(declared).toBe("7JrgAUHi4PxaRv5JKHoGAxodDFbozYexpERei66Xgq4V");
    expect(pinned).toBe(declared);
    expect(STAKE_PROGRAM_IDS.devnet).toBe(declared);
    expect(PROGRAM_IDS_DEVNET_V22.vault).toBe(declared);
    // A failing stake tx on that id is decoded with the stake table, not the wrapper's.
    expect(parseErrorFromLogs([logLine(declared!, 28)])?.name).toBe("DepositBelowMinimumLiquidity");
  });
});
