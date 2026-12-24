/**
 * Differential test: the SDK time-weighted depth window (drives the leverage tier through usable depth) vs a line-for-line port of the program.
 *
 * Reference: percolator-prog feat/v22-rc23-2026-10-22 (c7442467) src/growth_v19.rs
 *   :1304 depth_tw_bucket_p1, :1309 depth_tokens_floor, :1325 depth_tw_update, :1346 depth_tw_min_atoms, :1357 depth_tw_window_ok, :1374 depth_tw_full.
 * The port below keeps Rust's fixed widths (u64 slot, u32 tokens, u16 bucket code, `as` truncation, saturating_mul) explicitly, so it is an
 * independent model of the program rather than a copy of src/abi/growth-v19.ts.
 *
 * Both sides are driven with the same seeded random sequences of (rTokens, slot) updates. After each step the window state, depthTwMinAtoms
 * for unitAtoms in {1, 1e6, 1e9, u64::MAX}, depthTwWindowOk and depthTwFull are compared. The first diverging step of each mismatching sequence
 * is reported.
 */
import { describe, it, expect } from "vitest";
import {
  DEPTH_TW_ABSENT,
  DEPTH_TW_BUCKET_RING,
  DEPTH_TW_BUCKET_SLOTS,
  DEPTH_TW_EMPTY,
  depthTokensFloor,
  depthTwBucketP1,
  depthTwFull,
  depthTwMinAtoms,
  depthTwUpdate,
  depthTwWindowOk,
} from "../src/abi/growth-v19.js";
import type { DepthWindow } from "../src/abi/growth-v19.js";

// ── Rust port (growth_v19.rs) ────────────────────────────────────────────────────────────────

const U16_MAX = 0xffffn;
const U32_MAX = 0xffff_ffffn;
const U64_MAX = 0xffff_ffff_ffff_ffffn;

/** Rust `DepthWindow { cur_tokens: u32, prev_tokens: u32, bucket_p1: u16 }`. */
interface RsWindow {
  cur_tokens: bigint;
  prev_tokens: bigint;
  bucket_p1: bigint;
}

const RS_BUCKET_SLOTS = 750n; // DEPTH_TW_BUCKET_SLOTS :1283
const RS_RING = 65_535n; // DEPTH_TW_BUCKET_RING :1287
const RS_ABSENT = U32_MAX; // DEPTH_TW_ABSENT :1290

function assertWidth(v: bigint, max: bigint, what: string): bigint {
  if (v < 0n || v > max) throw new Error(`rust port: ${what}=${v} out of range (overflow would panic in debug)`);
  return v;
}

/** growth_v19.rs:1304 `((slot / 750) % 65_535 + 1) as u16`. */
function rsBucketP1(slot: bigint): bigint {
  assertWidth(slot, U64_MAX, "slot");
  return ((slot / RS_BUCKET_SLOTS) % RS_RING + 1n) & U16_MAX;
}

/** growth_v19.rs:1309 depth_tokens_floor. */
function rsTokensFloor(depthAtoms: bigint, unitAtoms: bigint): bigint {
  if (unitAtoms === 0n) return 0n;
  const t = depthAtoms / unitAtoms;
  return t >= RS_ABSENT ? RS_ABSENT - 1n : t & U32_MAX;
}

/** growth_v19.rs:1325 depth_tw_update. */
function rsUpdate(w: RsWindow, rTokens: bigint, slot: bigint): RsWindow {
  assertWidth(rTokens, U32_MAX, "r_tokens");
  const b = rsBucketP1(slot);
  if (w.bucket_p1 !== 0n && b === w.bucket_p1) {
    return { ...w, cur_tokens: rTokens < w.cur_tokens ? rTokens : w.cur_tokens };
  }
  let next: bigint;
  if (w.bucket_p1 === 0n) next = 0n;
  else if (w.bucket_p1 === RS_RING) next = 1n;
  else next = assertWidth(w.bucket_p1 + 1n, U16_MAX, "bucket_p1 + 1"); // u16 add (checked in debug)
  const prev = w.bucket_p1 !== 0n && b === next ? w.cur_tokens : RS_ABSENT;
  return { cur_tokens: rTokens, prev_tokens: prev, bucket_p1: b };
}

