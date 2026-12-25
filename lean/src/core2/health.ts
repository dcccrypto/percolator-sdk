/**
 * What a client shows about a portfolio: each position's size, pnl and margins, the account's figures after a refresh,
 * whether it can be taken over or is broke, the liquidation price, and how much can be withdrawn.
 */
import type { PublicKey } from "@solana/web3.js";
import type { Leg, Market, Portfolio } from "./accounts.js";
import { POS_SCALE, K_SCALE, SIDE, STATUS } from "./constants.js";
import { min, excess, plus, mulDivCeil, mulDivFloor } from "./u64.js";
import * as M from "./math.js";
import { maxPriceOf, moveCounters } from "./oracle.js";
import { attempt, sideOfMarket, keepsUnpaid, simulateRefresh, termsOf, type Markets } from "./simulate.js";

const PNL_DEN = POS_SCALE * K_SCALE;

/** not yet booked profit (+, rounded down) or loss (-, rounded up) of a position at the market's present price */
export function unsettledPnl(market: Pick<Market, "kLong" | "kShort">, leg: Pick<Leg, "side" | "rawBasis" | "entryK">): bigint {
  if (leg.side === SIDE.FLAT || leg.rawBasis === 0n) return 0n;
  const k = leg.side === SIDE.LONG ? market.kLong : market.kShort;
  return k >= leg.entryK ? (leg.rawBasis * (k - leg.entryK)) / PNL_DEN : -((leg.rawBasis * (leg.entryK - k) + PNL_DEN - 1n) / PNL_DEN);
}
type SideTotals = Pick<Market, "oiLong" | "oiShort" | "rawBasisLong" | "rawBasisShort">;
const totals = (m: SideTotals, side: number) =>
  side === SIDE.LONG ? { contracts: m.oiLong, units: m.rawBasisLong } : { contracts: m.oiShort, units: m.rawBasisShort };
/** contracts (POS_SCALE units of the asset) a position stands for, rounded up: the size to show */
export function legEffQty(market: SideTotals, leg: Pick<Leg, "side" | "rawBasis">): bigint {
  if (leg.side === SIDE.FLAT) return 0n;
  return M.contractsOf({ k: 0n, ...totals(market, leg.side) }, leg.rawBasis);
}
/** value of the position at the mark, rounded up */
export const legNotional = (market: SideTotals & Pick<Market, "markPrice">, leg: Pick<Leg, "side" | "rawBasis">): bigint =>
  mulDivCeil(legEffQty(market, leg), market.markPrice, POS_SCALE);
/** the largest quantity a trade can close of a position (rounded down) */
export function legCloseCapU64(rawBasis: bigint, oiSide: bigint, rawBasisSide: bigint): bigint {
  if (rawBasis === 0n || oiSide === 0n || rawBasisSide === 0n) return 0n;
  return rawBasisSide <= oiSide ? min(rawBasis, oiSide) : min(mulDivFloor(rawBasis, oiSide, rawBasisSide), oiSide);
}

export interface LegHealth {
  market: PublicKey; marketId: bigint; side: "long" | "short" | "flat";
  /** contracts shown (rounded up) and the most a trade can close (rounded down) */
  size: bigint; closeSize: bigint; notional: bigint;
  unsettledPnl: bigint;
  /** the gain that a refresh leaves unpaid, at face value (a resolved market pays `claimable` of it) */
  unpaid: bigint;
  /** profit and loss of the position, booked and not booked; on a resolved market a gain counts as what ClaimResolved pays for it, on a tombstoned one as nothing */
  pnl: bigint;
  /** `unpaid` and `locked`, like `free`, `locked` and `state` of the whole account, are as a refresh would leave them (as stored, if it is refused): added up they
   *  count nothing twice. The rest is as stored now */
  maintenanceMargin: bigint; initialMargin: bigint; locked: bigint;
  status: number; priceIsYoung: boolean;
  /** somebody may take this position over now (Op 15) */
  takeoverAllowed: boolean;
}
export interface PortfolioHealth {
  legs: LegHealth[];
  /** the account's money as it is stored plus the `pnl` of every position; can be negative. Gains that the market has not paid (`unpaid`, `unsettledPnl`) are in it, although they
   *  open nothing and cannot be taken out, and a market that winds down may pay less of them: show `withdrawable` as what can be taken out */
  equity: bigint;
  maintenanceMargin: bigint; initialMargin: bigint;
  /** free and locked money as a refresh would leave them (as stored, if a refresh is refused) */
  free: bigint; locked: bigint;
  /** owes more than it has free: only LiquidatePortfolio (Op 12) helps */
  broke: boolean;
  state: "healthy" | "belowMaintenance" | "takeover" | "broke";
}

