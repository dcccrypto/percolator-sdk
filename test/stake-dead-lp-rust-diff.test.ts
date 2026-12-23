/**
 * Differential test: src/abi/stake-dead-lp.ts vs the percolator-stake Rust it mirrors.
 *
 * Rust source: dcccrypto/percolator-stake `fix/v22-fresh-ids-pins` @ 214c3e3 (the pin used by
 * test/stake-parity-rust-static.test.ts). The R-1 block is byte-identical on `feat/v22-growth-stake` @ 0e19e36
 * (state.rs:707-792 there, 789-874 here), so the result holds on both.
 *   - state.rs:25-30     MINIMUM_LIQUIDITY, FLOOR_SENIOR, FLOOR_JUNIOR
 *   - state.rs:683-687   junior_total_lp      - state.rs:710-712  senior_total_lp
 *   - state.rs:814-826   record_floor_lock    - state.rs:831-838  dead_lp
 *   - state.rs:842-847   real_senior_lp       - state.rs:851-856  real_junior_lp
 *   - state.rs:862-867   real_lp_supply       - state.rs:871-873  has_real_lp_holders
 *   - processor.rs:2837-2855 apply_minimum_liquidity_lock (callers :1246 senior, :3906 junior)
 *
 * Each Rust function is ported line by line below (u64 saturating arithmetic), quoted verbatim in RUST_*, and the
 * quotes are checked against sha-pinned fixtures on every run (state-1-300.rs.txt, processor.rs.txt, and
 * stake-dead-lp-state-683-873.rs.txt vendored for this file); when a local percolator-stake clone has 214c3e3 the
 * vendored lines are also checked against `git show` (skipped otherwise).
 *
 * Lead checked: on a legacy pool (floor_flags 0) real_senior_lp + real_junior_lp exceeds real_lp_supply by
 * min(total, 1000). The Rust does the same (its own unit test state.rs:1966-1975 asserts (500, 500, 1_000) for
 * total 1_500 / junior 500), on purpose: a legacy pool's one floor is in an unknown sub-pool. The program uses the
 * per-tranche values only as `> 0` / `== 0` routing gates (state.rs:978-979), never as a value split.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  STAKE_MINIMUM_LIQUIDITY,
  FLOOR_SENIOR,
  FLOOR_JUNIOR,
  stakeDeadLp,
  stakeSeniorTotalLp,
  stakeRealSeniorLp,
  stakeRealJuniorLp,
  stakeRealLpSupply,
  stakeHasRealLpHolders,
  type StakeDeadLpInput,
} from "../src/abi/stake-dead-lp.js";

const STAKE_COMMIT = "214c3e3915ae60950ee6d5ae67713ffdff6d9896";
const FIX = resolve(__dirname, "fixtures/stake/v22-214c3e3");
/** Verbatim `git show 214c3e3:src/state.rs | sed -n 683,873p` (junior_total_lp .. has_real_lp_holders). */
const R1_FIXTURE = "stake-dead-lp-state-683-873.rs.txt";
const R1_FIXTURE_SHA256 = "2a9fe2b2e62bcf519e747756f1daf15ebf32ed34a13bed173dffd3a77ba6aefe";

// ───────────────────────────── verbatim Rust (214c3e3) ─────────────────────────────
/** state.rs:25-30 */
const RUST_CONSTS = `pub const MINIMUM_LIQUIDITY: u64 = 1_000;

/// R-1 floor flag: the senior sub-pool supply holds a MINIMUM_LIQUIDITY dead floor.
pub const FLOOR_SENIOR: u8 = 0x01;
/// R-1 floor flag: \`junior_total_lp\` holds a MINIMUM_LIQUIDITY dead floor.
pub const FLOOR_JUNIOR: u8 = 0x02;`;

/** state.rs:710-712 */
const RUST_SENIOR_TOTAL = `    pub fn senior_total_lp(&self) -> u64 {
        self.total_lp_supply.saturating_sub(self.junior_total_lp())
    }`;