/** growth_v19.rs:1346 depth_tw_min_atoms. */
function rsMinAtoms(w: RsWindow, unitAtoms: bigint): bigint | null {
  if (w.bucket_p1 === 0n) return null;
  const m = w.prev_tokens < w.cur_tokens ? w.prev_tokens : w.cur_tokens;
  const p = m * unitAtoms;
  return p > U64_MAX ? U64_MAX : p; // u64::saturating_mul
}

/** growth_v19.rs:1357 depth_tw_window_ok. */
function rsWindowOk(w: RsWindow): boolean {
  if (w.bucket_p1 === 0n) return w.cur_tokens === 0n && w.prev_tokens === 0n;
  return w.cur_tokens !== RS_ABSENT && w.bucket_p1 <= RS_RING;
}

/** growth_v19.rs:1374 depth_tw_full. */
function rsFull(w: RsWindow): boolean {
  return w.bucket_p1 !== 0n && w.prev_tokens !== RS_ABSENT;
}

// ── harness ─────────────────────────────────────────────────────────────────────────────────

/** SplitMix64, deterministic. */
function rng(seed: bigint) {
  let s = seed & U64_MAX;
  const next = (): bigint => {
    s = (s + 0x9e37_79b9_7f4a_7c15n) & U64_MAX;
    let z = s;
    z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & U64_MAX;
    z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & U64_MAX;
    return z ^ (z >> 31n);
  };
  const below = (n: bigint): bigint => next() % n;
  const int = (n: number): number => Number(below(BigInt(n)));
  return { next, below, int };
}

const UNITS = [1n, 1_000_000n, 1_000_000_000n, U64_MAX] as const;
const SEQUENCES = 2_500;
const MAX_STEPS = 200;
const RING_SPAN = RS_BUCKET_SLOTS * RS_RING; // slots per full ring revolution

type SlotMove =
  | "same-bucket"
  | "next-bucket"
  | "full-window"
  | "gap"
  | "backwards"
  | "u64-edge"
  | "ring-wrap"
  | "ring-alias"
  | "random-u64";
const MOVES: SlotMove[] = ["same-bucket", "next-bucket", "full-window", "gap", "backwards", "u64-edge", "ring-wrap", "ring-alias", "random-u64"];

function clampU64(v: bigint): bigint {
  return v < 0n ? 0n : v > U64_MAX ? U64_MAX : v;
}

function nextSlot(r: ReturnType<typeof rng>, slot: bigint, move: SlotMove): bigint {
  const bucketStart = (slot / RS_BUCKET_SLOTS) * RS_BUCKET_SLOTS;
  switch (move) {
    case "same-bucket":
      return clampU64(bucketStart + r.below(RS_BUCKET_SLOTS)); // anywhere in the current bucket, incl. earlier slots
    case "next-bucket":
      return clampU64(bucketStart + RS_BUCKET_SLOTS + r.below(RS_BUCKET_SLOTS));
    case "full-window":
      return clampU64(slot + 2n * RS_BUCKET_SLOTS + r.below(3n)); // jump one full window length (2 buckets): always leaves the window
    case "gap":
      return clampU64(bucketStart + (2n + r.below(10n)) * RS_BUCKET_SLOTS + r.below(RS_BUCKET_SLOTS));
    case "backwards":
      return clampU64(slot - 1n - r.below(4n * RS_BUCKET_SLOTS));
    case "u64-edge": {
      const pick = r.int(4);
      if (pick === 0) return U64_MAX - r.below(2n * RS_BUCKET_SLOTS);
      if (pick === 1) return r.below(2n * RS_BUCKET_SLOTS);
      if (pick === 2) return U64_MAX;
      return 0n;
    }
    case "ring-wrap": {
      // the last bucket code (65,535) or the first after it (code 1), at some ring revolution
      const rev = r.below(U64_MAX / RING_SPAN);
      const base = rev * RING_SPAN + (RS_RING - 1n) * RS_BUCKET_SLOTS;
      return clampU64(base + r.below(2n * RS_BUCKET_SLOTS));
    }
    case "ring-alias":
      // exactly one ring later/earlier: same bucket code, different real bucket
      return r.int(2) === 0 ? clampU64(slot + RING_SPAN) : clampU64(slot - RING_SPAN);
    case "random-u64":
      return r.next();
  }
}

