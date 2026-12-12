/**
 * Differential test: SDK stake dead-share floor (src/abi/stake-dead-lp.ts + the floorFlags decode in
 * decodeStakePool / decodeStakePoolV5) vs the percolator-stake v2.2 Rust rule.
 *
 * Snapshot (read with `git show`, no checkout, no cargo). Both v2.2 stake branches carry the SAME
 * blobs, so one rule covers both:
 *   origin/ci/v22-stake-workflow-1208     b3c9d1c439c40634f29b51510c42f7e110dba90b
 *   origin/fix/v22-stake-310-313-combined fb8fb6e8c5ee5c544e05820c82f15cbd2504a3ff
 *   src/state.rs     blob 2d15d3bfd77153441fadadecd8a8409a2c46a023 (both)
 *   src/processor.rs blob ff525e86d9a64d31d20c64428c2d30c6303b554a (both)
 * (The older SDK pin, aebbff6, has state.rs blob 44d2967d; the dead-share code is the same there,
 * only line numbers moved.)
 *
 * Where the rule lives (state.rs unless noted):
 *   :25   MINIMUM_LIQUIDITY = 1_000
 *   :28   FLOOR_SENIOR = 0x01           :30  FLOOR_JUNIOR = 0x02
 *   :147  _reserved: [u8; 64]           :277 assert!(offset_of!(StakePool, _reserved) == 320)
 *   :638  _reserved[41..49] = junior_total_lp (LE u64)
 *   :643  _reserved[61] = dead-share floor flags (bit0 senior, bit1 junior; 0 = legacy)
 *   :711  senior_total_lp = total_lp_supply.saturating_sub(junior_total_lp)
 *   :805  floor_flags = _reserved[61]
 *   :815-825 record_floor_lock (legacy pool: also marks the OTHER sub-pool)
 *   :832-837 dead_lp: flags 0 -> None, else per bit MINIMUM_LIQUIDITY or 0
 *   :844-845 real_senior_lp   :853-854 real_junior_lp   :864-865 real_lp_supply   :872 has_real_lp_holders
 *   processor.rs :1256 record_floor_lock(false) (senior/genesis), :4014 record_floor_lock(true) (junior),
 *   :2936 apply_minimum_liquidity_lock, :3382/:3395 pre-accrue gate (deposit + withdraw path via
 *   :1596), :3574 AccrueFees NoRealLpHolders refusal.
 * total_lp_supply is the 7th field: absolute offset 176 (slab 8, ..., vault 136, total_deposited 168).
 *
 * If the local stake clone has the pinned commits, the quoted lines are also re-checked against
 * `git show <sha>:src/state.rs`; elsewhere (CI) that check is skipped and the inline quote is the pin.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  decodeStakePool,
  decodeStakePoolV5,
  STAKE_POOL_DISCRIMINATOR,
  STAKE_POOL_SIZE_V4,
  FLOOR_SENIOR,
  FLOOR_JUNIOR,
  STAKE_FLOOR_FLAGS_RESERVED_INDEX,
  stakeDeadLp,
  stakeRealLpSupply,
  stakeRealSeniorLp,
  stakeRealJuniorLp,
  stakeHasRealLpHolders,
} from "../src/index.js";
import { STAKE_MINIMUM_LIQUIDITY, stakeSeniorTotalLp } from "../src/abi/stake-dead-lp.js";
import { STAKE_POOL_FIELD_OFF_V5, STAKE_POOL_SIZE_V5 } from "../src/abi/v22-stake.js";

const V22_BRANCHES = [
  { name: "origin/ci/v22-stake-workflow-1208", sha: "b3c9d1c439c40634f29b51510c42f7e110dba90b" },
  { name: "origin/fix/v22-stake-310-313-combined", sha: "fb8fb6e8c5ee5c544e05820c82f15cbd2504a3ff" },
] as const;
const STATE_RS_BLOB = "2d15d3bfd77153441fadadecd8a8409a2c46a023";

/** state.rs line -> exact text at both pinned shas. */
const STATE_RS_LINES: ReadonlyArray<readonly [number, string]> = [
  [25, "pub const MINIMUM_LIQUIDITY: u64 = 1_000;"],
  [28, "pub const FLOOR_SENIOR: u8 = 0x01;"],
  [30, "pub const FLOOR_JUNIOR: u8 = 0x02;"],
  [147, "    pub _reserved: [u8; 64],"],
  [277, "    assert!(offset_of!(StakePool, _reserved) == 320);"],
  [638, "    //   [41..49] = junior_total_lp: u64 (LE)"],
  [643, "    //   [61]     = dead-share floor flags (R-1; bit0 senior, bit1 junior; 0=legacy)"],
  [711, "        self.total_lp_supply.saturating_sub(self.junior_total_lp())"],
  [805, "        self._reserved[61]"],
  [815, "        let mut f = self._reserved[61];"],
  [821, "        if f == 0 && self.total_lp_supply > 0 {"],
  [822, "            f |= other;"],
  [824, "        f |= mine;"],
  [832, "        let f = self._reserved[61];"],
  [833, "        if f == 0 {"],
  [834, "            return None;"],
  [836, "        let d = |bit: u8| if f & bit != 0 { MINIMUM_LIQUIDITY } else { 0 };"],
  [837, "        Some((d(FLOOR_SENIOR), d(FLOOR_JUNIOR)))"],
  [844, "            Some((sd, _)) => self.senior_total_lp().saturating_sub(sd),"],
  [845, "            None => self.senior_total_lp(),"],
  [853, "            Some((_, jd)) => self.junior_total_lp().saturating_sub(jd),"],
  [854, "            None => self.junior_total_lp(),"],
  [864, "            Some((sd, jd)) => self.total_lp_supply.saturating_sub(sd).saturating_sub(jd),"],
  [865, "            None => self.total_lp_supply.saturating_sub(MINIMUM_LIQUIDITY),"],
  [872, "        self.real_lp_supply() > 0"],
];

