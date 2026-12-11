/**
 * Differential test: the sticky depth cap that bounds open size once the depth feed goes stale
 * (liveness: the cap decays to 0, never "uncapped"; margin: a stale or zero feed never lets an open
 * through above the last good depth), SDK vs Rust.
 *
 * Rust source: percolator-prog `feat/v22-rc23-2026-10-22` @ c7442467 (read with `git show`, not
 * checked out, no cargo). Each function below is a line-for-line port with u64/u32/u16/u8
 * semantics made explicit (saturating_sub / saturating_mul / checked_sub / `as` casts):
 *
 * - src/growth_v19.rs:1540 `sticky_depth_e6`
 * - src/growth_v19.rs:1556 `cap_depth_e6`
 * - src/growth_v19.rs:1397 `depth_rate_limited`
 * - src/growth_v19.rs:1464 `depth_push_update`
 * - src/growth_v19.rs:1431 `usable_depth_e6` (the reading `cap_depth_e6` is fed)
 *
 * and the helpers they call: :1116 `depth_push_mode_allowed`, :1168 `depth_source_of`, :1173
 * `depth_ever`, :1211 `fresh_depth_e6`, :1261 `depth_rise_stamp`, :1270 `depth_rise_window_open`,
 * :1304 `depth_tw_bucket_p1`, :1309 `depth_tokens_floor`, :1325 `depth_tw_update`, :1346
 * `depth_tw_min_atoms`, :1374 `depth_tw_full`; constants :55 RATCHET_EPOCH_SLOTS = 9,000 (= :1146
 * DEPTH_STICKY_EPOCH_SLOTS), :1083 DEPTH_MAX_AGE_SLOTS = 150, :1085-1097 sources / mask / EVER,
 * :1106 DEPTH_DEX_PINNED, :1124 DEPTH_PREV_REAL, :1150 DEPTH_BOOTSTRAP_DIV = 16, :1258
 * DEPTH_RISE_STAMP_SLOTS = 64, :1283 DEPTH_TW_BUCKET_SLOTS = 750, :1287 ring 65,535, :1290 ABSENT.
 *
 * Push modes (handler, src/v16_program.rs:31053-31102): `depth_push_mode_allowed(byte, mode)`; mode 2
 * sets DEPTH_DEX_PINNED first (:31059, `set_dex_pinned` :8623); mode 1 -> source 1, mode 2 -> source 2,
 * mode 0 with depth 0 or the 35 B form (null) -> source 0 depth 0, mode 0 with depth != 0 -> 128.
 *
 * Rows: >= 30,000 seeded rows per function (plus every edge class the goal names), mismatches grouped
 * by kind with the first row of each kind. Run summary goes to /tmp/sticky-cap-depth-rust-diff.json
 * (vitest hides console output of passing tests).
 */
import { describe, it, expect, afterAll } from "vitest";
import { writeFileSync } from "node:fs";
import {
  stickyDepthE6, capDepthE6, depthRateLimited, depthPushUpdate, usableDepthE6, depthPushModeAllowed,
  DEPTH_STICKY_EPOCH_SLOTS, DEPTH_MAX_AGE_SLOTS, DEPTH_BOOTSTRAP_DIV, DEPTH_EVER, DEPTH_PREV_REAL, DEPTH_DEX_PINNED,
  DEPTH_TW_BUCKET_SLOTS, DEPTH_TW_BUCKET_RING, DEPTH_TW_ABSENT, DEPTH_RISE_STAMP_SLOTS,
} from "../src/abi/growth-v19.js";
import type { DepthState, DepthWindow } from "../src/abi/growth-v19.js";

// ── u64 helpers (Rust semantics) ──────────────────────────────────────────────────────────────
const U64_MAX = (1n << 64n) - 1n;
const U32_MAX = 0xffff_ffff;
const u64 = (v: bigint): bigint => {
  if (v < 0n || v > U64_MAX) throw new Error(`u64 overflow in port: ${v}`);
  return v;
};
const satSub = (a: bigint, b: bigint): bigint => (a > b ? a - b : 0n);
const satMul = (a: bigint, b: bigint): bigint => (a * b > U64_MAX ? U64_MAX : a * b);
const satAdd = (a: bigint, b: bigint): bigint => (a + b > U64_MAX ? U64_MAX : a + b);
const checkedSub = (a: bigint, b: bigint): bigint | null => (a >= b ? a - b : null);