/** state.rs:814-873 (record_floor_lock .. has_real_lp_holders) */
const RUST_R1 = `    pub fn record_floor_lock(&mut self, junior: bool) {
        let mut f = self._reserved[61];
        let (mine, other) = if junior {
            (FLOOR_JUNIOR, FLOOR_SENIOR)
        } else {
            (FLOOR_SENIOR, FLOOR_JUNIOR)
        };
        if f == 0 && self.total_lp_supply > 0 {
            f |= other;
        }
        f |= mine;
        self._reserved[61] = f;
    }

    /// Dead (never-minted, never-burnable) LP in each sub-pool: \`Some((senior, junior))\`,
    /// each \`0\` or \`MINIMUM_LIQUIDITY\`. \`None\` for a legacy pool (flags 0): one floor of
    /// \`MINIMUM_LIQUIDITY\` somewhere in \`total_lp_supply\` (or none if it is empty).
    pub fn dead_lp(&self) -> Option<(u64, u64)> {
        let f = self._reserved[61];
        if f == 0 {
            return None;
        }
        let d = |bit: u8| if f & bit != 0 { MINIMUM_LIQUIDITY } else { 0 };
        Some((d(FLOOR_SENIOR), d(FLOOR_JUNIOR)))
    }

    /// Real (SPL-minted, redeemable) senior LP: \`senior_total_lp() - senior_dead\`.
    /// Legacy pools: \`senior_total_lp()\` (pre-fix routing never excluded senior).
    pub fn real_senior_lp(&self) -> u64 {
        match self.dead_lp() {
            Some((sd, _)) => self.senior_total_lp().saturating_sub(sd),
            None => self.senior_total_lp(),
        }
    }

    /// Real junior LP: \`junior_total_lp() - junior_dead\`. Legacy pools:
    /// \`junior_total_lp()\` (pre-fix routing: any junior supply takes a fee share).
    pub fn real_junior_lp(&self) -> u64 {
        match self.dead_lp() {
            Some((_, jd)) => self.junior_total_lp().saturating_sub(jd),
            None => self.junior_total_lp(),
        }
    }

    /// Real LP across the whole pool: \`total_lp_supply - senior_dead - junior_dead\`.
    /// Legacy pools: \`total_lp_supply - MINIMUM_LIQUIDITY\` (saturating), i.e. exactly the
    /// pre-fix F3 rule. Non-tranche pools: \`total_lp_supply - MINIMUM_LIQUIDITY\` too
    /// (their single genesis floor is FLOOR_SENIOR), so they are unchanged.
    pub fn real_lp_supply(&self) -> u64 {
        match self.dead_lp() {
            Some((sd, jd)) => self.total_lp_supply.saturating_sub(sd).saturating_sub(jd),
            None => self.total_lp_supply.saturating_sub(MINIMUM_LIQUIDITY),
        }
    }

    /// F3 / R-1: the pool has at least one real LP share (\`real_lp_supply() > 0\`). The
    /// ONE gate for AccrueFees, the deposit/withdraw pre-accrue and F-9 recovery.
    pub fn has_real_lp_holders(&self) -> bool {
        self.real_lp_supply() > 0
    }`;

/** processor.rs:2837-2855 */
const RUST_LOCK = `fn apply_minimum_liquidity_lock(
    total_lp_supply_before: u64,
    lp_to_mint: u64,
) -> Result<u64, ProgramError> {
    if total_lp_supply_before != 0 {
        // Not the pool's genesis deposit — mint the full computed amount, as before.
        return Ok(lp_to_mint);
    }
    let mint_amount = lp_to_mint
        .checked_sub(state::MINIMUM_LIQUIDITY)
        .ok_or(StakeError::DepositBelowMinimumLiquidity)?;
    // Reject an exact-equal genesis deposit too: it would carve the dead-share
    // floor out fully and mint 0 real LP to the depositor while still
    // transferring their collateral in — same S-4 class of bug as ZeroSharesMinted.
    if mint_amount == 0 {
        return Err(StakeError::DepositBelowMinimumLiquidity.into());
    }
    Ok(mint_amount)
}`;

