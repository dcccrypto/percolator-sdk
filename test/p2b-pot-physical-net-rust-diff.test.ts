/**
 * Differential test: potPhysicalNetAtomsP2b and insuranceCoverNumP2b (src/abi/p2b-earn.ts, the
 * Earn exit-pricing money path, tag 77 E3) against the compiled program Rust.
 *
 * Reference: percolator-prog feat/v22-rc23-2026-10-22 @ 7e9c1b65eb8afc991a98d15b7d4565f4c67eccde
 *   src/vault_lp_v18.rs:845   pot_physical_net_atoms
 *   src/v16_program.rs:40017  nonbound_pot_physical_parts (the insurance-cover saturating_sub)
 *
 * Oracle: test/fixtures/p2b-pot-physical-net-rust.rs, a scratch crate with both fn bodies copied
 * verbatim (rustc 1.93.1; main.rs sha256 fd9ae367…a70e225). Its stdout is
 * test/fixtures/p2b-pot-physical-net-rust.json. Rows: a cartesian edge table (0, 1, BOUND_SCALE±1,
 * 2^127, 2^128-2, 2^128-1; scale 0 / 1 / 2 / BOUND_SCALE-1 / BOUND_SCALE / 2^128-1) plus 20,000
 * splitmix64 rows per function (claims == cover, cover > claims, real `u64 atoms × 1e12` values,
 * full u128, values near 2^128-1). This file regenerates the same rows and compares against the
 * Rust digests and sample rows. To re-run the oracle: copy the .rs into a fresh `cargo new` crate
 * as src/main.rs and `cargo run -q > out.json`.
 *
 * Result: insuranceCoverNumP2b 0 mismatches. potPhysicalNetAtomsP2b mismatches only on rows where
 * fresh_unliened + valid_liened > 2^128-1: Rust saturates that sum, the SDK (bigint) does not, so
 * the SDK value is larger there. Those inputs cannot come from a real account: fresh grows only by
 * checked_add of the same amount booked into header.source_fresh_backing_total_num (prog
 * v16_program.rs:47599-47620), locking moves fresh to valid without changing the total, and the
 * engine requires senior + source_fresh_backing_total_num / BOUND_SCALE <= vault (u64 SPL atoms;
 * percolator src/v16.rs:8333). So fresh + valid <= ~1.8e31, far below 2^128 ≈ 3.4e38. Every row
 * without the overflow matches Rust exactly. Tests only.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOUND_SCALE_P2B, insuranceCoverNumP2b, potPhysicalNetAtomsP2b } from "../src/abi/p2b-earn.js";

interface Sample { i: number; in: string[]; out: string }
interface FnReport {
  rows: number; digestAll: string; digestNoOverflow: string; overflowRows: number; digestOverflowIdx: string;
  samples: Sample[]; overflowSamples: Sample[];
}
interface Oracle { prog: string; fns: Record<string, string>; seed: string; nRandom: number; potPhysicalNetAtoms: FnReport; insuranceCoverNum: FnReport }

const RUST = JSON.parse(readFileSync(new URL("./fixtures/p2b-pot-physical-net-rust.json", import.meta.url), "utf8")) as Oracle;

const U128_MAX = (1n << 128n) - 1n;
const U64_MAX = (1n << 64n) - 1n;
const MASK64 = U64_MAX;
const BS = BOUND_SCALE_P2B;
const SEED = BigInt(RUST.seed);
const N_RANDOM = RUST.nRandom;

const satAdd = (a: bigint, b: bigint): bigint => (a + b > U128_MAX ? U128_MAX : a + b);
const satSub = (a: bigint, b: bigint): bigint => (a > b ? a - b : 0n);

// ── generator: line-for-line mirror of the Rust oracle's `Rng` ─────────────────────────────────
class Rng {
  constructor(private s: bigint) {}
  next(): bigint {
    this.s = (this.s + 0x9e3779b97f4a7c15n) & MASK64;
    let z = this.s;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return z ^ (z >> 31n);
  }
  full(): bigint {
    const hi = this.next();
    const lo = this.next();
    return (hi << 64n) | lo;
  }
  edge(): bigint {
    return EDGES[Number(this.next() % BigInt(EDGES.length))];
  }
  amount(): bigint {
    switch (Number(this.next() % 8n)) {
      case 0: return this.edge();
      case 1: {
        const e = this.edge();
        const d = this.next() % 4n;
        return (this.next() & 1n) === 1n ? satAdd(e, d) : satSub(e, d);
      }
      case 2: case 3: return this.full();
      case 4: case 5: {
        const atoms = this.next();
        const rem = this.next() % BS;
        return atoms * BS + rem;
      }
      case 6: return this.next() % (1n << 20n);
      default: return U128_MAX - this.next();
    }
  }
  scale(): bigint {
    const k = Number(this.next() % 10n);
    if (k === 0) return 0n;
    if (k === 1) return 1n;
    if (k <= 5) return BS;
    if (k === 6) return 2n;
    if (k === 7) return this.next();
    if (k === 8) return this.full();
    return this.edge();
  }
}

const EDGES = [0n, 1n, BS - 1n, BS, BS + 1n, 1n << 127n, U128_MAX - 1n, U128_MAX];
const SCALES = [0n, 1n, 2n, BS - 1n, BS, U128_MAX];

let POT_ROWS: bigint[][] | undefined;
function potRows(): bigint[][] {
  if (POT_ROWS) return POT_ROWS;
  const rows: bigint[][] = [];
  for (const f of EDGES) for (const v of EDGES) for (const c of EDGES) for (const i of EDGES) for (const s of SCALES) rows.push([f, v, c, i, s]);
  const r = new Rng(SEED);
  for (let n = 0; n < N_RANDOM; n++) {
    const f = r.amount();
    const v = r.amount();
    const c = r.amount();
    const k = r.next() % 10n;
    const i = k === 0n ? c : k === 1n ? satAdd(c, 1n + (r.next() % 1000n)) : r.amount();
    const s = r.scale();
    rows.push([f, v, c, i, s]);
  }
  POT_ROWS = rows;
  return rows;
}

function insRows(): bigint[][] {
  const rows: bigint[][] = [];
  for (const a of EDGES) for (const b of EDGES) for (const c of EDGES) rows.push([a, b, c]);
  const r = new Rng(SEED ^ MASK64);
  for (let n = 0; n < N_RANDOM; n++) {
    const a = r.amount();
    const k = r.next() % 10n;
    let b: bigint;
    let c: bigint;
    if (k === 0n) [b, c] = [a, 0n];
    else if (k === 1n) { b = r.amount(); c = satSub(a, b); }
    else { b = r.amount(); c = r.amount(); }
    rows.push([a, b, c]);
  }
  return rows;
}

// ── FNV-1a 64 over `${decimal}\n`, same as the oracle; two 32-bit halves, no bigint per byte ──
class Fnv {
  private hi = 0xcbf29ce4;
  private lo = 0x84222325;
  push(s: string): void {
    for (let k = 0; k <= s.length; k++) {
      const byte = k === s.length ? 10 : s.charCodeAt(k);
      this.lo = (this.lo ^ byte) >>> 0;
      // h * 0x100000001b3 mod 2^64 = h * 0x1b3 + (h << 40)
      const a = this.lo * 0x1b3;
      const hi = this.hi * 0x1b3 + Math.floor(a / 0x100000000) + ((this.lo << 8) >>> 0);
      this.lo = a % 0x100000000;
      this.hi = hi % 0x100000000;
    }
  }
  hex(): string {
    return this.hi.toString(16).padStart(8, "0") + this.lo.toString(16).padStart(8, "0");
  }
}

// Plain transcription of the Rust (u128 saturating), used only to locate per-row mismatches.
// The oracle digests below prove it equals the compiled Rust on every row.
function rustPotNet(f: bigint, v: bigint, c: bigint, i: bigint, s: bigint): bigint {
  if (s === 0n) return 0n;
  const held = satAdd(f, v) / s;
  const uncovered = satSub(c, i);
  const owed = uncovered / s + (uncovered % s === 0n ? 0n : 1n); // u128::div_ceil
  return satSub(held, owed);
}
const rustInsCover = (a: bigint, b: bigint, c: bigint): bigint => satSub(a, satAdd(b, c));

interface Run { rows: bigint[][]; sdk: bigint[]; rust: bigint[]; overflow: boolean[] }

function run(rows: bigint[][], sdk: (r: bigint[]) => bigint, rust: (r: bigint[]) => bigint, overflow: (r: bigint[]) => boolean): Run {
  return { rows, sdk: rows.map(sdk), rust: rows.map(rust), overflow: rows.map(overflow) };
}

function check(name: string, rep: FnReport, r: Run) {
  const mismatches: number[] = [];
  const rustAll = new Fnv();
  const sdkNoOvf = new Fnv();
  const ovfIdx = new Fnv();
  let nOvf = 0;
  for (let k = 0; k < r.rows.length; k++) {
    rustAll.push(r.rust[k].toString());
    if (r.overflow[k]) {
      nOvf++;
      ovfIdx.push(String(k));
    } else {
      sdkNoOvf.push(r.sdk[k].toString());
    }
    if (r.sdk[k] !== r.rust[k]) mismatches.push(k);
  }
  expect(r.rows.length, `${name} rows`).toBe(rep.rows);
  expect(rustAll.hex(), `${name}: transcription vs compiled Rust, all rows`).toBe(rep.digestAll);
  expect([nOvf, ovfIdx.hex()], `${name}: overflow rows vs Rust checked_add`).toEqual([rep.overflowRows, rep.digestOverflowIdx]);
  expect(sdkNoOvf.hex(), `${name}: SDK vs compiled Rust, rows with no u128 overflow`).toBe(rep.digestNoOverflow);
  for (const s of [...rep.samples, ...rep.overflowSamples]) {
    expect(r.rows[s.i].map(String), `${name} sample ${s.i} inputs`).toEqual(s.in);
    expect(r.rust[s.i], `${name} sample ${JSON.stringify(s)}`).toBe(BigInt(s.out));
  }
  return mismatches;
}

describe("p2b pot physical net vs percolator-prog 7e9c1b65 (compiled Rust oracle)", () => {
  it("oracle header pins the reference", () => {
    expect(RUST.prog).toBe("percolator-prog feat/v22-rc23-2026-10-22 7e9c1b65eb8afc991a98d15b7d4565f4c67eccde");
    expect(RUST.fns).toEqual({ potPhysicalNetAtoms: "src/vault_lp_v18.rs:845", insuranceCoverNum: "src/v16_program.rs:40017" });
    expect(RUST.nRandom).toBeGreaterThanOrEqual(20_000);
  }, 60_000);

  it("insuranceCoverNumP2b: 0 mismatches over 20,512 rows", () => {
    const r = run(insRows(), ([a, b, c]) => insuranceCoverNumP2b(a, b, c), ([a, b, c]) => rustInsCover(a, b, c), ([, b, c]) => b + c > U128_MAX);
    const mismatches = check("insuranceCoverNum", RUST.insuranceCoverNum, r);
    expect(r.rows.length).toBe(20_512);
    expect(mismatches.length).toBe(0);
    // The unsaturated liens sum is harmless: reserved <= u128::MAX < liens sum, so both give 0.
    expect(r.overflow.filter(Boolean).length).toBeGreaterThan(0);
  }, 60_000);

  it("potPhysicalNetAtomsP2b: 10,137 / 44,576 mismatches, only where fresh + valid > 2^128-1, SDK above Rust there", () => {
    const r = run(potRows(), ([f, v, c, i, s]) => potPhysicalNetAtomsP2b(f, v, c, i, s), ([f, v, c, i, s]) => rustPotNet(f, v, c, i, s), ([f, v]) => f + v > U128_MAX);
    const mismatches = check("potPhysicalNetAtoms", RUST.potPhysicalNetAtoms, r);
    expect(r.rows.length).toBe(44_576);
    for (const k of mismatches) {
      expect(r.overflow[k], `row ${k} mismatches without overflow`).toBe(true);
      expect(r.sdk[k] > r.rust[k], `row ${k}`).toBe(true);
    }
    expect(mismatches.length).toBe(POT_MISMATCHES);
  }, 60_000);

  it("potPhysicalNetAtomsP2b: 0 mismatches when every amount field <= u64::MAX atoms × BOUND_SCALE", () => {
    const REAL_MAX = U64_MAX * BS + (BS - 1n);
    const rows = potRows().filter((row) => row.slice(0, 4).every((x) => x <= REAL_MAX));
    expect(rows.length).toBeGreaterThan(5_000);
    let bad = 0;
    for (const [f, v, c, i, s] of rows) if (potPhysicalNetAtomsP2b(f, v, c, i, s) !== rustPotNet(f, v, c, i, s)) bad++;
    expect(bad).toBe(0);
  }, 60_000);

  it("listed edges: scale 0 / 1 / BOUND_SCALE, claims == cover, cover > claims, 2^128-1", () => {
    const M = U128_MAX;
    const cases: Array<[bigint, bigint, bigint, bigint, bigint]> = [
      [0n, 0n, 0n, 0n, BS], [M, M, M, M, 0n], [5n, 0n, 0n, 0n, 1n], [BS * 7n, 0n, 0n, 0n, BS],
      [BS * 7n, 0n, BS * 3n, BS * 3n, BS], [BS * 7n, 0n, BS * 3n, BS * 4n, BS], [BS * 7n, 0n, BS * 3n + 1n, 0n, BS],
      [M, 0n, 0n, 0n, 1n], [M, 0n, 0n, 0n, BS], [M - 1n, 0n, 1n, 0n, 1n], [0n, M, M, 0n, M],
    ];
    for (const [f, v, c, i, s] of cases) expect(potPhysicalNetAtomsP2b(f, v, c, i, s), String([f, v, c, i, s])).toBe(rustPotNet(f, v, c, i, s));
    expect(potPhysicalNetAtomsP2b(BS * 7n, 0n, BS * 3n + 1n, 0n, BS)).toBe(3n); // ceil on the claim
    // The one divergence: an unsaturated backing sum. Rust: MAX / 1 = MAX; SDK: 2·MAX.
    expect(rustPotNet(M, M, 0n, 0n, 1n)).toBe(M);
    expect(potPhysicalNetAtomsP2b(M, M, 0n, 0n, 1n)).toBe(2n * M);
  }, 60_000);
});

/**
 * Measured against the oracle at 7e9c1b65; every one is an overflow row (asserted above). Pinned on
 * purpose: if the SDK ever saturates like Rust, set this to 0 and flip the 2n*M edge to M.
 */
const POT_MISMATCHES = 10_137;
