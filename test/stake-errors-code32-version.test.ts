/**
 * STAKE_ERRORS[32] (UnsupportedWrapperLayout, NOT retryable) must name the wrapper VERSION the v2.2
 * stake line pins. percolator-stake b3c9d1c (ci/v22-stake-workflow-1208) and fb8fb6e
 * (fix/v22-stake-310-313-combined) both say "magic, VERSION 19" at src/error.rs:106 and :224; the
 * vendored v2.2 error.rs fixtures below say the same. A stale "VERSION 18" sends an operator hunting a
 * layout that no v2.2 stake program checks for.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { STAKE_ERRORS } from "../src/solana/stake-errors.js";

const V22_FIXTURES = ["v22-193cbe4", "v22-c731b21", "v22-e5792f6"];

function pinnedVersions(fixture: string): number[] {
  const src = readFileSync(new URL(`./fixtures/stake/${fixture}/error.rs.txt`, import.meta.url), "utf8");
  return [...src.matchAll(/magic, VERSION (\d+)/g)].map((m) => Number(m[1]));
}

describe("STAKE_ERRORS code 32 wrapper VERSION", () => {
  it("every vendored v2.2 stake error.rs pins one VERSION (19)", () => {
    for (const f of V22_FIXTURES) {
      const v = pinnedVersions(f);
      expect(v.length, f).toBeGreaterThanOrEqual(2); // doc comment + Display string
      expect(new Set(v), f).toEqual(new Set([19]));
    }
  });

  it("code-32 hint names the v2.2 VERSION and no other", () => {
    const hint = STAKE_ERRORS[32];
    expect(hint).toMatch(/Unsupported wrapper layout.*NOT retryable/);
    const named = [...hint.matchAll(/VERSION (\d+)/g)].map((m) => Number(m[1]));
    expect(named).toEqual([19]);
  });

  it("codes 0..32 have exactly one entry each, no gaps or extras", () => {
    const keys = Object.keys(STAKE_ERRORS).map(Number).sort((a, b) => a - b);
    expect(keys).toEqual(Array.from({ length: 33 }, (_, i) => i));
    for (const k of keys) {
      expect(typeof STAKE_ERRORS[k]).toBe("string");
      expect(STAKE_ERRORS[k].length).toBeGreaterThan(0);
    }
  });
});
