// Killers for the hand mutants that test/v22-stake-v5-first-loss.test.ts lets through (J-20261222 mutation report).
// That file checks depositAccounts / withdrawAccounts against stakeMetasV5(ACCOUNTS_STAKE_*_V5), so a mutant in the
// spec lists themselves moves both sides together and survives. These tests pin the lists, the risk-mode bounds and the
// error code against percolator-stake 53f548034f188ce3a348bfd37a8f51be6cc82802 (the deployed stake build the SDK stake
// parity tests pin: stake-account-lists-processor.test.ts, stake-errors-v5-rust-diff.test.ts). Offline only.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PublicKey, SystemProgram, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { decodeStakePool, depositAccounts, depositJuniorAccounts, withdrawAccounts } from "../src/solana/stake.js";
import {
  ACCOUNTS_STAKE_DEPOSIT_V5, ACCOUNTS_STAKE_WITHDRAW_V5, STAKE_ERRORS_V5, STAKE_POOL_FIELD_OFF_V5, STAKE_RISK_MODE,
  decodeStakeErrorV5, decodeStakePoolV5,
} from "../src/abi/v22-stake.js";
import { deriveInsuranceUnitsV22 } from "../src/abi/v22-wire.js";

const fx = JSON.parse(readFileSync(new URL("./fixtures/devnet-stake-pool-v5-first-loss-20261120.json", import.meta.url), "utf8"));
const poolBytes = () => new Uint8Array(Buffer.from(fx.stakePool.base64, "base64"));
let keyN = 100;
const k = () => new PublicKey(new Uint8Array(32).fill(++keyN));

// [name, signer, writable] in program order.
type Row = readonly [string, boolean, boolean];

// Deposit (tag 1), FIRST_LOSS, 14 accounts.
// Order: processor.rs:865-880 (next_account_info x11, then fee_slab, v5_units_ai, v5_wrapper_ai);
// instruction.rs:110-127 documents the same order (it marks [0] signer only; [0] writable comes from cpi.rs:1449).
// [0] writable: processor.rs:1149-1150 passes `user` as v5_read_units' payer, and cpi.rs:1449 sends it
// `AccountMeta::new(payer, true)` to the wrapper tag-116 refresh; it is also the deposit PDA rent payer.
// [11] market and [12] ins_units writable: cpi.rs:1450-1451 (`AccountMeta::new`), instruction.rs:124-125.
// [13] wrapper program: processor.rs:1154 / v5_read_units processor.rs:2789-2791 checks it equals pool.percolator_program.
const DEPOSIT_V5: Row[] = [
  ["user", true, true], ["pool", false, true], ["userCollateral", false, true], ["vault", false, true],
  ["lpMint", false, true], ["userLp", false, true], ["vaultAuthority", false, false], ["deposit", false, true],
  ["tokenProgram", false, false], ["clock", false, false], ["systemProgram", false, false],
  ["market", false, true], ["insuranceUnits", false, true], ["wrapperProgram", false, false],
];

// Withdraw (tag 2), FIRST_LOSS, 14 accounts.
// Order: processor.rs:1365-1381 (next_account_info x10, then fee_slab, v5_units_ai, v5_wrapper_ai, v5_system_ai);
// instruction.rs:151-168. All four tail accounts are required: processor.rs:1557-1560 `.ok_or(NotEnoughAccountKeys)`.
// [13] system program: v5_read_units processor.rs:2795 refuses any other key; writability as for deposit (cpi.rs:1449-1452).
const WITHDRAW_V5: Row[] = [
  ["user", true, true], ["pool", false, true], ["userLp", false, true], ["lpMint", false, true],
  ["vault", false, true], ["userCollateral", false, true], ["vaultAuthority", false, false], ["deposit", false, true],
  ["tokenProgram", false, false], ["clock", false, false],
  ["market", false, true], ["insuranceUnits", false, true], ["wrapperProgram", false, false], ["systemProgram", false, false],
];

const rows = (spec: readonly { name: string; signer: boolean; writable: boolean }[]) => spec.map((s) => [s.name, s.signer, s.writable]);

