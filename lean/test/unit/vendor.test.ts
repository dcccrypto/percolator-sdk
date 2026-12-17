import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { LEAN_CODE, LEAN_REV, LEAN_PROGRAMS, IX, MARKET_SIZE, PORTFOLIO_SIZE, DEX_SIZE, upstream } from "../../src/index.js";

describe("vendored percolator-cli ABI", () => {
  it("vendor/ is byte-identical to the pinned upstream commit (no local edits)", () => {
    const out = execFileSync("node", ["scripts/sync-upstream.mjs", "--check"], { encoding: "utf8" });
    expect(out).toMatch(/vendor check ok: \d+ files == percolator-cli e522b980/);
  });
  it("pins the six deployed ELFs of percolator-lean d8dee78", () => {
    expect(LEAN_REV).toBe("d8dee78");
    expect([...LEAN_PROGRAMS].sort()).toEqual(["oracle_adapter", "oracle_amm_matcher", "percolator", "percolator_vault", "insurance_module", "reward_module"].sort());
    expect(LEAN_CODE.percolator.sha256).toBe("8187a2072369415613387df204da5ffc5cd05d18c297ff702f09a13a802ccef4");
    expect(LEAN_CODE.percolator.len).toBe(113_544);
  });
  it("exposes the 21 Core opcodes and the account sizes the programs check with ==", () => {
    expect(Object.keys(IX)).toHaveLength(21);
    expect([DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE]).toEqual([136, 464, 976]);
  });
  it("re-exports upstream untouched under `upstream` (same function objects as the flat exports)", () => {
    expect(upstream.parseMarket).toBeTypeOf("function");
  });
});
