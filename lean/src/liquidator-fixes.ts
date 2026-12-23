/**
 * SDK-side corrections to the vendored percolator-cli liquidator (vendor/ is byte-pinned and may not be edited: `pnpm vendor:check`).
 * Each correction replaces the vendored export of the same name on the node and browser entries; the vendored original stays on
 * `upstreamFull`. When upstream fixes the same thing and the pin moves, delete the piece here (the tests say what it must keep doing).
 *
 *  aeyakovenko/percolator-cli#153  isDeadLeg / planDeadLegs: a leg whose close cap is 0 on a side that still has open interest (the rest
 *      a partial ADL leaves, percolator-lean#192 / a653dcf) is a dead leg too: no trade can close it, Core clears it with op 13. The pinned
 *      copy asks only for side oi == 0, so the keeper never clears it, and the other side cannot be taken over into that portfolio.
 *      The pinned op 13 model (`simWindDownCloseLeg`, 118 whenever the side has open interest) predates #192, so `simClearDeadLeg` /
 *      `simClearDeadLegBundle` below carry the #192 rule; planDeadLegs uses them. The vendored wind-down planner is not touched.
 *  aeyakovenko/percolator-cli#155  planTick: `maxRefreshesPerTick` counted legs the caller cannot refresh right now (their refresh keeps
 *      failing and they are backing off), so `max` such legs starve every other refresh, tick after tick. `planTick` here takes
 *      `canRefresh`: a leg it refuses uses no slot (the same idea as upstream's `canServe` for liquidations, #151).
 *
 * #154 (a used-up refresh budget returns out of the whole refresh loop) is in percolator-cli's scripts/_lean-liquidator.ts, which is not
 * vendored here: nothing to correct in this package.
 */
import { SIDE, STATUS } from "../vendor/percolator-cli/lean/constants.js";
import { deriveAdl, legCloseCapExact } from "../vendor/percolator-cli/lean/core-math.js";
import {
  clonePfl, cloneMkt, openLegStates, planTick as vendoredPlanTick, probeWouldPass, simSettleLeg, simSyncLegMargins, unsettledPnl,
  type DeadLegPlan, type LegEval, type LegState, type LiquidatorPolicy, type MktState, type PflState, type SiblingStep, type TickPlan,
  type WindDownCloseSim,
} from "../vendor/percolator-cli/lean/liquidator.js";

const sideOi = (m: Pick<MktState, "oiLong" | "oiShort">, side: number): bigint => (side === SIDE.LONG ? m.oiLong : m.oiShort);
const sideRaw = (m: Pick<MktState, "rawBasisLong" | "rawBasisShort">, side: number): bigint => (side === SIDE.LONG ? m.rawBasisLong : m.rawBasisShort);

/**
 * A leg that nothing can reduce any more, whose only exit is op 13 ClearDeadLeg: open on an ACTIVE market and either its side has no open
 * interest, or (a653dcf, #192) its close cap floor(rawBasis * oi / rawSide) is 0 although the side still has open interest.
 */
export const isDeadLeg = (
  m: Pick<MktState, "status" | "oiLong" | "oiShort" | "rawBasisLong" | "rawBasisShort">,
  l: Pick<LegState, "side" | "rawBasis">,
): boolean => {
  if (m.status !== STATUS.ACTIVE || l.side === SIDE.FLAT || l.rawBasis <= 0n) return false;
  const oi = sideOi(m, l.side);
  return oi === 0n || legCloseCapExact(l.rawBasis, oi, sideRaw(m, l.side)) === 0n;
};

/**
 * handleClearDeadLeg with the a653dcf (#192) rule. MUTATES m, p and leg when ok. Same as the pinned simWindDownCloseLeg except ACTIVE with
 * side oi > 0: allowed when the leg's close cap is 0 (oi is kept, rawBasis drops, the side's adl is re-derived), 118 otherwise.
 * `pre192` = the core before #192 (oi must be 0).
 */