// ───────────────────────────── Rust port (u64) ─────────────────────────────
const U64_MAX = (1n << 64n) - 1n;
const MINIMUM_LIQUIDITY = 1_000n; // state.rs:25
const R_FLOOR_SENIOR = 0x01; // state.rs:28
const R_FLOOR_JUNIOR = 0x02; // state.rs:30
const u64 = (x: bigint): bigint => {
  if (x < 0n || x > U64_MAX) throw new Error(`not u64: ${x}`);
  return x;
};
const saturatingSub = (a: bigint, b: bigint): bigint => (u64(a) > u64(b) ? a - b : 0n);

/** The StakePool fields the R-1 block reads: total_lp_supply, junior_total_lp (`_reserved[41..49]`), `_reserved[61]`. */
interface RustPool {
  total_lp_supply: bigint;
  junior_total_lp: bigint;
  reserved61: number; // u8
}
const rust = {
  // state.rs:710-712
  senior_total_lp: (p: RustPool): bigint => saturatingSub(p.total_lp_supply, p.junior_total_lp),
  // state.rs:814-826
  record_floor_lock(p: RustPool, junior: boolean): void {
    let f = p.reserved61;
    const [mine, other] = junior ? [R_FLOOR_JUNIOR, R_FLOOR_SENIOR] : [R_FLOOR_SENIOR, R_FLOOR_JUNIOR];
    if (f === 0 && p.total_lp_supply > 0n) f |= other;
    f |= mine;
    p.reserved61 = f & 0xff;
  },
  // state.rs:831-838
  dead_lp(p: RustPool): [bigint, bigint] | null {
    const f = p.reserved61;
    if (f === 0) return null;
    const d = (bit: number): bigint => ((f & bit) !== 0 ? MINIMUM_LIQUIDITY : 0n);
    return [d(R_FLOOR_SENIOR), d(R_FLOOR_JUNIOR)];
  },
  // state.rs:842-847
  real_senior_lp(p: RustPool): bigint {
    const d = rust.dead_lp(p);
    return d !== null ? saturatingSub(rust.senior_total_lp(p), d[0]) : rust.senior_total_lp(p);
  },
  // state.rs:851-856
  real_junior_lp(p: RustPool): bigint {
    const d = rust.dead_lp(p);
    return d !== null ? saturatingSub(p.junior_total_lp, d[1]) : p.junior_total_lp;
  },
  // state.rs:862-867
  real_lp_supply(p: RustPool): bigint {
    const d = rust.dead_lp(p);
    return d !== null
      ? saturatingSub(saturatingSub(p.total_lp_supply, d[0]), d[1])
      : saturatingSub(p.total_lp_supply, MINIMUM_LIQUIDITY);
  },
  // state.rs:871-873
  has_real_lp_holders: (p: RustPool): boolean => rust.real_lp_supply(p) > 0n,
  // processor.rs:2837-2855 (Err -> null)
  apply_minimum_liquidity_lock(before: bigint, lpToMint: bigint): bigint | null {
    if (before !== 0n) return lpToMint;
    if (lpToMint < MINIMUM_LIQUIDITY) return null;
    const mint = lpToMint - MINIMUM_LIQUIDITY;
    if (mint === 0n) return null;
    return mint;
  },
};

const sdkIn = (p: RustPool): StakeDeadLpInput => ({
  totalLpSupply: p.total_lp_supply,
  juniorTotalLp: p.junior_total_lp,
  floorFlags: p.reserved61,
});

/** Compare every exported SDK function with the port; returns mismatch strings. */
function diffPool(p: RustPool): string[] {
  const s = sdkIn(p);
  const out: string[] = [];
  const cmp = (name: string, got: unknown, want: unknown): void => {
    if (got !== want) out.push(`${name} t=${p.total_lp_supply} j=${p.junior_total_lp} f=${p.reserved61}: sdk ${got} rust ${want}`);
  };
  const sd = stakeDeadLp(s);
  const rd = rust.dead_lp(p);
  cmp("dead_lp", sd === null ? "None" : `${sd.senior},${sd.junior}`, rd === null ? "None" : `${rd[0]},${rd[1]}`);
  cmp("senior_total_lp", stakeSeniorTotalLp(s), rust.senior_total_lp(p));
  cmp("real_senior_lp", stakeRealSeniorLp(s), rust.real_senior_lp(p));
  cmp("real_junior_lp", stakeRealJuniorLp(s), rust.real_junior_lp(p));
  cmp("real_lp_supply", stakeRealLpSupply(s), rust.real_lp_supply(p));
  cmp("has_real_lp_holders", stakeHasRealLpHolders(s), rust.has_real_lp_holders(p));
  return out;
}

