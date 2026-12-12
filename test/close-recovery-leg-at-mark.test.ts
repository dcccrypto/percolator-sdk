/**
 * Tag 130 CloseRecoveryLegAtMark (K3'', percolator-prog #818 / engine #417): the permissionless single-leg
 * close of a Recovery asset's leg at the frozen mark.
 *
 * Program decode arm (percolator-prog 9c19be41, src/v16_program.rs:11111):
 *   crate::constants::TAG_CLOSE_RECOVERY_LEG_AT_MARK => Self::CloseRecoveryLegAtMark {
 *       asset_index: read_u16(&mut rest)?, now_slot: read_u64(&mut rest)? }
 * and the decoder refuses trailing bytes, so the data is exactly 11 bytes.
 * Handler `handle_close_recovery_leg_at_mark`: account 0 cranker (expect_signer), 1 market
 * (expect_writable), 2 portfolio (expect_writable).
 */
import { describe, expect, it } from "vitest";
import {
  IX_TAG,
  encodeCloseRecoveryLegAtMark,
  ACCOUNTS_CLOSE_RECOVERY_LEG_AT_MARK,
} from "../src/abi/index.js";
import { decodeWrapperEventV22, REDUCE_REASON_V22 } from "../src/abi/v22-fill-events.js";

describe("CloseRecoveryLegAtMark (tag 130)", () => {
  it("IX_TAG.CloseRecoveryLegAtMark is 130", () => {
    expect(IX_TAG.CloseRecoveryLegAtMark).toBe(130);
  });

  it("encodes [130, asset_index u16 LE, now_slot u64 LE] = 11 bytes", () => {
    const data = encodeCloseRecoveryLegAtMark({ assetIndex: 0x0102, nowSlot: 0x1122334455667788n });
    expect(Array.from(data)).toEqual([
      130,
      0x02, 0x01,
      0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11,
    ]);
    expect(data.length).toBe(11);
  });

  it("encodes the boundary values and accepts a decimal-string slot", () => {
    const max = encodeCloseRecoveryLegAtMark({ assetIndex: 0xffff, nowSlot: "18446744073709551615" });
    expect(Array.from(max)).toEqual([130, 0xff, 0xff, ...new Array(8).fill(0xff)]);
    const zero = encodeCloseRecoveryLegAtMark({ assetIndex: 0, nowSlot: 0n });
    expect(Array.from(zero)).toEqual([130, ...new Array(10).fill(0)]);
  });

  it("rejects out-of-range fields instead of truncating", () => {
    expect(() => encodeCloseRecoveryLegAtMark({ assetIndex: 0x10000, nowSlot: 1n })).toThrow();
    expect(() => encodeCloseRecoveryLegAtMark({ assetIndex: -1, nowSlot: 1n })).toThrow();
    expect(() => encodeCloseRecoveryLegAtMark({ assetIndex: 1, nowSlot: 1n << 64n })).toThrow();
    expect(() => encodeCloseRecoveryLegAtMark({ assetIndex: 1, nowSlot: -1n })).toThrow();
  });

  it("accounts are [cranker (signer), market (writable), portfolio (writable)]", () => {
    expect(ACCOUNTS_CLOSE_RECOVERY_LEG_AT_MARK).toEqual([
      { name: "cranker", signer: true, writable: false },
      { name: "market", signer: false, writable: true },
      { name: "portfolio", signer: false, writable: true },
    ]);
  });

  it("decodes the tag-130 REDUCE event (reason 9, zero counterparty) instead of skipping it", () => {
    // REDUCE v1 record, 134 B: kind 2, version 1, ix_tag, market 3..35, portfolio 35..67, counterparty 67..99,
    // asset u16 @99, asset_gen u64 @101, reason u8 @109, signed_reduced_q i128 @110, price_e6 u64 @126.
    const b = new Uint8Array(134);
    const v = new DataView(b.buffer);
    b[0] = 2; b[1] = 1; b[2] = 130;
    b.fill(7, 35, 67);
    v.setUint16(99, 3, true);
    v.setBigUint64(101, 5n, true);
    b[109] = 9;
    v.setBigInt64(110, -1_000n, true); v.setBigInt64(118, -1n, true);
    v.setBigUint64(126, 950_000_000n, true);
    expect(REDUCE_REASON_V22.CLOSE_RECOVERY_LEG).toBe(9);
    const e = decodeWrapperEventV22(b);
    expect("event" in e && e.event).toMatchObject({
      kind: "reduce", ixTag: 130, reason: 9, assetIndex: 3, assetGen: 5n, signedReducedQ: -1_000n, priceE6: 950_000_000n,
    });
    expect("event" in e && e.event.kind === "reduce" && e.event.counterparty.toBytes().every((x: number) => x === 0)).toBe(true);
  });
});

