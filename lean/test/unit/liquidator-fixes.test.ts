import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  ADL_ONE, K_ZERO, K_SCALE, SIDE, STATUS, deriveAdl, marginWithAdlFloor, cloneMkt, clonePfl, DEFAULT_LIQUIDATOR_POLICY, evaluatePortfolio, simTakeoverCredit,
  isDeadLeg, planDeadLegs, planTick, simClearDeadLeg, upstream, type MktState, type PflState, type LegState, type LegEval,
} from "../../src/index.js";
import * as node from "../../src/node.js";

// percolator-cli#153 (a cap-0 dust leg is never cleared) and #155 (legs that are backing off fill maxRefreshesPerTick).
// The vendored originals are `upstream.isDeadLeg` / `upstream.planDeadLegs` / `upstream.planTick`.
const E6 = 1_000_000n, SLOT = 1_000_000n;
const $ = (n: number) => BigInt(Math.round(n * 1e6));
const key = () => Keypair.generate().publicKey.toBase58();
const mkt = (o: Partial<MktState> = {}): MktState => ({
  key: key(), marketId: 1n, status: STATUS.ACTIVE, markPrice: 100n * E6, lastOracleSlot: SLOT - 10n, maxStaleness: 9000n, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n,
  maxMoveBps: 100n, minMm: 0n, maxFrontBps: 2500n, realizedPool: 0n, insurance: $(50), insFronted: 0n, totalPosPnl: 0n, oiLong: E6, oiShort: E6, rawBasisLong: E6, rawBasisShort: E6,
  adlLong: ADL_ONE, adlShort: ADL_ONE, kLong: K_ZERO, kShort: K_ZERO, activeLegs: 2n, buffer: 0n, cumFronted: 0n, cumRepaid: 0n, cumBadDebtPaid: 0n, ...o });
const leg = (m: MktState, side: number, raw = E6, o: Partial<LegState> = {}): LegState => {
  const mm = marginWithAdlFloor(raw, 1n, 1n, m.markPrice, m.mmBps, m.minMm), im = marginWithAdlFloor(raw, 1n, 1n, m.markPrice, m.imBps, m.minMm);
  return { index: 0, side, market: m.key, marketId: m.marketId, rawBasis: raw, entryK: side === SIDE.LONG ? m.kLong : m.kShort, posPnl: 0n, cachedMm: mm, cachedIm: im, lastRefreshSlot: SLOT - 100n, lockedMm: mm, bankruptMark: 0, ...o };
};
const pfl = (capital: bigint, legs: LegState[]): PflState => ({ key: key(), owner: key(), dex: key(), capital, totalMm: legs.reduce((a, l) => a + l.cachedMm, 0n), totalLockedMm: legs.reduce((a, l) => a + l.lockedMm, 0n),
  totalIm: legs.reduce((a, l) => a + l.cachedIm, 0n), legs });
const drop = (m0: MktState, usd: bigint) => { const m = cloneMkt(m0); m.markPrice -= usd * E6; m.kLong -= usd * E6 * K_SCALE; m.kShort += usd * E6 * K_SCALE; return m; };

