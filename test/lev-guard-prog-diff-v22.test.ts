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
import { writeFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  levBurstDecayV22,
  levGuardLeverageOkV22,
  levGuardMaxFillQV22,
  levGuardMaxPositionQV22,
  levGuardOpenLimitsV22,
  levGuardShortCapOkV22,
  levObservePriceV22,
} from "../src/abi/lev-guard-limits-v22.js";
import type { LevGuardOpenInputV22, LevGuardOpenLimitsV22 } from "../src/abi/lev-guard-limits-v22.js";
import type { LevGuardV22 } from "../src/abi/lev-guard-v22.js";
import * as R from "./lev-guard-prog-ref-v22.js";

const N = 20_000;
const HOUR = R.SLOTS_PER_HOUR;
const DAY = R.SLOTS_PER_DAY;
const HL = R.BURST_HALF_LIFE_SLOTS;
const U32_MAX = 0xffff_ffffn;
const MAX_PRICE = 1_000_000_000_000n; // percolator lib.rs:18 MAX_ORACLE_PRICE
const MAX_POS = 100_000_000_000_000n; // percolator lib.rs:28 MAX_POSITION_ABS_Q

// ── seeded generator ──────────────────────────────────────────────────────────────────────────
function rng(seed: number) {
  let s = seed >>> 0;
  const u32 = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  const big = (bits: number): bigint => {
    let x = 0n;
    for (let i = 0; i < bits; i += 32) x = (x << 32n) | BigInt(u32());
    return x & ((1n << BigInt(bits)) - 1n);
  };
  /** uniform-ish in [0, n] with a log-scale spread, so small and large magnitudes both show up. */
  const upTo = (n: bigint): bigint => {
    if (n <= 0n) return 0n;
    const bits = n.toString(2).length;
    const b = 1 + (u32() % bits);
    const x = big(b);
    return x > n ? x % (n + 1n) : x;
  };
  const chance = (p: number): boolean => u32() / 2 ** 32 < p;
  const pick = <T,>(xs: readonly T[]): T => xs[u32() % xs.length];
  return { u32, big, upTo, chance, pick };
}
type Rng = ReturnType<typeof rng>;

const subSat = (a: bigint, b: bigint): bigint => (a > b ? a - b : 0n);
const pos = (x: bigint): bigint => (x > 0n ? x : 0n);
const neg = (x: bigint): bigint => (x < 0n ? -x : 0n);
const abs = (x: bigint): bigint => (x < 0n ? -x : x);