/**
 * Tag 130 at the prog head vs the 9c19be41 pin above. Hand-extracted with `git show <sha>:src/v16_program.rs`
 * (no checkout, no build, no RPC).
 *
 * Head: dcccrypto/percolator-prog feat/v22-rc23-2026-10-22 @ 7e9c1b65eb8afc991a98d15b7d4565f4c67eccde
 *   - :710    `pub const TAG_CLOSE_RECOVERY_LEG_AT_MARK: u8 = 130;`
 *   - :11451  decode arm `TAG_CLOSE_RECOVERY_LEG_AT_MARK => Self::CloseRecoveryLegAtMark { asset_index: read_u16,
 *             now_slot: read_u64 }`; :11600 `if !rest.is_empty()` refuses trailing bytes -> exactly 11 bytes.
 *   - :21325  `fn handle_close_recovery_leg_at_mark`: :21331-21336 account 0 cranker expect_signer, 1 market
 *             expect_writable, 2 portfolio expect_writable; :21339 market == portfolio -> InvalidInstruction.
 *   - :21369-21375 window: refused (EngineLockActive, 21) unless now (cluster clock via
 *             authenticated_slot_or_fallback; data now_slot is only the fallback) - last_good_oracle_slot >=
 *             max(force_close_delay_slots, MIN_EXIT_WINDOW_SLOTS); :1023 MIN_EXIT_WINDOW_SLOTS = 10.
 *   - :21393-21400 NEW (91df6b1e RC7, 3dc15cfd RC15-3): `accrue_held_assets_before_recovery_exit_view(...,
 *             accounts.get(3..).unwrap_or(&[]))`. Accounts [3..] are an OPTIONAL read-only oracle tail: for each
 *             other held asset with a Hybrid profile before soft-stale, the program finds its first feed key in
 *             the tail and reads that asset's feeds from there on, in profile order (:26600-26603); without it
 *             that asset is skipped (:26605). The accrual returns `()` (:26551-26558), so it cannot refuse and
 *             the 3-account form still lands. The head also writes the market config back (:21426); market
 *             is already writable.
 *
 * 9c19be41 (:11111 decode arm, :20373 handler, :967 MIN_EXIT_WINDOW_SLOTS = 10, :20415-20423 window): same data,
 * same 3 accounts, same 10-slot floor, and accounts [3..] are ignored. 00225206 (10-slot floor) is already in
 * 9c19be41; 31a418db is doc-only. So the only interface delta at the head is the oracle tail, and it starts right after the
 * SDK's 3 fixed accounts. No SDK mismatch: ACCOUNTS_CLOSE_RECOVERY_LEG_AT_MARK is the fixed prefix and a caller
 * appends Hybrid feed accounts after it.
 */
interface Tag130Facts {
  sha: string;
  dataFields: readonly (readonly [name: string, bytes: number])[];
  refusesTrailingBytes: boolean;
  fixed: readonly { name: string; signer: boolean; writable: boolean }[];
  minExitWindowSlots: number;
  /** First account index the program reads Hybrid feed accounts from, or null if it reads none. */
  oracleTailFrom: number | null;
}

const FIXED = [
  { name: "cranker", signer: true, writable: false },
  { name: "market", signer: false, writable: true },
  { name: "portfolio", signer: false, writable: true },
] as const;

const PROG_HEAD_7E9C1B65: Tag130Facts = {
  sha: "7e9c1b65eb8afc991a98d15b7d4565f4c67eccde",
  dataFields: [["asset_index", 2], ["now_slot", 8]],
  refusesTrailingBytes: true,
  fixed: FIXED,
  minExitWindowSlots: 10,
  oracleTailFrom: 3, // v16_program.rs:21399 accounts.get(3..)
};