// ── Rust oracle: a line-by-line transcription of the quoted state.rs, u64/u8 semantics ──
const U64_MAX = (1n << 64n) - 1n;
const R_MINIMUM_LIQUIDITY = 1_000n; // :25
const R_FLOOR_SENIOR = 0x01; // :28
const R_FLOOR_JUNIOR = 0x02; // :30
const R_RESERVED_OFF = 320; // :277
const R_FLAGS_IDX = 61; // :643/:805
const R_JUNIOR_LP_IDX = 41; // :638
const R_TOTAL_LP_OFF = 176;

interface RPool { total: bigint; junior: bigint; flags: number }
const u64 = (x: bigint): bigint => {
  if (x < 0n || x > U64_MAX) throw new Error(`not a u64: ${x}`);
  return x;
};
const satSubU64 = (a: bigint, b: bigint): bigint => (u64(a) >= u64(b) ? a - b : 0n);
const rSeniorTotal = (p: RPool) => satSubU64(p.total, p.junior); // :711
const rDeadLp = (p: RPool): [bigint, bigint] | null => {
  const f = p.flags & 0xff; // u8
  if (f === 0) return null; // :833-834
  const d = (bit: number) => ((f & bit) !== 0 ? R_MINIMUM_LIQUIDITY : 0n); // :836
  return [d(R_FLOOR_SENIOR), d(R_FLOOR_JUNIOR)]; // :837
};
const rRealSenior = (p: RPool) => {
  const d = rDeadLp(p);
  return d ? satSubU64(rSeniorTotal(p), d[0]) : rSeniorTotal(p); // :844-845
};
const rRealJunior = (p: RPool) => {
  const d = rDeadLp(p);
  return d ? satSubU64(p.junior, d[1]) : p.junior; // :853-854
};
const rRealLpSupply = (p: RPool) => {
  const d = rDeadLp(p);
  return d ? satSubU64(satSubU64(p.total, d[0]), d[1]) : satSubU64(p.total, R_MINIMUM_LIQUIDITY); // :864-865
};
const rHasReal = (p: RPool) => rRealLpSupply(p) > 0n; // :872
/** :815-825. Mutates flags only, as the Rust does (the caller bumps supply afterwards). */
const rRecordFloorLock = (p: RPool, junior: boolean): void => {
  let f = p.flags & 0xff;
  const [mine, other] = junior ? [R_FLOOR_JUNIOR, R_FLOOR_SENIOR] : [R_FLOOR_SENIOR, R_FLOOR_JUNIOR];
  if (f === 0 && p.total > 0n) f |= other;
  f |= mine;
  p.flags = f;
};

