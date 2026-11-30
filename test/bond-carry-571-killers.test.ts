/**
 * GH#571 bond carry: edge rows the parity fixture (test/bond-carry-571.test.ts) never reaches. Each row kills a
 * mutant of src/abi/v22-math.ts that survived that test (J-20261124 mutation report: M04, M07, M23, M27, M32, M37,
 * M39, M42, M47, M57).
 *
 * Every expected value is the Rust oracle's, not the SDK's: `bond_v20.rs` (`coupon_settle`, `bond_coupon_rate_bps`,
 * `coupon_meter_after_deposit`, `coupon_meter_after_redemption`) and the handler bodies in `src/v16_program.rs`
 * (`bond_settle_coupon_to` as transcribed in scripts/bond-carry-parity/sdk_571_parity.rs, `claim_upper_bound_at`,
 * `bond_coupon_take`), unchanged from prog f7a54350 to rc23 3b256d49. Each was derived by hand from those bodies and
 * then checked by compiling the verbatim `bond_v20` / `vault_lp_v18::mul_div_floor` source with rustc.
 *
 * The bonus rows (rate plumbing at `coupon_util_bonus_bps != 0`) are not reachable today: `bond_config_ok` refuses
 * any bonus while `BOND_UTIL_BONUS_MAX_BPS = 0`. The Rust code keeps the plumbing ("inert at 0"), so these rows pin
 * the SDK to it in case the ceiling is ever raised.
 */
import { describe, expect, it } from "vitest";
import * as M from "../src/abi/v22-math.js";

const Y = 78_840_000n; // bond_v20::SLOTS_PER_YEAR
const D = 10_000n * Y; // bond_v20::COUPON_DENOM
const U128_MAX = (1n << 128n) - 1n;

/** A tranche's coupon fields (`BondCouponTakeStateV22`), 1e6 atoms at 8%/yr, gate memory "open at drawn 0". */
const tranche = (o: Partial<M.BondCouponTakeStateV22> = {}): M.BondCouponTakeStateV22 => ({
  cBAtoms: 1_000_000n, bSharesTotal: 1_000_000n, couponArrearsAtoms: 0n, couponUnfundedAtoms: 0n, couponAccrualRem: 0n,
  couponGateSeen: 0n, lastCouponSlot: 0n, couponBpsPerYear: 800, couponUtilBonusBps: 0, lastUtilBps: 0, couponPaidTotalAtoms: 0n,
  ...o,
});

describe("coupon_settle overflow guards (fail closed with 15)", () => {
  it("M04: K * rate past u128 is None even at dslots = 0", () => {
    // checked_mul(rate)? on min(K, V) = 2^127 -> None. Without that guard dt = 0 gives num = rem and, with K == U
    // (funded 0, cap 0), a [0, rem] = [0n, 0n] settlement.
    const h = 1n << 127n;
    expect(M.couponSettleV22(h, h, 0n, 800, 0n, true, h)).toBeNull();
  });
  it("M07: base * rate * dt fits but + rem does not: None", () => {
    // k7 = floor(u128::MAX / (800 * Y)); k7 * 800 * Y leaves < 800 * Y < D - 1 of headroom, so checked_add(rem) fails.
    const k7 = 5_395_141_535_403_007_094_485_264_577n;
    expect(k7).toBe(U128_MAX / (800n * Y));
    expect(M.couponSettleV22(k7, 0n, D - 1n, 800, Y, true, k7)).toBeNull();
    // control: the same row with rem 0 settles (Rust: Some((431611322832240567558821166, 126144000000)))
    expect(M.couponSettleV22(k7, 0n, 0n, 800, Y, true, k7)).toEqual([431_611_322_832_240_567_558_821_166n, 126_144_000_000n]);
  });
});

describe("coupon meters at their edges", () => {
  it("M23: deposit into K = 0 returns the meter U unchanged", () => {
    // coupon_meter_after_deposit: `if bond_claim == 0 { return Some(unfunded) }`. On chain U is 0 at genesis; U = 77
    // is off-state, pinned at the function level so a "reset to 0" is caught.
    expect(M.couponMeterAfterDepositV22(77n, 0n, 5n)).toBe(77n);
  });
  it("M27: redeeming more shares than exist is None, even with U = 0", () => {
    // coupon_meter_after_redemption: `shares > total_shares` -> None (before the U - floor(sh*U/B) that would give 0)
    expect(M.couponMeterAfterRedemptionV22(0n, 5n, 3n)).toBeNull();
    expect(M.couponMeterAfterRedemptionV22(0n, 3n, 3n)).toBe(0n); // control: a full exit is fine
  });
});

