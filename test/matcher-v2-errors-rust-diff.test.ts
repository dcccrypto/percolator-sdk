/**
 * Differential test: every custom error the matcher program can return vs `MATCHER_V2_ERRORS`
 * (src/abi/matcher-v2-errors.ts), and that parseErrorFromLogs (src/abi/errors.ts) attributes each to
 * the MATCHER program id. The app uses this to tell a trader why a fill was refused.
 *
 * Rust read (git show / git grep only, no checkout, no cargo) at:
 *
 *   percolator-match origin/release/v22-matcher @ 4bf14108cbcabc1908f0f0096b550ab0943e1c09
 *   also checked at 2b08537a (the build deployed as devnet v2.2 matcher AsHvEJ8z…, an ancestor of
 *   4bf1410): the same 5 constants and the same 6 return sites on the same lines.
 *
 * Every `ProgramError::Custom(..)` in production code (outside `#[cfg(test)]` / `#[cfg(kani)]` modules
 * and outside src/bin, which are separate fixture binaries, not the program; the *_design_proofs.rs
 * files are `#[cfg(kani)]` child modules) is listed in
 * RETURN_SITES. Every other error path returns a built-in ProgramError variant (InvalidInstructionData,
 * InvalidAccountData, ArithmeticOverflow, UnsupportedSysvar, ...), which the runtime logs as text, not
 * as `custom program error: 0x..`. There are no `From<..> for ProgramError` impls, no
 * `ProgramError::from(u64)`, no inline numeric Custom codes, and no CPI (`invoke`) whose callee could
 * surface a foreign custom code under the matcher's id. src/passive_lp_matcher.rs has no ProgramError
 * at all (pure Option math).
 *
 * Result: 6 return sites, 5 distinct codes 8001..8005, all named in the SDK. Gap list: 0.
 *
 * The live block at the bottom re-scans the Rust at the pinned SHA when ~/agent-work/percolator-match
 * (or PERCOLATOR_MATCH_DIR) has it; CI without the sibling repo skips that block.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { MATCHER_V2_ERRORS } from "../src/abi/matcher-v2-errors.js";
import { MATCHER_V2_ERRORS as MATCHER_V2_ERRORS_REEXPORT } from "../src/abi/matcher-v2.js";
import { parseErrorFromLogs } from "../src/abi/errors.js";
import {
  PROGRAM_IDS,
  PROGRAM_IDS_DEVNET_V22,
  PROGRAM_IDS_DEVNET_V1,
} from "../src/config/program-id-strings.js";

const MATCH_SHA = "4bf14108cbcabc1908f0f0096b550ab0943e1c09";
const DEPLOYED_SHA = "2b08537a";

/** The matcher's custom error constants, with the line that defines each. */
const RUST_CONSTS = [
  // src/lib.rs:146 `pub const ERR_INCONSISTENT_LEG_ORACLE_PRICE: u32 = 8001;`
  { name: "ERR_INCONSISTENT_LEG_ORACLE_PRICE", code: 8001, file: "src/lib.rs", line: 146 },
  // src/v2.rs:32 `pub const ERR_STALE_MARK: u32 = 8002;`
  { name: "ERR_STALE_MARK", code: 8002, file: "src/v2.rs", line: 32 },
  // src/v2.rs:35 `pub const ERR_MARK_SLOT_IN_FUTURE: u32 = 8003;`
  { name: "ERR_MARK_SLOT_IN_FUTURE", code: 8003, file: "src/v2.rs", line: 35 },
  // src/v2.rs:37 `pub const ERR_ASSET_MISMATCH: u32 = 8004;`
  { name: "ERR_ASSET_MISMATCH", code: 8004, file: "src/v2.rs", line: 37 },
  // src/v2.rs:39 `pub const ERR_OWNER_PROOF_MISMATCH: u32 = 8005;`
  { name: "ERR_OWNER_PROOF_MISMATCH", code: 8005, file: "src/v2.rs", line: 39 },
] as const;

