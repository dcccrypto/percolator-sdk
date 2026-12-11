/**
 * Portfolio liquidation price for v2.2 (engine 514e416d).
 *
 * `computeLiqPrice` remains the isolated single-leg closed form
 * (equity = capital + q*(P-entry) vs maint * q * P). This module adds the
 * book-level model that form is missing:
 *
 *   - portfolio IM: sum of `liquidation_leg_maintenance_requirement`
 *     (ceil risk notional * mm bps, plus a target-lag penalty)
 *   - pending K/F, funding, fee credits, and a credit-rate haircut on
 *     unrealised positive PnL (passed in; the engine reads these off the
 *     account / source-credit state)
 *   - G5-style netting of opposing legs on the same asset (optional, on
 *     by default): net **quantity only** is used for maintenance. Mark PnL
 *     is always the sum over the raw legs, so realised PnL of the offset
 *     portion is kept in equity. The engine itself stores at most one
 *     active leg per asset; netting is for SDK callers who collapse a book.
 *     `netOpposingLegs: false` sums IM on every leg (pessimistic, no engine
 *     equivalent).
 *
 * Liquidatable iff `equity < maintenance` at the trial mark, matching the
 * HealthCert trigger (`certified_equity` vs `certified_maintenance_req`).
 * The liquidation price of a chosen asset is found from the book's safest
 * price: bisection on a rounding-proof "surely safe" test, then a walk to the
 * first liquidable price (see `safeEdge`). A hedged book can have both a
 * down-crossing and an up-crossing.
 *
 * Mapping an on-chain portfolio: the engine has no entry price and reads
 * settled `header.pnl` (K/F). `entryPrice` here must be the price at which
 * that settled PnL is zero, so `q*(P-entry)` is only the un-settled mark
 * move. Put already-settled K/F in `pendingKf` / `funding` and do not
 * count the same move twice. This is still an off-chain estimate: it does
 * not replay in-flight `source_credit_state` or a_basis rescaling.
 */
import { computeLiqPrice, computeMarkPnl } from "./trading.js";

export const POS_SCALE = 1_000_000n;
export const MAX_MARGIN_BPS = 10_000n;
/** Engine `MAX_ORACLE_PRICE` (`percolator/src/lib.rs`). Default search cap. */
export const MAX_ORACLE_PRICE = 1_000_000_000_000n;

const cdiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** Engine `liquidation_risk_notional_ceil` / `risk_notional_ceil`: ceil(q * P / POS_SCALE). */
export function liquidationRiskNotionalCeil(absPosQ: bigint, price: bigint): bigint {
  if (absPosQ <= 0n || price <= 0n) return 0n;
  return cdiv(absPosQ * price, POS_SCALE);
}

/** Engine `margin_requirement`: ceil(notional * bps / 1e4), then max(floor). */
export function marginRequirement(notional: bigint, bps: bigint, floor = 0n): bigint {
  if (notional <= 0n) return 0n;
  const raw = bps <= 0n ? 0n : cdiv(notional * bps, MAX_MARGIN_BPS);
  return raw > floor ? raw : floor;
}

/** Engine `target_effective_lag_adverse_delta`. */
export function targetLagAdverseDelta(
  side: "long" | "short",
  effectivePrice: bigint,
  rawTargetPrice: bigint,
): bigint {
  if (side === "long" && rawTargetPrice < effectivePrice) return effectivePrice - rawTargetPrice;
  if (side === "short" && rawTargetPrice > effectivePrice) return rawTargetPrice - effectivePrice;
  return 0n;
}

/**
 * Engine `liquidation_leg_maintenance_requirement`:
 * MM on ceil risk notional, plus the lag penalty as extra notional (not scaled by mm).
 */
