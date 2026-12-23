import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  ADL_ONE, K_ZERO, K_SCALE, SIDE, STATUS, deriveAdl, marginWithAdlFloor, cloneMkt, clonePfl, DEFAULT_LIQUIDATOR_POLICY, evaluatePortfolio, simTakeoverCredit,
  isDeadLeg, planDeadLegs, planTick, simClearDeadLeg, simClearDeadLegBundle, coreClearsDustLeg, DEFAULT_CODE_PIN, upstream, type MktState, type PflState, type LegState, type LegEval,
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
type DeadOpts = NonNullable<Parameters<typeof planDeadLegs>[3]>;
const A653: DeadOpts = { pin: { rev: "a653dcf" } };   // a Core with #192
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
    expect(isDeadLeg(d.m, d.p.legs[0], A653)).toBe(true);
    const plans = planDeadLegs([d.p], d.mk, SLOT, A653);
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ portfolio: d.p.key, legIndex: 0, side: SIDE.LONG, rawBasis: 300n, action: "clear" });
    expect(plans[0].close.ok).toBe(true);
  });

  it("a leg with close cap >= 1 is not dead (control: raw 1000 closes 2)", () => {
    const c = at(1_000n);
    expect(isDeadLeg(c.m, c.p.legs[0], A653)).toBe(false);
    expect(planDeadLegs([c.p], c.mk, SLOT, A653)).toHaveLength(0);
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
    expect(isDeadLeg(w.m, w.p.legs[0], A653)).toBe(false);
    expect(isDeadLeg(z.m, { side: SIDE.FLAT, rawBasis: 0n }, A653)).toBe(false);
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

// ---- council sdkliq1223-r1: N1 (stale price), N2 (holds, short side, planTick pass 2), N3 (Core pin), N4 (same leg twice)
const E = (m: MktState) => new Map([[m.key, m]]);
const dmkt = (o: Partial<MktState> = {}) => mkt({ oiLong: 5_000n, oiShort: 5_000n, rawBasisLong: 2_000_000n, rawBasisShort: 2_000_000n, adlLong: deriveAdl(5_000n, 2_000_000n), adlShort: deriveAdl(5_000n, 2_000_000n), activeLegs: 10n, ...o });
const bare = (m: MktState, side: number, raw: bigint, o: Partial<LegState> = {}): LegState => ({ index: 0, side, market: m.key, marketId: m.marketId, rawBasis: raw, entryK: K_ZERO, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lastRefreshSlot: SLOT - 100n, lockedMm: 0n, bankruptMark: 0, ...o });
const LOSS = { markPrice: 60n * E6, kLong: K_ZERO - 40n * E6 * K_SCALE };       // a long entered at K_ZERO is 12,000 atoms under water, no capital
const GAIN = { markPrice: 140n * E6, kLong: K_ZERO + 40n * E6 * K_SCALE };       // the same long is 12,000 atoms up
const plan1 = (m: MktState, p: PflState, opts: DeadOpts = A653) => planDeadLegs([p], E(m), SLOT, opts);

describe("N1: no clear that ends a live market on a price liquidation would refuse as stale", () => {
  const old = SLOT - 20_000n;           // limit 9,000
  it("bankrupt cap-0 leg, empty buffer, stale price: held (oracle-stale); fresh price: cleared (and the market winds down)", () => {
    const stale = dmkt({ ...LOSS, lastOracleSlot: old }), fresh = dmkt({ ...LOSS });
    const h = plan1(stale, pfl(0n, [bare(stale, SIDE.LONG, 300n)]));
    expect(h).toHaveLength(1); expect(h[0]).toMatchObject({ action: "hold", reason: "oracle-stale", bankrupt: true });
    expect(h[0].close.settle.windDownTriggered).toBe(true);
    const c = plan1(fresh, pfl(0n, [bare(fresh, SIDE.LONG, 300n)]));
    expect(c[0]).toMatchObject({ action: "clear", reason: "bankrupt" }); expect(c[0].close.settle.windDownTriggered).toBe(true);
  });
  it("stale price but the buffer pays the bad debt, or no bad debt: cleared as before", () => {
    const covered = dmkt({ ...LOSS, lastOracleSlot: old, buffer: E6 }), solvent = dmkt({ lastOracleSlot: old });
    const c = plan1(covered, pfl(0n, [bare(covered, SIDE.LONG, 300n)]));
    expect(c[0]).toMatchObject({ action: "clear", reason: "bankrupt" }); expect(c[0].close.settle.windDownTriggered).toBe(false);
    expect(plan1(solvent, pfl(0n, [bare(solvent, SIDE.LONG, 300n)]))[0]).toMatchObject({ action: "clear", reason: "settled" });
  });
  it("the limit itself is fresh, one slot more is stale", () => {
    const at = (age: bigint) => { const m = dmkt({ ...LOSS, lastOracleSlot: SLOT - age }); return plan1(m, pfl(0n, [bare(m, SIDE.LONG, 300n)]))[0].action; };
    expect(at(9_000n)).toBe("clear"); expect(at(9_001n)).toBe("hold");
  });
  it("a leg on a side with no open interest keeps the vendored answer, stale or not", () => {
    const m = dmkt({ ...LOSS, lastOracleSlot: old, oiLong: 0n, adlLong: ADL_ONE }), p = pfl(0n, [bare(m, SIDE.LONG, 300n)]);
    expect(plan1(m, p)[0]).toMatchObject({ action: "clear", reason: "bankrupt" });
    expect(plan1(m, p)).toEqual(upstream.planDeadLegs([p], E(m), SLOT));
  });
});

describe("N2: the holds, the bundle, the short side, the order", () => {
  it("would-front: a winning dust leg the realized pool cannot back is held; backed, it is cleared", () => {
    const m = dmkt({ ...GAIN }), b = dmkt({ ...GAIN, realizedPool: $(1000) });
    expect(plan1(m, pfl(0n, [bare(m, SIDE.LONG, 300n)]))[0]).toMatchObject({ action: "hold", reason: "would-front" });
    const c = plan1(b, pfl(0n, [bare(b, SIDE.LONG, 300n)]))[0];
    expect(c).toMatchObject({ action: "clear", reason: "settled" }); expect(c.close.settle.fronted).toBe(0n);
  });
  it("bundle: a bankrupt dust leg with a sibling on a loaded market sends the sibling's refresh first; a sibling market that is not loaded holds it (siblings-blocked)", () => {
    const m = dmkt({ ...LOSS }), m2 = mkt({ marketId: 2n, markPrice: 120n * E6, kLong: K_ZERO + 20n * E6 * K_SCALE });
    const sib = leg(m2, SIDE.LONG, E6, { index: 1, entryK: K_ZERO, lockedMm: 0n, cachedMm: 0n, cachedIm: 0n }), p = pfl(0n, [bare(m, SIDE.LONG, 300n), sib]);
    const ok = planDeadLegs([p], new Map([[m.key, m], [m2.key, m2]]), SLOT, A653);
    expect(ok).toHaveLength(1); expect(ok[0]).toMatchObject({ action: "clear", reason: "bankrupt", legIndex: 0 });
    expect(ok[0].siblings).toEqual([{ legIndex: 1, market: m2.key, kind: "refresh" }]);
    const blocked = planDeadLegs([p], E(m), SLOT, A653);
    expect(blocked[0]).toMatchObject({ action: "hold", reason: "siblings-blocked", bankrupt: true }); expect(blocked[0].siblings).toEqual([]);
    expect(blocked[0].detail).toContain("not loaded");
  });
  it("a sibling that cannot pay is probed, not refreshed", () => {
    const m = dmkt({ ...LOSS }), m2 = mkt({ marketId: 2n, markPrice: 120n * E6, kLong: K_ZERO + 20n * E6 * K_SCALE });
    const sib = leg(m2, SIDE.LONG, E6, { index: 1, entryK: K_ZERO + 40n * E6 * K_SCALE, lockedMm: 0n, cachedMm: 0n, cachedIm: 0n });
    const d = planDeadLegs([pfl(0n, [bare(m, SIDE.LONG, 300n), sib])], new Map([[m.key, m], [m2.key, m2]]), SLOT, A653);
    expect(d[0].action).toBe("clear"); expect(d[0].siblings.map((x) => x.kind)).toEqual(["probe"]);
  });
  it("the short side: a short dust leg is dead, planned, and its clear takes the short raw and re-derives the short adl", () => {
    const m = dmkt({ markPrice: 140n * E6, kShort: K_ZERO - 40n * E6 * K_SCALE }), p = pfl(0n, [bare(m, SIDE.SHORT, 300n)]);
    expect(isDeadLeg(m, p.legs[0], A653)).toBe(true);
    const d = plan1(m, p); expect(d[0]).toMatchObject({ action: "clear", reason: "bankrupt", side: SIDE.SHORT });
    const cm = cloneMkt(m), cp = clonePfl(p);
    expect(simClearDeadLeg(cm, cp, cp.legs[0], SLOT).ok).toBe(true);
    expect(cm.oiShort).toBe(5_000n); expect(cm.rawBasisShort).toBe(2_000_000n - 300n); expect(cm.adlShort).toBe(deriveAdl(5_000n, 2_000_000n - 300n));
    expect(cm.rawBasisLong).toBe(2_000_000n); expect(cm.adlLong).toBe(m.adlLong);
  });
  it("order: bankrupt first, then losers, then settled, whatever the input order", () => {
    const mk = (o: Partial<MktState>, cap = 0n) => { const m = dmkt(o); return { m, p: pfl(cap, [bare(m, SIDE.LONG, 300n)]) }; };
    const bankrupt = mk({ ...LOSS, buffer: 0n }), settled = mk({ realizedPool: $(1000) }), loser = mk({ buffer: E6, markPrice: 99n * E6, kLong: K_ZERO - 1n * E6 * K_SCALE }, $(100));
    const all = [settled, loser, bankrupt], markets = new Map(all.map((x) => [x.m.key, x.m]));
    const r = planDeadLegs(all.map((x) => x.p), markets, SLOT, A653);
    expect(r.map((d) => d.portfolio)).toEqual([bankrupt.p.key, loser.p.key, settled.p.key]);
    expect(r.map((d) => d.reason)).toEqual(["bankrupt", "loser", "settled"]);
  });
});

describe("N3: the dust rule is for a Core that has #192", () => {
  const d = () => { const m = dmkt(), p = pfl($(100), [bare(m, SIDE.LONG, 300n)]); return { m, p }; };
  it("coreClearsDustLeg: d8dee78 (the default pin) has not, a653dcf and unknown later revs have", () => {
    expect(coreClearsDustLeg({ rev: "d8dee78" })).toBe(false); expect(coreClearsDustLeg({ rev: "d8dee78abcdef0" })).toBe(false);
    expect(coreClearsDustLeg({ rev: "a653dcf" })).toBe(true); expect(coreClearsDustLeg({ rev: "a653dcf1234567" })).toBe(true); expect(coreClearsDustLeg({ rev: "0123abc" })).toBe(true);
    expect(DEFAULT_CODE_PIN.rev).toBe("d8dee78"); expect(coreClearsDustLeg(DEFAULT_CODE_PIN)).toBe(false);
  });
  it("without a pin, on the d8dee78 pin and with pre192: no plan for a cap-0 leg (op 13 would fail 118); on a653dcf: a clear", () => {
    const { m, p } = d();
    for (const o of [{}, { pin: { rev: "d8dee78" } }, { pre192: true }, { pre192: true, pin: { rev: "a653dcf" } }]) {
      expect(isDeadLeg(m, p.legs[0], o), JSON.stringify(o)).toBe(false); expect(plan1(m, p, o), JSON.stringify(o)).toEqual([]);
    }
    for (const o of [{ pin: { rev: "a653dcf" } }, { pre192: false }, { pre192: false, pin: { rev: "d8dee78" } }]) {
      expect(isDeadLeg(m, p.legs[0], o), JSON.stringify(o)).toBe(true); expect(plan1(m, p, o)[0].action, JSON.stringify(o)).toBe("clear");
    }
  });
  it("a leg on a side with no open interest is planned on both Cores; the plan is the vendored one", () => {
    const m = dmkt({ oiLong: 0n, adlLong: ADL_ONE }), p = pfl($(100), [bare(m, SIDE.LONG, 300n)]);
    for (const o of [{}, { pin: { rev: "d8dee78" } }, A653]) { expect(plan1(m, p, o)).toHaveLength(1); expect(plan1(m, p, o)).toEqual(upstream.planDeadLegs([p], E(m), SLOT)); }
  });
  it("the bundle's close follows the Core as well (a dust leg with a shortfall and a sibling)", () => {
    const m = dmkt({ ...LOSS }), m2 = mkt({ marketId: 2n }), sib = leg(m2, SIDE.LONG, E6, { index: 1, lockedMm: 0n, cachedMm: 0n, cachedIm: 0n });
    const p = pfl(0n, [bare(m, SIDE.LONG, 300n), sib]), mk = new Map([[m.key, m], [m2.key, m2]]);
    expect(planDeadLegs([p], mk, SLOT, { pre192: true })).toEqual([]);
    expect(planDeadLegs([p], mk, SLOT, { pre192: false })[0].action).toBe("clear");
  });
});

describe("N3: the simulations take the Core too", () => {
  it("simClearDeadLegBundle: a dust leg is refused (118) on a core without #192, closed on one with it", () => {
    const m = dmkt(), p = pfl($(100), [bare(m, SIDE.LONG, 300n)]), mk = E(m);
    expect(simClearDeadLegBundle(p, 0, mk, SLOT, { pre192: true }).close).toMatchObject({ ok: false, err: "nonzeroOi" });
    expect(simClearDeadLegBundle(p, 0, mk, SLOT).close.ok).toBe(true);
    expect(simClearDeadLegBundle(p, 0, mk, SLOT, { pre192: false }).close.ok).toBe(true);
  });
});

describe("N4: a leg the tick already sends is not planned again", () => {
  it("skip takes `portfolio:legIndex`; the others are still planned", () => {
    const m = dmkt(), p = pfl($(100), [bare(m, SIDE.LONG, 300n), bare(m, SIDE.LONG, 200n, { index: 1 })]);
    expect(plan1(m, p).map((x) => x.legIndex).sort()).toEqual([0, 1]);
    expect(plan1(m, p, { ...A653, skip: new Set([`${p.key}:0`]) }).map((x) => x.legIndex)).toEqual([1]);
    expect(plan1(m, p, { ...A653, skip: new Set([`other:0`, `${p.key}:7`]) })).toHaveLength(2);
  });
  it("a dust leg that is also liquidatable is on both lists; skipping the liquidation's leg leaves one transaction", () => {
    const m = dmkt({ ...LOSS, buffer: E6 }), p = pfl(0n, [bare(m, SIDE.LONG, 300n)]), mk = E(m);
    const t = planTick(evaluatePortfolio(p, mk, SLOT), mk, { ...DEFAULT_LIQUIDATOR_POLICY, takeover: true });
    expect(t.liquidations.map((x) => `${x.eval.portfolio}:${x.eval.legIndex}`)).toEqual([`${p.key}:0`]);
    expect(plan1(m, p)).toHaveLength(1);
    expect(plan1(m, p, { ...A653, skip: new Set(t.liquidations.map((x) => `${x.eval.portfolio}:${x.eval.legIndex}`)) })).toHaveLength(0);
  });
});

describe("N2: planTick with canRefresh, second pass", () => {
  const a0 = mkt(), a = drop(a0, 20n), mkts = new Map([[a.key, a]]);
  const who = (p: PflState) => (r: { eval: LegEval }) => [r.eval.portfolio === p.key ? "p" : "x", r.eval.legIndex];
  it("repayMarkets are the second pass's: the one leg that would repay is refused, so nothing repays", () => {
    const rep = mkt({ insFronted: $(30), totalPosPnl: $(40) }), repD = drop(rep, 20n), mk = new Map([[repD.key, repD]]);
    const ev = evaluatePortfolio(pfl($(100), [leg(rep, SIDE.LONG, E6, { lockedMm: $(6) })]), mk, SLOT);
    const v = upstream.planTick(ev, mk, DEFAULT_LIQUIDATOR_POLICY);
    expect(v.repayMarkets).toEqual([repD.key]); expect(v.refreshes.map((r) => r.trigger)).toEqual(["repay"]);
    expect(planTick(ev, mk, DEFAULT_LIQUIDATOR_POLICY, () => true).repayMarkets).toEqual([repD.key]);
    const f = planTick(ev, mk, DEFAULT_LIQUIDATOR_POLICY, () => false);
    expect(f.repayMarkets).toEqual([]); expect(f.refreshes).toEqual([]);
  });
  const bk = (o: Partial<LegState> = {}) => leg(a0, SIDE.LONG, E6, { index: 0, lockedMm: $(1), ...o }), lo = () => leg(a0, SIDE.LONG, E6, { index: 1, posPnl: $(100), lockedMm: $(6) });
  const pol = { ...DEFAULT_LIQUIDATOR_POLICY, refreshMinLoss: $(5) };
  it("a portfolio liquidated this tick: its other legs are not refreshed, even when canRefresh lets them", () => {
    const A = pfl($(1), [bk(), lo()]), B = pfl($(100), [leg(a0, SIDE.LONG, E6, { posPnl: $(100), lockedMm: $(6) })]);
    const ev = [A, B].flatMap((p) => evaluatePortfolio(p, mkts, SLOT));
    const alone = upstream.planTick(evaluatePortfolio(pfl($(1), [lo()]), mkts, SLOT), mkts, pol);
    expect(alone.refreshes).toHaveLength(1);                                  // the leg is a candidate when nothing is liquidated
    const v = upstream.planTick(ev, mkts, pol);
    expect(v.liquidations.map((x) => x.eval.portfolio)).toEqual([A.key]);
    expect(v.refreshes.map(who(A))).toEqual([["x", 0]]);
    expect(planTick(ev, mkts, pol, () => true).refreshes.map(who(A))).toEqual([["x", 0]]);
    expect(planTick(ev, mkts, pol, (e) => e.portfolio !== B.key).refreshes).toEqual([]);
  });
  it("the liquidation cap is the first pass's: a deferred liquidation does not shield its portfolio from the refresher", () => {
    const oneLiq = { ...pol, maxLiquidationsPerTick: 1 };
    const A = pfl($(1), [bk(), lo()]), B = pfl($(1), [bk({ lastRefreshSlot: SLOT - 50n }), lo()]);
    const ev = [A, B].flatMap((p) => evaluatePortfolio(p, mkts, SLOT));
    const v = upstream.planTick(ev, mkts, oneLiq);
    expect(v.liquidations).toHaveLength(1); expect(v.skipped.map((x) => x.decision.reason)).toEqual(["per-tick cap"]);
    const liquidated = v.liquidations[0].eval.portfolio, other = liquidated === A.key ? B : A;
    expect(v.refreshes.map((r) => [r.eval.portfolio === other.key, r.eval.legIndex])).toEqual([[true, 1]]);
    const f = planTick(ev, mkts, oneLiq, () => true);
    expect(f.refreshes.map((r) => [r.eval.portfolio === other.key, r.eval.legIndex])).toEqual([[true, 1]]);
    expect(f.liquidations).toEqual(v.liquidations); expect(f.skipped).toEqual(v.skipped);
  });
  it("a refused leg stays visible to the own-winner check of its portfolio: the winner is refreshed as own-near-mm, not own-backed", () => {
    const ra = mkt({ realizedPool: $(1000), totalPosPnl: $(20) }), rb = mkt({ marketId: 2n }), da = drop(ra, 20n), db = drop(rb, 20n), mk = new Map([[da.key, da], [db.key, db]]);
    const P = pfl($(20), [leg(ra, SIDE.SHORT, E6, { index: 0, lockedMm: $(6) }), leg(rb, SIDE.LONG, E6, { index: 1, lockedMm: $(6) })]);
    const p2 = { ...DEFAULT_LIQUIDATOR_POLICY, refreshMinLoss: $(500), ownPortfolios: new Set([P.key]), ownMinGain: $(1) };
    const ev = evaluatePortfolio(P, mk, SLOT);
    expect(upstream.planTick(ev, mk, p2).refreshes.map((r) => [r.eval.legIndex, r.trigger])).toEqual([[0, "own-near-mm"]]);
    expect(planTick(ev, mk, p2, (e) => e.legIndex !== 1).refreshes.map((r) => [r.eval.legIndex, r.trigger])).toEqual([[0, "own-near-mm"]]);
    expect(planTick(ev, mk, p2, (e) => e.legIndex !== 0).refreshes).toEqual([]);          // the refused winner is not planned
  });
});

describe("entries", () => {
  it("the node entry carries the corrected functions; the vendored ones stay on upstream / upstreamFull", () => {
    expect(node.planDeadLegs).toBe(planDeadLegs); expect(node.isDeadLeg).toBe(isDeadLeg); expect(node.planTick).toBe(planTick);
    expect(node.planDeadLegs).not.toBe(upstream.planDeadLegs);
    expect(node.upstreamFull.planTick).toBe(upstream.planTick);
  });
});
