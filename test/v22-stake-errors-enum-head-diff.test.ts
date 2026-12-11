// Differential test: SDK stake error tables vs `pub enum StakeError` + `error_hint` on the v2.2 stake head.
//
// Reference: percolator-stake fb8fb6e8c5ee5c544e05820c82f15cbd2504a3ff (origin/fix/v22-stake-310-313-combined,
// "ci: v2.2 stake workflow (#358)", 2026-12-08, the newest v2.2 stake commit). src/error.rs is blob
// ec7111453795ba90116700342d71648b214049b1 (the same blob as b3c9d1c, which #790 pins by name only). The
// fixture test/fixtures/stake/v22-fb8fb6e/error.rs.txt is a byte copy (`git show fb8fb6e:src/error.rs`).
// Version truth at fb8fb6e: src/wrapper_layout.rs:43 `pub const WRAPPER_VERSION: u16 = 19;` and
// src/state.rs:1205 `pub const CURRENT_VERSION: u8 = 5;` (stake pool layout v5).
//
// Names 0..50 are already pinned by #790 (b3c9d1c, hand snapshot) and v22-stake-errors-v5-vs-rust (e5792f6);
// this re-runs the name diff at the newest head (a code past 50 shows up as missing in the SDK). New here:
// the error_hint arms are parsed, and every hint that quotes a
// version (wrapper `VERSION N`, stake `vN`) is checked against the constants above, on both the SDK side
// (STAKE_ERRORS 0..32 in src/solana/stake-errors.ts, STAKE_ERRORS_V5 33..50) and the Rust side (doc comment
// and error_hint arm for the same code).
//
// Result at SDK base cc45cc4d: names 0..50 match (only the dead-code `_` on 11/12 differs), no code missing on
// either side, max code 50. One version mismatch: STAKE_ERRORS[32] quotes "VERSION 18", the program pins 19.
// Open PR #799 fixes that string; until it merges, code 32 is the one allowed version mismatch and the test
// accepts exactly that row (and also accepts it gone).
import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { STAKE_ERRORS_V5, STAKE_ERROR_NAMES } from "../src/abi/v22-stake-errors.js";
import { STAKE_ERRORS } from "../src/solana/stake-errors.js";

const STAKE_HEAD = "fb8fb6e8c5ee5c544e05820c82f15cbd2504a3ff";
const ERROR_RS_BLOB = "ec7111453795ba90116700342d71648b214049b1";
const FIXTURE = path.join(__dirname, "fixtures/stake/v22-fb8fb6e/error.rs.txt");
const WRAPPER_VERSION = 19; // src/wrapper_layout.rs:43 @ fb8fb6e
const POOL_VERSION = 5; // src/state.rs:1205 @ fb8fb6e (StakePool::CURRENT_VERSION)

/** Codes where the SDK name is the Rust name without its leading `_` (Rust dead-code prefix). */
const UNDERSCORE_DROPPED = new Set([11, 12]);

type Variant = { code: number; name: string; line: number; doc: string };

/** Every `Name = N,` inside `pub enum StakeError { … }`, with its `///` doc text. */
function parseEnum(src: string): Variant[] {
  const lines = src.split("\n");
  const start = lines.findIndex((l) => /^pub enum StakeError\s*\{\s*$/.test(l));
  if (start < 0) throw new Error("pub enum StakeError not found");
  const out: Variant[] = [];
  let doc: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === "}") return out;
    if (t.startsWith("///")) { doc.push(t.slice(3).trim()); continue; }
    if (t === "" || t.startsWith("//")) continue;
    const m = /^(_?[A-Za-z][A-Za-z0-9]*)\s*=\s*(\d+)\s*,$/.exec(t);
    if (!m) throw new Error(`unparsed enum line ${i + 1}: ${t}`);
    out.push({ code: Number(m[2]), name: m[1], line: i + 1, doc: doc.join(" ") });
    doc = [];
  }
  throw new Error("pub enum StakeError not closed");
}

/** Every `N => "…",` arm of `pub fn error_hint`. */
function parseHints(src: string): Map<number, string> {
  const at = src.indexOf("pub fn error_hint(");
  if (at < 0) throw new Error("error_hint not found");
  const body = src.slice(at, src.indexOf("\n}\n", at));
  const out = new Map<number, string>();
  for (const m of body.matchAll(/^\s*(\d+)\s*=>\s*"((?:[^"\\]|\\.)*)",\s*$/gm)) {
    const code = Number(m[1]);
    if (out.has(code)) throw new Error(`error_hint arm ${code} twice`);
    out.set(code, m[2]);
  }
  return out;
}

