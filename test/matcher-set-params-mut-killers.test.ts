/**
 * Killers for hand mutants of validateMatcherSetParams / encodeMatcherSetParams /
 * encodeMatcherCallExt (src/abi/matcher-v2.ts) that survived test/matcher-v2*.test.ts
 * at feat/v22-sdk-growth 34ee809. Each case checks a bound or byte offset the matcher program
 * enforces (percolator-match ci-pin/u2-matcher-7c24b81; src/v2.rs is identical on
 * release/v22-matcher):
 *   v2.rs:656   fee_lo <= fee_cold && fee_cold <= fee_hi        (inclusive both sides)
 *   v2.rs:679   (skew_mult > 0 || thin_rebate > 0) && skew_ref == 0 -> refuse
 *   v2.rs:682   impact_k > 0 && liquidity == 0 -> refuse
 *   vamm.rs:285-286    base_spread.saturating_add(trading_fee) > max_total -> refuse
 *   v2.rs:248   CallExt::parse: mark_slot = full u64 at bytes 4..12
 *   vamm.rs:1770-1797  SetParams::parse field offsets (kind @0 .. skew_ref_inventory @97)
 *   vamm.rs:1764/1782  SetParams::parse: enable_v2 = d[69] (0|1 only), v2 flags = d[70]
 *   vamm.rs:1964-1965  SetParams max_fill / max_inventory: u128 accepted, clamped to i128::MAX
 */
import { describe, it, expect } from "vitest";
import {
  validateMatcherSetParams,
  encodeMatcherSetParams,
  encodeMatcherCallExt,
  defaultMatcherV2ConfigForKind2,
  type MatcherSetParams,
  type MatcherV2Config,
} from "../src/abi/matcher-v2.js";

const U128_MAX = (1n << 128n) - 1n;

function kind2(): MatcherSetParams {
  return {
    kind: 2, tradingFeeBps: 0, baseSpreadBps: 50, maxTotalBps: 200, impactKBps: 10_000,
    liquidityNotionalE6: 1_000_000_000n, maxFillAbs: 1_000n, maxInventoryAbs: 4_000n,
    feeToInsuranceBps: 0, skewSpreadMultBps: 50, enableV2: true,
    v2: defaultMatcherV2ConfigForKind2(10, 50, 200, 50, 4_000n),
  };
}
const v2With = (o: Partial<MatcherV2Config>, top: Partial<MatcherSetParams> = {}): MatcherSetParams =>
  ({ ...kind2(), ...top, v2: { ...kind2().v2, ...o } });

describe("v2.rs:656 feeCold <= feeHi is inclusive", () => {
  it("accepts feeCold == feeHi (and encodes both u16 at @73/@75)", () => {
    const p = v2With({ feeLoBps: 10, feeColdBps: 80, feeHiBps: 80 });
    expect(() => validateMatcherSetParams(p)).not.toThrow();
    const b = encodeMatcherSetParams(p);
    expect([b[73], b[74], b[75], b[76]]).toEqual([80, 0, 80, 0]);
  });
  it("accepts feeLo == feeCold == feeHi", () => {
    expect(() => validateMatcherSetParams(v2With({ feeLoBps: 40, feeColdBps: 40, feeHiBps: 40 }))).not.toThrow();
  });
});

describe("v2.rs:679 skew slope 1 still needs skewRefInventory > 0", () => {
  it("rejects skewSpreadMultBps == 1, thinRebate 0, skewRef 0", () => {
    const p = v2With({ thinRebateMultBps: 0, skewRefInventory: 0n }, { skewSpreadMultBps: 1 });
    expect(() => validateMatcherSetParams(p)).toThrow(/skewRefInventory must be > 0/);
  });
  it("accepts skew 0 + rebate 0 with skewRef 0 (control)", () => {
    const p = v2With({ thinRebateMultBps: 0, skewRefInventory: 0n }, { skewSpreadMultBps: 0 });
    expect(() => validateMatcherSetParams(p)).not.toThrow();
  });
});

describe("v2.rs:682 impactK 1 needs liquidity", () => {
  it("rejects impactKBps == 1 with liquidityNotionalE6 == 0", () => {
    expect(() => validateMatcherSetParams({ ...kind2(), impactKBps: 1, liquidityNotionalE6: 0n })).toThrow(/impactKBps/);
  });
  it("accepts impactKBps == 0 with liquidityNotionalE6 == 0 (control)", () => {
    expect(() => validateMatcherSetParams({ ...kind2(), impactKBps: 0, liquidityNotionalE6: 0n })).not.toThrow();
  });
});

describe("vamm.rs:1764/1782 enable_v2 @69 and v2 flags @70 are distinct bytes", () => {
  it("enableV2 with flags 0 writes [69]=1, [70]=0", () => {
    const b = encodeMatcherSetParams(v2With({ flags: 0 }));
    expect([b[69], b[70]]).toEqual([1, 0]);
  });
  // SDK choice (ZERO_V2), not a program rule: the handler drops d[70] when enable_v2 == 0.
  it("enableV2 off writes [69]=0, [70]=0 even if the caller's v2.flags is 1", () => {
    const b = encodeMatcherSetParams({ ...kind2(), kind: 0, impactKBps: 0, skewSpreadMultBps: 0, enableV2: false });
    expect([b[69], b[70]]).toEqual([0, 0]);
  });
});