describe("rate plumbing with a non-zero utilisation bonus", () => {
  it("M57: utilisation is clamped to 10_000 bps", () => {
    // bond_coupon_rate_bps: u = min(util, BPS); base + bonus * u / BPS
    expect(M.bondCouponRateBpsV22(800, 1_000, 20_000)).toBe(1_800);
    expect(M.bondCouponRateBpsV22(800, 1_000, 65_535)).toBe(1_800);
    expect(M.bondCouponRateBpsV22(800, 1_000, 5_000)).toBe(1_300);
  });
  it("M39: claim_upper_bound_at prices at full utilisation (base + bonus)", () => {
    // rate = 800 + 1000 = 1800 over one year on K = 1e6: x = 180_000 (cap 180_000, room 180_000)
    expect(M.bondClaimUpperBoundAtV22(tranche({ couponUtilBonusBps: 1_000 }), Y)).toBe(1_180_000n);
  });
  it("M32: bond_settle_coupon_to (tags 108 / 110) settles at utilisation 0 (base rate only)", () => {
    // rate = bond_coupon_rate_bps(800, 1000, 0) = 800: x = 80_000 over one year
    const s = M.bondSettleCouponToV22(tranche({ couponUtilBonusBps: 1_000 }), 0n, Y, true, false);
    expect(s).not.toBeNull();
    expect(s!.accrued).toBe(80_000n);
    expect(s!.tranche).toMatchObject({
      cBAtoms: 1_080_000n, couponArrearsAtoms: 80_000n, couponUnfundedAtoms: 80_000n, couponAccrualRem: 0n, couponGateSeen: 0n, lastCouponSlot: Y,
    });
  });
  it("M42 + M47: tag 78 accrues at min(u_last, u_now) and stores u_now", () => {
    // bond_coupon_take, open gate: u_now = 5000, last_util_bps = 2000 -> u_eff = 2000, rate = 800 + 1000*2000/1e4 = 1000,
    // accrued = 100_000 over one year; no leg (available 0) so nothing is paid; t.last_util_bps = u_now = 5000.
    const r = M.bondCouponTakeV22({
      tranche: tranche({ couponUtilBonusBps: 1_000, lastUtilBps: 2_000 }), available: 0n, live: true,
      seniorDrawOutstandingAtoms: 0n, seniorDrawnAtoms: 0n, bondValueBeforeLeg: 1_000_000n, nowSlot: Y, utilNowBps: 5_000,
    });
    expect(r).not.toBeNull();
    expect([r!.coupon, r!.rest, r!.accrued, r!.openNow, r!.open]).toEqual([0n, 0n, 100_000n, true, true]);
    expect(r!.tranche).toMatchObject({
      cBAtoms: 1_100_000n, couponArrearsAtoms: 100_000n, couponUnfundedAtoms: 100_000n, couponAccrualRem: 0n,
      couponGateSeen: 0n, lastCouponSlot: Y, lastUtilBps: 5_000, couponPaidTotalAtoms: 0n,
    });
  });
});

describe("bond_settle_coupon_to checkpoint", () => {
  it("M37: a settlement at a slot before the checkpoint never moves it back", () => {
    // `if now > t.last_coupon_slot { t.last_coupon_slot = now }`; dslots = 500.saturating_sub(1000) = 0, so the
    // open interval settles 0 and keeps rem 5.
    const s = M.bondSettleCouponToV22(tranche({ lastCouponSlot: 1_000n, couponAccrualRem: 5n }), 0n, 500n, true, false);
    expect(s).not.toBeNull();
    expect(s!.accrued).toBe(0n);
    expect(s!.tranche).toMatchObject({ cBAtoms: 1_000_000n, couponAccrualRem: 5n, lastCouponSlot: 1_000n });
  });
});
