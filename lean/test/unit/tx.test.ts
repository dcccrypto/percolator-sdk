import { describe, it, expect } from "vitest";
import { Keypair, SystemProgram, ComputeBudgetProgram } from "@solana/web3.js";
import { customErrorCode, describeLeanError, buildLegacyTx } from "../../src/index.js";

describe("customErrorCode", () => {
  it("reads the program's custom code from a simulation/preflight message (hex)", () => {
    expect(customErrorCode(new Error("Transaction simulation failed: Error processing Instruction 2: custom program error: 0x25a"))).toBe(602);
  });
  it("reads it from the JSON InstructionError form", () => {
    expect(customErrorCode(new Error('{"InstructionError":[1,{"Custom":122}]}'))).toBe(122);
  });
  it("reads it from attached logs", () => {
    expect(customErrorCode({ message: "failed", logs: ["Program X failed: custom program error: 0x7e"] })).toBe(126);
  });
  it("is null for errors that are not a custom program error", () => {
    expect(customErrorCode(new Error("Blockhash not found"))).toBeNull();
    expect(customErrorCode(undefined)).toBeNull();
  });
});
describe("describeLeanError", () => {
  it("names Core, OracleAmm, vault-module codes of the deployed ABI", () => {
    expect(describeLeanError(602)).toBe("oracleAmm.invCapExceeded");
    expect(describeLeanError(122)).toBe("stalePortfolioLeg");
    expect(describeLeanError(501)).toMatch(/dexMismatch|lockup|ins\./);
    expect(describeLeanError(99999)).toBe("custom:99999");
  });
});
describe("buildLegacyTx", () => {
  it("prepends a ComputeBudget limit, sets payer + blockhash and signs with every given signer", () => {
    const a = Keypair.generate(), b = Keypair.generate();
    const tx = buildLegacyTx([SystemProgram.transfer({ fromPubkey: a.publicKey, toPubkey: b.publicKey, lamports: 1 })], { payer: a.publicKey, blockhash: "11111111111111111111111111111111", computeUnits: 600_000 });
    expect(tx.feePayer!.equals(a.publicKey)).toBe(true);
    expect(tx.instructions[0].programId.equals(ComputeBudgetProgram.programId)).toBe(true);
    expect(tx.instructions).toHaveLength(2);
    tx.sign(a);
    expect(tx.signature).not.toBeNull();
  });
});