/** Version numbers a text quotes: wrapper `VERSION N` and stake-layout `vN` (lowercase v, word-bounded). */
function versions(text: string): { wrapper: number[]; pool: number[] } {
  return {
    wrapper: [...text.matchAll(/\bVERSION\s+(\d+)\b/g)].map((m) => Number(m[1])),
    pool: [...text.matchAll(/\bv(\d+)\b/g)].map((m) => Number(m[1])),
  };
}

/** SDK name and user text per code from both tables; throws if the tables overlap. */
function sdkTable(): Map<number, { name: string; hint: string }> {
  const out = new Map<number, { name: string; hint: string }>();
  for (const [c, name] of Object.entries(STAKE_ERROR_NAMES)) {
    const hint = STAKE_ERRORS[Number(c)];
    if (hint === undefined) throw new Error(`STAKE_ERRORS has no text for named code ${c}`);
    out.set(Number(c), { name, hint });
  }
  for (const [c, info] of Object.entries(STAKE_ERRORS_V5)) {
    if (out.has(Number(c))) throw new Error(`code ${c} in both tables`);
    out.set(Number(c), { name: info.name, hint: info.hint });
  }
  return out;
}

type NameRow = { code: number; rust: string | undefined; sdk: string | undefined };
type VersionRow = { code: number; where: "sdk" | "rust-doc" | "rust-hint"; kind: "wrapper" | "pool"; quoted: number; expected: number };

function nameDiff(rust: Variant[], sdk: Map<number, { name: string }>) {
  const renamed: NameRow[] = [];
  const missingInSdk: NameRow[] = [];
  const rustCodes = new Set(rust.map((v) => v.code));
  for (const v of rust) {
    const s = sdk.get(v.code)?.name;
    if (s === undefined) missingInSdk.push({ code: v.code, rust: v.name, sdk: undefined });
    else if (s !== v.name && !(UNDERSCORE_DROPPED.has(v.code) && v.name === `_${s}`))
      renamed.push({ code: v.code, rust: v.name, sdk: s });
  }
  const extraInSdk = [...sdk.keys()].filter((c) => !rustCodes.has(c)).sort((a, b) => a - b);
  return { renamed, missingInSdk, extraInSdk };
}

function versionDiff(texts: Array<{ code: number; where: VersionRow["where"]; text: string }>): VersionRow[] {
  const out: VersionRow[] = [];
  for (const { code, where, text } of texts) {
    const v = versions(text);
    for (const q of v.wrapper) if (q !== WRAPPER_VERSION) out.push({ code, where, kind: "wrapper", quoted: q, expected: WRAPPER_VERSION });
    for (const q of v.pool) if (q !== POOL_VERSION) out.push({ code, where, kind: "pool", quoted: q, expected: POOL_VERSION });
  }
  return out;
}

const SRC = fs.readFileSync(FIXTURE, "utf8");
const RUST = parseEnum(SRC);
const HINTS = parseHints(SRC);
const SDK = sdkTable();

function allTexts() {
  const texts: Array<{ code: number; where: VersionRow["where"]; text: string }> = [];
  for (const [code, { hint }] of SDK) texts.push({ code, where: "sdk", text: hint });
  for (const v of RUST) texts.push({ code: v.code, where: "rust-doc", text: v.doc });
  for (const [code, text] of HINTS) texts.push({ code, where: "rust-hint", text });
  return texts;
}

/** The one known stale string, fixed by open PR #799 (src/solana/stake-errors.ts:94). */
const PENDING_799: VersionRow = { code: 32, where: "sdk", kind: "wrapper", quoted: 18, expected: 19 };