function nextTokens(r: ReturnType<typeof rng>): bigint {
  switch (r.int(7)) {
    case 0:
      return 0n;
    case 1:
      return U32_MAX; // the absent marker as an input (callers never pass it; both sides must still agree)
    case 2:
      return U32_MAX - 1n;
    case 3:
      return r.below(1000n);
    case 4:
      return rsTokensFloor(r.next(), UNITS[r.int(UNITS.length)]);
    default:
      return r.below(U32_MAX + 1n);
  }
}

interface SdkImpl {
  update: (w: DepthWindow, rTokens: number, slot: bigint) => DepthWindow;
  minAtoms: (w: DepthWindow, unitAtoms: bigint) => bigint | null;
  windowOk: (w: DepthWindow) => boolean;
  full: (w: DepthWindow) => boolean;
}
const SDK: SdkImpl = { update: depthTwUpdate, minAtoms: depthTwMinAtoms, windowOk: depthTwWindowOk, full: depthTwFull };

interface Divergence {
  seq: number;
  step: number;
  rTokens: bigint;
  slot: bigint;
  move: SlotMove | "start";
  field: string;
  sdk: string;
  rust: string;
}

function compare(seq: number, step: number, rTokens: bigint, slot: bigint, move: SlotMove | "start", s: DepthWindow, rs: RsWindow, impl: SdkImpl): Divergence | null {
  const fail = (field: string, a: unknown, b: unknown): Divergence => ({ seq, step, rTokens, slot, move, field, sdk: String(a), rust: String(b) });
  if (BigInt(s.curTokens) !== rs.cur_tokens) return fail("curTokens", s.curTokens, rs.cur_tokens);
  if (BigInt(s.prevTokens) !== rs.prev_tokens) return fail("prevTokens", s.prevTokens, rs.prev_tokens);
  if (BigInt(s.bucketP1) !== rs.bucket_p1) return fail("bucketP1", s.bucketP1, rs.bucket_p1);
  for (const u of UNITS) {
    const a = impl.minAtoms(s, u);
    const b = rsMinAtoms(rs, u);
    if (a !== b) return fail(`minAtoms(unit=${u})`, a, b);
  }
  if (impl.windowOk(s) !== rsWindowOk(rs)) return fail("windowOk", impl.windowOk(s), rsWindowOk(rs));
  if (impl.full(s) !== rsFull(rs)) return fail("full", impl.full(s), rsFull(rs));
  return null;
}

interface RunStats {
  sequences: number;
  steps: number;
  mismatching: Divergence[];
  moves: Record<string, number>;
  transitions: { same: number; adjacent: number; reset: number; ringWrapAdjacent: number; aliasSame: number };
  tokenEdges: { zero: number; u32max: number };
}

function run(impl: SdkImpl, seed: bigint, sequences = SEQUENCES): RunStats {
  const r = rng(seed);
  const stats: RunStats = {
    sequences,
    steps: 0,
    mismatching: [],
    moves: Object.fromEntries(MOVES.map((m) => [m, 0])),
    transitions: { same: 0, adjacent: 0, reset: 0, ringWrapAdjacent: 0, aliasSame: 0 },
    tokenEdges: { zero: 0, u32max: 0 },
  };
  for (let seq = 0; seq < sequences; seq++) {
    const steps = 1 + r.int(MAX_STEPS);
    let s: DepthWindow = DEPTH_TW_EMPTY;
    let rs: RsWindow = { cur_tokens: 0n, prev_tokens: 0n, bucket_p1: 0n };
    // start somewhere: low slots, a ring boundary, or a u64 edge
    let slot = [r.below(10_000n), (RS_RING - 1n) * RS_BUCKET_SLOTS + r.below(2n * RS_BUCKET_SLOTS), U64_MAX - r.below(5_000n), r.next()][r.int(4)];
    let div = compare(seq, -1, 0n, slot, "start", s, rs, impl);
    let lastAbsSlot: bigint | null = null;
    for (let step = 0; step < steps && div === null; step++) {
      const move: SlotMove = step === 0 ? "same-bucket" : MOVES[r.int(MOVES.length)];
      slot = step === 0 ? slot : nextSlot(r, slot, move);
      const rTokens = nextTokens(r);
      stats.moves[move]++;
      if (rTokens === 0n) stats.tokenEdges.zero++;
      if (rTokens === U32_MAX) stats.tokenEdges.u32max++;
      const before = rs;
      s = impl.update(s, Number(rTokens), slot);
      rs = rsUpdate(rs, rTokens, slot);
      if (before.bucket_p1 !== 0n && rs.bucket_p1 === before.bucket_p1) {
        stats.transitions.same++;
        if (lastAbsSlot !== null && lastAbsSlot / RS_BUCKET_SLOTS !== slot / RS_BUCKET_SLOTS) stats.transitions.aliasSame++;
      } else if (rs.prev_tokens !== RS_ABSENT) {
        stats.transitions.adjacent++;
        if (before.bucket_p1 === RS_RING && rs.bucket_p1 === 1n) stats.transitions.ringWrapAdjacent++;
      } else stats.transitions.reset++;
      lastAbsSlot = slot;
      stats.steps++;
      div = compare(seq, step, rTokens, slot, move, s, rs, impl);
    }
    if (div !== null) stats.mismatching.push(div);
  }
  return stats;
}