describe("isDeadLeg / planDeadLegs: a cap-0 dust leg (percolator-cli#153)", () => {
  // raw 300 on a side with 2,500 open interest and 1,000,000 raw: close cap floor(300 * 2500 / 1e6) = 0
  const at = (raw: bigint, o: Partial<MktState> = {}) => {
    const m = mkt({ oiLong: 2_500n, oiShort: 2_500n, adlLong: deriveAdl(2_500n, E6), adlShort: deriveAdl(2_500n, E6), minMm: E6, ...o });
    return { m, p: pfl($(100), [leg(m, SIDE.LONG, raw)]), mk: new Map([[m.key, m]]) };
  };

  it("the dust leg is a dead leg and gets a clear plan; the vendored planner plans nothing", () => {
    const d = at(300n);
    expect(upstream.planDeadLegs([d.p], d.mk, SLOT)).toHaveLength(0);
    expect(isDeadLeg(d.m, d.p.legs[0])).toBe(true);
    const plans = planDeadLegs([d.p], d.mk, SLOT);
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ portfolio: d.p.key, legIndex: 0, side: SIDE.LONG, rawBasis: 300n, action: "clear" });
    expect(plans[0].close.ok).toBe(true);
  });

  it("a leg with close cap >= 1 is not dead (control: raw 1000 closes 2)", () => {
    const c = at(1_000n);
    expect(isDeadLeg(c.m, c.p.legs[0])).toBe(false);
    expect(planDeadLegs([c.p], c.mk, SLOT)).toHaveLength(0);
  });

  it("the clear takes the dust off the side, keeps oi, re-derives adl, and lets the other side be taken over into the portfolio", () => {
    const d = at(300n);
    const cm = cloneMkt(d.m), cp = clonePfl(d.p);
    const before = simTakeoverCredit(cloneMkt(d.m), clonePfl(d.p), SIDE.SHORT, 1_000n, SLOT, d.mk);
    expect(before.err).toBe("invalidSide");
    const r = simClearDeadLeg(cm, cp, cp.legs[0], SLOT);
    expect(r.ok).toBe(true);
    expect(cm.oiLong).toBe(2_500n); expect(cm.rawBasisLong).toBe(E6 - 300n); expect(cm.adlLong).toBe(deriveAdl(2_500n, E6 - 300n));
    expect(cp.legs[0].side).toBe(SIDE.FLAT);
    const after = simTakeoverCredit(cm, cp, SIDE.SHORT, 1_000n, SLOT, new Map([[cm.key, cm]]));
    expect(after.err).not.toBe("invalidSide");
  });

  it("the core before #192 refused it (118); a cap >= 1 leg is refused by both", () => {
    const d = at(300n), c = at(1_000n);
    expect(simClearDeadLeg(cloneMkt(d.m), clonePfl(d.p), clonePfl(d.p).legs[0], SLOT, { pre192: true }).err).toBe("nonzeroOi");
    const cp = clonePfl(c.p);
    expect(simClearDeadLeg(cloneMkt(c.m), cp, cp.legs[0], SLOT).err).toBe("nonzeroOi");
  });

  it("unchanged: oi 0 on the side is dead, WINDDOWN / flat / no-oi-elsewhere legs are not; oi-0 plans equal the vendored ones", () => {
    const z = at(E6, { oiLong: 0n, adlLong: ADL_ONE });
    expect(isDeadLeg(z.m, z.p.legs[0])).toBe(true);
    expect(planDeadLegs([z.p], z.mk, SLOT)).toEqual(upstream.planDeadLegs([z.p], z.mk, SLOT));
    expect(planDeadLegs([z.p], z.mk, SLOT)).toHaveLength(1);
    const w = at(300n, { status: STATUS.WINDDOWN });
    expect(isDeadLeg(w.m, w.p.legs[0])).toBe(false);
    expect(isDeadLeg(z.m, { side: SIDE.FLAT, rawBasis: 0n })).toBe(false);
  });
});

