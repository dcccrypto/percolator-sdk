export declare const POS_SCALE = 1000000n;
export declare const MAX_MARGIN_BPS = 10000n;
/** Engine `MAX_ORACLE_PRICE` (`percolator/src/lib.rs`). Default search cap. */
export declare const MAX_ORACLE_PRICE = 1000000000000n;
/** Engine `liquidation_risk_notional_ceil` / `risk_notional_ceil`: ceil(q * P / POS_SCALE). */
export declare function liquidationRiskNotionalCeil(absPosQ: bigint, price: bigint): bigint;
/** Engine `margin_requirement`: ceil(notional * bps / 1e4), then max(floor). */
export declare function marginRequirement(notional: bigint, bps: bigint, floor?: bigint): bigint;
/** Engine `target_effective_lag_adverse_delta`. */
export declare function targetLagAdverseDelta(side: "long" | "short", effectivePrice: bigint, rawTargetPrice: bigint): bigint;
/**
 * Engine `liquidation_leg_maintenance_requirement`:
 * MM on ceil risk notional, plus the lag penalty as extra notional (not scaled by mm).
 */
export declare function liquidationLegMaintenanceRequirement(absQ: bigint, side: "long" | "short", effectivePrice: bigint, rawTargetPrice: bigint, maintenanceMarginBps: bigint, minNonzeroMmReq?: bigint): bigint;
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
    creditRate?: {
        num: bigint;
        den: bigint;
    };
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
/** Equity and maintenance at a trial price of the solved asset. */
export declare function portfolioHealthAtPrice(input: PortfolioLiqInputs, trialPrice: bigint): PortfolioHealthAtPrice;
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
export declare function computePortfolioLiqPrice(input: PortfolioLiqInputs): PortfolioLiqPrice;