describe("vamm.rs:1770-1797 every SetParams field at its own offset (all values distinct)", () => {
  const p: MatcherSetParams = {
    kind: 2, tradingFeeBps: 7, baseSpreadBps: 60, maxTotalBps: 1500, impactKBps: 20_000,
    liquidityNotionalE6: 0x0f0e0d0c0b0a09080706050403020100n, maxFillAbs: 2_222n, maxInventoryAbs: 3_333n,
    feeToInsuranceBps: 44, skewSpreadMultBps: 300, enableV2: true,
    v2: {
      flags: 1, feeLoBps: 11, feeColdBps: 33, feeHiBps: 777, volAMilli: 1234, volBDen: 567, volAlphaBps: 8901,
      volWarmup: 9, volMoveCap10bps: 13, volRefSlots: 21, thinRebateMultBps: 299, skewCapBps: 4000,
      rebateCapBps: 3999, maxMarkAgeSlots: 150, observedStaleSlots: 17, skewRefInventory: 0x0102030405060708n,
    },
  };
  it("decodes back exactly the way SetParams::parse reads it", () => {
    const b = encodeMatcherSetParams(p);
    expect(b.length).toBe(105);
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const u16 = (o: number) => v.getUint16(o, true);
    const u32 = (o: number) => v.getUint32(o, true);
    const u128 = (o: number) => v.getBigUint64(o, true) | (v.getBigUint64(o + 8, true) << 64n);
    expect({
      kind: b[0], tradingFeeBps: u32(1), baseSpreadBps: u32(5), maxTotalBps: u32(9), impactKBps: u32(13),
      liquidityNotionalE6: u128(17), maxFillAbs: u128(33), maxInventoryAbs: u128(49),
      feeToInsuranceBps: u16(65), skewSpreadMultBps: u16(67), enableV2: b[69] === 1,
      v2: {
        flags: b[70], feeLoBps: u16(71), feeHiBps: u16(73), feeColdBps: u16(75), volAMilli: u16(77), volBDen: u16(79),
        volAlphaBps: u16(81), volWarmup: b[83], volMoveCap10bps: b[84], volRefSlots: u16(85), thinRebateMultBps: u16(87),
        skewCapBps: u16(89), rebateCapBps: u16(91), maxMarkAgeSlots: u16(93), observedStaleSlots: u16(95),
        skewRefInventory: v.getBigUint64(97, true),
      },
    }).toEqual(p);
  });
});

describe("vamm.rs:285-286 base_spread + trading_fee <= max_total (trading fee counts)", () => {
  it("rejects kind 0 with base 50 + trading 151 > maxTotal 200 (base alone fits)", () => {
    const p: MatcherSetParams = { ...kind2(), kind: 0, impactKBps: 0, skewSpreadMultBps: 0, enableV2: false, tradingFeeBps: 151 };
    expect(() => validateMatcherSetParams(p)).toThrow(/baseSpreadBps \+ tradingFeeBps/);
  });
});

describe("v2.rs:248 call ext mark_slot is a full u64", () => {
  it("encodes markSlot = u64::MAX at bytes 4..12 with MARK_SLOT flag", () => {
    const b = encodeMatcherCallExt({ markSlot: (1n << 64n) - 1n, acceptsFeeRequest: false, takerReducing: false });
    expect(b.length).toBe(24);
    expect(b[1]).toBe(2);
    expect(b.subarray(4, 12).every((x) => x === 0xff)).toBe(true);
    expect(b.subarray(12, 24).every((x) => x === 0)).toBe(true);
  });
  it("encodes headroomQ = u64::MAX at bytes 12..20", () => {
    const b = encodeMatcherCallExt({ headroomQ: (1n << 64n) - 1n, acceptsFeeRequest: false, takerReducing: false });
    expect(b.subarray(12, 20).every((x) => x === 0xff)).toBe(true);
  });
});

describe("vamm.rs:1964-1965 u128::MAX fill / inventory are accepted (program clamps)", () => {
  it("encodes maxFillAbs = u128::MAX at @33 and maxInventoryAbs = u128::MAX at @49", () => {
    const b = encodeMatcherSetParams({ ...kind2(), maxFillAbs: U128_MAX, maxInventoryAbs: U128_MAX });
    expect(b.subarray(33, 65).every((x) => x === 0xff)).toBe(true);
    expect(b.subarray(17, 33).some((x) => x !== 0xff)).toBe(true);
  });
  it("accepts maxFillAbs = i128::MAX + 1 alone", () => {
    expect(() => validateMatcherSetParams({ ...kind2(), maxFillAbs: 1n << 127n })).not.toThrow();
  });
  it("accepts maxInventoryAbs = i128::MAX + 1 alone", () => {
    expect(() => validateMatcherSetParams({ ...kind2(), maxInventoryAbs: 1n << 127n })).not.toThrow();
  });
});
