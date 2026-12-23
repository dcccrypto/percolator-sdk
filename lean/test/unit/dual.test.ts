import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import * as sdk from "../../src/index.js";
import { PROGRAM_SETS } from "../../src/program-sets.js";

const k = () => Keypair.generate().publicKey;
const vaultBytes = (len: number) => {
  const b = Buffer.alloc(len);
  b.writeUInt32LE(0x544c5650, 0); b.writeUInt8(1, 5); b.writeBigUInt64LE(5000n, 152); b.writeBigUInt64LE(70n, 296);
  if (len === 320) { b.writeBigUInt64LE(3n, 304); b.writeBigUInt64LE(40n, 312); }
  return b;
};
const rewardBytes = (len: number) => {
  const b = Buffer.alloc(len);
  b.writeUInt32LE(0x4d574552, 0); if (len === 408) b.writeBigUInt64LE(9n, 400);
  return b;
};

describe("both program generations", () => {
  it("reads a 304 B and a 320 B vault; missing fields are 0", () => {
    expect(sdk.parsePvVault(vaultBytes(304))).toMatchObject({ totalShares: 5000n, totalPendingShares: 70n, ammExitEpoch: 0n, armedPendingShares: 0n });
    expect(sdk.parsePvVault(vaultBytes(320))).toMatchObject({ totalShares: 5000n, ammExitEpoch: 3n, armedPendingShares: 40n });
    for (const n of [304, 320]) expect(sdk.decodeAccount(vaultBytes(n))?.kind).toBe("pvVault");
    expect(() => sdk.parsePvVault(vaultBytes(312))).toThrow();
  });
  it("reads a 400 B and a 408 B RewardCfg", () => {
    for (const [n, id] of [[400, 0n], [408, 9n]] as const) {
      expect(sdk.accountKind(rewardBytes(n))).toBe("rewardCfg");
      expect(sdk.parseRewardCfg(rewardBytes(n)).marketId).toBe(id);
      expect(sdk.decodeAccount(rewardBytes(n))?.kind).toBe("rewardCfg");
    }
    expect(sdk.accountSizes("leg-v1")).toEqual({ pvVault: 304, rewardCfg: 400 });
    expect(sdk.accountSizes("portfolio-v1")).toEqual({ pvVault: 320, rewardCfg: 408 });
  });
  it("a receipt stamped with an arm epoch (bytes 4..7) still decodes", () => {
    const b = Buffer.alloc(152); b.writeUInt32LE(0x524c5650, 0); b.writeUInt32LE(7, 4);
    expect(sdk.decodeAccount(b)?.kind).toBe("pvReceipt");
  });
  it("insurance Deposit is 17 bytes on every path", () => {
    const v = { dex: k(), mint: k(), vault: k() };
    const a = { market: k(), receipt: k(), owner: k(), sourceToken: k(), amount: 5n, percolatorProgram: k(), poolCooldownSlots: 0n };
    const ix = sdk.insDeposit(k(), v, a);
    expect([ix.data.length, ix.keys.length]).toEqual([17, 10]);
    const st = sdk.stake.stake({ im: k(), percolator: k(), v, cooldown: 0n, delay: 0n }, { market: a.market, receipt: a.receipt, owner: a.owner, sourceToken: a.sourceToken, amount: 5n });
    expect(st.data.length).toBe(17);
    expect(sdk.companions.stake.stake).toBe(sdk.stake.stake);
  });
  it("AMM exit arm takes a writable vault; op 9 is op 3's accounts with an unsigned owner; Forfeit is op 6", () => {
    const prog = k(), vault = k();
    const arm = sdk.pvRequestVaultAmmExit(prog, { vault, vaultPortfolio: k(), matcherProgram: k(), matcherCtx: k() });
    expect([arm.keys[0]!.isWritable, [...arm.data]]).toEqual([true, [7]]);
    const settle = sdk.pvSettleMaturedWithdraw(prog, { dex: k(), mint: k(), vault: k() }, { vault, receipt: k(), owner: k(), destToken: k(), vaultPortfolio: k(), percolatorProgram: k() });
    expect([[...settle.data], settle.keys.length, settle.keys[2]!.isSigner, settle.keys[2]!.isWritable]).toEqual([[9], 11, false, true]);
    const f = sdk.insForfeit(prog, { market: k(), receipt: k(), owner: k(), poolCooldownSlots: 1n, poolKind: 1 });
    expect([[...f.data], f.keys.length, f.keys[2]!.isSigner]).toEqual([[6], 4, true]);
  });
  it("names the new errors and events", () => {
    const id = k().toBase58(), logs = (c: number) => [`Program ${id} failed: custom program error: 0x${c.toString(16)}`];
    for (const [c, n] of [[515, "ins.minPayoutNotMet"], [516, "ins.sharesWorthSomething"]] as const) expect(sdk.explainLeanError({ [id]: "insurance" }, logs(c)).name).toBe(n);
    expect(sdk.explainLeanError({ [id]: "vault" }, logs(515)).name).toBe("vault.withdrawAlreadyPending");
    const ev = sdk.decodeSolLog64(["Program log: 0x39, 0x1, 0x2, 0x3, 0x0", "Program log: 0x41, 0x1, 0x2, 0x3, 0x4", "Program log: 0x42, 0x1, 0x2, 0x3, 0x0"]);
    expect(ev.map((e) => e.name)).toEqual(["EVT_INS_FORFEIT", "EVT_PV_REQ_WITHDRAW", "EVT_PV_CANCEL_WITHDRAW"]);
  });
  it("coreRules: missing = leg-v1, unknown throws", () => {
    expect(sdk.parseCoreRules(undefined)).toBe("leg-v1");
    expect(sdk.parseCoreRules("portfolio-v1")).toBe("portfolio-v1");
    expect(() => sdk.parseCoreRules("v2")).toThrow(/unknown core rules/);
  });
  it("the certified check accepts both sets and nothing else", () => {
    expect(PROGRAM_SETS.track.percolator).toEqual({ len: 134688, sha256: "41ffc0b7bd73ed50d3fc9e6e409c050a6f9741c4065bbeeaa378592ed393f56a" });
    expect(PROGRAM_SETS.release.percolator.sha256.startsWith("19499573")).toBe(true);
    expect(sdk.programSetOf("percolator", Buffer.alloc(PROGRAM_SETS.track.percolator.len))).toBeNull();
    expect(Object.keys(PROGRAM_SETS.track)).toHaveLength(15);
    expect(Object.keys(PROGRAM_SETS.release)).toHaveLength(14);
  });
});