// ── Rust constants ────────────────────────────────────────────────────────────────────────────
const R_RATCHET_EPOCH_SLOTS = 9_000n; // :55
const R_DEPTH_STICKY_EPOCH_SLOTS = R_RATCHET_EPOCH_SLOTS; // :1146
const R_DEPTH_MAX_AGE_SLOTS = 150n; // :1083
const R_SRC_NONE = 0, R_SRC_ATTESTED = 1, R_SRC_DEX = 2; // :1085-1091
const R_SRC_MASK = 0x03; // :1093
const R_EVER = 0x80; // :1097
const R_DEX_PINNED = 0x40; // :1106
const R_PREV_REAL = 0x04; // :1124
const R_MODE_NONE = 0, R_MODE_ATTESTED = 1, R_MODE_DEX = 2; // :1129-1131
const R_BOOTSTRAP_DIV = 16n; // :1150
const R_RISE_STAMP_SLOTS = 64n; // :1258
const R_TW_BUCKET_SLOTS = 750n; // :1283
const R_TW_RING = 65_535n; // :1287
const R_TW_ABSENT = U32_MAX; // :1290

interface RWindow { cur_tokens: number; prev_tokens: number; bucket_p1: number }
interface RState {
  depth_e6: bigint; depth_slot: bigint; depth_prev_e6: bigint; depth_source: number;
  last_good_e6: bigint; last_good_slot: bigint; rise_slot64: number; tw: RWindow;
}

// ── Rust ports ────────────────────────────────────────────────────────────────────────────────
/** :1116 */
function r_depth_push_mode_allowed(b: number, mode: number | null): boolean {
  return !((b & R_DEX_PINNED) !== 0 && mode === R_MODE_ATTESTED);
}
/** :1168 */
const r_depth_source_of = (b: number): number => b & R_SRC_MASK;
/** :1173 */
const r_depth_ever = (b: number): boolean => (b & R_EVER) !== 0;
/** :1211 */
function r_fresh_depth_e6(depth_e6: bigint, depth_prev_e6: bigint, depth_slot: bigint, b: number, now_slot: bigint): bigint | null {
  const age = checkedSub(now_slot, depth_slot);
  if (age === null || age > R_DEPTH_MAX_AGE_SLOTS) return null;
  if (r_depth_source_of(b) === R_SRC_NONE) return null;
  if (depth_e6 === 0n) return 0n;
  if ((b & R_PREV_REAL) === 0) return null;
  return depth_e6 < depth_prev_e6 ? depth_e6 : depth_prev_e6;
}
/** :1261 `u32::try_from(slot / 64).unwrap_or(u32::MAX)` */
function r_depth_rise_stamp(slot: bigint): number {
  const e = slot / R_RISE_STAMP_SLOTS;
  return e > BigInt(U32_MAX) ? U32_MAX : Number(e);
}
/** :1270 */
function r_depth_rise_window_open(rise_slot64: number, slot: bigint): boolean {
  const last = satAdd(satMul(BigInt(rise_slot64), R_RISE_STAMP_SLOTS), R_RISE_STAMP_SLOTS - 1n);
  return rise_slot64 !== U32_MAX && slot >= satAdd(last, R_DEPTH_STICKY_EPOCH_SLOTS);
}
/** :1304 `((slot / 750) % 65_535 + 1) as u16` */
const r_depth_tw_bucket_p1 = (slot: bigint): number => Number(((slot / R_TW_BUCKET_SLOTS) % R_TW_RING + 1n) & 0xffffn);
/** :1309 */
function r_depth_tokens_floor(depth_atoms: bigint, unit_atoms: bigint): number {
  if (unit_atoms === 0n) return 0;
  const t = depth_atoms / unit_atoms;
  return t >= BigInt(R_TW_ABSENT) ? R_TW_ABSENT - 1 : Number(t);
}
/** :1325 (u16 `w.bucket_p1 + 1` cannot overflow: bucket_p1 == 65_535 takes the ring branch) */
function r_depth_tw_update(w: RWindow, r_tokens: number, slot: bigint): RWindow {
  const b = r_depth_tw_bucket_p1(slot);
  if (w.bucket_p1 !== 0 && b === w.bucket_p1) {
    return { ...w, cur_tokens: r_tokens < w.cur_tokens ? r_tokens : w.cur_tokens };
  }
  const next = w.bucket_p1 === 0 ? 0 : BigInt(w.bucket_p1) === R_TW_RING ? 1 : w.bucket_p1 + 1;
  if (next > 0xffff) throw new Error("u16 overflow in port");
  const prev = w.bucket_p1 !== 0 && b === next ? w.cur_tokens : R_TW_ABSENT;
  return { cur_tokens: r_tokens, prev_tokens: prev, bucket_p1: b };
}
/** :1346 */
function r_depth_tw_min_atoms(w: RWindow, unit_atoms: bigint): bigint | null {
  if (w.bucket_p1 === 0) return null;
  const m = w.prev_tokens < w.cur_tokens ? w.prev_tokens : w.cur_tokens;
  return satMul(BigInt(m), unit_atoms);
}
/** :1374 */
const r_depth_tw_full = (w: RWindow): boolean => w.bucket_p1 !== 0 && w.prev_tokens !== R_TW_ABSENT;

