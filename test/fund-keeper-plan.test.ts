import { readFileSync } from "node:fs";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_AMOUNT_SOL,
  parseFundKeeperArgs,
  recipientProblem,
} from "../scripts/fund-keeper-plan.mjs";

// Devnet 2026-12-12: the old hardcoded recipient has no account and 0 signatures; the v2.2 keeper
// (fee payer of 30/30 sampled 5NGg and 6kpg wrapper txs) signs as FbTbDeGW…
const OLD_HARDCODED = "8y7sXswvGo6fWa4daCnxaE3znaFoBs6QJXLTzCLYXotV";
const V22_KEEPER = "FbTbDeGWQpjrEqJdqoBHX3sTWHoAmU2xywD7wyxH6WC7";

const systemAccount = { owner: SystemProgram.programId, lamports: 1, data: Buffer.alloc(0), executable: false };

describe("fund-keeper.mjs recipient", () => {
  it("has no hardcoded keeper pubkey (it funded 8y7s…, which no v2.2 keeper reads)", () => {
    const src = readFileSync(new URL("../scripts/fund-keeper.mjs", import.meta.url), "utf8");
    expect(src).not.toContain(OLD_HARDCODED);
    expect(src).not.toMatch(/new PublicKey\(\s*['"][1-9A-HJ-NP-Za-km-z]{32,44}['"]\s*\)/);
    expect(src).toContain("parseFundKeeperArgs(process.argv.slice(2))");
    expect(src).toContain("recipientProblem(");
  });

  it("requires the keeper pubkey as an argument", () => {
    expect(() => parseFundKeeperArgs([])).toThrow(/usage:/);
    expect(() => parseFundKeeperArgs(["not-base58!"])).toThrow(/not valid base58/);
    expect(() => parseFundKeeperArgs([V22_KEEPER, "1", "extra"])).toThrow(/usage:/);
    expect(() => parseFundKeeperArgs([V22_KEEPER, "--send-anyway"])).toThrow(/unknown flag/);
  });

  it("parses amount and flags", () => {
    const p = parseFundKeeperArgs([V22_KEEPER]);
    expect(p.keeper.toBase58()).toBe(V22_KEEPER);
    expect(p.lamports).toBe(DEFAULT_AMOUNT_SOL * 1e9);
    expect(p.dryRun).toBe(false);
    expect(p.allowNewAccount).toBe(false);

    const q = parseFundKeeperArgs(["--dry-run", V22_KEEPER, "0.5", "--allow-new-account"]);
    expect(q.lamports).toBe(500_000_000);
    expect(q.dryRun).toBe(true);
    expect(q.allowNewAccount).toBe(true);
  });

  it("rejects bad amounts", () => {
    for (const a of ["0", "-1", "NaN", "abc", "10.000000001", "1e9"]) {
      expect(() => parseFundKeeperArgs([V22_KEEPER, a]), a).toThrow(/amount-sol/);
    }
    expect(() => parseFundKeeperArgs([V22_KEEPER, "1e-12"])).toThrow(/0 lamports/);
    expect(parseFundKeeperArgs([V22_KEEPER, "10"]).lamports).toBe(10_000_000_000);
  });

  it("rejects an off-curve (PDA) keeper pubkey", () => {
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("x")], SystemProgram.programId);
    expect(() => parseFundKeeperArgs([pda.toBase58(), "--allow-new-account"])).toThrow(/off-curve/);
  });

  it("refuses a recipient with no account unless --allow-new-account", () => {
    expect(recipientProblem(null, false)).toMatch(/no account/);
    expect(recipientProblem(null, true)).toBeNull();
  });

  it("accepts a live system-owned keeper wallet", () => {
    expect(recipientProblem(systemAccount, false)).toBeNull();
  });

  it("refuses a program-owned account (PDA / token account), even with --allow-new-account", () => {
    const owner = new PublicKey("5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe");
    const pda = { ...systemAccount, owner };
    expect(recipientProblem(pda, false)).toMatch(/not the System Program/);
    expect(recipientProblem(pda, true)).toMatch(/not the System Program/);
    expect(recipientProblem({ ...systemAccount, owner: Keypair.generate().publicKey }, false)).not.toBeNull();
  });
});
