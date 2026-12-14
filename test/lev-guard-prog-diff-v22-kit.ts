/**
 * Differential test: the margin-path leverage guard in src/abi/lev-guard-limits-v22.ts vs a test-only transcription of the program
 * (test/lev-guard-prog-ref-v22.ts, percolator-prog feat/v22-rc23-2026-10-22 @ c7442467, `lev_trade_post` v16_program.rs:47867 and
 * lev_guard_v22.rs). 20 000 seeded cases per function, boundaries forced in: zero equity, max price (engine MAX_ORACLE_PRICE 1e12, and
 * u64::MAX for the price band), frozen band (freeze / breaker edges), young vs mature age bands (every band edge), sigma null.
 *
 * The SDK quotes are judged against what the program ACCEPTS: levGuardMaxFillQV22 against the largest fill `lev_trade_post` admits
 * (size, W1 round and short rules; leverage is levGuardMaxPositionQV22's job), levGuardMaxPositionQV22 against the largest |after| the
 * leverage block admits. Set LEV_PROG_DIFF_OUT=<file> to write the per-function mismatch counts.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import type { LevGuardOpenInputV22, LevGuardOpenLimitsV22 } from "../src/abi/lev-guard-limits-v22.js";
import type { LevGuardV22 } from "../src/abi/lev-guard-v22.js";
import * as R from "./lev-guard-prog-ref-v22.js";

export const N = 20_000;
/**
 * Case count for the five single-function margin-path files (open limits, leverage ok, max position, max fill, short cap): the first
 * 2 000 cases of each file's own seeded stream by default, the full 20 000 with SDK_HEAVY=1. genCase draws each boundary pick (age band
 * edges, zero equity, max price, frozen / breaker edges, missing guard, sigma null) with probability >= 3% per case, so 2 000 cases hit
 * each one dozens of times; the open-limits file asserts that the default run reaches every band and verdict.
 */
export const N_FN = process.env.SDK_HEAVY === "1" ? N : 2_000;
export const HOUR = R.SLOTS_PER_HOUR;
export const DAY = R.SLOTS_PER_DAY;
export const HL = R.BURST_HALF_LIFE_SLOTS;
export const U32_MAX = 0xffff_ffffn;
export const MAX_PRICE = 1_000_000_000_000n; // percolator lib.rs:18 MAX_ORACLE_PRICE
export const MAX_POS = 100_000_000_000_000n; // percolator lib.rs:28 MAX_POSITION_ABS_Q

// ── seeded generator ──────────────────────────────────────────────────────────────────────────
/** n.toString(2).length for n > 0, without the string (and without a bigint-keyed cache, which cost more than it saved). */
export function bitLength(n: bigint): number {
  if (n <= 0xffff_ffffn) return 32 - Math.clz32(Number(n));
  if (n <= 0x1f_ffff_ffff_ffffn) return 64 - Math.clz32(Math.floor(Number(n) / 4294967296)); // exact below 2^53
  let b = 0;
  let m = n;
  while (m > 0xffff_ffffn) {
    m >>= 32n;
    b += 32;
  }
  return b + 32 - Math.clz32(Number(m));
}

export function rng(seed: number) {
  let s = seed >>> 0;
  const u32 = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  // Word-for-word the same stream as the original BigInt loop (checked 1:1 when this was written), minus the BigInt
  // shifts / toString(2) per draw, which were ~80% of the file's run time.
  const big = (bits: number): bigint => {
    if (bits <= 32) {
      const w = u32();
      return BigInt(bits === 32 ? w : w & ((1 << bits) - 1));
    }
    if (bits <= 53) {
      const hi = u32() & ((1 << (bits - 32)) - 1);
      return BigInt(hi * 4294967296 + u32());
    }
    let x = 0n;
    for (let i = 0; i < bits; i += 32) x = (x << 32n) | BigInt(u32());
    return x & ((1n << BigInt(bits)) - 1n);
  };
  /** uniform-ish in [0, n] with a log-scale spread, so small and large magnitudes both show up. */
  const upTo = (n: bigint): bigint => {
    if (n <= 0n) return 0n;
    if (n <= 0xffff_ffffn) {
      const nn = Number(n);
      const b = 1 + (u32() % (32 - Math.clz32(nn)));
      const w = u32();
      const x = b === 32 ? w : w & ((1 << b) - 1);
      return BigInt(x > nn ? x % (nn + 1) : x);
    }
    const x = big(1 + (u32() % bitLength(n)));
    return x > n ? x % (n + 1n) : x;
  };
  const chance = (p: number): boolean => u32() / 2 ** 32 < p;
  const pick = <T,>(xs: readonly T[]): T => xs[u32() % xs.length];
  return { u32, big, upTo, chance, pick };
}
export type Rng = ReturnType<typeof rng>;

export const subSat = (a: bigint, b: bigint): bigint => (a > b ? a - b : 0n);
export const pos = (x: bigint): bigint => (x > 0n ? x : 0n);
export const neg = (x: bigint): bigint => (x < 0n ? -x : 0n);
export const abs = (x: bigint): bigint => (x < 0n ? -x : x);