/** :1540 */
function r_sticky_depth_e6(last_good_e6: bigint, last_good_slot: bigint, now_slot: bigint): bigint {
  const k = satSub(now_slot, last_good_slot) / R_DEPTH_STICKY_EPOCH_SLOTS;
  return k >= 64n ? 0n : u64(last_good_e6 >> k);
}
/** :1556 */
function r_cap_depth_e6(b: number, fresh: bigint | null, last_good_e6: bigint, last_good_slot: bigint, now_slot: bigint, tw_min_e6: bigint | null): bigint | null {
  if (fresh !== null) return fresh;
  if (r_depth_ever(b)) {
    const st = r_sticky_depth_e6(last_good_e6, last_good_slot, now_slot);
    const tw = tw_min_e6 ?? U64_MAX;
    return st < tw ? st : tw;
  }
  return null;
}
/** :1431 */
function r_usable_depth_e6(fresh: bigint | null, last_good_e6: bigint, tw_min_e6: bigint | null): bigint | null {
  const tw = tw_min_e6 ?? U64_MAX;
  if (fresh === null) return null;
  const m = fresh < last_good_e6 ? fresh : last_good_e6;
  return m < tw ? m : tw;
}
/** :1397 -> (last_good, rise_slot64, last_good_slot) */
function r_depth_rate_limited(
  ever: boolean, last_good_e6: bigint, last_good_slot: bigint, rise_slot64: number, w: bigint, rise_ok: boolean, slot: bigint, seed_e6: bigint,
): [bigint, number, bigint] {
  const e = r_depth_rise_stamp(slot);
  const floor = seed_e6 / R_BOOTSTRAP_DIV;
  if (!ever) return [w < floor ? w : floor, e, slot];
  if (w === 0n) return [last_good_e6, rise_slot64, last_good_slot];
  const base = r_sticky_depth_e6(last_good_e6, last_good_slot, slot);
  if (w <= base) return [w, rise_slot64, slot];
  if (rise_ok && r_depth_rise_window_open(rise_slot64, slot)) {
    const doubled = satMul(base, 2n);
    const up = doubled > floor ? doubled : floor;
    return [w < up ? w : up, e, slot];
  }
  return [base, rise_slot64, slot];
}
/** :1464 (`source: u8`, so the caller's byte is taken mod 256 by the type) */
function r_depth_push_update(st: RState, source0: number, new_depth0: bigint, now_slot: bigint, seed_e6: bigint, unit_atoms: bigint): RState {
  const [source, new_depth_e6] = source0 === R_SRC_NONE || source0 > R_SRC_DEX ? [R_SRC_NONE, 0n] : [source0, new_depth0];
  const old_source = r_depth_source_of(st.depth_source);
  const old_prev_real = st.depth_source & R_PREV_REAL;
  let d: bigint, prev: bigint, slot: bigint, src: number, prev_real: number;
  if (st.depth_slot !== 0n && now_slot <= st.depth_slot) {
    const take_new = new_depth_e6 < st.depth_e6
      || (new_depth_e6 === 0n && st.depth_e6 === 0n && source !== R_SRC_NONE && old_source === R_SRC_NONE);
    if (take_new) [d, prev, slot, src, prev_real] = [new_depth_e6, st.depth_prev_e6, st.depth_slot, source, old_prev_real];
    else [d, prev, slot, src, prev_real] = [st.depth_e6, st.depth_prev_e6, st.depth_slot, old_source, old_prev_real];
  } else {
    const was_real = old_source !== R_SRC_NONE ? R_PREV_REAL : 0;
    [d, prev, slot, src, prev_real] = [new_depth_e6, st.depth_e6, now_slot, source, was_real];
  }
  const out: RState = {
    depth_e6: d, depth_slot: slot, depth_prev_e6: prev,
    depth_source: (src | prev_real | (st.depth_source & R_EVER)) & 0xff,
    last_good_e6: st.last_good_e6, last_good_slot: st.last_good_slot, rise_slot64: st.rise_slot64, tw: st.tw,
  };
  const f = r_fresh_depth_e6(d, prev, slot, out.depth_source, now_slot);
  if (f !== null) {
    out.tw = r_depth_tw_update(st.tw, r_depth_tokens_floor(f, unit_atoms), slot);
    const w0 = r_depth_tw_min_atoms(out.tw, unit_atoms) ?? 0n;
    const w = w0 < f ? w0 : f;
    const [lg, re, lgs] = r_depth_rate_limited(
      r_depth_ever(st.depth_source), st.last_good_e6, st.last_good_slot, st.rise_slot64, w, r_depth_tw_full(out.tw), slot, seed_e6,
    );
    out.depth_source |= R_EVER;
    out.last_good_e6 = lg;
    out.last_good_slot = lgs;
    out.rise_slot64 = re;
  }
  return out;
}
/** Handler src/v16_program.rs:31053-31102: `null` = ignored by the pin rule, "128" = DepthInputInvalid, else the new state. */
function r_handler_push(st: RState, mode: number | null, depth: bigint, now: bigint, seed: bigint, unit: bigint): RState | null | "128" {
  if (!r_depth_push_mode_allowed(st.depth_source, mode)) return null;
  let s = st;
  if (mode === R_MODE_DEX) s = { ...st, depth_source: st.depth_source | R_DEX_PINNED };
  let source: number, d: bigint;
  if (mode === R_MODE_ATTESTED) [source, d] = [R_SRC_ATTESTED, depth];
  else if (mode === R_MODE_DEX) [source, d] = [R_SRC_DEX, depth];
  else if (mode === null || (mode === R_MODE_NONE && depth === 0n)) [source, d] = [R_SRC_NONE, 0n];
  else return "128";
  return r_depth_push_update(s, source, d, now, seed, unit);
}