// ── Table ──
const ALL_FLAG_BYTES = Array.from({ length: 256 }, (_, i) => i);
const TOTALS = [0n, 1n, 999n, 1000n, 1001n, 1999n, 2000n, 2001n, 3000n, 5000n, U64_MAX - 1000n, U64_MAX - 1n, U64_MAX];
function juniorsFor(total: bigint): bigint[] {
  const s = new Set<bigint>([0n, 1n, 999n, 1000n, 1001n, 2000n, total, U64_MAX]);
  if (total > 0n) s.add(total - 1n);
  if (total < U64_MAX) s.add(total + 1n); // inconsistent (junior > total): senior saturates
  return [...s];
}
const TABLE: RPool[] = [];
for (const flags of ALL_FLAG_BYTES) for (const total of TOTALS) for (const junior of juniorsFor(total)) TABLE.push({ total, junior, flags });

function sdkOut(p: RPool) {
  const input = { totalLpSupply: p.total, juniorTotalLp: p.junior, floorFlags: p.flags };
  const d = stakeDeadLp(input);
  return {
    dead: d === null ? null : [d.senior, d.junior],
    senior: stakeSeniorTotalLp(input),
    realSenior: stakeRealSeniorLp(input),
    realJunior: stakeRealJuniorLp(input),
    real: stakeRealLpSupply(input),
    has: stakeHasRealLpHolders(input),
  };
}
function rustOut(p: RPool) {
  return {
    dead: rDeadLp(p),
    senior: rSeniorTotal(p),
    realSenior: rRealSenior(p),
    realJunior: rRealJunior(p),
    real: rRealLpSupply(p),
    has: rHasReal(p),
  };
}
const show = (o: unknown) => JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));

function poolBytesV4(p: RPool): Uint8Array {
  const buf = new Uint8Array(STAKE_POOL_SIZE_V4);
  const dv = new DataView(buf.buffer);
  buf.set(STAKE_POOL_DISCRIMINATOR, R_RESERVED_OFF);
  buf[R_RESERVED_OFF + 8] = 4;
  dv.setBigUint64(R_TOTAL_LP_OFF, p.total, true);
  dv.setBigUint64(R_RESERVED_OFF + R_JUNIOR_LP_IDX, p.junior, true);
  buf[R_RESERVED_OFF + R_FLAGS_IDX] = p.flags;
  return buf;
}
function poolBytesV5(p: RPool): Uint8Array {
  const buf = new Uint8Array(STAKE_POOL_SIZE_V5);
  const dv = new DataView(buf.buffer);
  buf.set(Buffer.from("SPOOL_V1"), R_RESERVED_OFF);
  buf[R_RESERVED_OFF + 8] = 5;
  buf[408] = 1; // risk_mode in range
  dv.setBigUint64(R_TOTAL_LP_OFF, p.total, true);
  dv.setBigUint64(R_RESERVED_OFF + R_JUNIOR_LP_IDX, p.junior, true);
  buf[R_RESERVED_OFF + R_FLAGS_IDX] = p.flags;
  return buf;
}