export interface Case {
  mk: R.RefMarket;
  sdk: LevGuardOpenInputV22;
}

function sdkGuard(g: R.RefGuard): LevGuardV22 {
  return {
    market: PublicKey.default, riskKey: PublicKey.default, t0Slot: g.t0Slot, assetIndex: 0, version: 1, bump: 255, flags: g.flags,
    mintAuthLive: (g.flags & 1) !== 0, freezeAuthLive: (g.flags & 2) !== 0, roundActive: g.roundActive === 1, roundLpLong: false,
    repJDumpBps: Number(g.rep.j), repMIndBps: Number(g.rep.m), repLCapX100: Number(g.rep.l), repNMultBps: Number(g.rep.n), repSlot: g.rep.slot,
    holderDumpBps: Number(g.holderDumpBps), roundKeepBps: 0, touchedN: 0, holderDumpSlot: g.holderDumpSlot, pbLastPx: g.pb.lastPx,
    pbLastSlot: g.pb.lastSlot, pbRefPx: g.pb.refPx, pbRefSlot: g.pb.refSlot, pbFreezeUntil: g.pb.freezeUntil, pbOracleUntil: g.pb.oracleUntil,
    frozenLX100: Number(g.frozenLX100), frozenNQ: g.frozenNQ, navps: 0n, navLastEquity: 0n, navLastIn: 0n, navLastOut: 0n, navPeakCur: 0n,
    navPeakPrev: 0n, navRef: 0n, navBucketStart: 0n, navLastSlot: 0n, roundId: 0n, roundTargetQ: 0n, roundOpenSlot: g.roundOpenSlot,
    burstVarPeakX100: Number(g.burstPeak), burstPeakSlot: g.burstPeakSlot, touchedTags: [],
  };
}

/** A slot near `now`: exactly on / either side of `edge`, or random, or in the future. */
export function slotBack(r: Rng, now: bigint, edge: bigint): bigint {
  const d = r.pick([0n, 1n, edge - 1n, edge, edge + 1n, r.upTo(edge * 4n), r.upTo(now)]);
  if (r.chance(0.05)) return now + 1n + r.upTo(1000n); // future-stamped (clock / data fault)
  return subSat(now, d);
}

/** A price `bps` away from `p` (+/-), never below 1. */
export function moved(r: Rng, p: bigint): bigint {
  const bps = r.pick([0n, 1n, 999n, 1000n, 1001n, 2999n, 3000n, 3001n, r.upTo(500n), r.upTo(20_000n)]);
  const d = (p * bps) / 10_000n + (r.chance(0.3) ? r.upTo(2n) : 0n);
  const q = r.chance(0.5) ? p + d : p - d;
  return q < 1n ? 1n : q;
}

export function genCase(r: Rng): Case {
  const now = 300_000_000n + r.upTo(100_000_000n);
  const age = r.pick([0n, 1n, 53_999n, 54_000n, 54_001n, DAY - 1n, DAY, 7n * DAY - 1n, 7n * DAY, 30n * DAY - 1n, 30n * DAY, r.upTo(60n * DAY), r.upTo(now)]);
  const t0Slot = r.chance(0.03) ? now + 1n + r.upTo(DAY) : now - age;
  const price = r.pick([1n, MAX_PRICE, r.upTo(MAX_PRICE) + 1n, 1_000_000n + r.upTo(1_000_000n)]);
  const p0 = r.chance(0.2) ? r.pick([1n, MAX_PRICE]) : price;
  const varX100 = r.pick([0n, 1n, U32_MAX, r.upTo(U32_MAX), r.upTo(10_000n)]);
  const volHasData = r.chance(0.6);
  const bps = (): bigint => r.pick([0n, 10_000n, 10_001n, r.upTo(10_000n), r.upTo(0xffffn)]);
  const lastPx = r.chance(0.08) ? 0n : moved(r, p0);
  const refPx = r.chance(0.05) ? 0n : moved(r, p0);
  const until = (): bigint => r.pick([0n, now - 1n, now, now + 1n, now + r.upTo(DAY), r.upTo(now)]);
  const g: R.RefGuard = {
    t0Slot,
    flags: r.u32() & 7,
    roundActive: r.chance(0.3) ? 1 : 0,
    roundOpenSlot: slotBack(r, now, HOUR),
    rep: { j: bps(), m: bps(), l: r.pick([0n, 1n, 100n, 200n, 0xffffn, r.upTo(0xffffn)]), n: bps(), slot: r.chance(0.2) ? 0n : slotBack(r, now, r.pick([3n * HOUR, DAY])) },
    holderDumpBps: bps(),
    holderDumpSlot: r.chance(0.4) ? 0n : slotBack(r, now, DAY),
    pb: { lastPx, lastSlot: slotBack(r, now, HOUR), refPx, refSlot: slotBack(r, now, HOUR), freezeUntil: until(), oracleUntil: until() },
    frozenLX100: r.pick([0n, 100n, 200n, 0xffffn, r.upTo(0xffffn)]),
    frozenNQ: r.pick([0n, r.upTo(MAX_POS)]),
    burstPeak: r.pick([0n, U32_MAX, r.upTo(U32_MAX), varX100 * 4n > U32_MAX ? U32_MAX : varX100 * 4n]),
    burstPeakSlot: r.chance(0.05) ? now + 1n + r.upTo(DAY) : subSat(now, r.pick([0n, HL - 1n, HL, 31n * HL, 32n * HL - 1n, 32n * HL, r.upTo(40n * HL)])),
  };
  const targetPrice = r.chance(0.04) ? 0n : moved(r, r.pick([lastPx || p0, refPx || p0]));
  const p1 = r.u32() % 14;
  const mk: R.RefMarket = {
    guard: r.chance(0.04) ? null : g,
    now,
    lNowX100: r.pick([0n, 99n, 100n, 101n, 200n, 0xffffn, 100n + r.upTo(5_000n)]),
    nNowQ: r.pick([0n, r.upTo(MAX_POS)]),
    price,
    targetPrice,
    volHasData,
    volVarX100: varX100,
    mmr: r.pick([0n, 10_000n, r.upTo(2_000n), r.upTo(10_000n)]),
    engineImr: r.pick([0n, 10_000n, 10_001n, r.upTo(10_000n)]),
    lTierX100: r.pick([0n, 100n, 200n, 0xffffn, r.upTo(0xffffn)]),
    collateralDecimalsP1: p1,
    cM: r.pick([0n, r.upTo(10n ** 20n)]),
    permProofRequired: r.chance(0.5),
  };
  const sdk: LevGuardOpenInputV22 = {
    guard: mk.guard ? sdkGuard(mk.guard) : null, guardRequired: true, nowSlot: now, lNowX100: Number(mk.lNowX100), nCapQ: mk.nNowQ, priceE6: price,
    targetPriceE6: targetPrice, volHasData, volVarX100: Number(varX100), mmrBps: mk.mmr, engineImrBps: mk.engineImr, lTierX100: Number(mk.lTierX100),
    collateralDecimals: p1 === 0 ? 6 : p1 - 1, cM: mk.cM, oiEffLongQ: 0n, oiEffShortQ: 0n, lpEffQ: 0n, permProofRequired: mk.permProofRequired,
  };
  return { mk, sdk };
}