export function liquidationLegMaintenanceRequirement(
  absQ: bigint,
  side: "long" | "short",
  effectivePrice: bigint,
  rawTargetPrice: bigint,
  maintenanceMarginBps: bigint,
  minNonzeroMmReq = 0n,
): bigint {
  if (absQ <= 0n) return 0n;
  const riskNotional = liquidationRiskNotionalCeil(absQ, effectivePrice);
  const lag = liquidationRiskNotionalCeil(absQ, targetLagAdverseDelta(side, effectivePrice, rawTargetPrice));
  const base = marginRequirement(riskNotional, maintenanceMarginBps, minNonzeroMmReq);
  return base + lag;
}

export interface PortfolioLiqLeg {
  /** Signed position in q (POS_SCALE = 1e6). Positive = long. */
  positionSize: bigint;
  /** Entry price, e6. */
  entryPrice: bigint;
  /**
   * Asset this leg belongs to. Legs that share an id are netted when
   * `netOpposingLegs` is true. The search marks the asset named by
   * `solveAssetIndex`.
   */
  assetIndex?: number;
  /**
   * Mark used when this is *not* the solved asset. Ignored for the solved
   * asset (the search supplies P). Required for every other asset that
   * has a position.
   */
  markPrice?: bigint;
  /** Raw oracle target for the lag penalty; defaults to the mark (zero lag). */
  rawTargetPrice?: bigint;
}

export interface PortfolioLiqInputs {
  capital: bigint;
  maintenanceMarginBps: bigint;
  minNonzeroMmReq?: bigint;
  legs: readonly PortfolioLiqLeg[];
  /** Asset whose price is solved. Defaults to the first leg's `assetIndex` or 0. */
  solveAssetIndex?: number;
  /** Pending K-index / F-index settlement already attributed to the account, signed quote units. */
  pendingKf?: bigint;
  /** Accrued funding, signed quote units. */
  funding?: bigint;
  /** Fee credits, signed quote units (engine `fee_credits`). */
  feeCredits?: bigint;
  /**
   * Fixed extra haircut, quote units >= 0, subtracted from equity at every
   * trial price. Pessimistic when PnL falls; optimistic when PnL rises.
   * Prefer `creditRate` when the haircut should scale with positive PnL,
   * matching `kernel_haircut_equity`.
   */
  creditHaircut?: bigint;
  /**
   * Applied to max(markPnl + pendingKf + funding, 0) at the trial price:
   * support = pnl * num / den, haircut = pnl - support. `den` must be > 0.
   * num=0, den=1 is fully unbacked (support 0). Combined with `creditHaircut`.
   */
  creditRate?: { num: bigint; den: bigint };
  /**
   * G5-style netting of opposing legs on the same asset (default true).
   * Nets quantity for maintenance only; raw-leg mark PnL is always kept.
   */
  netOpposingLegs?: boolean;
  /** Upper bound of the price search (default engine MAX_ORACLE_PRICE = 1e12). */
  maxPrice?: bigint;
}

export interface PortfolioHealthAtPrice {
  equity: bigint;
  maintenance: bigint;
  liquidatable: boolean;
  /** Signed mark PnL of all legs at this trial, before pending/funding/haircut. */
  markPnl: bigint;
}

export interface PortfolioLiqPrice {
  /**
   * Convenience UI price: the down-crossing if only that exists, the
   * up-crossing if only that exists, or the crossing closer to
   * `isolatedLiqPrice` when both exist. 0n if there is no crossing in
   * range or if the book is liquidatable at every price in range.
   */
  liqPrice: bigint;
  /**
   * Last safe price of the solved asset before the first liquidable one
   * below the safe band (liquidated at liqPriceDown - 1); 0n if safe all the
   * way down to 1. For dust or near-flat exposure it can be reported early
   * (toward the safe band, so liqPriceDown - 1 may still be safe); it is never
   * past a liquidation point.
   */
  liqPriceDown: bigint;
  /**
   * Last safe price before the first liquidable one above the safe band
   * (liquidated at liqPriceUp + 1); 0n if safe all the way up to maxPrice.
   * Same early-but-never-past caveat as `liqPriceDown`.
   */
  liqPriceUp: bigint;
  /** Isolated single-leg `computeLiqPrice` of the net solved-asset position, capital-only. */
  isolatedLiqPrice: bigint;
  alreadyLiquidatableAt?: bigint;
}

