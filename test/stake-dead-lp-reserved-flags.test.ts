import { describe, it, expect } from "vitest";
import {
  stakeDeadLp,
  stakeRealLpSupply,
  stakeRealSeniorLp,
  stakeRealJuniorLp,
  stakeHasRealLpHolders,
} from "../src/index.js";

// Reference: percolator-stake src/state.rs @ aebbff6 (origin/fix/v22-stake-last-junior-residual,
// the newest stake commit carrying `dead_lp`).
//   :25  MINIMUM_LIQUIDITY = 1_000      :28 FLOOR_SENIOR = 0x01      :30 FLOOR_JUNIOR = 0x02
//   :617 senior_total_lp = total_lp_supply.saturating_sub(junior_total_lp())
//   :738 dead_lp: `if f == 0 { return None }` (:740), else bits 0x01/0x02 only (:743).
//        Any other bit (0x04, 0x80) is ignored: Some((0, 0)) when no known bit is set.
//   :749 real_senior_lp, :758 real_junior_lp, :769 real_lp_supply
//        (:771 Some => total - sd - jd saturating, :772 None => total - 1000 saturating),
//   :778 has_real_lp_holders = real_lp_supply() > 0.
// Writers of _reserved[61]: processor.rs:801 (=0 at init), :1210 / :3403 record_floor_lock
// (state.rs:721, only ever ORs 0x01/0x02). So 0x04 / 0x80 cannot be produced by the program;
// if they ever appear the Rust ignores them exactly as the SDK does. This file pins that parity.

type Row = {
  flags: number;
  total: bigint;
  dead: { senior: bigint; junior: bigint } | null; // state.rs:738-745
  real: bigint; // state.rs:769-773
  holders: boolean; // state.rs:778
};

const D = (senior: bigint, junior: bigint) => ({ senior, junior });

const ROWS: Row[] = [
  // flags 0: legacy, None (:740) -> total - 1000 (:772)
  { flags: 0, total: 999n, dead: null, real: 0n, holders: false },
  { flags: 0, total: 1000n, dead: null, real: 0n, holders: false },
  { flags: 0, total: 1001n, dead: null, real: 1n, holders: true },
  // flags 1: Some((1000, 0)) (:743) -> total - 1000 (:771)
  { flags: 1, total: 999n, dead: D(1000n, 0n), real: 0n, holders: false },
  { flags: 1, total: 1000n, dead: D(1000n, 0n), real: 0n, holders: false },
  { flags: 1, total: 1001n, dead: D(1000n, 0n), real: 1n, holders: true },
  // flags 2: Some((0, 1000)) (:743) -> total - 1000 (:771)
  { flags: 2, total: 999n, dead: D(0n, 1000n), real: 0n, holders: false },
  { flags: 2, total: 1000n, dead: D(0n, 1000n), real: 0n, holders: false },
  { flags: 2, total: 1001n, dead: D(0n, 1000n), real: 1n, holders: true },
  // flags 3: Some((1000, 1000)) (:743) -> total - 2000 (:771)
  { flags: 3, total: 999n, dead: D(1000n, 1000n), real: 0n, holders: false },
  { flags: 3, total: 1000n, dead: D(1000n, 1000n), real: 0n, holders: false },
  { flags: 3, total: 1001n, dead: D(1000n, 1000n), real: 0n, holders: false },
  // flags 0x04 (reserved bit only): f != 0 so Some (:740), no known bit -> (0, 0) (:743),
  // real = total (:771). Same as the Rust: "has holders" at exactly 1000 LP.
  { flags: 0x04, total: 999n, dead: D(0n, 0n), real: 999n, holders: true },
  { flags: 0x04, total: 1000n, dead: D(0n, 0n), real: 1000n, holders: true },
  { flags: 0x04, total: 1001n, dead: D(0n, 0n), real: 1001n, holders: true },
  // flags 0x80: same as 0x04 (:740, :743, :771)
  { flags: 0x80, total: 999n, dead: D(0n, 0n), real: 999n, holders: true },
  { flags: 0x80, total: 1000n, dead: D(0n, 0n), real: 1000n, holders: true },
  { flags: 0x80, total: 1001n, dead: D(0n, 0n), real: 1001n, holders: true },
];

describe("stake-dead-lp: floor flags 0/1/2/3/0x04/0x80 vs percolator-stake state.rs @ aebbff6", () => {
  for (const r of ROWS) {
    it(`flags=0x${r.flags.toString(16)} total=${r.total}`, () => {
      const pool = { totalLpSupply: r.total, juniorTotalLp: 0n, floorFlags: r.flags };
      expect(stakeDeadLp(pool)).toEqual(r.dead);
      expect(stakeRealLpSupply(pool)).toBe(r.real);
      expect(stakeHasRealLpHolders(pool)).toBe(r.holders);
      // junior 0 -> senior_total_lp = total (:617); real_senior = total - sd, or total if None (:749)
      const sd = r.dead === null ? 0n : r.dead.senior;
      expect(stakeRealSeniorLp(pool)).toBe(r.total > sd ? r.total - sd : 0n);
      // real_junior: 0 - jd saturating = 0, or 0 if None (:758)
      expect(stakeRealJuniorLp(pool)).toBe(0n);
    });
  }

  it("reserved bits combined with known bits only read 0x01/0x02 (:743)", () => {
    for (const extra of [0x04, 0x80, 0xfc]) {
      for (const known of [1, 2, 3]) {
        const a = { totalLpSupply: 5000n, juniorTotalLp: 2000n, floorFlags: known };
        const b = { ...a, floorFlags: known | extra };
        expect(stakeDeadLp(b)).toEqual(stakeDeadLp(a));
        expect(stakeRealLpSupply(b)).toBe(stakeRealLpSupply(a));
        expect(stakeRealSeniorLp(b)).toBe(stakeRealSeniorLp(a));
        expect(stakeRealJuniorLp(b)).toBe(stakeRealJuniorLp(a));
      }
    }
  });

  it("juniorTotalLp > totalLpSupply: senior saturates to 0 (:617), real_senior 0 (:749-754)", () => {
    // Inconsistent state (program keeps junior <= total), checked for saturation parity.
    const exp: Record<number, { senior: bigint; junior: bigint; real: bigint }> = {
      0: { senior: 0n, junior: 2500n, real: 500n }, // None: junior raw (:758), total-1000 (:772)
      1: { senior: 0n, junior: 2500n, real: 500n }, // sd=1000 on senior 0 -> 0; jd=0
      2: { senior: 0n, junior: 1500n, real: 500n }, // jd=1000
      3: { senior: 0n, junior: 1500n, real: 0n }, // 1500-1000-1000 saturating (:771)
      4: { senior: 0n, junior: 2500n, real: 1500n }, // (0,0)
      0x80: { senior: 0n, junior: 2500n, real: 1500n },
    };
    for (const [f, e] of Object.entries(exp)) {
      const pool = { totalLpSupply: 1500n, juniorTotalLp: 2500n, floorFlags: Number(f) };
      expect(stakeRealSeniorLp(pool)).toBe(e.senior);
      expect(stakeRealJuniorLp(pool)).toBe(e.junior);
      expect(stakeRealLpSupply(pool)).toBe(e.real);
    }
  });
});
