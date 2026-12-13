/**
 * Leverage guard builders vs percolator-prog feat/v22-rc23-2026-10-22 (7e9c1b65), src/v16_program.rs:
 *
 * Lead 2 (bug): lev_guard_lp_stop walks `accounts.iter().skip(6)` (:50236) and refuses the whole instruction with LevGuardInvalid (134)
 *   at :50237 `if victim_ai.key == lp_ai.key || victim_ai.owner != program_id`. buildLevGuardLpStopIxV22 used to append any opposing key,
 *   so listing the LP's own portfolio built an LP stop the program always refuses. The other
 *   fixed accounts (market, guard, vault_lp_state, vault_lp_ext) are program-owned but not portfolios: lev_position_of fails on them
 *   (:50136-50141). Duplicates are NOT refused: a repeat is skipped by touched_has_in (:50245) or by the same-side check, so the builder
 *   keeps them as given. The caller is not refused: a portfolio keypair can sign as caller and still be a valid victim.
 * Lead 1 (no bug): lev_guard_split (:49304) strips only the LAST account; withLevGuardTailV22 is idempotent and never emits two guards.
 * Lead 3 (no bug): INIT t0 0 = now, non-zero only for the upgrade authority and <= now (:49729-49734); SET_T0 refuses 0 or > now (:49660).
 *   The encoders already refuse SET_T0 0 and anything outside u64; `<= now` and upgrade-authority are runtime facts the SDK cannot see.
 */
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import * as G from "../src/abi/lev-guard-v22.js";
import * as B from "../src/solana/lev-guard-v22.js";
import { encodeTradeCpi } from "../src/abi/instructions.js";

const pk = (): PublicKey => Keypair.generate().publicKey;
const PROGRAM = new PublicKey("11111111111111111111111111111112");
const MARKET = pk();
const C = { programId: PROGRAM, market: MARKET };

describe("lead 2: LP stop opposing list", () => {
  const caller = pk();
  const lp = pk();
  it("refuses the LP's own portfolio in the opposing list (prog :50237 LevGuardInvalid)", () => {
    expect(() => B.buildLevGuardLpStopIxV22(C, caller, lp, [pk(), lp])).toThrow(/opposing/);
    expect(() => B.buildLevGuardLpStopIxV22(C, caller, lp, [new PublicKey(lp.toBytes())])).toThrow(/opposing/);
  });
  it("refuses any other fixed account of the instruction in the opposing list", () => {
    const fixed = [
      MARKET,
      B.deriveLevGuardV22(PROGRAM, MARKET)[0],
      B.deriveVaultLpStateV22(PROGRAM, MARKET)[0],
      B.deriveVaultLpExtV22(PROGRAM, MARKET)[0],
    ];
    for (const k of fixed) expect(() => B.buildLevGuardLpStopIxV22(C, caller, lp, [k])).toThrow(/opposing/);
  });
  it("keeps valid lists as given, duplicates included (the program skips repeats, :50245)", () => {
    const [a, b] = [pk(), pk()];
    const ix = B.buildLevGuardLpStopIxV22(C, caller, lp, [a, b, a]);
    expect(ix.keys).toHaveLength(9);
    expect(ix.keys.slice(6).map((k) => k.pubkey.toBase58())).toEqual([a, b, a].map((k) => k.toBase58()));
    expect(ix.keys.slice(6).every((k) => k.isWritable && !k.isSigner)).toBe(true);
    expect(B.buildLevGuardLpStopIxV22(C, caller, lp).keys).toHaveLength(6);
    expect(B.buildLevGuardLpStopIxV22(C, caller, lp, [caller]).keys).toHaveLength(7);
  });
});

describe("lead 1: guard tail is never doubled", () => {
  it("calling withLevGuardTailV22 twice (app retry) keeps exactly one guard, last", () => {
    const t = new TransactionInstruction({
      programId: PROGRAM,
      keys: [pk(), MARKET, pk(), pk(), pk(), pk(), pk()].map((p, i) => ({ pubkey: p, isSigner: i === 0, isWritable: i > 0 && i < 4 })),
      data: Buffer.from(encodeTradeCpi({ accountAPortfolioId: 1n, accountAPositionEpoch: 1n, accountBPortfolioId: 2n, accountBPositionEpoch: 1n, accountBMatcherSequence: 1n, assetIndex: 0, marketId: 1n, sizeQ: 1n, feeBps: 0n, limitPrice: 0n, backingFeeCapBps: 0 })),
    });
    const guard = B.deriveLevGuardV22(PROGRAM, MARKET)[0];
    const twice = B.withLevGuardTailV22(B.withLevGuardTailV22(t, MARKET), MARKET);
    expect(twice.keys.filter((k) => k.pubkey.equals(guard))).toHaveLength(1);
    expect(twice.keys[twice.keys.length - 1].pubkey.equals(guard)).toBe(true);
    expect(twice.keys).toHaveLength(t.keys.length + 1);
  });
});

describe("lead 3: t0 bounds the SDK can check", () => {
  it("SET_T0 refuses 0 (prog :49660); INIT allows 0 = now; both refuse > u64", () => {
    expect(() => B.buildLevGuardSetT0IxV22(C, pk(), 0n)).toThrow(/t0/);
    expect(() => B.buildLevGuardSetT0IxV22(C, pk(), 1n << 64n)).toThrow(/t0/);
    expect(() => B.buildLevGuardInitIxV22(C, pk(), -1n)).toThrow(/t0/);
    expect(B.buildLevGuardInitIxV22(C, pk()).data.subarray(2).every((b) => b === 0)).toBe(true);
    expect(B.buildLevGuardSetT0IxV22(C, pk(), 1n).data[2]).toBe(1);
  });
});