interface NetLeg {
  assetIndex: number;
  positionSize: bigint;
  entryPrice: bigint;
  markPrice?: bigint;
  rawTargetPrice?: bigint;
}

function netLegs(legs: readonly PortfolioLiqLeg[], netOpposing: boolean): NetLeg[] {
  if (!netOpposing) {
    return legs
      .filter((l) => l.positionSize !== 0n)
      .map((l) => ({
        assetIndex: l.assetIndex ?? 0,
        positionSize: l.positionSize,
        entryPrice: l.entryPrice,
        markPrice: l.markPrice,
        rawTargetPrice: l.rawTargetPrice,
      }));
  }
  const by = new Map<number, PortfolioLiqLeg[]>();
  for (const l of legs) {
    if (l.positionSize === 0n) continue;
    const k = l.assetIndex ?? 0;
    const arr = by.get(k);
    if (arr) arr.push(l);
    else by.set(k, [l]);
  }
  const out: NetLeg[] = [];
  for (const [assetIndex, group] of by) {
    let net = 0n;
    let longQ = 0n;
    let longPxQ = 0n;
    let shortQ = 0n;
    let shortPxQ = 0n;
    let markPrice: bigint | undefined;
    let rawTargetPrice: bigint | undefined;
    for (const l of group) {
      net += l.positionSize;
      if (l.positionSize > 0n) {
        longQ += l.positionSize;
        longPxQ += l.entryPrice * l.positionSize;
      } else {
        const a = -l.positionSize;
        shortQ += a;
        shortPxQ += l.entryPrice * a;
      }
      if (l.markPrice !== undefined) markPrice = l.markPrice;
      if (l.rawTargetPrice !== undefined) rawTargetPrice = l.rawTargetPrice;
    }
    if (net === 0n) continue;
    const entryPrice =
      net > 0n
        ? (longQ === 0n ? 0n : longPxQ / longQ)
        : (shortQ === 0n ? 0n : shortPxQ / shortQ);
    out.push({ assetIndex, positionSize: net, entryPrice, markPrice, rawTargetPrice });
  }
  return out;
}

function priceOf(leg: NetLeg, solvedAsset: number, trial: bigint): bigint {
  if (leg.assetIndex === solvedAsset) return trial;
  if (leg.markPrice === undefined || leg.markPrice <= 0n) {
    throw new Error(`portfolio liq: leg on asset ${leg.assetIndex} needs a markPrice`);
  }
  return leg.markPrice;
}

/** Equity and maintenance at a trial price of the solved asset. */
export function portfolioHealthAtPrice(input: PortfolioLiqInputs, trialPrice: bigint): PortfolioHealthAtPrice {
  if (trialPrice <= 0n) {
    return { equity: 0n, maintenance: 0n, liquidatable: false, markPnl: 0n };
  }
  const solved = input.solveAssetIndex ?? input.legs[0]?.assetIndex ?? 0;
  // Mark PnL is always summed over the raw legs so a default-on G5 net does
  // not drop the realised PnL of the offset quantity.
  const rawLegs = netLegs(input.legs, false);
  const maintLegs = netLegs(input.legs, input.netOpposingLegs !== false);
  let markPnl = 0n;
  for (const leg of rawLegs) {
    markPnl += computeMarkPnl(leg.positionSize, leg.entryPrice, priceOf(leg, solved, trialPrice));
  }
  let maintenance = 0n;
  const mm = input.maintenanceMarginBps;
  const floor = input.minNonzeroMmReq ?? 0n;
  for (const leg of maintLegs) {
    const P = priceOf(leg, solved, trialPrice);
    const raw = leg.rawTargetPrice ?? P;
    const side = leg.positionSize > 0n ? "long" : "short";
    const absQ = leg.positionSize < 0n ? -leg.positionSize : leg.positionSize;
    maintenance += liquidationLegMaintenanceRequirement(absQ, side, P, raw, mm, floor);
  }
  const pending = input.pendingKf ?? 0n;
  const funding = input.funding ?? 0n;
  const feeAbs = input.feeCredits === undefined ? 0n : (input.feeCredits < 0n ? -input.feeCredits : input.feeCredits);
  const fixedCut = input.creditHaircut ?? 0n;
  const positive = markPnl + pending + funding;
  let rateCut = 0n;
  if (input.creditRate && input.creditRate.den > 0n && positive > 0n) {
    const support = (positive * input.creditRate.num) / input.creditRate.den;
    rateCut = positive - (support < 0n ? 0n : support);
    if (rateCut < 0n) rateCut = 0n;
  }
  const haircut = (fixedCut < 0n ? 0n : fixedCut) + rateCut;
  const equity = input.capital + markPnl + pending + funding - feeAbs - haircut;
  return { equity, maintenance, liquidatable: equity < maintenance, markPnl };
}