describe(`SDK stake errors vs percolator-stake ${STAKE_HEAD.slice(0, 7)} src/error.rs (enum + hints)`, () => {
  it("fixture is the git blob of src/error.rs at the recorded head", () => {
    const buf = fs.readFileSync(FIXTURE);
    const sha = crypto.createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
    expect(sha).toBe(ERROR_RS_BLOB);
  });

  it("Rust enum is codes 0..50, contiguous, each name once; error_hint has an arm for each and no other", () => {
    const codes = RUST.map((v) => v.code);
    expect(codes).toEqual(Array.from({ length: 51 }, (_, i) => i));
    expect(new Set(RUST.map((v) => v.name)).size).toBe(RUST.length);
    expect([...HINTS.keys()].sort((a, b) => a - b)).toEqual(codes);
  });

  it("code -> variant name: every Rust code 0..max is in the SDK with the same name; SDK has no extra code", () => {
    expect(nameDiff(RUST, SDK)).toEqual({ renamed: [], missingInSdk: [], extraInSdk: [] });
  });

  it("the only allowed name difference is the dropped `_` on 11 and 12", () => {
    for (const code of UNDERSCORE_DROPPED) {
      const rust = RUST.find((v) => v.code === code)!.name;
      expect(rust).toBe(`_${SDK.get(code)!.name}`);
    }
  });

  it("Rust side quotes only the pinned versions (VERSION 19, v5) in docs and hints", () => {
    expect(versionDiff(allTexts()).filter((r) => r.where !== "sdk")).toEqual([]);
    // The Rust side does quote them, so the scan is not vacuous.
    expect(versions(HINTS.get(32)!).wrapper).toEqual([19]);
    expect(versions(RUST.find((v) => v.code === 32)!.doc).wrapper).toEqual([19]);
    expect(versions(HINTS.get(34)!).pool).toEqual([5]);
  });

  it("SDK hints quote no stale version, except code 32 VERSION 18 until #799 merges", () => {
    const sdkRows = versionDiff(allTexts()).filter((r) => r.where === "sdk");
    // Before #799: exactly [PENDING_799]. After #799: []. Anything else is a new mismatch.
    expect([[], [PENDING_799]]).toContainEqual(sdkRows);
    // Every SDK hint that quotes a version, and what it quotes (pins the scan's reach).
    const quoting = [...SDK].filter(([, { hint }]) => {
      const v = versions(hint);
      return v.wrapper.length + v.pool.length > 0;
    }).map(([c]) => c);
    expect(quoting).toEqual([32, 34]);
    expect(versions(SDK.get(34)!.hint)).toEqual({ wrapper: [], pool: [POOL_VERSION] });
  });

  it("the diffs catch a renamed, missing and extra code and a stale version", () => {
    const renamed = new Map(SDK);
    renamed.set(44, SDK.get(45)!);
    expect(nameDiff(RUST, renamed).renamed.map((r) => r.code)).toEqual([44]);
    const missing = new Map(SDK);
    missing.delete(50);
    expect(nameDiff(RUST, missing).missingInSdk).toEqual([{ code: 50, rust: "InsuranceAuthorityFrozen", sdk: undefined }]);
    const extra = new Map(SDK);
    extra.set(51, { name: "Future", hint: "" });
    expect(nameDiff(RUST, extra).extraInSdk).toEqual([51]);
    const underscore = new Map(SDK);
    underscore.set(13, { name: "_InsufficientVaultBalance", hint: "" });
    expect(nameDiff(RUST, underscore).renamed.map((r) => r.code)).toEqual([13]);
    // A Rust code past 50 shows up as missing in the SDK.
    const longer = parseEnum(SRC.replace("InsuranceAuthorityFrozen = 50,", "InsuranceAuthorityFrozen = 50,\n    NewThing = 51,"));
    expect(nameDiff(longer, SDK).missingInSdk.map((r) => r.code)).toEqual([51]);
    expect(versionDiff([{ code: 32, where: "sdk", text: "(magic, VERSION 18, kind)" }])).toEqual([PENDING_799]);
    expect(versionDiff([{ code: 34, where: "sdk", text: "removed in stake v4" }])).toEqual([
      { code: 34, where: "sdk", kind: "pool", quoted: 4, expected: 5 },
    ]);
    expect(versions("InsuranceUnitsV20 DeprecatedV5").pool).toEqual([]);
  });

  // Live re-check against a local stake clone (dev machine only; CI has no clone, the fixture is the gate there).
  const stakeRepo = process.env.PERCOLATOR_STAKE_REPO ?? path.join(os.homedir(), "agent-work/percolator-stake");
  const show = (p: string): string | null => {
    if (!fs.existsSync(path.join(stakeRepo, ".git"))) return null;
    try {
      return execFileSync("git", ["-C", stakeRepo, "show", `${STAKE_HEAD}:${p}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return null;
    }
  };
  const liveErr = show("src/error.rs");
  const liveLayout = show("src/wrapper_layout.rs");
  const liveState = show("src/state.rs");
  it.skipIf(liveErr === null || liveLayout === null || liveState === null)(
    "live: error.rs at the head equals the fixture; WRAPPER_VERSION 19 and pool CURRENT_VERSION 5",
    () => {
      expect(liveErr).toBe(SRC);
      expect(liveLayout!.split("\n")[42]).toBe(`pub const WRAPPER_VERSION: u16 = ${WRAPPER_VERSION};`);
      expect(liveState!.split("\n")[1204].trim()).toBe(`pub const CURRENT_VERSION: u8 = ${POOL_VERSION};`);
    },
  );
});