describe("planTick canRefresh: legs that are backing off use no refresh slot (percolator-cli#155)", () => {
  const a0 = mkt(), a = drop(a0, 20n), mkts = new Map([[a.key, a]]);
  const losing = (i: number) => pfl($(200), [leg(a0, SIDE.LONG, E6, { posPnl: $(100), lockedMm: $(6), lastRefreshSlot: SLOT - 10_000n + BigInt(i) })]);
  const pol = { ...DEFAULT_LIQUIDATOR_POLICY, refreshMinLoss: $(5) };
  const evalAll = (ps: PflState[], m = mkts) => ps.flatMap((p) => evaluatePortfolio(p, m, SLOT));

  it("12 failing legs older than Alice's: vendored planTick takes the 12 and not Alice; with canRefresh Alice is planned", () => {
    const old12 = Array.from({ length: pol.maxRefreshesPerTick }, (_, i) => losing(i));
    const alice = pfl($(200), [leg(a0, SIDE.LONG, E6, { posPnl: $(100), lockedMm: $(6), lastRefreshSlot: SLOT - 50n })]);
    const evals = evalAll([...old12, alice]);
    const backingOff = new Set(old12.map((p) => p.key));
    const plain = upstream.planTick(evals, mkts, pol);
    expect(plain.refreshes.map((r) => r.eval.portfolio)).not.toContain(alice.key);
    expect(plain.refreshes.every((r) => backingOff.has(r.eval.portfolio))).toBe(true);
    const fixed = planTick(evals, mkts, pol, (e) => !backingOff.has(e.portfolio));
    expect(fixed.refreshes.map((r) => r.eval.portfolio)).toEqual([alice.key]);
  });

  it("the cap still holds for the legs that can be served", () => {
    const ps = Array.from({ length: 20 }, (_, i) => losing(i)), skip = new Set(ps.slice(0, 5).map((p) => p.key));
    const r = planTick(evalAll(ps), mkts, pol, (e) => !skip.has(e.portfolio)).refreshes.map((x) => x.eval.portfolio);
    expect(r).toEqual(ps.slice(5, 5 + pol.maxRefreshesPerTick).map((p) => p.key));
  });

  it("without canRefresh, or with one that is always true, the plan equals the vendored plan (refreshes, repay markets, liquidations, skipped)", () => {
    const rep = mkt({ marketId: 2n, insFronted: $(30), totalPosPnl: $(40) }), repD = drop(rep, 20n);
    const mk2 = new Map([[a.key, a], [repD.key, repD]]);
    const own = pfl($(200), [leg(a0, SIDE.LONG, E6, { index: 0, posPnl: $(100), lockedMm: $(6) }), leg(a0, SIDE.LONG, E6, { index: 1, posPnl: $(5), lockedMm: $(6) })]);
    const bankrupt = pfl($(1), [leg(a0, SIDE.LONG, E6, { lockedMm: $(1) })]);
    const fw = pfl($(100), [leg(a0, SIDE.LONG, E6, { lockedMm: $(6) })]);
    const ps = [...Array.from({ length: 15 }, (_, i) => losing(i)), pfl($(100), [leg(rep, SIDE.LONG, E6, { lockedMm: $(6) })]), own, bankrupt, fw];
    const p2 = { ...pol, firewallBps: 2_500n, ownPortfolios: new Set([own.key]) };
    const evals = evalAll(ps, mk2);
    const v = upstream.planTick(evals, mk2, p2);
    expect(planTick(evals, mk2, p2)).toEqual(v);
    expect(planTick(evals, mk2, p2, () => true)).toEqual(v);
    expect(v.refreshes.length).toBeGreaterThan(0);
  });

  it("canRefresh does not change what is liquidated, skipped or at risk", () => {
    const bankrupt = pfl($(1), [leg(a0, SIDE.LONG, E6, { lockedMm: $(1) })]);
    const evals = evalAll([bankrupt, ...Array.from({ length: 4 }, (_, i) => losing(i))]);
    const v = upstream.planTick(evals, mkts, pol), f = planTick(evals, mkts, pol, () => false);
    expect(f.liquidations).toEqual(v.liquidations); expect(f.skipped).toEqual(v.skipped); expect(f.atRisk).toBe(v.atRisk);
    expect(f.refreshes).toHaveLength(0);
  });

  it("a portfolio with a liquidation this tick is still left alone by the refresher, whatever canRefresh says of it", () => {
    const sib = pfl($(1), [leg(a0, SIDE.LONG, E6, { index: 0, lockedMm: $(1) }), leg(a0, SIDE.LONG, E6, { index: 1, lockedMm: $(6), lastRefreshSlot: SLOT - 20_000n })]);
    const other = losing(0), evals = evalAll([sib, other]);
    const v = upstream.planTick(evals, mkts, pol);
    expect(v.liquidations.map((x) => x.eval.portfolio)).toEqual([sib.key]);
    expect(v.refreshes.map((r) => r.eval.portfolio)).toEqual([other.key]);
    expect(planTick(evals, mkts, pol, () => true).refreshes.map((r) => r.eval.portfolio)).toEqual([other.key]);
    expect(planTick(evals, mkts, pol, (e: LegEval) => e.portfolio !== other.key).refreshes).toHaveLength(0);
  });
});

describe("entries", () => {
  it("the node entry carries the corrected functions; the vendored ones stay on upstream / upstreamFull", () => {
    expect(node.planDeadLegs).toBe(planDeadLegs); expect(node.isDeadLeg).toBe(isDeadLeg); expect(node.planTick).toBe(planTick);
    expect(node.planDeadLegs).not.toBe(upstream.planDeadLegs);
    expect(node.upstreamFull.planTick).toBe(upstream.planTick);
  });
});