function isolatedOf(input: PortfolioLiqInputs, legs: NetLeg[], solved: number): bigint {
  const net = legs.filter((l) => l.assetIndex === solved).reduce((s, l) => s + l.positionSize, 0n);
  if (net === 0n) return 0n;
  // When other assets or extras exist, isolated is only a comparison hook on the
  // solved net plus the same capital (not a portfolio number).
  const entry = (() => {
    const same = legs.filter((l) => l.assetIndex === solved && l.positionSize !== 0n);
    if (same.length === 1) return same[0].entryPrice;
    let q = 0n;
    let px = 0n;
    for (const l of same) {
      const a = l.positionSize < 0n ? -l.positionSize : l.positionSize;
      q += a;
      px += l.entryPrice * a;
    }
    return q === 0n ? 0n : px / q;
  })();
  return computeLiqPrice(entry, input.capital, net, input.maintenanceMarginBps);
}

function score(input: PortfolioLiqInputs, P: bigint): bigint {
  const h = portfolioHealthAtPrice(input, P);
  return h.equity - h.maintenance;
}

/**
 * Bound on |score(P) - g(P)| where g is the real-valued (unrounded) score.
 * g is concave in the solved price: mark PnL is linear, the credit-rate
 * haircut is a concave 1-Lipschitz map of it, and each leg's maintenance
 * (MM on notional, max floor, plus lag) is convex. The integer score adds
 * per-term rounding, so near a crossing safe and unsafe prices can
 * alternate. Only legs on the solved asset vary with P; rounding of the
 * other legs is a constant and folds into g.
 *   raw leg mark PnL floor: < 1 each
 *   credit-rate support floor: < 1
 *   net leg maintenance: ceil notional * mm/1e4 + ceil MM + ceil lag: < 2 + mm/1e4 each
 */
function roundingSlack(input: PortfolioLiqInputs, solved: number): bigint {
  const onSolved = (l: { assetIndex?: number }) => (l.assetIndex ?? 0) === solved;
  const raw = BigInt(netLegs(input.legs, false).filter(onSolved).length);
  const net = BigInt(netLegs(input.legs, input.netOpposingLegs !== false).filter(onSolved).length);
  const mm = input.maintenanceMarginBps > 0n ? input.maintenanceMarginBps : 0n;
  return raw + 1n + net * (2n + cdiv(mm, MAX_MARGIN_BPS)) + 1n;
}

/** Ternary-search peak of score in [lo, hi]. score is concave up to `roundingSlack`. */
function peakPrice(input: PortfolioLiqInputs, lo: bigint, hi: bigint): bigint {
  let a = lo;
  let b = hi;
  while (b - a > 3n) {
    const third = (b - a) / 3n;
    const l = a + third;
    const r = b - third;
    if (score(input, l) < score(input, r)) a = l;
    else b = r;
  }
  let bestP = a;
  let best = score(input, a);
  for (let P = a + 1n; P <= b; P++) {
    const s = score(input, P);
    if (s > best) {
      best = s;
      bestP = P;
    }
  }
  return bestP;
}