type ConstName = (typeof RUST_CONSTS)[number]["name"];

/** Every production `ProgramError::Custom(..)` in percolator-match at MATCH_SHA. */
const RETURN_SITES: readonly { file: string; line: number; constName: ConstName; path: string }[] = [
  // execute_leg_caps: kind-2 / observed-staleness ctx bound to another asset.
  { file: "src/vamm.rs", line: 955, constName: "ERR_ASSET_MISMATCH", path: "tag 0/3 call, execute_leg_caps bound_asset_plus1 != asset_index + 1" },
  // execute_leg_caps: v2::mark_state -> MarkState::FutureSlot.
  { file: "src/vamm.rs", line: 962, constName: "ERR_MARK_SLOT_IN_FUTURE", path: "tag 0/3 call, mark_state FutureSlot (ext.mark_slot > Clock.slot)" },
  // execute_leg_caps: MarkState::Stale and neither STALE_ALLOW_REDUCING exemption applies.
  { file: "src/vamm.rs", line: 978, constName: "ERR_STALE_MARK", path: "tag 0/3 call, mark_state Stale, not a reducing exemption" },
  // process_batch_call: same asset_index in two legs at different oracle_price_e6.
  { file: "src/vamm.rs", line: 1203, constName: "ERR_INCONSISTENT_LEG_ORACLE_PRICE", path: "tag 3 batch, cross-leg price mismatch" },
  // process_configure (tag 5), owner-proof auth: create_program_address fails (off-curve miss).
  { file: "src/vamm.rs", line: 1925, constName: "ERR_OWNER_PROOF_MISMATCH", path: "tag 5 owner proof, create_program_address Err" },
  // process_configure (tag 5), owner-proof auth: derived PDA != ctx.lp_pda.
  { file: "src/vamm.rs", line: 1927, constName: "ERR_OWNER_PROOF_MISMATCH", path: "tag 5 owner proof, derived != ctx.lp_pda" },
];

const CONST_BY_NAME = new Map(RUST_CONSTS.map((c) => [c.name, c] as const));
const RETURNED_CODES = [...new Set(RETURN_SITES.map((s) => CONST_BY_NAME.get(s.constName)!.code))].sort((a, b) => a - b);

/** The log line the runtime prints when the matcher (directly or as a CPI callee) returns Custom(code). */
const failLine = (programId: string, code: number) => `Program ${programId} failed: custom program error: 0x${code.toString(16)}`;

const MATCHER_IDS: readonly [string, string][] = [
  ["PROGRAM_IDS_DEVNET_V22.matcher", PROGRAM_IDS_DEVNET_V22.matcher],
  ["PROGRAM_IDS.devnet.matcher", PROGRAM_IDS.devnet.matcher],
  ["PROGRAM_IDS.mainnet.matcher", PROGRAM_IDS.mainnet.matcher],
  ["PROGRAM_IDS_DEVNET_V1.matcher", PROGRAM_IDS_DEVNET_V1.matcher],
];

describe("matcher custom error returns (percolator-match 4bf1410) vs MATCHER_V2_ERRORS", () => {
  it("pins 6 return sites and 5 distinct codes 8001..8005", () => {
    expect(RETURN_SITES).toHaveLength(6);
    expect(RETURNED_CODES).toEqual([8001, 8002, 8003, 8004, 8005]);
  });

  it("every Rust constant is returned by at least one site (no dead constant)", () => {
    for (const c of RUST_CONSTS) {
      expect(RETURN_SITES.some((s) => s.constName === c.name), c.name).toBe(true);
    }
  });

  it("every returned code has an SDK entry carrying the Rust name and a hint", () => {
    const gaps: number[] = [];
    for (const code of RETURNED_CODES) {
      const rust = RUST_CONSTS.find((c) => c.code === code)!;
      const sdk = MATCHER_V2_ERRORS[code];
      if (!sdk) {
        gaps.push(code);
        continue;
      }
      expect(sdk.name, `code ${code}`).toBe(rust.name);
      expect(sdk.hint.length, `code ${code} hint`).toBeGreaterThan(20);
    }
    expect(gaps, "codes the matcher returns that the SDK cannot name").toEqual([]);
  });

  it("no SDK entry is unreachable: every key is a code the matcher returns", () => {
    const sdkCodes = Object.keys(MATCHER_V2_ERRORS).map(Number).sort((a, b) => a - b);
    expect(sdkCodes).toEqual(RETURNED_CODES);
  });

  it("matcher-v2.ts re-exports the same table object", () => {
    expect(MATCHER_V2_ERRORS_REEXPORT).toBe(MATCHER_V2_ERRORS);
  });
});