// ───────────────────────────── grid ─────────────────────────────
const M = MINIMUM_LIQUIDITY;
const JUNIORS = [0n, 1n, M - 1n, M, M + 1n, 2n * M, 5_000n, 1n << 40n, U64_MAX - 1n, U64_MAX];
/** Totals per junior: below junior (inconsistent but readable on-chain bytes), equal, around each floor, huge. */
function totalsFor(j: bigint): bigint[] {
  const raw = [
    0n, 1n, M - 1n, M, M + 1n, 2n * M - 1n, 2n * M, 2n * M + 1n, 1_500n,
    j > 0n ? j - 1n : 0n, j, j + 1n, j + M - 1n, j + M, j + M + 1n, j + 2n * M - 1n, j + 2n * M, j + 2n * M + 1n,
    U64_MAX - M, U64_MAX - 1n, U64_MAX,
  ];
  return [...new Set(raw.filter((t) => t >= 0n && t <= U64_MAX))];
}
const FLAGS_MAIN = [0, 1, 2, 3];
const FLAGS_ALL = Array.from({ length: 256 }, (_, i) => i);

function grid(flags: number[]): RustPool[] {
  const out: RustPool[] = [];
  for (const j of JUNIORS) for (const t of totalsFor(j)) for (const f of flags) out.push({ total_lp_supply: t, junior_total_lp: j, reserved61: f });
  return out;
}

