/** prog #832 round 8 (RC16-2): the crank prepended to a Hybrid rescue / cure deposit never makes the deposit fail. */
import { Keypair, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { encodeCureAndCancelClose, encodeDepositCollateral, IX_TAG } from "../src/abi/instructions.js";
import { ORACLE_MODE_V22 } from "../src/abi/v22-wire.js";
import { buildHybridRescueCrankIxV22, planRescueDepositV22, type HybridRescueCrankV22 } from "../src/solana/v22-rescue-crank.js";

const pk = () => Keypair.generate().publicKey;
const programId = pk();
const owner = pk();
const feed = pk();
const crank: HybridRescueCrankV22 = {
  programId, market: pk(), cranker: owner, portfolio: pk(),
  observations: [{ assetIndex: 0, oracleAccounts: 1 }], oracleAccounts: [feed],
};
const deposit = new TransactionInstruction({ programId, keys: [{ pubkey: owner, isSigner: true, isWritable: true }], data: Buffer.from(encodeDepositCollateral({ portfolioId: 1n, expectedSequence: 0n, amount: 5n })) });
const cure = new TransactionInstruction({ programId, keys: [{ pubkey: owner, isSigner: true, isWritable: true }], data: Buffer.from(encodeCureAndCancelClose({ portfolioId: 1n, positionEpoch: 0n, optionalDeposit: 5n })) });

describe("planRescueDepositV22", () => {
  it("Hybrid + a succeeding simulation: the crank is first, the deposit follows unchanged (deposit and cure)", async () => {
    for (const d of [deposit, cure]) {
      const seen: number[] = [];
      const p = await planRescueDepositV22(ORACLE_MODE_V22.Hybrid, [d], crank, async (ixs) => { seen.push(ixs.length); return { err: null }; });
      expect(p.crankPrepended).toBe(true);
      expect(p.instructions).toHaveLength(2);
      expect(p.instructions[0]!.data[0]).toBe(IX_TAG.PermissionlessCrank);
      expect(p.instructions[1]).toBe(d);
      expect(seen).toEqual([2]);
    }
  });
  it("the crank carries the feed account read-only and the portfolio writable", () => {
    const ix = buildHybridRescueCrankIxV22(crank);
    expect(ix.keys.map((k) => [k.isSigner, k.isWritable])).toEqual([[true, true], [false, true], [false, true], [false, false]]);
    expect(ix.keys[3]!.pubkey.equals(feed)).toBe(true);
  });
  it("a failing simulation (too soon / nothing to do): the plain deposit, crank dropped", async () => {
    for (const fail of [false, { err: { InstructionError: [0, { Custom: 121 }] } }] as const) {
      const p = await planRescueDepositV22(ORACLE_MODE_V22.Hybrid, [deposit], crank, async () => fail);
      expect(p).toMatchObject({ crankPrepended: false, reason: "simulation-failed" });
      expect(p.instructions).toEqual([deposit]);
    }
  });
  it("a throwing simulator (RPC 429): the plain deposit", async () => {
    const p = await planRescueDepositV22(ORACLE_MODE_V22.Hybrid, [deposit], crank, async () => { throw new Error("429"); });
    expect(p.instructions).toEqual([deposit]);
    expect(p.crankPrepended).toBe(false);
  });
  it("a malformed crank description (oracle account count mismatch): the plain deposit, no throw", async () => {
    const p = await planRescueDepositV22(ORACLE_MODE_V22.Hybrid, [deposit], { ...crank, oracleAccounts: [] }, async () => true);
    expect(p.instructions).toEqual([deposit]);
  });
  it("non-Hybrid markets are untouched and never simulated", async () => {
    for (const m of [ORACLE_MODE_V22.Manual, ORACLE_MODE_V22.EwmaMark, ORACLE_MODE_V22.AuthMark]) {
      let calls = 0;
      const p = await planRescueDepositV22(m, [deposit], crank, async () => { calls++; return true; });
      expect(p).toMatchObject({ crankPrepended: false, reason: "not-hybrid" });
      expect(p.instructions).toEqual([deposit]);
      expect(calls).toBe(0);
    }
  });
});