describe("parseErrorFromLogs attributes each matcher code to the MATCHER program", () => {
  for (const [label, id] of MATCHER_IDS) {
    it(`direct failure under ${label}`, () => {
      for (const code of RETURNED_CODES) {
        const rust = RUST_CONSTS.find((c) => c.code === code)!;
        const r = parseErrorFromLogs([
          `Program ${id} invoke [1]`,
          `Program ${id} consumed 1234 of 200000 compute units`,
          failLine(id, code),
        ]);
        expect(r, `${label} ${code}`).toEqual({
          code,
          name: rust.name,
          hint: MATCHER_V2_ERRORS[code].hint,
          program: "matcher",
          programId: id,
        });
      }
    });
  }

  it("CPI chain wrapper -> matcher: the innermost (matcher) failure wins, even with a trade context", () => {
    const wrapper = PROGRAM_IDS_DEVNET_V22.percolator;
    const matcher = PROGRAM_IDS_DEVNET_V22.matcher;
    for (const code of RETURNED_CODES) {
      const r = parseErrorFromLogs(
        [
          `Program ${wrapper} invoke [1]`,
          `Program ${matcher} invoke [2]`,
          failLine(matcher, code),
          failLine(wrapper, code),
        ],
        { context: { action: "trade", openLegs: 1 } },
      );
      expect(r?.program).toBe("matcher");
      expect(r?.programId).toBe(matcher);
      expect(r?.name).toBe(RUST_CONSTS.find((c) => c.code === code)!.name);
      expect(r?.hint).toBe(MATCHER_V2_ERRORS[code].hint);
    }
  });

  it("a caller-declared matcher id (fresh deployment) is attributed the same way", () => {
    const fresh = "Match1111111111111111111111111111111111111";
    for (const code of RETURNED_CODES) {
      const r = parseErrorFromLogs([failLine(fresh, code)], { programIds: { matcher: [fresh] } });
      expect(r?.program).toBe("matcher");
      expect(r?.name).toBe(MATCHER_V2_ERRORS[code].name);
    }
  });

  it("codes adjacent to the range are not matcher errors (8000, 8006): unlisted hint, no borrowed name", () => {
    const id = PROGRAM_IDS_DEVNET_V22.matcher;
    for (const code of [8000, 8006]) {
      const r = parseErrorFromLogs([failLine(id, code)]);
      expect(r?.program).toBe("matcher");
      expect(r?.name).toBe(`Unknown(${code})`);
      expect(r?.hint).toContain("8001-8005");
    }
  });

  it("built-in ProgramError returns are not custom codes: parse yields null", () => {
    const id = PROGRAM_IDS_DEVNET_V22.matcher;
    // Runtime text for InvalidInstructionData / InvalidAccountData / ArithmeticOverflow returns.
    for (const msg of ["invalid instruction data", "invalid account data for instruction", "Program arithmetic overflowed"]) {
      expect(parseErrorFromLogs([`Program ${id} failed: ${msg}`])).toBeNull();
    }
  });
});

// ---- Live re-scan of the Rust at the pinned SHA (skipped when the sibling repo is absent). ----