// ───────────────────────────── tests ─────────────────────────────
describe(`stake-dead-lp vs percolator-stake ${STAKE_COMMIT.slice(0, 7)} Rust (R-1 dead-share floors)`, { timeout: 60_000 }, () => {
  it("quoted Rust matches the sha-pinned fixtures (constants, apply_minimum_liquidity_lock)", () => {
    const state = readFileSync(resolve(FIX, "state-1-300.rs.txt"), "utf8").split("\n");
    expect(state.slice(24, 30).join("\n")).toBe(RUST_CONSTS);
    const proc = readFileSync(resolve(FIX, "processor.rs.txt"), "utf8").split("\n");
    expect(proc.slice(2836, 2855).join("\n")).toBe(RUST_LOCK);
    // state.rs:683-873 vendored for this test (sha-pinned); line N of state.rs is index N - 683.
    const r1Text = readFileSync(resolve(FIX, R1_FIXTURE), "utf8");
    expect(createHash("sha256").update(r1Text).digest("hex")).toBe(R1_FIXTURE_SHA256);
    const r1 = r1Text.split("\n");
    expect(r1.slice(710 - 683, 713 - 683).join("\n")).toBe(RUST_SENIOR_TOTAL);
    expect(r1.slice(814 - 683, 874 - 683).join("\n")).toBe(RUST_R1);
    // SDK constants == Rust constants.
    expect(STAKE_MINIMUM_LIQUIDITY).toBe(MINIMUM_LIQUIDITY);
    expect([FLOOR_SENIOR, FLOOR_JUNIOR]).toEqual([R_FLOOR_SENIOR, R_FLOOR_JUNIOR]);
  });

  const repo = process.env.PERCOLATOR_STAKE_DIR ?? resolve(homedir(), "agent-work/percolator-stake");
  const gitShow = (ref: string): string | null => {
    try {
      return execFileSync("git", ["-C", repo, "show", ref], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 });
    } catch {
      return null;
    }
  };
  const localState = existsSync(repo) ? gitShow(`${STAKE_COMMIT}:src/state.rs`) : null;
  it.skipIf(localState === null)("vendored state.rs:683-873 fixture == state.rs at 214c3e3 in a local percolator-stake clone", () => {
    const lines = localState!.split("\n");
    expect(lines.slice(682, 873).join("\n") + "\n").toBe(readFileSync(resolve(FIX, R1_FIXTURE), "utf8"));
    expect(lines.slice(24, 30).join("\n")).toBe(RUST_CONSTS);
  });

  it("grid: floorFlags 0..3 x junior {0,1,999,1000,1001,2000,5000,2^40,u64max-1,u64max} x total (below/at/around junior+floors, huge): 0 mismatches", () => {
    const pools = grid(FLAGS_MAIN);
    const bad = pools.flatMap(diffPool);
    expect(pools.length).toBeGreaterThan(600);
    expect(bad, bad.slice(0, 10).join("\n")).toEqual([]);
  });

  it("grid: every u8 floor-flags value (reserved bits 0x04..0x80 ignored, as Rust `f & bit`): 0 mismatches", () => {
    const pools = grid(FLAGS_ALL);
    const bad = pools.flatMap(diffPool);
    expect(bad, bad.slice(0, 10).join("\n")).toEqual([]);
  });

  it("random u64 pools (seeded, 20k), bit-length spread: 0 mismatches", () => {
    let x = 0x9e3779b97f4a7c15n;
    const next = (): bigint => {
      x ^= (x << 13n) & U64_MAX;
      x ^= x >> 7n;
      x ^= (x << 17n) & U64_MAX;
      return x;
    };
    const bad: string[] = [];
    for (let i = 0; i < 20_000; i++) {
      const t = next() >> BigInt(Number(next() % 64n));
      const j = i % 3 === 0 ? next() >> BigInt(Number(next() % 64n)) : t === 0n ? 0n : next() % (t + 1n);
      bad.push(...diffPool({ total_lp_supply: t, junior_total_lp: j, reserved61: Number(next() % 4n) }));
    }
    expect(bad, bad.slice(0, 10).join("\n")).toEqual([]);
  });

  it("lead: legacy pools (flags 0) realSenior + realJunior - realSupply == min(total, 1000) when junior <= total, in SDK AND Rust", () => {
    const rows: string[] = [];
    let n = 0;
    for (const p of grid([0])) {
      if (p.junior_total_lp > p.total_lp_supply) continue;
      const s = sdkIn(p);
      const sdkGap = stakeRealSeniorLp(s) + stakeRealJuniorLp(s) - stakeRealLpSupply(s);
      const rustGap = rust.real_senior_lp(p) + rust.real_junior_lp(p) - rust.real_lp_supply(p);
      const want = p.total_lp_supply < M ? p.total_lp_supply : M;
      if (sdkGap !== want || rustGap !== want) rows.push(`t=${p.total_lp_supply} j=${p.junior_total_lp}: sdk ${sdkGap} rust ${rustGap} want ${want}`);
      n++;
    }
    expect(n).toBeGreaterThan(100);
    expect(rows).toEqual([]);
    // Rust's own unit test r1_real_lp_helpers (state.rs:1966-1975): total 1_500, junior 500 -> (500, 500, 1_000).
    const l = { totalLpSupply: 1_500n, juniorTotalLp: 500n, floorFlags: 0 };
    expect([stakeRealLpSupply(l), stakeRealJuniorLp(l), stakeRealSeniorLp(l)]).toEqual([500n, 500n, 1_000n]);
    // Flagged pools: the tranche values add up to the supply whenever junior <= total.
    for (const f of [1, 2, 3]) {
      for (const p of grid([f])) {
        if (p.junior_total_lp > p.total_lp_supply) continue;
        const s = sdkIn(p);
        const sd = stakeDeadLp(s)!;
        // Exact only when neither tranche saturates below its own floor.
        if (stakeSeniorTotalLp(s) < sd.senior || p.junior_total_lp < sd.junior) continue;
        expect(stakeRealSeniorLp(s) + stakeRealJuniorLp(s)).toBe(stakeRealLpSupply(s));
      }
    }
  });

  /**
   * Ground truth from deposits: simulate the program's deposit/withdraw paths (processor.rs:1241-1249 senior,
   * :3905-3909 junior, apply_minimum_liquidity_lock + record_floor_lock) and track SPL-minted LP per tranche.
   * Post-fix pools: SDK real senior/junior/supply == minted senior/junior/total exactly. Legacy pools (pre-fix
   * program: one genesis floor keyed on total_lp_supply, no flags; ASSUMED from the record_floor_lock doc
   * state.rs:808-813 and the NEW-1 comment processor.rs:3895): real supply == minted, tranche sum == minted + 1000. Then a post-fix lock makes them exact.
   */
  it("deposit/withdraw simulation: SDK real LP == SPL-minted LP per tranche (post-fix), legacy gap 1000 until first post-fix lock", () => {
    let seed = 12345;
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const amt = (): bigint => [1n, M - 1n, M, M + 1n, 1_500n, 3_000n, 10n ** 9n][rnd(7)];
    let checked = 0;
    let legacyChecked = 0;
    const bad: string[] = [];
    for (let run = 0; run < 400; run++) {
      const legacySteps = run % 2 === 0 ? 1 + rnd(5) : 0; // half the runs start on the pre-fix program
      const p: RustPool = { total_lp_supply: 0n, junior_total_lp: 0n, reserved61: 0 };
      let ms = 0n;
      let mj = 0n;
      let legacyFloor = false;
      for (let step = 0; step < 30; step++) {
        const preFix = step < legacySteps;
        const op = rnd(4);
        if (op === 0) {
          // Deposit senior (tranches always on here).
          const x = amt();
          const before = preFix ? p.total_lp_supply : rust.senior_total_lp(p);
          const mint = rust.apply_minimum_liquidity_lock(before, x);
          if (mint === null) continue;
          if (before === 0n) {
            if (preFix) legacyFloor = true;
            else rust.record_floor_lock(p, false);
          }
          p.total_lp_supply += x;
          ms += mint;
        } else if (op === 1) {
          const x = amt();
          const before = preFix ? p.total_lp_supply : p.junior_total_lp;
          const mint = rust.apply_minimum_liquidity_lock(before, x);
          if (mint === null) continue;
          if (before === 0n) {
            if (preFix) legacyFloor = true;
            else rust.record_floor_lock(p, true);
          }
          p.total_lp_supply += x;
          p.junior_total_lp += x;
          mj += mint;
        } else if (op === 2 && ms > 0n) {
          const y = 1n + BigInt(rnd(1_000_000)) % ms;
          p.total_lp_supply -= y;
          ms -= y;
        } else if (op === 3 && mj > 0n) {
          const y = 1n + BigInt(rnd(1_000_000)) % mj;
          p.total_lp_supply -= y;
          p.junior_total_lp -= y;
          mj -= y;
        }
        bad.push(...diffPool(p));
        const s = sdkIn(p);
        const tag = `run ${run} step ${step} t=${p.total_lp_supply} j=${p.junior_total_lp} f=${p.reserved61} ms=${ms} mj=${mj}`;
        if (p.reserved61 !== 0) {
          const got = [stakeRealSeniorLp(s), stakeRealJuniorLp(s), stakeRealLpSupply(s)];
          if (got[0] !== ms || got[1] !== mj || got[2] !== ms + mj) bad.push(`exact ${tag}: sdk ${got}`);
          checked++;
        } else if (legacyFloor) {
          const sum = stakeRealSeniorLp(s) + stakeRealJuniorLp(s);
          if (stakeRealLpSupply(s) !== ms + mj || sum !== ms + mj + M) bad.push(`legacy ${tag}: supply ${stakeRealLpSupply(s)} sum ${sum}`);
          legacyChecked++;
        } else if (p.total_lp_supply !== 0n) {
          bad.push(`unflagged non-empty ${tag}`);
        }
      }
    }
    expect(bad.slice(0, 10)).toEqual([]);
    expect(checked).toBeGreaterThan(1_000);
    expect(legacyChecked).toBeGreaterThan(50);
  });
});