/**
 * A safe anchor in [lo, hi], 0n if none found. Prefers a price whose score is
 * at least `sure` (so the unrounded score there is >= slack and every price
 * between two such anchors is safe): an endpoint, else the peak. Falls back
 * to any safe endpoint or peak for a book that is only marginally safe.
 */
function findSafePrice(input: PortfolioLiqInputs, lo: bigint, hi: bigint, sure: bigint): { anchor: bigint; sure: boolean } {
  if (lo <= 0n) lo = 1n;
  if (lo > hi) return { anchor: 0n, sure: false };
  const sLo = score(input, lo);
  if (sLo >= sure) return { anchor: lo, sure: true };
  const sHi = score(input, hi);
  if (sHi >= sure) return { anchor: hi, sure: true };
  const peak = peakPrice(input, lo, hi);
  const sPeak = score(input, peak);
  if (sPeak >= sure) return { anchor: peak, sure: true };
  if (sLo >= 0n) return { anchor: lo, sure: false };
  if (sHi >= 0n) return { anchor: hi, sure: false };
  if (sPeak >= 0n) return { anchor: peak, sure: false };
  return { anchor: 0n, sure: false };
}

/**
 * True when the integer score is non-increasing moving away from the anchor in
 * `dir`, rounding included. Every term is individually monotone in P: a long's
 * mark PnL floor and the MM / long-lag ceils rise with P, a short's mark PnL
 * floor and short-lag ceil fall, and the credit-rate map is non-decreasing.
 * So moving up the score can only fall if no solved raw leg is long and no
 * solved net short carries a lag; moving down, if no solved raw leg is short
 * and no solved net leg has MM (mm > 0) or a long lag.
 */
function scoreMonotoneAway(input: PortfolioLiqInputs, solved: number, dir: 1n | -1n): boolean {
  const onSolved = (l: { assetIndex?: number }) => (l.assetIndex ?? 0) === solved;
  const raw = netLegs(input.legs, false).filter(onSolved);
  const net = netLegs(input.legs, input.netOpposingLegs !== false).filter(onSolved);
  if (dir > 0n) {
    return raw.every((l) => l.positionSize < 0n) && net.every((l) => l.positionSize > 0n || l.rawTargetPrice === undefined);
  }
  return (
    raw.every((l) => l.positionSize > 0n) &&
    net.every((l) => input.maintenanceMarginBps <= 0n && (l.positionSize < 0n || l.rawTargetPrice === undefined))
  );
}

/** Max prices walked one by one past the surely-safe edge before giving up. */
const EDGE_SCAN = 4096n;

/**
 * First liquidation point walking from a safe `anchor` toward `end`
 * (dir -1 = down, +1 = up): returns the last safe price before it, or `end`
 * if every price to `end` is safe.
 *
 * Bisection alone is wrong here: rounding makes the predicate alternate near
 * the crossing, so a bisected "edge" can sit past a liquidable price. When the
 * anchor is surely safe, bisect on the surely-safe test (score >= sure,
 * implying unrounded score >= slack, so every price between it and the anchor
 * is safe), then walk price by price to the first liquidable one. If that walk
 * exceeds EDGE_SCAN (tiny or near-flat exposure), stop at the last price
 * verified safe: conservative, never past a liquidation point.
 */