export function simClearDeadLeg(m: MktState, p: PflState, leg: LegState, curSlot: bigint, opts: { pre192?: boolean } = {}): WindDownCloseSim {
  const fail = (err: WindDownCloseSim["err"]): WindDownCloseSim => ({ ok: false, err, oiClosed: 0n,
    settle: { ok: true, gain: 0n, loss: 0n, badDebt: 0n, shortfall: 0n, repaid: 0n, fronted: 0n, realized: 0n, bufferPaid: 0n, windDownTriggered: false, frontUnpaid: 0n } });
  if (m.status !== STATUS.ACTIVE && m.status !== STATUS.WINDDOWN) return fail("invalidStatus");
  const wd = m.status === STATUS.WINDDOWN;
  if (leg.side === SIDE.FLAT || leg.rawBasis === 0n) return fail("invalidSide");
  const long = leg.side === SIDE.LONG, oi = long ? m.oiLong : m.oiShort, raw = long ? m.rawBasisLong : m.rawBasisShort, rawB = leg.rawBasis;
  if (!wd && oi !== 0n && (opts.pre192 || legCloseCapExact(rawB, oi, raw) !== 0n)) return fail("nonzeroOi");
  if (rawB > raw) return fail("invalidParams");
  const settle = simSettleLeg(m, p, leg, curSlot, true);
  const oiRed = !wd || oi === 0n || raw === 0n ? 0n : rawB === raw ? oi : (rawB * oi) / raw;
  if (long) { m.oiLong = oi - oiRed; m.rawBasisLong = raw - rawB; m.adlLong = deriveAdl(m.oiLong, m.rawBasisLong); }
  else { m.oiShort = oi - oiRed; m.rawBasisShort = raw - rawB; m.adlShort = deriveAdl(m.oiShort, m.rawBasisShort); }
  leg.side = SIDE.FLAT; leg.rawBasis = 0n;
  if (m.activeLegs > 0n) m.activeLegs -= 1n;
  simSyncLegMargins(m, p, leg, curSlot);
  return { ok: true, settle, oiClosed: oiRed };
}