function fmt(d: Divergence): string {
  return `seq ${d.seq} step ${d.step} (${d.move}, rTokens=${d.rTokens}, slot=${d.slot}): ${d.field} sdk=${d.sdk} rust=${d.rust}`;
}

// ── tests ───────────────────────────────────────────────────────────────────────────────────

describe("depth TW window: SDK vs Rust port of growth_v19.rs:1325/1346", () => {
  it("constants match the program", () => {
    expect(DEPTH_TW_BUCKET_SLOTS).toBe(RS_BUCKET_SLOTS);
    expect(DEPTH_TW_BUCKET_RING).toBe(RS_RING);
    expect(BigInt(DEPTH_TW_ABSENT)).toBe(RS_ABSENT);
    expect(DEPTH_TW_EMPTY).toEqual({ curTokens: 0, prevTokens: 0, bucketP1: 0 });
  });

  it("bucket code and token floor agree at edges and on 20k random inputs", () => {
    const r = rng(0xb0c4e7n);
    const slots = [0n, 749n, 750n, RING_SPAN - 1n, RING_SPAN, RING_SPAN + 749n, U64_MAX, U64_MAX - 750n, U64_MAX / 2n];
    for (let i = 0; i < 20_000; i++) slots.push(r.next());
    const bad: string[] = [];
    for (const sl of slots) if (BigInt(depthTwBucketP1(sl)) !== rsBucketP1(sl)) bad.push(`bucketP1(${sl})`);
    const units = [0n, 1n, 6n, 1_000_000n, 1_000_000_000n, U32_MAX, U32_MAX + 1n, U64_MAX];
    const atoms = [0n, 1n, U32_MAX - 2n, U32_MAX - 1n, U32_MAX, U32_MAX + 1n, U64_MAX];
    for (const u of units) for (const a of atoms) if (BigInt(depthTokensFloor(a, u)) !== rsTokensFloor(a, u)) bad.push(`floor(${a}, ${u})`);
    for (let i = 0; i < 20_000; i++) {
      const a = r.next() >> BigInt(r.int(64));
      const u = r.int(2) === 0 ? UNITS[r.int(UNITS.length)] : r.next() >> BigInt(r.int(64));
      if (BigInt(depthTokensFloor(a, u)) !== rsTokensFloor(a, u)) bad.push(`floor(${a}, ${u})`);
    }
    expect(bad.slice(0, 20)).toEqual([]);
  }, 120_000);

  it("windowOk agrees on raw (unreachable-by-update) windows", () => {
    const A = DEPTH_TW_ABSENT;
    const raw: DepthWindow[] = [
      { curTokens: 0, prevTokens: 0, bucketP1: 0 },
      { curTokens: 1, prevTokens: 0, bucketP1: 0 },
      { curTokens: 0, prevTokens: 1, bucketP1: 0 },
      { curTokens: 0, prevTokens: A, bucketP1: 0 },
      { curTokens: A, prevTokens: 7, bucketP1: 5 },
      { curTokens: A - 1, prevTokens: A, bucketP1: 65_535 },
      { curTokens: 0, prevTokens: A, bucketP1: 1 },
    ];
    for (const w of raw) {
      const rs: RsWindow = { cur_tokens: BigInt(w.curTokens), prev_tokens: BigInt(w.prevTokens), bucket_p1: BigInt(w.bucketP1) };
      expect(depthTwWindowOk(w), JSON.stringify(w)).toBe(rsWindowOk(rs));
      expect(depthTwFull(w), JSON.stringify(w)).toBe(rsFull(rs));
      for (const u of UNITS) expect(depthTwMinAtoms(w, u), JSON.stringify(w)).toBe(rsMinAtoms(rs, u));
    }
  });

  it(`${SEQUENCES} random (rTokens, slot) sequences of 1-${MAX_STEPS} steps: zero mismatches`, () => {
    const stats = run(SDK, 0xd3_9741_2026_1209n);
    const summary = [
      `sequences=${stats.sequences} steps=${stats.steps} mismatching=${stats.mismatching.length}`,
      `moves=${JSON.stringify(stats.moves)}`,
      `transitions=${JSON.stringify(stats.transitions)} tokenEdges=${JSON.stringify(stats.tokenEdges)}`,
      ...stats.mismatching.slice(0, 50).map(fmt),
    ].join("\n");
    expect(stats.mismatching.map(fmt), summary).toEqual([]);
    // the generator really reaches every case the goal names
    expect(stats.steps).toBeGreaterThan(SEQUENCES * 50);
    for (const m of MOVES) expect(stats.moves[m], `move ${m}`).toBeGreaterThan(1_000);
    expect(stats.transitions.same).toBeGreaterThan(5_000);
    expect(stats.transitions.adjacent).toBeGreaterThan(5_000);
    expect(stats.transitions.reset).toBeGreaterThan(5_000);
    expect(stats.transitions.ringWrapAdjacent).toBeGreaterThan(100);
    expect(stats.transitions.aliasSame).toBeGreaterThan(100);
    expect(stats.tokenEdges.zero).toBeGreaterThan(1_000);
    expect(stats.tokenEdges.u32max).toBeGreaterThan(1_000);
  }, 120_000);

  it("the harness catches planted drift and reports the first diverging step", () => {
    const planted: Array<[string, SdkImpl]> = [
      // rollover off by one: prev only kept when the new bucket is two ahead
      ["next+1", { ...SDK, update: (w, r, sl) => (depthTwBucketP1(sl) === w.bucketP1 + 1 ? { curTokens: r, prevTokens: DEPTH_TW_ABSENT, bucketP1: depthTwBucketP1(sl) } : depthTwUpdate(w, r, sl)) }],
      // ring wrap forgotten: 65,535 -> 1 treated as a gap
      ["no-ring-wrap", { ...SDK, update: (w, r, sl) => (w.bucketP1 === 65_535 && depthTwBucketP1(sl) === 1 ? { curTokens: r, prevTokens: DEPTH_TW_ABSENT, bucketP1: 1 } : depthTwUpdate(w, r, sl)) }],
      // same bucket keeps the latest sample instead of the minimum
      ["same-bucket-last", { ...SDK, update: (w, r, sl) => (w.bucketP1 !== 0 && depthTwBucketP1(sl) === w.bucketP1 ? { ...w, curTokens: r } : depthTwUpdate(w, r, sl)) }],
      // no saturation in min atoms
      ["no-saturate", { ...SDK, minAtoms: (w, u) => (w.bucketP1 === 0 ? null : BigInt(Math.min(w.prevTokens, w.curTokens)) * u) }],
      // full ignores the absent marker
      ["full-no-absent", { ...SDK, full: (w) => w.bucketP1 !== 0 }],
    ];
    for (const [name, impl] of planted) {
      const stats = run(impl, 0x5eedn, 300);
      expect(stats.mismatching.length, name).toBeGreaterThan(0);
      const d = stats.mismatching[0];
      // run() stops each sequence at its first disagreement, so d.step is the first diverging step
      expect(d.step, `${name}: ${fmt(d)}`).toBeGreaterThanOrEqual(0);
      expect(fmt(d)).toMatch(/^seq \d+ step \d+ \(/);
    }
  }, 120_000);
});