describe("stake dead-share floor: SDK vs percolator-stake v2.2 state.rs (b3c9d1c / fb8fb6e)", () => {
  it("constants and byte offset match the Rust", () => {
    expect(STAKE_MINIMUM_LIQUIDITY).toBe(R_MINIMUM_LIQUIDITY);
    expect(FLOOR_SENIOR).toBe(R_FLOOR_SENIOR);
    expect(FLOOR_JUNIOR).toBe(R_FLOOR_JUNIOR);
    expect(STAKE_FLOOR_FLAGS_RESERVED_INDEX).toBe(R_FLAGS_IDX);
    expect(STAKE_POOL_FIELD_OFF_V5.reserved).toBe(R_RESERVED_OFF);
    expect(STAKE_POOL_FIELD_OFF_V5.reserved + STAKE_FLOOR_FLAGS_RESERVED_INDEX).toBe(381);
    expect(R_FLAGS_IDX).toBeLessThan(64); // inside _reserved: [u8; 64] (:147)
  });

  it("every flag byte 0..255 decodes from absolute 381 (v4 and v5 decoders), neighbours ignored", () => {
    const bad: string[] = [];
    for (const flags of ALL_FLAG_BYTES) {
      const p: RPool = { total: 5000n, junior: 1500n, flags };
      const b4 = poolBytesV4(p);
      b4[380] = 0xff; // _reserved[60] fee_attribution_armed
      b4[382] = 0xff; // _reserved[62] free
      const b5 = poolBytesV5(p);
      b5[380] = 0xff;
      b5[382] = 0xff;
      const d4 = decodeStakePool(b4);
      const d5 = decodeStakePoolV5(b5);
      const d5legacy = decodeStakePool(b5); // decodeStakePool's v5 (480B, version 5) branch
      for (const [tag, d] of [["v4", d4], ["v5", d5], ["v5/decodeStakePool", d5legacy]] as const) {
        if (d.floorFlags !== flags || d.totalLpSupply !== p.total || d.juniorTotalLp !== p.junior) {
          bad.push(`${tag} flags=${flags}: ${d.floorFlags}/${d.totalLpSupply}/${d.juniorTotalLp}`);
        }
      }
    }
    expect(bad).toEqual([]);
    // flag byte zero with other bytes set: decodes 0 (legacy), not a neighbour
    const z = poolBytesV4({ total: 5000n, junior: 0n, flags: 0 });
    z[380] = 0xff;
    z[382] = 0xff;
    expect(decodeStakePool(z).floorFlags).toBe(0);
  });

  it("each flag bit maps to the Rust sub-pool floor", () => {
    expect(stakeDeadLp({ floorFlags: 0 })).toBeNull(); // legacy
    expect(stakeDeadLp({ floorFlags: FLOOR_SENIOR })).toEqual({ senior: 1000n, junior: 0n });
    expect(stakeDeadLp({ floorFlags: FLOOR_JUNIOR })).toEqual({ senior: 0n, junior: 1000n });
    expect(stakeDeadLp({ floorFlags: FLOOR_SENIOR | FLOOR_JUNIOR })).toEqual({ senior: 1000n, junior: 1000n });
    // bits 2..7 are unused by the Rust but make the byte non-zero: not legacy, zero dead
    expect(stakeDeadLp({ floorFlags: 0x04 })).toEqual({ senior: 0n, junior: 0n });
    expect(stakeDeadLp({ floorFlags: 0xfc })).toEqual({ senior: 0n, junior: 0n });
    expect(stakeDeadLp({ floorFlags: 0xff })).toEqual({ senior: 1000n, junior: 1000n });
  });

  it(`table: ${TABLE.length} crafted pools (256 flag bytes x supplies incl. 0 and u64::MAX) match every helper`, () => {
    const mismatches: string[] = [];
    for (const p of TABLE) {
      const s = show(sdkOut(p));
      const r = show(rustOut(p));
      if (s !== r) mismatches.push(`${show(p)} sdk=${s} rust=${r}`);
    }
    expect(mismatches.slice(0, 5)).toEqual([]);
    expect(mismatches.length).toBe(0);
  });

  it("decode -> helpers end to end equals the Rust on the 4 defined flag combinations", () => {
    const bad: string[] = [];
    for (const flags of [0, 1, 2, 3]) {
      for (const total of TOTALS) {
        for (const junior of juniorsFor(total)) {
          const p: RPool = { total, junior, flags };
          const d = decodeStakePoolV5(poolBytesV5(p));
          const s = show(sdkOut({ total: d.totalLpSupply, junior: d.juniorTotalLp, flags: d.floorFlags }));
          const r = show(rustOut(p));
          if (s !== r) bad.push(`${show(p)} sdk=${s} rust=${r}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("boundaries of the withdraw/accrue gate (has_real_lp_holders) per combination", () => {
    const cases: Array<[number, bigint, bigint, boolean]> = [
      [0, 0n, 0n, false], [0, 1000n, 0n, false], [0, 1001n, 0n, true],
      [1, 1000n, 0n, false], [1, 1001n, 0n, true],
      [2, 1000n, 1000n, false], [2, 1001n, 1000n, true],
      [3, 2000n, 1000n, false], [3, 2001n, 1000n, true],
      [3, U64_MAX, U64_MAX, true], [0, U64_MAX, 0n, true], [3, 1999n, 0n, false],
    ];
    for (const [flags, total, junior, want] of cases) {
      const p = { total, junior, flags };
      expect(rHasReal(p), show(p)).toBe(want);
      expect(stakeHasRealLpHolders({ totalLpSupply: total, floorFlags: flags }), show(p)).toBe(want);
    }
  });

  it("lifecycles built with the Rust record_floor_lock stay in agreement", () => {
    // Each step: lock floor if the sub-pool is empty (processor :1256/:4014), then mint.
    // Models tranche-enabled pools: with tranches off the Rust senior lock keys on
    // total_lp_supply (processor :1249-1253); every senior step below starts with junior = 0,
    // so the two agree here.
    type Step = { junior: boolean; mint: bigint };
    const deposit = (p: RPool, s: Step) => {
      const sub = s.junior ? p.junior : rSeniorTotal(p);
      if (sub === 0n) rRecordFloorLock(p, s.junior);
      p.total += s.mint;
      if (s.junior) p.junior += s.mint;
    };
    const runs: Array<{ start: RPool; steps: Step[]; flags: number }> = [
      { start: { total: 0n, junior: 0n, flags: 0 }, steps: [{ junior: false, mint: 5000n }], flags: 1 },
      { start: { total: 0n, junior: 0n, flags: 0 }, steps: [{ junior: true, mint: 1000n }], flags: 2 },
      { start: { total: 0n, junior: 0n, flags: 0 }, steps: [{ junior: false, mint: 1000n }, { junior: true, mint: 1000n }], flags: 3 },
      // legacy pool (flags 0, supply > 0): first junior lock also records the senior genesis floor
      { start: { total: 4000n, junior: 0n, flags: 0 }, steps: [{ junior: true, mint: 1000n }], flags: 3 },
      // legacy all-junior pool: senior lock records the junior genesis floor
      { start: { total: 4000n, junior: 4000n, flags: 0 }, steps: [{ junior: false, mint: 1000n }], flags: 3 },
    ];
    for (const run of runs) {
      const p = { ...run.start };
      const before = show(sdkOut(p)) === show(rustOut(p));
      expect(before).toBe(true);
      for (const s of run.steps) {
        deposit(p, s);
        expect(show(sdkOut(p)), show(p)).toBe(show(rustOut(p)));
      }
      expect(p.flags).toBe(run.flags);
    }
  });

  const repo = join(homedir(), "agent-work", "percolator-stake");
  const haveRepo = (() => {
    if (!existsSync(join(repo, ".git"))) return false;
    try {
      for (const b of V22_BRANCHES) execFileSync("git", ["-C", repo, "cat-file", "-e", `${b.sha}^{commit}`], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();
  it.runIf(haveRepo)("quoted Rust lines match the pinned shas (local stake clone only)", () => {
    for (const b of V22_BRANCHES) {
      const blob = execFileSync("git", ["-C", repo, "rev-parse", `${b.sha}:src/state.rs`]).toString().trim();
      expect(blob, b.name).toBe(STATE_RS_BLOB);
      const lines = execFileSync("git", ["-C", repo, "show", `${b.sha}:src/state.rs`], { maxBuffer: 64 << 20 }).toString().split("\n");
      for (const [n, text] of STATE_RS_LINES) expect(lines[n - 1], `${b.name} state.rs:${n}`).toBe(text);
    }
  });
});