/** Engine-consistent book: LP and taker before, side OI before = their legs + everyone else's. */
export function genBook(r: Rng, c: Case, small = false): { T: bigint; b: bigint; oiL: bigint; oiS: bigint } {
  const mag = (): bigint => (small ? r.upTo(300n) : r.pick([0n, 1n, r.upTo(1_000n), r.upTo(MAX_POS)]));
  const sgn = (x: bigint): bigint => (r.chance(0.5) ? -x : x);
  const T = sgn(mag());
  const b = sgn(mag());
  const oiL = pos(T) + pos(b) + mag();
  const oiS = neg(T) + neg(b) + mag();
  c.sdk.lpEffQ = b;
  c.sdk.oiEffLongQ = oiL;
  c.sdk.oiEffShortQ = oiS;
  if (small) c.sdk.nCapQ = c.mk.nNowQ = r.upTo(400n);
  return { T, b, oiL, oiS };
}

/** The fill as the engine leaves it: taker moves by `s`, the LP by `-s`, side OI follows both legs. */
export function fillOf(bk: { T: bigint; b: bigint; oiL: bigint; oiS: bigint }, s: bigint, eq: bigint | null): R.RefFill {
  const Ta = bk.T + s;
  const ba = bk.b - s;
  return {
    takerBefore: bk.T, takerAfter: Ta, lpBefore: bk.b, lpAfter: ba, takerEq: eq,
    oiLongAfter: bk.oiL - pos(bk.T) + pos(Ta) - pos(bk.b) + pos(ba),
    oiShortAfter: bk.oiS - neg(bk.T) + neg(Ta) - neg(bk.b) + neg(ba),
  };
}

// ── tally ────────────────────────────────────────────────────────────────────────────────────
export const counts: Record<string, { cases: number; mismatches: number; examples: string[] }> = {};
export function tally(fn: string, ok: boolean, detail: () => string): void {
  const t = (counts[fn] ??= { cases: 0, mismatches: 0, examples: [] });
  t.cases++;
  if (!ok) {
    t.mismatches++;
    if (t.examples.length < 5) t.examples.push(detail());
  }
}
export const j = (x: unknown): string => JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
export function report(fn: string) {
  const t = counts[fn];
  const out = process.env.LEV_PROG_DIFF_OUT;
  if (out) {
    // the file is split across test files (one per function group); merge so each keeps the others' counts
    let all: Record<string, unknown> = {};
    try { all = JSON.parse(readFileSync(out, "utf8")); } catch { /* first writer */ }
    writeFileSync(out, JSON.stringify({ ...all, ...JSON.parse(j(counts)) }) + "\n");
  }
  return { fn, cases: t.cases, mismatches: t.mismatches, examples: t.examples };
}

export const BAND_NAME = (b: R.AgeBand) => R.BAND_NAMES[b];

