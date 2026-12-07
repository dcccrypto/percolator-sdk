// Differential test: the SDK's stake error tables vs the Rust `StakeError` enum on the v2.2 stake
// INTEGRATION line (the branch the open stake PRs target), not only the deployed commit.
//
// Source of truth: percolator-stake branch `fix/v22-stake-310-313-combined`, head
// c731b214ba6516ab19b158e2702556b078329f0b (#349), `src/error.rs:5-173` (`pub enum StakeError`,
// 50 variants 0..49; `ConsentRequired = 33` at :114, `MultiAssetMarketNotSupported = 48` at :165,
// `PendingCloseoutGrowth = 49` at :172). error.rs last changed there in a58219b (#342).
// authfreeze-d5d3ee7: re-pinned to percolator-stake feat/v22-insurance-auth-freeze-d5d3ee7 193cbe4c (= d297af46 on
// that line + `InsuranceAuthorityFrozen = 50` at :177; every earlier line is unchanged). Checked-in copy:
// test/fixtures/stake/v22-193cbe4/error.rs.txt. Round 2 re-pinned to e5792f6 (same enum; the 50 doc + hint text
// changed): test/fixtures/stake/v22-e5792f6/error.rs.txt, byte-for-byte `git show e5792f6:src/error.rs` (sha256 pinned
// below).
// The c731b21 copy stays in test/fixtures/stake/v22-c731b21/.
//
// test/stake-errors-v5-rust-diff.test.ts (#728) pins the DEPLOYED devnet commit 53f54803, whose enum
// stops at 48. This file pins the integration head, which adds 49; the SDK must name it too, so a
// failed tranche deposit on a program built from this line shows its real name and hint.
//
// The parser follows Rust's discriminant rules: an explicit `= N` sets the value, a variant without
// one is the previous value + 1 (the first one 0). Doc comments, line comments and attributes are
// skipped; anything else (tuple/struct variants, unknown syntax) is refused, never skipped.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { STAKE_ERRORS_V5, STAKE_ERROR_NAMES } from "../src/abi/v22-stake-errors.js";

const FIXTURE = path.join(__dirname, "fixtures/stake/v22-e5792f6/error.rs.txt");
const FIXTURE_SHA256 = "a4a0f5430f38beb46f401a446acad810987b6beca1a27d5fa3d289cb289ca878";
const V5_FIRST_CODE = 33;

interface RustVariant {
  name: string;
  code: number;
  line: number; // 1-based line in src/error.rs
}

/** Parse `pub enum StakeError { ... }` with Rust's explicit and implicit discriminants. */
function parseStakeErrorEnum(src: string): RustVariant[] {
  const lines = src.split("\n");
  const start = lines.findIndex((l) => /^pub enum StakeError\s*\{\s*$/.test(l));
  if (start < 0) throw new Error("pub enum StakeError not found");
  const out: RustVariant[] = [];
  let next = 0;
  for (let i = start + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === "}") return out;
    if (t === "" || t.startsWith("//") || t.startsWith("#[")) continue;
    const m = /^(_?[A-Za-z][A-Za-z0-9_]*)\s*(?:=\s*(0x[0-9a-fA-F_]+|[0-9_]+))?\s*,?$/.exec(t);
    if (!m) throw new Error(`unparsed enum line ${i + 1}: ${t}`);
    const code = m[2] === undefined ? next : Number(m[2].replace(/_/g, ""));
    out.push({ name: m[1], code, line: i + 1 });
    next = code + 1;
  }
  throw new Error("pub enum StakeError not closed");
}

/** SDK name for a Rust variant: Rust's dead-code `_` prefix dropped (codes 11 and 12). */
const sdkName = (rustName: string) => rustName.replace(/^_/, "");

const src = fs.readFileSync(FIXTURE, "utf8");
const rust = parseStakeErrorEnum(src);
const maxCode = Math.max(...rust.map((v) => v.code));
const v5Names: Record<number, string> = Object.fromEntries(
  Object.entries(STAKE_ERRORS_V5).map(([c, info]) => [Number(c), info.name]),
);

describe("Rust StakeError enum (percolator-stake fix/v22-stake-310-313-combined @ c731b21, src/error.rs)", () => {
  it("is the exact pinned copy", () => {
    expect(crypto.createHash("sha256").update(src).digest("hex")).toBe(FIXTURE_SHA256);
  });

  it("parses to 51 variants, codes 0..50, unique and in order, at the quoted lines", () => {
    expect(rust).toHaveLength(51);
    expect(maxCode).toBe(50);
    expect(rust.map((v) => v.code)).toEqual(Array.from({ length: 51 }, (_, i) => i));
    expect(new Set(rust.map((v) => v.name)).size).toBe(51);
    const at = (name: string) => rust.find((v) => v.name === name);
    expect(at("AlreadyInitialized")).toEqual({ name: "AlreadyInitialized", code: 0, line: 7 });
    expect(at("ConsentRequired")).toEqual({ name: "ConsentRequired", code: 33, line: 114 });
    expect(at("LiquidityBufferExhausted")).toEqual({ name: "LiquidityBufferExhausted", code: 36, line: 124 });
    expect(at("MultiAssetMarketNotSupported")).toEqual({ name: "MultiAssetMarketNotSupported", code: 48, line: 165 });
    expect(at("PendingCloseoutGrowth")).toEqual({ name: "PendingCloseoutGrowth", code: 49, line: 172 });
    expect(at("InsuranceAuthorityFrozen")).toEqual({ name: "InsuranceAuthorityFrozen", code: 50, line: 178 }); // e5792f6 (round 2: one more doc line)
  });
});