const marketOf = (markets: Markets, k: PublicKey): Market => {
  const m = markets.get(k.toBase58());
  if (!m) throw new Error(`market ${k.toBase58()} was not given`);
  return m;
};
const isYoung = (m: Market, slot: bigint) => M.young(m.markPrice, slot, m.lastOracleSlot, m.maxStaleness);
/** may anybody take this leg over? `after`: its portfolio, refreshed */
const isEligible = (after: Portfolio, l: Portfolio["legs"][number], m: Market, slot: bigint, gains: bigint) =>
  l.side !== SIDE.FLAT && m.status === STATUS.ACTIVE && isYoung(m, slot) && M.worth(sideOfMarket(m, l.side), l.rawBasis) > 0n &&
  M.takeoverAllowed(after.capital, after.totalLockedMm, after.totalMm, { lock: l.lockedMm, mm: l.cachedMm, unpaid: l.posPnl }, gains);

export function portfolioHealth(p: Portfolio, markets: Markets, slot: bigint): PortfolioHealth {
  const r = simulateRefresh(p, markets, slot);
  const broke = !r.ok && r.code === 107;
  if (!r.ok && !broke) throw new Error(`refresh cannot be simulated: ${r.reason}`);
  const after = r.ok ? r.portfolio : p, mk = r.ok ? r.markets : markets;
  const gains = after.legs.reduce((s, l) => {
    const m = marketOf(mk, l.market);
    return m.status === STATUS.ACTIVE && isYoung(m, slot) ? plus(s, l.posPnl) : s;
  }, 0n);
  let equity = p.capital + p.totalLockedMm, mmAll = 0n, imAll = 0n;
  const legs = p.legs.map((l): LegHealth => {
    const m = marketOf(markets, l.market), side = sideOfMarket(m, l.side);
    const size = legEffQty(m, l);
    const set = M.setMargins(termsOf(m), side, { cash: 0n, units: l.side === SIDE.FLAT ? 0n : l.rawBasis, entryK: 0n, unpaid: 0n, im: 0n, mm: 0n });
    const open = unsettledPnl(m, l), face = open + l.posPnl;
    const pnl = face <= 0n || m.status <= STATUS.WINDDOWN ? face : m.status === STATUS.RESOLVED ? claimable(m, face) : 0n;
    equity += pnl;
    mmAll += set.mm; imAll += set.im;
    const now = after.legs.find((x) => x.market.equals(l.market));
    const young = isYoung(m, slot), eligible = !broke && !!now && isEligible(after, now, m, slot, gains);
    return {
      market: l.market, marketId: l.marketId, side: l.side === SIDE.LONG ? "long" : l.side === SIDE.SHORT ? "short" : "flat",
      size, closeSize: l.side === SIDE.FLAT ? 0n : legCloseCapU64(l.rawBasis, totals(m, l.side).contracts, totals(m, l.side).units),
      notional: legNotional(m, l), unsettledPnl: open, unpaid: now?.posPnl ?? 0n, pnl,
      maintenanceMargin: set.mm, initialMargin: set.im, locked: now?.lockedMm ?? 0n, status: m.status, priceIsYoung: young, takeoverAllowed: eligible,
    };
  });
  const state = broke ? "broke" : legs.some((l) => l.takeoverAllowed) ? "takeover" : after.totalLockedMm + after.capital < after.totalMm ? "belowMaintenance" : "healthy";
  return { legs, equity, maintenanceMargin: mmAll, initialMargin: imAll, free: after.capital, locked: after.totalLockedMm, broke, state };
}

/**
 * The first price of `market` (other prices as they are, no funding) at which a position of the portfolio, this one or another, could be taken over or the
 * portfolio would be broke, or, with `lineBps`, would have less than this margin. Null: no such price, no position there, or a market that is not ACTIVE (its price does not move any more).
 * The present price, if that is already so.
 */