describe("v5 FIRST_LOSS account specs match percolator-stake 53f54803", () => {
  it("ACCOUNTS_STAKE_DEPOSIT_V5 is the 14-account processor list (order, signer, writable)", () => {
    expect(rows(ACCOUNTS_STAKE_DEPOSIT_V5)).toEqual(DEPOSIT_V5);
  });

  it("ACCOUNTS_STAKE_WITHDRAW_V5 is the 14-account processor list (order, signer, writable)", () => {
    expect(rows(ACCOUNTS_STAKE_WITHDRAW_V5)).toEqual(WITHDRAW_V5);
  });

  it("depositAccounts / withdrawAccounts on the live FIRST_LOSS pool put the right keys at the v5 tail", () => {
    const pool = decodeStakePoolV5(poolBytes());
    const wrapperProgram = pool.percolatorProgram;
    // derive_wrapper_ins_units(percolator_program, market): processor.rs:2798 (seeds ["ins_units", market]).
    const [units] = deriveInsuranceUnitsV22(wrapperProgram, pool.slab);
    const common = { user: k(), pool: k(), vault: pool.vault, lpMint: pool.lpMint, vaultAuth: k(), depositPda: k(), slab: pool.slab, riskMode: pool.riskMode, wrapperProgram };
    const dep = depositAccounts({ ...common, userCollateralAta: k(), userLpAta: k() });
    const wd = withdrawAccounts({ ...common, userCollateralAta: k(), userLpAta: k() });
    const want = (keys: PublicKey[], spec: Row[], got: typeof dep) => {
      expect(got.map((m) => [m.isSigner, m.isWritable])).toEqual(spec.map(([, s, w]) => [s, w]));
      keys.forEach((key, i) => expect(got[got.length - keys.length + i].pubkey.toBase58()).toBe(key.toBase58()));
    };
    want([SystemProgram.programId, pool.slab, units, wrapperProgram], DEPOSIT_V5, dep);
    want([SYSVAR_CLOCK_PUBKEY, pool.slab, units, wrapperProgram, SystemProgram.programId], WITHDRAW_V5, wd);
    expect(dep[8].pubkey.equals(TOKEN_PROGRAM_ID)).toBe(true);
    expect(wd[8].pubkey.equals(TOKEN_PROGRAM_ID)).toBe(true);
  });
});

describe("risk modes and NotSupportedOnFirstLoss match percolator-stake 53f54803", () => {
  it("STAKE_RISK_MODE is RISK_MODE_LEGACY 0 / FIRST_LOSS 1 / FEE_ONLY 2 (state.rs:305-307)", () => {
    expect({ ...STAKE_RISK_MODE }).toEqual({ Legacy: 0, FirstLoss: 1, FeeOnly: 2 });
  });

  it("error 41 is NotSupportedOnFirstLoss (error.rs:136), between NoPendingDeployTarget 40 and AssetAdminNotBurned 42", () => {
    expect(STAKE_ERRORS_V5[40].name).toBe("NoPendingDeployTarget"); // error.rs:133
    expect(STAKE_ERRORS_V5[41].name).toBe("NotSupportedOnFirstLoss"); // error.rs:136
    expect(STAKE_ERRORS_V5[42].name).toBe("AssetAdminNotBurned"); // error.rs:139
    expect(decodeStakeErrorV5(41)?.name).toBe("NotSupportedOnFirstLoss");
    expect(decodeStakeErrorV5(40)?.name).toBe("NoPendingDeployTarget");
  });

  it("the depositJuniorAccounts refusal names the code the program returns (processor.rs:3539-3541)", () => {
    const base = { user: k(), pool: k(), userCollateralAta: k(), vault: k(), lpMint: k(), userLpAta: k(), vaultAuth: k(), depositPda: k(), slab: k(), wrapperProgram: k() };
    let msg = "";
    try { depositJuniorAccounts({ ...base, riskMode: 1 }); } catch (e) { msg = (e as Error).message; }
    const m = /(\w+) \((\d+)\)$/.exec(msg);
    expect(m).not.toBeNull();
    expect(decodeStakeErrorV5(Number(m![2]))?.name).toBe(m![1]);
  });

  it("a FEE_ONLY v5 pool (risk_mode 2, state.rs:211 / 307; InitPool accepts it at processor.rs:554) decodes in both decoders", () => {
    const b = poolBytes();
    b[STAKE_POOL_FIELD_OFF_V5.riskMode] = STAKE_RISK_MODE.FeeOnly;
    b[STAKE_POOL_FIELD_OFF_V5.deployTargetBps] = 0; // FEE_ONLY deploys nothing (processor.rs:554)
    b[STAKE_POOL_FIELD_OFF_V5.deployTargetBps + 1] = 0;
    expect(decodeStakePoolV5(b).riskMode).toBe(2);
    expect(decodeStakePool(b).riskMode).toBe(2);
    b[STAKE_POOL_FIELD_OFF_V5.riskMode] = 3; // no RISK_MODE_* constant is 3: processor.rs:555 `_ => false`
    expect(() => decodeStakePoolV5(b)).toThrow(/risk settings/);
    expect(() => decodeStakePool(b)).toThrow(/risk mode 3/);
  });
});