interface Case {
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
function slotBack(r: Rng, now: bigint, edge: bigint): bigint {
  const d = r.pick([0n, 1n, edge - 1n, edge, edge + 1n, r.upTo(edge * 4n), r.upTo(now)]);
  if (r.chance(0.05)) return now + 1n + r.upTo(1000n); // future-stamped (clock / data fault)
  return subSat(now, d);
}

/** A price `bps` away from `p` (+/-), never below 1. */
function moved(r: Rng, p: bigint): bigint {
  const bps = r.pick([0n, 1n, 999n, 1000n, 1001n, 2999n, 3000n, 3001n, r.upTo(500n), r.upTo(20_000n)]);
  const d = (p * bps) / 10_000n + (r.chance(0.3) ? r.upTo(2n) : 0n);
  const q = r.chance(0.5) ? p + d : p - d;
  return q < 1n ? 1n : q;
}

function genCase(r: Rng): Case {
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
function genBook(r: Rng, c: Case, small = false): { T: bigint; b: bigint; oiL: bigint; oiS: bigint } {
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
function fillOf(bk: { T: bigint; b: bigint; oiL: bigint; oiS: bigint }, s: bigint, eq: bigint | null): R.RefFill {
  const Ta = bk.T + s;
  const ba = bk.b - s;
  return {
    takerBefore: bk.T, takerAfter: Ta, lpBefore: bk.b, lpAfter: ba, takerEq: eq,
    oiLongAfter: bk.oiL - pos(bk.T) + pos(Ta) - pos(bk.b) + pos(ba),
    oiShortAfter: bk.oiS - neg(bk.T) + neg(Ta) - neg(bk.b) + neg(ba),
  };
}

// ── tally ────────────────────────────────────────────────────────────────────────────────────
const counts: Record<string, { cases: number; mismatches: number; examples: string[] }> = {};
function tally(fn: string, ok: boolean, detail: () => string): void {
  const t = (counts[fn] ??= { cases: 0, mismatches: 0, examples: [] });
  t.cases++;
  if (!ok) {
    t.mismatches++;
    if (t.examples.length < 5) t.examples.push(detail());
  }
}
const j = (x: unknown): string => JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
function report(fn: string) {
  const t = counts[fn];
  if (process.env.LEV_PROG_DIFF_OUT) writeFileSync(process.env.LEV_PROG_DIFF_OUT, j(counts, ) + "\n");
  return { fn, cases: t.cases, mismatches: t.mismatches, examples: t.examples };
}

const BAND_NAME = (b: R.AgeBand) => R.BAND_NAMES[b];

describe("lev guard margin path: SDK vs program transcription (20 000 seeded cases per function)", { timeout: 600_000 }, () => {
  it("levBurstDecayV22 = burst_decay (lev_guard_v22.rs:342)", () => {
    const r = rng(0xbd01);
    for (let k = 0; k < N; k++) {
      const peak = r.pick([0n, 1n, U32_MAX, r.upTo(U32_MAX)]);
      const el = r.pick([0n, 1n, HL - 1n, HL, HL + 1n, 31n * HL, 32n * HL - 1n, 32n * HL, (1n << 64n) - 1n, r.upTo(40n * HL), r.upTo(HL)]);
      const want = R.burstDecay(peak, el);
      const got = BigInt(levBurstDecayV22(Number(peak), el));
      tally("levBurstDecayV22", got === want, () => j({ peak, el, got, want }));
    }
    expect(report("levBurstDecayV22")).toMatchObject({ cases: N, mismatches: 0 });
  });

  it("levObservePriceV22 = observe_price (lev_guard_v22.rs:416), incl. u64::MAX prices / slots and sigma null", () => {
    const r = rng(0x0b5e);
    const U64 = R.U64_MAX;
    for (let k = 0; k < N; k++) {
      const top = r.chance(0.15);
      const now = top ? U64 - r.upTo(2n * DAY) : 300_000_000n + r.upTo(100_000_000n);
      const p0 = r.pick([1n, MAX_PRICE, U64, r.upTo(U64), 1_000_000n + r.upTo(1_000_000n)]);
      const b: R.PriceBand = {
        lastPx: r.chance(0.08) ? 0n : moved(r, p0) > U64 ? U64 : moved(r, p0),
        lastSlot: slotBack(r, now, HOUR),
        refPx: r.chance(0.05) ? 0n : p0,
        refSlot: slotBack(r, now, HOUR),
        freezeUntil: r.pick([0n, now, now + 1n, U64, r.upTo(U64)]),
        oracleUntil: r.pick([0n, now, now + 1n, U64, r.upTo(U64)]),
      };
      let px = r.chance(0.05) ? 0n : r.pick([moved(r, b.lastPx || p0), moved(r, b.refPx || p0), U64, 1n]);
      if (px > U64) px = U64;
      const sigma = r.chance(0.3) ? null : r.pick([0n, 1n, U64, U64 / 4n, U64 / 4n + 1n, r.upTo(5_000n), r.upTo(U64)]);
      const [wb, wt] = R.observePrice(b, px, now, sigma);
      const got = levObservePriceV22(b, px, now, sigma);
      if (!top) tally("levObservePriceV22 (slots below u64::MAX - 2 days)", got.trip === wt && j(got.band) === j(wb), () => "");
      tally("levObservePriceV22", got.trip === wt && j(got.band) === j(wb), () => j({ b, px, now, sigma, got, want: { band: wb, trip: wt } }));
    }
    expect(report("levObservePriceV22")).toMatchObject({ cases: N, mismatches: 0 });
  });

  it("levGuardOpenLimitsV22 = lev_trade_post's taker-independent values (v16_program.rs:47908-47970)", () => {
    const r = rng(0x0e11);
    for (let k = 0; k < N; k++) {
      const c = genCase(r);
      const tr = R.refTrace(c.mk);
      const lim = levGuardOpenLimitsV22(c.sdk);
      const wantBlocked = tr.blocked === "guard_required" ? "guard-missing" : tr.blocked === "age_under_6h" ? "age-under-6h" : null;
      let ok = lim.applies && lim.blocked === wantBlocked;
      if (ok && wantBlocked === null) {
        ok = lim.band === BAND_NAME(tr.band) && lim.roundLive === tr.roundLive && lim.frozen === tr.frozen && lim.mOracle === tr.mOracle &&
          BigInt(lim.lEffX100) === tr.lEff && lim.imrBps === tr.imr && lim.nEffQ === tr.nEff &&
          j([lim.overlay!.jDumpBps, lim.overlay!.mIndBps, lim.overlay!.lCapX100, lim.overlay!.nMultBps].map(BigInt)) === j([tr.overlay.j, tr.overlay.m, tr.overlay.l, tr.overlay.n]);
      }
      tally("levGuardOpenLimitsV22", ok, () => j({ mk: c.mk, lim: { ...lim, guard: undefined }, tr }));
    }
    expect(report("levGuardOpenLimitsV22")).toMatchObject({ cases: N, mismatches: 0 });
  });

  it("levGuardLeverageOkV22 = the leverage block (v16_program.rs:47948-47959; vault_lp_v18.rs:344), incl. zero equity", () => {
    const r = rng(0x1e7e);
    for (let k = 0; k < N; k++) {
      const c = genCase(r);
      const tr = R.refTrace(c.mk);
      const lim = levGuardOpenLimitsV22(c.sdk);
      const eq = r.pick([0n, 1n, r.upTo(10n ** 12n), r.upTo(10n ** 22n)]);
      let q = r.pick([0n, 1n, r.upTo(MAX_POS), r.upTo(10n ** 30n)]);
      if (tr.imr !== null && r.chance(0.4)) {
        // land on the edge: the largest q the gate admits, +/- 1
        const edge = (eq * 10_000n * R.POS_SCALE) / tr.imr / c.mk.price;
        q = subSat(edge + r.upTo(R.POS_SCALE), r.upTo(R.POS_SCALE));
      }
      const want = R.refLeverageOk(c.mk, tr, eq, q);
      const got = levGuardLeverageOkV22(lim, eq, q, c.mk.price);
      tally("levGuardLeverageOkV22", got === want, () => j({ eq, q, price: c.mk.price, imr: tr.imr, blocked: tr.blocked, got, want }));
    }
    expect(report("levGuardLeverageOkV22")).toMatchObject({ cases: N, mismatches: 0 });
  });

  it("levGuardMaxPositionQV22 = the largest |after| the leverage block admits (bisection on the monotone Rust gate)", () => {
    const r = rng(0x3a9f);
    for (let k = 0; k < N; k++) {
      const c = genCase(r);
      const tr = R.refTrace(c.mk);
      const lim = levGuardOpenLimitsV22(c.sdk);
      const eq = r.pick([0n, 1n, r.upTo(10n ** 12n), r.upTo(10n ** 22n)]);
      // reference: notional_atoms overflows (refused) above U128_MAX / price, so search [0, that].
      let lo = 0n;
      let hi = R.U128_MAX / c.mk.price;
      if (!R.refLeverageOk(c.mk, tr, eq, 0n)) hi = 0n;
      while (lo < hi) {
        const mid = (lo + hi + 1n) / 2n;
        if (R.refLeverageOk(c.mk, tr, eq, mid)) lo = mid;
        else hi = mid - 1n;
      }
      const got = levGuardMaxPositionQV22(lim, eq, c.mk.price);
      tally("levGuardMaxPositionQV22", got === lo, () => j({ eq, price: c.mk.price, imr: tr.imr, blocked: tr.blocked, got, want: lo }));
    }
    expect(report("levGuardMaxPositionQV22")).toMatchObject({ cases: N, mismatches: 0 });
  });

  it("levGuardShortCapOkV22 = the short block (v16_program.rs:47975-47984) on the post-fill OI", () => {
    const r = rng(0x5c0a);
    for (let k = 0; k < N; k++) {
      const c = genCase(r);
      const bk = genBook(r, c);
      const tr = R.refTrace(c.mk);
      const lim = levGuardOpenLimitsV22(c.sdk);
      const s = -r.pick([0n, 1n, abs(bk.T), abs(bk.T) + 1n, r.upTo(1_000n), r.upTo(MAX_POS)]) * (r.chance(0.9) ? 1n : -1n);
      const want = R.refShortCapOk(c.mk, tr, fillOf(bk, s, null));
      const got = levGuardShortCapOkV22(lim, c.sdk, bk.T, s);
      tally("levGuardShortCapOkV22", got === want, () => j({ bk, s, cM: c.mk.cM, price: c.mk.price, band: tr.band, got, want }));
    }
    expect(report("levGuardShortCapOkV22")).toMatchObject({ cases: N, mismatches: 0 });
  });

  it("levGuardMaxFillQV22 = the largest fill lev_trade_post accepts (size, W1 round, short; leverage excluded)", () => {
    const r = rng(0xf111);
    for (let k = 0; k < N; k++) {
      const c = genCase(r);
      const small = k % 10 === 0; // 2 000 cases small enough to brute-force every fill
      const bk = genBook(r, c, small);
      const tr = R.refTrace(c.mk);
      const lim = levGuardOpenLimitsV22(c.sdk);
      const dir = r.chance(0.5) ? "long" : "short";
      const sg = dir === "long" ? 1n : -1n;
      const acc = (f: bigint): boolean => R.refTradePost(c.mk, fillOf(bk, sg * f, null), tr) === null;
      const F = levGuardMaxFillQV22(lim, c.sdk, dir, bk.T)!;
      // Past this every fill is risk-increasing and grows |LP| beyond max(|LP before|, n_eff): refused.
      const fMax = abs(bk.T) + 2n * abs(bk.b) + tr.nEff + 2n;
      let want: bigint;
      if (small) {
        want = -1n;
        for (let f = fMax; f >= 0n; f--) if (acc(f)) { want = f; break; }
        // and every smaller fill is accepted too (a "max fill" must not hide a refused gap below it)
        let gap = -1n;
        for (let f = 0n; f <= F && gap < 0n; f++) if (!acc(f)) gap = f;
        tally("levGuardMaxFillQV22 [0, F] all accepted (brute-force slice)", gap < 0n, () => j({ dir, bk, F, gap }));
      } else {
        // over-quote: F itself refused; under-quote: a larger accepted fill among the probes.
        const probes = [F + 1n, F + 2n, abs(bk.T), abs(bk.T) + 1n, abs(bk.b), 2n * abs(bk.b), tr.nEff, tr.nEff + abs(bk.b), fMax];
        for (let p = 0; p < 24; p++) probes.push(F + 1n + r.upTo(fMax > F ? fMax - F : 0n));
        want = acc(F) ? F : -1n;
        for (const p of probes) if (p > (want < 0n ? -1n : want) && acc(p)) want = p;
        if (want < 0n) want = -2n; // F refused and nothing found: still a mismatch
      }
      if (F !== want) tally(F > want ? "levGuardMaxFillQV22 over-quote" : "levGuardMaxFillQV22 under-quote", false, () => "");
      tally("levGuardMaxFillQV22", F === want, () => j({ dir, bk, nEff: tr.nEff, roundLive: tr.roundLive, blocked: tr.blocked, F, want }));
    }
    expect(report("levGuardMaxFillQV22")).toMatchObject({ cases: N, mismatches: 0 });
  });
});