// ── conversions + SDK side of the handler ───────────────────────────────────────────────────
const toSdkW = (w: RWindow): DepthWindow => ({ curTokens: w.cur_tokens, prevTokens: w.prev_tokens, bucketP1: w.bucket_p1 });
const toSdk = (s: RState): DepthState => ({
  depthE6: s.depth_e6, depthSlot: s.depth_slot, depthPrevE6: s.depth_prev_e6, depthSource: s.depth_source,
  lastGoodE6: s.last_good_e6, lastGoodSlot: s.last_good_slot, riseSlot64: s.rise_slot64, tw: toSdkW(s.tw),
});
const fmtState = (s: DepthState | RState | null | string): string =>
  s === null || typeof s === "string" ? String(s) : JSON.stringify(s, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
const sameState = (a: DepthState, r: RState): boolean => {
  const t = a.tw ?? { curTokens: 0, prevTokens: 0, bucketP1: 0 };
  return a.depthE6 === r.depth_e6 && a.depthSlot === r.depth_slot && a.depthPrevE6 === r.depth_prev_e6 && a.depthSource === r.depth_source
    && a.lastGoodE6 === r.last_good_e6 && a.lastGoodSlot === r.last_good_slot && a.riseSlot64 === r.rise_slot64
    && t.curTokens === r.tw.cur_tokens && t.prevTokens === r.tw.prev_tokens && t.bucketP1 === r.tw.bucket_p1;
};
/** The SDK composition a keeper / simulator uses: the pin rule, the pinned bit for mode 2, the mode -> source mapping. */
function sdk_handler_push(st: DepthState, mode: number | null, depth: bigint, now: bigint, seed: bigint, unit: bigint): DepthState | null | "128" {
  if (!depthPushModeAllowed(st.depthSource, mode)) return null;
  const s = mode === 2 ? { ...st, depthSource: st.depthSource | DEPTH_DEX_PINNED } : st;
  if (mode !== null && mode !== 1 && mode !== 2 && !(mode === 0 && depth === 0n)) return "128";
  return depthPushUpdate(s, mode ?? 0, mode === null || mode === 0 ? 0n : depth, now, seed, unit);
}

// ── seeded generator (splitmix64) ─────────────────────────────────────────────────────────────
function rng(seed: bigint) {
  let s = seed & U64_MAX;
  const next = (): bigint => {
    s = (s + 0x9e3779b97f4a7c15n) & U64_MAX;
    let z = s;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & U64_MAX;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & U64_MAX;
    return z ^ (z >> 31n);
  };
  const int = (n: number): number => Number(next() % BigInt(n));
  const pick = <T,>(xs: readonly T[]): T => xs[int(xs.length)] as T;
  const T1 = 25_000_000_000n;
  const EDGES = [0n, 1n, 2n, 15n, 16n, 63n, 64n, 149n, 150n, 151n, 749n, 750n, 8_999n, 9_000n, 9_001n, T1 - 1n, T1, (T1 - 1n) / 16n,
    (1n << 32n) - 1n, 1n << 32n, (1n << 38n), (1n << 63n) - 1n, 1n << 63n, U64_MAX - 9_000n, U64_MAX - 1n, U64_MAX];
  /** A u64 from a mix of edges, small values, random bit-widths and full-width values. */
  const u64v = (): bigint => {
    switch (int(5)) {
      case 0: return pick(EDGES);
      case 1: return BigInt(int(100_000));
      case 2: return next() >> BigInt(int(64));
      case 3: { const v = pick(EDGES) + BigInt(int(3)) - 1n; return v < 0n ? 0n : v > U64_MAX ? U64_MAX : v; }
      default: return next();
    }
  };
  /** A slot near `anchor`: equal, skewed earlier, the exact sticky window ends k*9000 and +-1, the freshness edge, or random. */
  const near = (anchor: bigint): bigint => {
    const k = BigInt(int(66));
    const deltas = [0n, 1n, 2n, 63n, 64n, 149n, 150n, 151n, 749n, 750n, k * 9_000n - 1n, k * 9_000n, k * 9_000n + 1n, BigInt(int(1_000_000))];
    const d = pick(deltas);
    const v = int(4) === 0 ? anchor - d : anchor + d; // 1/4: clock skew (now before the stamp)
    return v < 0n ? 0n : v > U64_MAX ? U64_MAX : v;
  };
  const u32v = (): number => pick([0, 1, 2, 140, 141, 1_000, U32_MAX - 1, U32_MAX, Number(next() & 0xffff_ffffn), int(1 << 20)]);
  return { next, int, pick, u64v, near, u32v };
}

type Mismatch = { kind: string; row: string };
const seen = new Map<string, { count: number; first: string }>();
const rows: Record<string, number> = {};
function record(fn: string, kind: string, ok: boolean, row: () => string): void {
  rows[fn] = (rows[fn] ?? 0) + 1;
  if (ok) return;
  const k = `${fn}/${kind}`;
  const e = seen.get(k);
  if (e) e.count++;
  else seen.set(k, { count: 1, first: row() });
}
function expectNone(fn: string): void {
  const m: Mismatch[] = [...seen.entries()].filter(([k]) => k.startsWith(`${fn}/`)).map(([kind, e]) => ({ kind: `${kind} x${e.count}`, row: e.first }));
  expect(m, `mismatches by kind (first row each): ${JSON.stringify(m)}`).toEqual([]);
}
afterAll(() => {
  const mismatches = Object.fromEntries([...seen.entries()].map(([k, e]) => [k, e]));
  writeFileSync("/tmp/sticky-cap-depth-rust-diff.json", JSON.stringify({ rows, mismatchKinds: seen.size, mismatches }, null, 2));
});

// Hand-picked edges (window ends, u64 edges, byte 0..255 sweeps) always run. The random part is a seeded
// default sized for ~1 s; SDK_HEAVY=1 runs the full 30k per function. NP covers the 256*16 source/byte grid.
const HEAVY = process.env.SDK_HEAVY === "1";
const N = HEAVY ? 30_000 : 2_048;
const NP = HEAVY ? 30_000 : 4_096;

describe("sticky depth cap: SDK vs percolator-prog growth_v19.rs (rc23 c7442467)", () => {
  it("constants match the Rust ones", () => {
    expect(DEPTH_STICKY_EPOCH_SLOTS).toBe(R_DEPTH_STICKY_EPOCH_SLOTS);
    expect(DEPTH_MAX_AGE_SLOTS).toBe(R_DEPTH_MAX_AGE_SLOTS);
    expect(DEPTH_BOOTSTRAP_DIV).toBe(R_BOOTSTRAP_DIV);
    expect([DEPTH_EVER, DEPTH_PREV_REAL, DEPTH_DEX_PINNED]).toEqual([R_EVER, R_PREV_REAL, R_DEX_PINNED]);
    expect([DEPTH_TW_BUCKET_SLOTS, DEPTH_TW_BUCKET_RING, DEPTH_TW_ABSENT, DEPTH_RISE_STAMP_SLOTS]).toEqual([R_TW_BUCKET_SLOTS, R_TW_RING, R_TW_ABSENT, R_RISE_STAMP_SLOTS]);
  }, 120_000);

  it("stickyDepthE6 == sticky_depth_e6 (:1540): same slot, skew, every window end k*9000 +-1 for k 0..65, u64 edges, seeded (30k with SDK_HEAVY=1)", () => {
    const g = rng(0x5717c4n);
    const check = (kind: string, lg: bigint, lgs: bigint, now: bigint): void => {
      const a = stickyDepthE6(lg, lgs, now), r = r_sticky_depth_e6(lg, lgs, now);
      record("sticky", kind, a === r, () => `lg=${lg} lgs=${lgs} now=${now} sdk=${a} rust=${r}`);
    };
    const lgs0 = [0n, 1n, 9_000n, 123_456_789n, U64_MAX - 64n * 9_000n - 1n, U64_MAX];
    for (const lg of [0n, 1n, 2n, 1n << 63n, U64_MAX, 150_000_000_000n]) {
      for (const lgs of lgs0) {
        check("same-slot", lg, lgs, lgs);
        if (lgs > 0n) check("skew", lg, lgs, lgs - 1n);
        check("skew-u64", lg, U64_MAX, lgs);
        for (let k = 0n; k <= 65n; k++) {
          for (const d of [-1n, 0n, 1n]) {
            const now = lgs + k * 9_000n + d;
            if (now >= 0n && now <= U64_MAX) check("window-end", lg, lgs, now);
          }
        }
      }
    }
    for (let i = 0; i < N; i++) {
      const lgs = g.u64v();
      check("seeded", g.u64v(), lgs, g.near(lgs));
    }
    expect(rows.sticky).toBeGreaterThanOrEqual(N);
    expectNone("sticky");
  }, 120_000);

  it("capDepthE6 == cap_depth_e6 (:1556) and usableDepthE6 == usable_depth_e6 (:1431): fresh null vs 0, byte 0..255, twMin null/0/u64, seeded (30k with SDK_HEAVY=1)", () => {
    const g = rng(0xcafd3e6n);
    for (let i = 0; i < N; i++) {
      const b = i < 256 * 8 ? i & 0xff : g.int(256);
      const fresh = g.pick<bigint | null>([null, null, 0n, g.u64v()]);
      const lg = g.u64v();
      const lgs = g.u64v();
      const now = i % 3 === 0 ? lgs : g.near(lgs);
      const tw = g.pick<bigint | null>([null, 0n, 1n, U64_MAX, g.u64v()]);
      const a = capDepthE6(b, fresh, lg, lgs, now, tw), r = r_cap_depth_e6(b, fresh, lg, lgs, now, tw);
      const kind = fresh === null ? (r_depth_ever(b) ? "fresh-null-ever" : "fresh-null-never") : fresh === 0n ? "fresh-zero" : "fresh-pos";
      record("cap", kind, a === r, () => `byte=${b} fresh=${fresh} lg=${lg} lgs=${lgs} now=${now} tw=${tw} sdk=${a} rust=${r}`);
      const ua = usableDepthE6(fresh, lg, tw), ur = r_usable_depth_e6(fresh, lg, tw);
      record("usable", fresh === null ? "null" : fresh === 0n ? "zero" : "pos", ua === ur, () => `fresh=${fresh} lg=${lg} tw=${tw} sdk=${ua} rust=${ur}`);
      // Defaulted twMin (round-2 callers) == Rust None.
      if (tw === null) {
        record("cap", "default-tw", capDepthE6(b, fresh, lg, lgs, now) === r, () => `byte=${b} fresh=${fresh} default tw`);
        record("usable", "default-tw", usableDepthE6(fresh, lg) === ur, () => `fresh=${fresh} lg=${lg} default tw`);
      }
    }
    expect(rows.cap).toBeGreaterThanOrEqual(N);
    expectNone("cap");
    expectNone("usable");
  }, 120_000);

  it("depthRateLimited == depth_rate_limited (:1397): ever, w 0, rise window edges, stamp saturation, u64 edges, seeded (30k with SDK_HEAVY=1)", () => {
    const g = rng(0x4a7e11n);
    for (let i = 0; i < N; i++) {
      const ever = g.int(5) !== 0;
      const lgs = g.u64v();
      const slot = i % 4 === 0 ? lgs : g.near(lgs);
      // Rise stamp near the window edge for `slot`: (slot - 9000 - 63) / 64 +- 1, else random / saturated.
      const edge = slot >= 9_063n ? (slot - 9_063n) / 64n : 0n;
      const riseCand = [edge, edge + 1n, edge > 0n ? edge - 1n : 0n].map((v) => (v > BigInt(U32_MAX) ? U32_MAX : Number(v)));
      const rise = g.pick([...riseCand, g.u32v()]);
      const w = g.pick([0n, 1n, g.u64v(), g.u64v()]);
      const lg = g.u64v();
      const seed = g.pick([U64_MAX, 24_999_999_999n, 0n, 15n, 16n, g.u64v()]);
      const riseOk = g.int(2) === 0;
      const a = depthRateLimited(ever, lg, lgs, rise, w, riseOk, slot, seed);
      const [rl, rr, rs] = r_depth_rate_limited(ever, lg, lgs, rise, w, riseOk, slot, seed);
      const ok = a.lastGoodE6 === rl && a.riseSlot64 === rr && a.lastGoodSlot === rs;
      const kind = !ever ? "first" : w === 0n ? "w-zero" : slot === lgs ? "same-slot" : slot < lgs ? "skew" : "seeded";
      record("rateLimited", kind, ok, () => `ever=${ever} lg=${lg} lgs=${lgs} rise=${rise} w=${w} riseOk=${riseOk} slot=${slot} seed=${seed} sdk=${fmtState(a as never)} rust=[${rl},${rr},${rs}]`);
    }
    expect(rows.rateLimited).toBeGreaterThanOrEqual(N);
    expectNone("rateLimited");
  }, 120_000);

  const genState = (g: ReturnType<typeof rng>, i: number): { st: RState; now: bigint } => {
    const depthSlot = g.int(6) === 0 ? 0n : g.u64v();
    const now = g.pick([depthSlot, depthSlot, g.near(depthSlot), g.near(depthSlot), g.u64v()]);
    const nb = Number((now / 750n) % 65_535n + 1n);
    const bucket = g.pick([0, nb, nb === 1 ? 65_535 : nb - 1, nb === 65_535 ? 1 : nb + 1, 65_535, g.int(65_536)]);
    const tw: RWindow = bucket === 0 && g.int(2) === 0 ? { cur_tokens: 0, prev_tokens: 0, bucket_p1: 0 } : { cur_tokens: g.u32v(), prev_tokens: g.u32v(), bucket_p1: bucket };
    const lgs = g.pick([now, depthSlot, g.near(now), g.u64v()]);
    return {
      st: {
        depth_e6: g.pick([0n, g.u64v(), g.u64v()]), depth_slot: depthSlot, depth_prev_e6: g.pick([0n, g.u64v()]),
        depth_source: i < 256 * 8 ? i & 0xff : g.int(256),
        last_good_e6: g.u64v(), last_good_slot: lgs, rise_slot64: g.u32v(), tw,
      },
      now,
    };
  };
  const units = [1_000_000n, 1n, 0n, 1_000_000_000_000n, U64_MAX];

  it("depthPushUpdate == depth_push_update (:1464), FULL returned state: source 0..255, same / earlier / later slot, depthSlot 0, u64 edges, seeded (30k with SDK_HEAVY=1)", () => {
    const g = rng(0xd3b7f5n);
    for (let i = 0; i < NP; i++) {
      const { st, now } = genState(g, i);
      const source = i < 256 * 16 ? (i >> 4) & 0xff : g.pick([0, 1, 2, 3, g.int(256)]);
      const nd = g.pick([0n, 1n, g.u64v(), g.u64v()]);
      const seed = g.pick([U64_MAX, 24_999_999_999n, 0n, g.u64v()]);
      const unit = g.pick([...units, g.u64v()]);
      const sdkIn = toSdk(st);
      const legacy = st.tw.bucket_p1 === 0 && st.tw.cur_tokens === 0 && st.tw.prev_tokens === 0 && g.int(2) === 0;
      if (legacy) delete sdkIn.tw; // the SDK's "tw omitted" == Rust's all-zero window
      const a = depthPushUpdate(sdkIn, source, nd, now, seed, unit);
      const r = r_depth_push_update(st, source, nd, now, seed, unit);
      const kind = st.depth_slot === 0n ? "depthSlot-0" : now === st.depth_slot ? "same-slot" : now < st.depth_slot ? "skew" : now - st.depth_slot > 150n ? "later-stale" : "later-fresh";
      record("pushUpdate", `${kind}${source > 2 ? "/src>2" : ""}`, sameState(a, r), () => `in=${fmtState(st)} src=${source} nd=${nd} now=${now} seed=${seed} unit=${unit} legacyTw=${legacy} sdk=${fmtState(a)} rust=${fmtState(r)}`);
      // The input must not be mutated (Rust takes it by value).
      record("pushUpdate", "input-mutated", sdkIn.depthE6 === st.depth_e6 && sdkIn.depthSource === st.depth_source && sdkIn.lastGoodE6 === st.last_good_e6, () => `in=${fmtState(st)}`);
    }
    expect(rows.pushUpdate).toBeGreaterThanOrEqual(NP);
    expectNone("pushUpdate");
  }, 120_000);

  it("push modes null / 0 / 1 / 2: SDK depthPushModeAllowed + depthPushUpdate under a test-side copy of the handler mapping (v16_program.rs:31053-31102), pin byte, full state, seeded (30k with SDK_HEAVY=1)", () => {
    const g = rng(0x9054e0n);
    for (let i = 0; i < N; i++) {
      const { st, now } = genState(g, i);
      const mode = i % 64 === 63 ? 3 : (([null, 0, 1, 2] as const)[i & 3] as number | null);
      const depth = g.pick([0n, 0n, 1n, g.u64v()]);
      const seed = g.pick([U64_MAX, 24_999_999_999n, g.u64v()]);
      const unit = g.pick(units);
      const a = sdk_handler_push(toSdk(st), mode, depth, now, seed, unit);
      const r = r_handler_push(st, mode, depth, now, seed, unit);
      const ok = a === null || typeof a === "string" || r === null || typeof r === "string" ? a === r : sameState(a, r);
      const pinned = (st.depth_source & R_DEX_PINNED) !== 0;
      record("pushMode", `mode-${mode}${pinned ? "/pinned" : ""}`, ok, () => `in=${fmtState(st)} mode=${mode} depth=${depth} now=${now} seed=${seed} unit=${unit} sdk=${fmtState(a)} rust=${fmtState(r)}`);
      record("pushMode", "allowed", depthPushModeAllowed(st.depth_source, mode) === r_depth_push_mode_allowed(st.depth_source, mode), () => `byte=${st.depth_source} mode=${mode}`);
    }
    expect(rows.pushMode).toBeGreaterThanOrEqual(N);
    expectNone("pushMode");
  }, 120_000);

  it("stale-feed liveness: after DEPTH_EVER the cap never reads null and reaches 0 by 64 epochs (both sides)", () => {
    const g = rng(0x11fe5n);
    for (let i = 0; i < N; i++) {
      const lg = g.u64v(), lgs = g.u64v() >> 1n;
      const b = R_EVER | g.int(128);
      const now = lgs + 64n * 9_000n + BigInt(g.int(1_000));
      const a = capDepthE6(b, null, lg, lgs, now, null), r = r_cap_depth_e6(b, null, lg, lgs, now, null);
      record("liveness", "decayed-to-zero", a === 0n && r === 0n, () => `lg=${lg} lgs=${lgs} now=${now} sdk=${a} rust=${r}`);
      const mid = capDepthE6(b, null, lg, lgs, lgs + BigInt(g.int(64 * 9_000)), g.pick([null, g.u64v()]));
      record("liveness", "never-null", mid !== null && mid <= lg, () => `lg=${lg} lgs=${lgs} cap=${mid}`);
    }
    expectNone("liveness");
  }, 120_000);
});