export function liquidationPrice(p: Portfolio, markets: Markets, slot: bigint, market: PublicKey, lineBps?: (m: Market) => bigint): bigint | null {
  const m = marketOf(markets, market), leg = p.legs.find((l) => l.market.equals(market));
  if (!leg || leg.side === SIDE.FLAT || m.status !== STATUS.ACTIVE || m.markPrice === 0n) return null;
  const long = leg.side === SIDE.LONG;
  const at = (price: bigint): Market | null => {
    const moved = attempt(() => moveCounters(m, price, false, 0n));
    return moved.ok ? { ...m, kLong: moved.kLong, kShort: moved.kShort, markPrice: price, lastOracleSlot: slot } : null;
  };
  const bad = (price: bigint): boolean => {
    const next = at(price);
    if (!next) return true;
    const all = new Map(markets).set(market.toBase58(), next);
    const r = simulateRefresh(p, all, slot);
    if (!r.ok) return true;
    const now = r.portfolio.legs.find((x) => x.market.equals(market));
    if (!now || now.side === SIDE.FLAT) return true;
    if (M.worth(sideOfMarket(next, now.side), now.rawBasis) === 0n) return false;
    if (lineBps && portfolioHealth(p, all, slot).equity < M.marginFor(termsOf(next), sideOfMarket(next, leg.side), leg.rawBasis, legEffQty(next, leg), lineBps(next))) return true;
    const gains = r.portfolio.legs.reduce((s, l) => {
      const x = marketOf(r.markets, l.market);
      return x.status === STATUS.ACTIVE && isYoung(x, slot) ? plus(s, l.posPnl) : s;
    }, 0n);
    // the refresh serves the legs in the order of their markets, so it can be another one that runs dry first
    return r.portfolio.legs.some((l) => isEligible(r.portfolio, l, marketOf(r.markets, l.market), slot, gains));
  };
  if (bad(m.markPrice)) return m.markPrice;
  /** `no`: a price for which `f` holds, `ok`: one for which it does not; the first that holds between them */
  const first = (f: (price: bigint) => boolean, ok: bigint, no: bigint): bigint => {
    while ((no > ok ? no - ok : ok - no) > 1n) {
      const mid = (ok + no) / 2n;
      if (f(mid)) no = mid;
      else ok = mid;
    }
    return no;
  };
  // against a long the price falls, against a short it rises
  const end = long ? 1n : maxPriceOf(m), step = long ? -1n : 1n;
  if (end === m.markPrice) return null;
  // While the market cannot pay the position's gain, the account has to do without it. As the gain shrinks, the market can pay it, and the account may be well
  // again: so there are two stretches, and in each one it only gets worse on the way
  const paid = (price: bigint) => { const x = at(price); return !x || !keepsUnpaid(leg, x); };
  let from = m.markPrice;
  if (!paid(from) && paid(end)) {
    const turn = first(paid, from, end), last = turn - step;
    if (last !== from && bad(last)) return first(bad, from, last);
    if (bad(turn)) return turn;
    from = turn;
  }
  return from !== end && bad(end) ? first(bad, from, end) : null;
}

export interface Withdrawable { amount: bigint; reason: string | null }
/** what WithdrawCollateral pays at most when the same transaction refreshes first */
export function withdrawable(p: Portfolio, markets: Markets, slot: bigint): Withdrawable {
  const r = simulateRefresh(p, markets, slot);
  if (!r.ok) return { amount: 0n, reason: r.code === 107 ? "owes more than it has free" : r.reason };
  for (const l of r.portfolio.legs) {
    if (l.side === SIDE.FLAT) continue;
    const m = marketOf(r.markets, l.market);
    if (m.status === STATUS.ACTIVE && !isYoung(m, slot)) return { amount: 0n, reason: "a price of an open position is too old" };
    if (l.lockedMm < l.cachedMm) return { amount: 0n, reason: "a position does not have its full maintenance margin locked" };
  }
  const q = r.portfolio;
  const amount = min(q.capital, excess(q.capital + q.totalLockedMm, q.totalIm));
  return { amount, reason: amount === 0n ? "nothing is free above the initial margin" : null };
}

/** what ClaimResolved pays for `gain` of unpaid profit on a resolved market */
export const claimable = (m: Pick<Market, "resolvedNum" | "resolvedDen">, gain: bigint): bigint =>
  m.resolvedDen === 0n ? 0n : (gain * m.resolvedNum) / m.resolvedDen;

export interface MarketActions { canStartWindDown: boolean; canResolve: boolean; canClose: boolean }
export function marketActions(m: Market, slot: bigint): MarketActions {
  return {
    canStartWindDown: m.status === STATUS.ACTIVE && m.lastOracleSlot <= slot && m.maxStaleness < slot - m.lastOracleSlot,
    canResolve: m.status === STATUS.WINDDOWN && m.oiLong === 0n && m.oiShort === 0n && m.rawBasisLong === 0n && m.rawBasisShort === 0n && m.activeLegs === 0n,
    canClose: m.status === STATUS.RESOLVED && m.activeLegs === 0n && m.totalPosPnl === 0n && m.realizedPool === 0n && m.insurance === 0n && m.buffer === 0n && m.rewardAccrued === 0n,
  };
}
/** may ClearDeadLeg (Op 13) drop this position? */
export function canClearPosition(m: Market, leg: Leg): boolean {
  if (m.status > STATUS.WINDDOWN || leg.side === SIDE.FLAT || leg.marketId !== m.marketId) return false;
  const side = sideOfMarket(m, leg.side);
  return leg.entryK === side.k && (m.status === STATUS.WINDDOWN || M.worth(side, leg.rawBasis) === 0n);
}