const MATCH_DIR = process.env.PERCOLATOR_MATCH_DIR ?? join(homedir(), "agent-work", "percolator-match");

// Memoized per (sha, file) / sha: the live scans re-read the same few files many times,
// and each uncached read spawned a fresh `git show`.
const gitShowCache = new Map<string, string | null>();

function gitShow(sha: string, file: string): string | null {
  const key = `${sha}:${file}`;
  if (gitShowCache.has(key)) return gitShowCache.get(key)!;
  let out: string | null;
  try {
    out = execFileSync("git", ["-C", MATCH_DIR, "show", key], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    out = null;
  }
  gitShowCache.set(key, out);
  return out;
}

const hasCommitCache = new Map<string, boolean>();

function hasCommit(sha: string): boolean {
  const hit = hasCommitCache.get(sha);
  if (hit !== undefined) return hit;
  let ok = false;
  if (existsSync(MATCH_DIR)) {
    try {
      execFileSync("git", ["-C", MATCH_DIR, "cat-file", "-e", `${sha}^{commit}`], { stdio: "ignore" });
      ok = true;
    } catch {
      ok = false;
    }
  }
  hasCommitCache.set(sha, ok);
  return ok;
}

/** 1-based line ranges of `#[cfg(test)]` / `#[cfg(kani)]` items (attribute through the matching `}`). */
function cfgExcludedRanges(lines: string[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*#\[cfg\((test|kani|any\(\s*(test|kani)\s*,\s*(test|kani)\s*\))\)\]/.test(lines[i])) continue;
    let depth = 0;
    let opened = false;
    let j = i;
    for (; j < lines.length; j++) {
      const code = lines[j].replace(/\/\/.*$/, "");
      for (const ch of code) {
        if (ch === "{") { depth++; opened = true; }
        else if (ch === "}") depth--;
      }
      if (opened && depth === 0) break;
      // An attribute on a single `;`-terminated item (e.g. a `use`) ends at that line.
      if (!opened && j > i && /;\s*$/.test(code)) break;
    }
    out.push([i + 1, j + 1]);
    i = j;
  }
  return out;
}

/** Production (non-test, non-comment) lines of one file at sha matching re, as [line, text]. */
function productionMatches(sha: string, file: string, re: RegExp): [number, string][] {
  const src = gitShow(sha, file);
  if (src === null) throw new Error(`git show ${sha}:${file} failed`);
  const lines = src.split("\n");
  const excluded = cfgExcludedRanges(lines);
  const out: [number, string][] = [];
  lines.forEach((text, idx) => {
    const n = idx + 1;
    if (excluded.some(([a, b]) => n >= a && n <= b)) return;
    const code = text.replace(/\/\/.*$/, "");
    if (re.test(code)) out.push([n, text]);
  });
  return out;
}

/** The program's modules: lib.rs plus every `mod x;` lib.rs declares outside cfg(test)/cfg(kani). */
function programSourceFiles(sha: string): string[] {
  const mods = productionMatches(sha, "src/lib.rs", /^\s*(pub\s+)?mod\s+\w+\s*;/).map(([, t]) => /mod\s+(\w+)/.exec(t)![1]);
  return ["src/lib.rs", ...mods.map((m) => `src/${m}.rs`)];
}

describe.skipIf(!hasCommit(MATCH_SHA))(`live: percolator-match @ ${MATCH_SHA.slice(0, 8)}`, () => {
  it("the program is lib.rs + passive_lp_matcher.rs, v2.rs, vamm.rs (src/bin = fixture binaries)", () => {
    expect(programSourceFiles(MATCH_SHA).sort()).toEqual(["src/lib.rs", "src/passive_lp_matcher.rs", "src/v2.rs", "src/vamm.rs"]);
  });

  it("the *_design_proofs.rs files are compiled only under cfg(kani)", () => {
    for (const [f, proofs] of [["src/v2.rs", "v2_design_proofs.rs"], ["src/vamm.rs", "vamm_design_proofs.rs"]] as const) {
      const lines = gitShow(MATCH_SHA, f)!.split("\n");
      const at = lines.findIndex((l) => l.includes(`#[path = "${proofs}"]`));
      expect(at, `${f} includes ${proofs}`).toBeGreaterThan(0);
      expect(lines[at - 1].trim(), `${f}:${at}`).toBe("#[cfg(kani)]");
    }
  });

  it("each pinned constant is defined on its pinned line with its code", () => {
    for (const c of RUST_CONSTS) {
      const line = gitShow(MATCH_SHA, c.file)!.split("\n")[c.line - 1];
      expect(line, `${c.file}:${c.line}`).toBe(`pub const ${c.name}: u32 = ${c.code};`);
    }
  });

  it("the set of ERR_* u32 constants is exactly the pinned five", () => {
    const found: string[] = [];
    for (const f of programSourceFiles(MATCH_SHA)) {
      for (const [n, t] of productionMatches(MATCH_SHA, f, /\bconst\s+ERR_\w+\s*:\s*u32\b/)) found.push(`${f}:${n} ${t.trim()}`);
    }
    expect(found.sort()).toEqual(RUST_CONSTS.map((c) => `${c.file}:${c.line} pub const ${c.name}: u32 = ${c.code};`).sort());
  });

  it("the production Custom(..) return sites are exactly RETURN_SITES", () => {
    const found: string[] = [];
    for (const f of programSourceFiles(MATCH_SHA)) {
      for (const [n, t] of productionMatches(MATCH_SHA, f, /\bCustom\s*\(/)) {
        const m = /Custom\s*\(\s*(?:v2::|crate::|crate::v2::)?(ERR_[A-Z_]+)\s*\)/.exec(t);
        found.push(`${f}:${n} ${m ? m[1] : `NON-CONSTANT: ${t.trim()}`}`);
      }
    }
    expect(found.sort()).toEqual(RETURN_SITES.map((s) => `${s.file}:${s.line} ${s.constName}`).sort());
  });

  it("no other route to a custom code: no From impl, ProgramError::from, numeric Custom, or CPI", () => {
    const re = /impl\s+From<[^>]*>\s+for\s+ProgramError|ProgramError::from\s*\(|Custom\s*\(\s*\d|\binvoke\w*\s*\(|ProgramError\s*=\s*\w+\.into\(\)|->\s*ProgramError\s*\{/;
    const found: string[] = [];
    for (const f of programSourceFiles(MATCH_SHA)) {
      for (const [n, t] of productionMatches(MATCH_SHA, f, re)) found.push(`${f}:${n} ${t.trim()}`);
    }
    expect(found).toEqual([]);
  });

  it("passive_lp_matcher.rs never mentions ProgramError outside test code", () => {
    expect(productionMatches(MATCH_SHA, "src/passive_lp_matcher.rs", /ProgramError/)).toEqual([]);
  });

  it.skipIf(!hasCommit(DEPLOYED_SHA))(`deployed build ${DEPLOYED_SHA} has the same constants and return sites`, () => {
    for (const c of RUST_CONSTS) {
      expect(gitShow(DEPLOYED_SHA, c.file)!.split("\n")[c.line - 1]).toBe(`pub const ${c.name}: u32 = ${c.code};`);
    }
    const found: string[] = [];
    for (const f of programSourceFiles(DEPLOYED_SHA)) {
      for (const [n, t] of productionMatches(DEPLOYED_SHA, f, /\bCustom\s*\(/)) {
        const m = /Custom\s*\(\s*(?:v2::)?(ERR_[A-Z_]+)\s*\)/.exec(t);
        found.push(`${f}:${n} ${m ? m[1] : t.trim()}`);
      }
    }
    expect(found.sort()).toEqual(RETURN_SITES.map((s) => `${s.file}:${s.line} ${s.constName}`).sort());
  });
});