function safeEdge(input: PortfolioLiqInputs, anchor: bigint, end: bigint, dir: 1n | -1n, sure: bigint | undefined, monotone: boolean): bigint {
  let edge = anchor;
  if (monotone) {
    // Safe prices on this side are a prefix from the anchor: plain bisection is exact.
    let a = dir < 0n ? end : anchor;
    let b = dir < 0n ? anchor : end;
    while (a <= b) {
      const mid = (a + b) / 2n;
      if (!portfolioHealthAtPrice(input, mid).liquidatable) {
        edge = mid;
        if (dir < 0n) b = mid - 1n;
        else a = mid + 1n;
      } else if (dir < 0n) a = mid + 1n;
      else b = mid - 1n;
    }
    return edge;
  }
  if (sure !== undefined) {
    let a = dir < 0n ? end : anchor;
    let b = dir < 0n ? anchor : end;
    while (a <= b) {
      const mid = (a + b) / 2n;
      if (score(input, mid) >= sure) {
        edge = mid;
        if (dir < 0n) b = mid - 1n;
        else a = mid + 1n;
      } else if (dir < 0n) a = mid + 1n;
      else b = mid - 1n;
    }
  }
  for (let i = 0n; i < EDGE_SCAN; i++) {
    if (edge === end) return edge;
    if (portfolioHealthAtPrice(input, edge + dir).liquidatable) return edge;
    edge += dir;
  }
  return edge;
}

/**
 * Portfolio liquidation prices for the solved asset.
 *
 * Walking away from the book's safe band (anchored at its safest price),
 * `liqPriceDown` is the last safe mark before the first liquidable one below
 * (a long is liquidated at `liqPriceDown - 1`), and `liqPriceUp` the last safe
 * mark before the first liquidable one above. Every price in between is safe.
 * Integer rounding can leave isolated safe prices beyond these; they are past
 * a liquidation point and ignored. For dust or near-flat exposure (edge
 * search exceeds EDGE_SCAN, or no surely-safe anchor) an edge can be reported
 * early, toward the safe band, so the price just past it may still be safe.
 * 0n means no crossing on that side within `[1, maxPrice]`.
 */
export function computePortfolioLiqPrice(input: PortfolioLiqInputs): PortfolioLiqPrice {
  const solved = input.solveAssetIndex ?? input.legs[0]?.assetIndex ?? 0;
  const legs = netLegs(input.legs, input.netOpposingLegs !== false);
  const isolatedLiqPrice = isolatedOf(input, legs, solved);
  // No position at all: nothing to liquidate. A book whose legs net to zero
  // still has equity (raw-leg PnL, K/F, fees) and is liquidatable if negative.
  if (netLegs(input.legs, false).length === 0) {
    return { liqPrice: 0n, liqPriceDown: 0n, liqPriceUp: 0n, isolatedLiqPrice: 0n };
  }
  const maxPrice = input.maxPrice ?? MAX_ORACLE_PRICE;
  const sure = 2n * roundingSlack(input, solved);
  const found = findSafePrice(input, 1n, maxPrice, sure);
  const anchor = found.anchor;
  if (anchor === 0n) {
    // no safe price in range
    return {
      liqPrice: 0n,
      liqPriceDown: 0n,
      liqPriceUp: 0n,
      isolatedLiqPrice,
      alreadyLiquidatableAt: 1n,
    };
  }
  const sureOrNone = found.sure ? sure : undefined;
  const safeLow = safeEdge(input, anchor, 1n, -1n, sureOrNone, scoreMonotoneAway(input, solved, -1n));
  const safeHigh = safeEdge(input, anchor, maxPrice, 1n, sureOrNone, scoreMonotoneAway(input, solved, 1n));
  const liqPriceDown = safeLow > 1n ? safeLow : 0n;
  const liqPriceUp = safeHigh > 0n && safeHigh < maxPrice ? safeHigh : 0n;
  let liqPrice = 0n;
  if (liqPriceDown !== 0n && liqPriceUp !== 0n) {
    liqPrice = isolatedLiqPrice !== 0n
      ? (abs(isolatedLiqPrice - liqPriceDown) <= abs(isolatedLiqPrice - liqPriceUp) ? liqPriceDown : liqPriceUp)
      : liqPriceDown;
  } else {
    liqPrice = liqPriceDown !== 0n ? liqPriceDown : liqPriceUp;
  }
  return { liqPrice, liqPriceDown, liqPriceUp, isolatedLiqPrice };
}

function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}
