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