/** The pinned simWindDownCloseBundle with `simClearDeadLeg` as the close: siblings are refreshed / probed first, then the clear. Mutates nothing. */
export function simClearDeadLegBundle(pfl: PflState, legIndex: number, markets: ReadonlyMap<string, MktState>, curSlot: bigint):
  { siblings: SiblingStep[]; blocked?: string; close: WindDownCloseSim; needsSiblings: boolean; portfolio: PflState; market: MktState } {
  const p = clonePfl(pfl);
  const mk = new Map<string, MktState>();
  const mktOf = (key: string) => { let x = mk.get(key); if (!x) { const s = markets.get(key); if (!s) return null; x = cloneMkt(s); mk.set(key, x); } return x; };
  const target = p.legs.find((l) => l.index === legIndex);
  if (!target) throw new Error(`simClearDeadLegBundle: no leg slot ${legIndex}`);
  const tm = mktOf(target.market);
  if (!tm) throw new Error(`simClearDeadLegBundle: market ${target.market} not loaded`);
  const siblings: SiblingStep[] = [];
  let blocked: string | undefined;
  const sib = openLegStates(p).filter((l) => l.index !== legIndex);
  const rank = (l: LegState) => { const sm = markets.get(l.market); if (!sm) return 1; const u = unsettledPnl(sm, l); return u > 0n ? 0 : u < 0n ? 2 : 1; };
  const ordered = sib.map((l, i) => ({ l, i, r: rank(l) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.l);
  const deferred: LegState[] = [];
  for (const l of ordered) {
    const sm = mktOf(l.market);
    if (!sm) { blocked = `sibling leg ${l.index} is on a market that is not loaded (${l.market})`; continue; }
    if (sm.status !== STATUS.ACTIVE && sm.status !== STATUS.WINDDOWN) { blocked = `sibling leg ${l.index} is on a ${sm.status === STATUS.RESOLVED ? "resolved" : "tombstoned"} market: RefreshLeg is not possible`; continue; }
    const res = simSettleLeg(sm, p, l, curSlot, false);
    if (res.ok) siblings.push({ legIndex: l.index, market: l.market, kind: "refresh" }); else deferred.push(l);
  }
  for (const l of deferred) {
    const sm = mktOf(l.market)!;
    if (probeWouldPass(sm, p, l)) { siblings.push({ legIndex: l.index, market: l.market, kind: "probe" }); l.lastRefreshSlot = curSlot; l.bankruptMark = 1; }
    else {
      const res = simSettleLeg(sm, p, l, curSlot, false);
      if (res.ok) siblings.push({ legIndex: l.index, market: l.market, kind: "refresh" });
      else blocked = `sibling leg ${l.index} can be neither refreshed nor probed`;
    }
  }
  const close = simClearDeadLeg(tm, p, target, curSlot);
  const needsSiblings = close.ok && close.settle.shortfall > 0n && sib.length > 0;
  if (needsSiblings && !blocked) for (const s of siblings.filter((x) => x.kind === "probe")) {
    const l = p.legs.find((x) => x.index === s.legIndex)!;
    if (!probeWouldPass(mktOf(l.market)!, p, l)) blocked = `sibling leg ${l.index} stops being bankrupt once the target is settled (its probe would fail the live check)`;
  }
  return { portfolio: p, market: tm, siblings, blocked, close, needsSiblings };
}

/** op 13 ClearDeadLeg for every dead leg (`isDeadLeg`, with the cap-0 dust leg) of the given portfolios. Same plan shape and order as the vendored planDeadLegs. Pure. */
export function planDeadLegs(pfls: readonly PflState[], markets: ReadonlyMap<string, MktState>, curSlot: bigint): DeadLegPlan[] {
  const out: DeadLegPlan[] = [];
  for (const p of pfls) for (const l of p.legs) {
    const m = markets.get(l.market);
    if (!m || !isDeadLeg(m, l)) continue;
    const base = { portfolio: p.key, legIndex: l.index, market: l.market, side: l.side, rawBasis: l.rawBasis, pnl: unsettledPnl(m, l) };
    const cp = clonePfl(p), alone = simClearDeadLeg(cloneMkt(m), cp, cp.legs.find((x) => x.index === l.index)!, curSlot);
    let close = alone, siblings: SiblingStep[] = [], blocked: string | undefined;
    if (alone.ok && alone.settle.shortfall > 0n && openLegStates(p).length > 1) {
      const b = simClearDeadLegBundle(p, l.index, markets, curSlot);
      close = b.close; siblings = b.siblings; blocked = b.needsSiblings ? b.blocked : undefined;
    }
    const bankrupt = close.ok && close.settle.shortfall > 0n;
    const item = (action: DeadLegPlan["action"], reason: string, detail: string): DeadLegPlan => ({ ...base, action, reason, detail, bankrupt, siblings: action === "clear" ? siblings : [], close });
    if (!close.ok) out.push(item("hold", close.err ?? "n/a", `ClearDeadLeg would fail ${close.err}`));
    else if (close.settle.fronted > 0n) out.push(item("hold", "would-front", `the settlement would front ${close.settle.fronted} atoms of insurance to this winner: held until the realized pool backs the gain`));
    else if (blocked) out.push(item("hold", "siblings-blocked", `the close leaves a shortfall and the portfolio's other legs cannot all be refreshed: ${blocked}`));
    else out.push(item("clear", bankrupt ? "bankrupt" : base.pnl < 0n ? "loser" : "settled",
      bankrupt ? `bad debt ${close.settle.shortfall} (the buffer pays ${close.settle.bufferPaid}${close.settle.windDownTriggered ? ": EMPTY, the market goes into WINDDOWN" : ""})` : `settles ${base.pnl} atoms of unsettled PnL, nothing fronted`));
  }
  const rank = (d: DeadLegPlan) => (d.bankrupt ? 0 : d.pnl < 0n ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || (a.pnl < b.pnl ? -1 : a.pnl > b.pnl ? 1 : 0));
}

/**
 * The vendored planTick plus `canRefresh(eval)`: false = the caller cannot send this leg's refresh now (it is backing off, its simulation
 * keeps failing): such a leg uses no slot of `maxRefreshesPerTick` and is never planned. Liquidations, `skipped`, `atRisk` are exactly
 * the vendored ones. Without `canRefresh` (or when it is always true) the result equals the vendored planTick.
 *
 * Two passes: the vendored planTick on all legs gives the liquidations; the refreshes come from a second pass over the portfolios that
 * pass left alone, in which a refused leg is `refreshOk: false` (a candidate never; it stays visible to the own-winner sibling check).
 */
export function planTick(evals: readonly LegEval[], markets: ReadonlyMap<string, MktState>, pol: LiquidatorPolicy, canRefresh?: (e: LegEval) => boolean): TickPlan {
  const plan = vendoredPlanTick(evals, markets, pol);
  if (!canRefresh) return plan;
  const liqPfls = new Set(plan.liquidations.map((x) => x.eval.portfolio));
  const second = evals.filter((e) => !liqPfls.has(e.portfolio)).map((e) => (canRefresh(e) || !e.refreshOk ? e : { ...e, refreshOk: false }));
  const r = vendoredPlanTick(second, markets, { ...pol, maxLiquidationsPerTick: 0 });
  return { ...plan, refreshes: r.refreshes, repayMarkets: r.repayMarkets };
}