const PROG_9C19BE41: Tag130Facts = {
  sha: "9c19be41450252e3cf9f394c01167f49e95de609",
  dataFields: [["asset_index", 2], ["now_slot", 8]],
  refusesTrailingBytes: true,
  fixed: FIXED,
  minExitWindowSlots: 10,
  oracleTailFrom: null, // handler at :20373 never reads accounts[3..]
};

/** SDK vs one program snapshot; [] when they agree. */
function sdkMismatches(f: Tag130Facts): string[] {
  const out: string[] = [];
  const data = encodeCloseRecoveryLegAtMark({ assetIndex: 7, nowSlot: 1n });
  const want = 1 + f.dataFields.reduce((n, [, b]) => n + b, 0);
  if (!f.refusesTrailingBytes || data.length !== want) out.push(`data ${data.length} B, program ${want} B`);
  if (JSON.stringify(ACCOUNTS_CLOSE_RECOVERY_LEG_AT_MARK) !== JSON.stringify(f.fixed)) out.push("fixed accounts differ");
  // A caller appends Hybrid feed accounts after the SDK's fixed list; they must land where the program reads them.
  if (f.oracleTailFrom === null) out.push("program reads no oracle tail");
  else if (f.oracleTailFrom !== ACCOUNTS_CLOSE_RECOVERY_LEG_AT_MARK.length) {
    out.push(`oracle tail at ${f.oracleTailFrom}, SDK fixed list ends at ${ACCOUNTS_CLOSE_RECOVERY_LEG_AT_MARK.length}`);
  }
  if (f.minExitWindowSlots !== 10) out.push(`exit window floor ${f.minExitWindowSlots}, SDK docs 10`);
  return out;
}

describe("CloseRecoveryLegAtMark (tag 130) vs percolator-prog head 7e9c1b65", () => {
  it("SDK matches the head: 11-byte data, 3 fixed accounts, oracle tail starts right after them", () => {
    expect(sdkMismatches(PROG_HEAD_7E9C1B65)).toEqual([]);
  });

  it("control: the old 9c19be41 facts fail the head check (no oracle tail there)", () => {
    expect(sdkMismatches(PROG_9C19BE41)).toEqual(["program reads no oracle tail"]);
  });

  it("control: a changed data width, account flag or tail index each give exactly one mismatch", () => {
    const h = PROG_HEAD_7E9C1B65;
    expect(sdkMismatches({ ...h, dataFields: [["asset_index", 2], ["now_slot", 8], ["extra", 1]] })).toEqual([
      "data 11 B, program 12 B",
    ]);
    expect(sdkMismatches({ ...h, fixed: [FIXED[0], FIXED[1], { ...FIXED[2], writable: false }] })).toEqual([
      "fixed accounts differ",
    ]);
    expect(sdkMismatches({ ...h, oracleTailFrom: 4 })).toEqual(["oracle tail at 4, SDK fixed list ends at 3"]);
  });

  it("the head window opens at max(force_close_delay_slots, 10) slots after shutdown", () => {
    // v16_program.rs:21369-21375; prog test k3_tag130_exit_window_floor_is_ten_slots: delay 1/5/9 -> +9 refused, +10 lands.
    const open = (shutdown: bigint, delay: bigint, now: bigint) => {
      const w = delay > BigInt(PROG_HEAD_7E9C1B65.minExitWindowSlots) ? delay : BigInt(PROG_HEAD_7E9C1B65.minExitWindowSlots);
      return shutdown !== 0n && now >= shutdown && now - shutdown >= w;
    };
    for (const d of [1n, 5n, 9n]) {
      expect(open(100n, d, 109n)).toBe(false);
      expect(open(100n, d, 110n)).toBe(true);
    }
    expect(open(100n, 25n, 124n)).toBe(false);
    expect(open(100n, 25n, 125n)).toBe(true);
    expect(open(0n, 1n, 1_000n)).toBe(false);
  });

  it("appending a Hybrid feed after the SDK accounts puts it at the program's tail index", () => {
    const keys = [...ACCOUNTS_CLOSE_RECOVERY_LEG_AT_MARK.map((a) => a.name), "hybridFeed0"];
    expect(keys.indexOf("hybridFeed0")).toBe(PROG_HEAD_7E9C1B65.oracleTailFrom);
  });
});