describe("STAKE_ERRORS_V5 vs Rust codes 33..max", () => {
  it("every code 33..max maps to the same variant name in both tables (number and name)", () => {
    const mismatches: string[] = [];
    for (let code = V5_FIRST_CODE; code <= maxCode; code++) {
      const r = rust.find((v) => v.code === code);
      const s = v5Names[code];
      if (r?.name !== s) mismatches.push(`${code}: rust=${r?.name ?? "-"} (error.rs:${r?.line ?? "-"}) sdk=${s ?? "-"}`);
    }
    expect(mismatches).toEqual([]);
  });

  it("the SDK table has no code the Rust enum lacks", () => {
    const rustCodes = new Set(rust.map((v) => v.code));
    expect(Object.keys(v5Names).map(Number).filter((c) => !rustCodes.has(c))).toEqual([]);
    expect(Object.keys(v5Names).map(Number).filter((c) => c < V5_FIRST_CODE)).toEqual([]);
  });

  it("every v5 code carries a non-empty hint", () => {
    for (let code = V5_FIRST_CODE; code <= maxCode; code++) {
      expect(STAKE_ERRORS_V5[code]?.hint.trim().length ?? 0, `code ${code}`).toBeGreaterThan(0);
    }
  });
});

describe("no Rust variant is missing from the SDK", () => {
  it("STAKE_ERROR_NAMES (0..32) + STAKE_ERRORS_V5 (33..) name every Rust variant", () => {
    const union: Record<number, string> = { ...STAKE_ERROR_NAMES, ...v5Names };
    const missing = rust.filter((v) => union[v.code] === undefined).map((v) => `${v.code} ${v.name} (error.rs:${v.line})`);
    const wrong = rust
      .filter((v) => union[v.code] !== undefined && union[v.code] !== sdkName(v.name))
      .map((v) => `${v.code}: rust=${v.name} sdk=${union[v.code]}`);
    expect({ missing, wrong }).toEqual({ missing: [], wrong: [] });
  });

  it("the two SDK tables do not overlap", () => {
    const v5 = new Set(Object.keys(STAKE_ERRORS_V5).map(Number));
    expect(Object.keys(STAKE_ERROR_NAMES).map(Number).filter((c) => v5.has(c))).toEqual([]);
  });
});

describe("the parser follows Rust's discriminant rules", () => {
  const wrap = (body: string) => `pub enum StakeError {\n${body}\n}\n`;

  it("all-implicit numbering of the real enum gives the same codes", () => {
    const implicit = src.replace(/^(\s+_?[A-Za-z][A-Za-z0-9_]*) = \d+,$/gm, "$1,");
    expect(implicit).not.toMatch(/ = \d+,\n/);
    expect(parseStakeErrorEnum(implicit)).toEqual(rust);
  });

  it("mixed explicit/implicit: implicit is previous + 1, first is 0, attributes and comments skipped", () => {
    const parsed = parseStakeErrorEnum(
      wrap("    /// doc\n    A,\n    #[allow(dead_code)]\n    B = 33,\n    // gap\n    C,\n    D = 0x28,\n    E"),
    );
    expect(parsed.map((v) => [v.name, v.code])).toEqual([["A", 0], ["B", 33], ["C", 34], ["D", 40], ["E", 41]]);
  });

  it("a variant shape it cannot number is refused, not skipped", () => {
    expect(() => parseStakeErrorEnum(wrap("    A,\n    B(u32),"))).toThrow(/unparsed enum line 3/);
    expect(() => parseStakeErrorEnum("enum Other {}\n")).toThrow(/not found/);
    expect(() => parseStakeErrorEnum("pub enum StakeError {\n    A,\n")).toThrow(/not closed/);
  });

  it("a new Rust variant past the top shows as missing", () => {
    const grown = src.replace("    InsuranceAuthorityFrozen = 50,\n", "    InsuranceAuthorityFrozen = 50,\n    NewVariant,\n");
    const parsed = parseStakeErrorEnum(grown);
    expect(parsed.at(-1)).toMatchObject({ name: "NewVariant", code: 51 });
    const union: Record<number, string> = { ...STAKE_ERROR_NAMES, ...v5Names };
    expect(parsed.filter((v) => union[v.code] === undefined).map((v) => v.code)).toEqual([51]);
  });
});
