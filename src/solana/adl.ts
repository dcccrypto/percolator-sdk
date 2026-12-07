/**
 * @module adl
 * Percolator ADL (Auto-Deleveraging) client utilities.
 *
 * PERC-8278 / PERC-8312 / PERC-305: ADL is triggered when `pnl_pos_tot > max_pnl_cap`
 * on a market (PnL cap exceeded) AND the insurance fund is fully depleted (balance == 0).
 * The most profitable positions on the dominant side are deleveraged first.
 *
 * **Note on caller permissions:** `ExecuteAdl` (tag 50) requires the caller to be the
 * market admin/keeper key (`header.admin`). It is NOT permissionless despite the
 * instruction being structurally available to any signer.
 *
 * API surface:
 *  - fetchAdlRankedPositions() — fetch slab + rank all open positions by PnL%
 *  - rankAdlPositions()        — pure (no-RPC) variant for already-fetched slab bytes
 *  - isAdlTriggered()          — check if slab's pnl_pos_tot exceeds max_pnl_cap
 *  - buildAdlInstruction()     — unsupported in v17; throws a clear error
 *  - buildAdlTransaction()     — unsupported in v17 when an ADL target exists
 *  - parseAdlEvent()           — decode AdlEvent from transaction log lines
 *  - fetchAdlRankings()        — call /api/adl/rankings HTTP endpoint
 *  - AdlRankedPosition         — position record with adl_rank and computed pnlPct
 *  - AdlRankingResult          — full ranking with trigger status
 *  - AdlEvent                  — decoded on-chain AdlEvent log entry (tag 0xAD1E_0001)
 *  - AdlApiRanking             — single ranked position from /api/adl/rankings
 *  - AdlApiResult              — full result from /api/adl/rankings
 *  - AdlSide                   — "long" | "short"
 */

import {
  Connection,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  fetchSlab,
  parseAllAccounts,
  parseEngine,
  parseConfig,
  detectSlabLayout,
  AccountKind,
  Account,
  SlabLayout,
} from "./slab.js";
import { redactSecretsInText, redactUrl, redactUrlError } from "./redact-url.js";
import { decodeMarketFundingV22, ADL_ONE_V22 } from "../abi/v22-funding.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Position side derived from positionSize sign. */
export type AdlSide = "long" | "short";

const V17_ADL_UNSUPPORTED_MESSAGE =
  "buildAdlInstruction: ExecuteAdl transaction building is not supported by the v17 SDK because ExecuteAdl is not accepted by the v17 wrapper. Use ranking/API helpers only, or use a version-specific SDK for deployed legacy ADL.";

/**
 * A ranked open position for ADL purposes.
 * Positions are ranked descending by `pnlPct` — rank 0 is the most profitable
 * and will be deleveraged first.
 */
export interface AdlRankedPosition {
  /** Account index in the slab (used as `targetIdx` in ExecuteAdl). */
  idx: number;
  /** Owner public key. */
  owner: PublicKey;
  /** Raw position size (i128 — negative = short, positive = long). */
  positionSize: bigint;
  /** Realised + mark-to-market PnL in lamports (i128 from slab). */
  pnl: bigint;
  /** Capital at entry in lamports (u128). */
  capital: bigint;
  /**
   * PnL as a fraction of capital, expressed as basis points (scaled × 10_000).
   * pnlPct = pnl * 10_000 / capital.
   * Higher = more profitable = deleveraged first.
   */
  pnlPct: bigint;
  /** Long or short. */
  side: AdlSide;
  /**
   * ADL rank among positions on the same side (0 = highest PnL%, deleveraged first).
   * `-1` if position size is zero (inactive).
   */
  adlRank: number;
}

/**
 * Result of `fetchAdlRankedPositions`.
 */
export interface AdlRankingResult {
  /** All open (non-zero) user positions, sorted descending by PnLPct, ranked. */
  ranked: AdlRankedPosition[];
  /**
   * Longs ranked separately (adlRank within this subset).
   * Rank 0 = most profitable long = first to be deleveraged on a net-long market.
   */
  longs: AdlRankedPosition[];
  /**
   * Shorts ranked separately (adlRank within this subset).
   * Rank 0 = most profitable short (most negative pnlPct magnitude — i.e., highest
   * unrealised gain for the short-side holder).
   */
  shorts: AdlRankedPosition[];
  /** Whether ADL is currently triggered (pnlPosTot > maxPnlCap). */
  isTriggered: boolean;
  /** pnl_pos_tot from engine state. */
  pnlPosTot: bigint;
  /** max_pnl_cap from market config. */
  maxPnlCap: bigint;
  /**
   * The side with greater net open interest (engine.longOi vs engine.shortOi).
   *
   * `null` when the side cannot be determined — either engine state could not be
   * parsed at all, OR the detected slab layout carries no open-interest fields.
   * V0, V2 and v12.15 layouts set engineLongOiOff/engineShortOiOff to -1, and
   * parseEngine SUCCEEDS on those returning longOi = shortOi = 0n, so a naive
   * `shortOi > longOi` comparison would silently report "long" for a slab that
   * has no OI data at all. Callers must treat `null` as "unknown", not "long".
   *
   * Ties (equal, non-absent OI) resolve to "long". That is this SDK's own
   * convention, not an on-chain guarantee — the deployed wrapper
   * percolator-prog@19d5d932 emits no target_side log and exposes no tie rule.
   */
  dominantSide: AdlSide | null;
  /**
   * Set when the slab is not a layout this ranking understands (for example a
   * v2.2 / VERSION 19 market), in which case `ranked`, `longs` and `shorts` are
   * empty. Absent for recognised layouts.
   */
  unsupportedReason?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Compute PnL% in basis points for a position.
 * Returns 0n when capital is 0 to avoid division by zero.
 */
function computePnlPct(pnl: bigint, capital: bigint): bigint {
  if (capital === 0n) return 0n;
  return (pnl * 10_000n) / capital;
}

/**
 * v2.2 (VERSION 19) ADL state: true when any asset has `a_long` or `a_short`
 * below `ADL_ONE` (engine `v16.rs`: a side is in ADL once its `A != ADL_ONE`).
 * Returns null when the bytes are not a v2.2 market.
 */
function v22AdlActive(slabData: Uint8Array): boolean | null {
  try {
    return decodeMarketFundingV22(slabData).assets.some(
      (a) => a.aLong !== ADL_ONE_V22 || a.aShort !== ADL_ONE_V22,
    );
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Core API
// ---------------------------------------------------------------------------

/**
 * Check whether ADL is currently triggered on a slab.
 *
 * ADL triggers when pnl_pos_tot > max_pnl_cap (max_pnl_cap must be > 0).
 * On a v2.2 (VERSION 19) market, which has no legacy slab layout, it is true
 * when any asset's `a_long` or `a_short` differs from `ADL_ONE`. There it means
 * "a side has been deleveraged and not yet reset", not "pnl_pos_tot is over
 * the cap now"; `pnlPosTot`/`maxPnlCap` are not read for v2.2.
 *
 * @param slabData - Raw slab account bytes.
 * @returns true if ADL is triggered.
 *
 * @example
 * ```ts
 * const data = await fetchSlab(connection, slabKey);
 * if (isAdlTriggered(data)) {
 *   const ranking = await fetchAdlRankedPositions(connection, slabKey);
 * }
 * ```
 */
export function isAdlTriggered(slabData: Uint8Array): boolean {
  const layout = detectSlabLayout(slabData.length, slabData);
  if (!layout) return v22AdlActive(slabData) ?? false;
  try {
    const engine = parseEngine(slabData);
    if (engine.pnlPosTot === 0n) return false;
    const config = parseConfig(slabData, layout);
    if (config.maxPnlCap === 0n) return false;
    return engine.pnlPosTot > config.maxPnlCap;
  } catch {
    return false;
  }
}

/**
 * Fetch a slab and rank all open user positions by PnL% for ADL targeting.
 *
 * Positions are ranked separately per side:
 * - Longs: rank 0 = highest positive PnL% (most profitable long)
 * - Shorts: rank 0 = highest negative PnL% by abs value (most profitable short)
 *
 * This ordering is an SDK heuristic, not the on-chain rule. The v2.2 (rc23)
 * engine picks no target: it spreads ADL pro rata across a side by shrinking
 * that side's `A`. On a v2.2 slab (or any unknown layout) the result has empty
 * lists and `unsupportedReason` set; `isTriggered` comes from `A != ADL_ONE`.
 *
 * @param connection - Solana connection.
 * @param slab       - Slab (market) public key.
 * @returns AdlRankingResult with ranked longs, ranked shorts, and trigger status.
 *
 * @example
 * ```ts
 * const { ranked, longs, isTriggered } = await fetchAdlRankedPositions(connection, slabKey);
 * if (isTriggered && longs.length > 0) {
 *   const target = longs[0]; // highest PnL long
 *   const ix = buildAdlInstruction(caller, slabKey, oracleKey, programId, target.idx);
 * }
 * ```
 */
export async function fetchAdlRankedPositions(
  connection: Connection,
  slab: PublicKey
): Promise<AdlRankingResult> {
  const data = await fetchSlab(connection, slab);
  return rankAdlPositions(data);
}

/**
 * Pure (no-RPC) variant — rank positions from already-fetched slab bytes.
 * Useful when you already have the slab data (e.g., from a subscription).
 */
export function rankAdlPositions(slabData: Uint8Array): AdlRankingResult {
  const layout = detectSlabLayout(slabData.length, slabData);

  let pnlPosTot = 0n;
  let dominantSide: AdlSide | null = null;
  try {
    const engine = parseEngine(slabData);
    pnlPosTot = engine.pnlPosTot;
    // Only meaningful when the layout actually carries OI fields. On V0, V2 and
    // v12.15 both offsets are -1 and parseEngine returns 0n for each, so
    // comparing them would fabricate "long" from absent data.
    const hasOiFields =
      layout !== null && layout.engineLongOiOff >= 0 && layout.engineShortOiOff >= 0;
    if (hasOiFields) {
      // Ties resolve to "long" (SDK convention — see AdlRankingResult.dominantSide).
      dominantSide = engine.shortOi > engine.longOi ? "short" : "long";
    }
  } catch (err) {
    console.warn(
      `[rankAdlPositions] parseEngine failed:`,
      err instanceof Error ? err.message : err,
    );
  }

  let maxPnlCap = 0n;
  let isTriggered = false;
  if (layout) {
    try {
      const config = parseConfig(slabData, layout);
      maxPnlCap = config.maxPnlCap;
      isTriggered = maxPnlCap > 0n && pnlPosTot > maxPnlCap;
    } catch {
      // If config parse fails, leave isTriggered=false; ranking still useful.
    }
  }

  let unsupportedReason: string | undefined;
  if (!layout) {
    const v22 = v22AdlActive(slabData);
    isTriggered = v22 ?? false;
    unsupportedReason =
      v22 === null
        ? `unrecognized slab layout (${slabData.length} bytes): no ranking`
        : "v2.2 market: ADL is applied pro rata through a side's A, there is no per-position ranking";
  }

  // Parse all used accounts (none for an unknown layout: parseAllAccounts throws).
  const accounts = layout ? parseAllAccounts(slabData) : [];

  // Build ranked position list (user accounts with non-zero position only).
  const positions: AdlRankedPosition[] = [];
  for (const { idx, account } of accounts) {
    if (account.kind !== AccountKind.User) continue;
    if (account.positionSize === 0n) continue;

    const side: AdlSide = account.positionSize > 0n ? "long" : "short";
    // For shorts, positionSize is negative — PnL computation is symmetric:
    // a short profits when price falls, so pnl stored in the slab already
    // reflects mark-to-market gain/loss for both sides.
    const pnlPct = computePnlPct(account.pnl, account.capital);

    positions.push({
      idx,
      owner: account.owner,
      positionSize: account.positionSize,
      pnl: account.pnl,
      capital: account.capital,
      pnlPct,
      side,
      adlRank: -1, // assigned below
    });
  }

  // Rank longs: descending pnlPct (most profitable first).
  const longs = positions
    .filter(p => p.side === "long")
    .sort((a, b) => (b.pnlPct > a.pnlPct ? 1 : b.pnlPct < a.pnlPct ? -1 : 0));
  longs.forEach((p, i) => { p.adlRank = i; });

  // Rank shorts: descending pnlPct (most profitable short = highest pnlPct
  // magnitude, but pnlPct can be negative; sort descending still puts
  // the "least negative" aka "most profitable" short first).
  const shorts = positions
    .filter(p => p.side === "short")
    .sort((a, b) => (b.pnlPct > a.pnlPct ? 1 : b.pnlPct < a.pnlPct ? -1 : 0));
  shorts.forEach((p, i) => { p.adlRank = i; });

  // Overall ranked list = longs + shorts merged, still sorted by pnlPct desc.
  const ranked = [...longs, ...shorts].sort(
    (a, b) => (b.pnlPct > a.pnlPct ? 1 : b.pnlPct < a.pnlPct ? -1 : 0)
  );

  const result: AdlRankingResult = { ranked, longs, shorts, isTriggered, pnlPosTot, maxPnlCap, dominantSide };
  if (unsupportedReason !== undefined) result.unsupportedReason = unsupportedReason;
  return result;
}

/**
 * Unsupported in v17: `ExecuteAdl` transaction building is not available in
 * the v17 wrapper path. The ranking, trigger-check, HTTP API, and event parser
 * utilities remain available.
 *
 * This function is kept as a deprecated compatibility stub so consumers get a
 * deterministic error instead of a lower-level removed-instruction throw.
 *
 * @param caller     - Signer — must be the market keeper/admin authority.
 * @param slab       - Slab (market) public key.
 * @param oracle     - Primary oracle public key for this market.
 * @param programId  - Percolator program ID.
 * @param targetIdx  - Account index to deleverage (from `AdlRankedPosition.idx`).
 * @param backupOracles - Optional additional oracle accounts (non-Hyperp markets).
 * @deprecated ExecuteAdl transaction building is not supported in the v17 SDK.
 */
export function buildAdlInstruction(
  _caller: PublicKey,
  _slab: PublicKey,
  _oracle: PublicKey,
  _programId: PublicKey,
  targetIdx: number,
  _backupOracles: PublicKey[] = []
): TransactionInstruction {
  if (!Number.isInteger(targetIdx) || targetIdx < 0) {
    throw new Error(
      `buildAdlInstruction: targetIdx must be a non-negative integer, got ${targetIdx}`,
    );
  }
  throw new Error(V17_ADL_UNSUPPORTED_MESSAGE);
}

/**
 * Choose which ranked position an ADL should target.
 *
 * Exported so the selection rule can be tested directly: `buildAdlTransaction`
 * needs a live Connection and, on v17, cannot complete anyway (see its note), so
 * a test routed through it could not observe the choice.
 *
 * - An explicit `preferSide` always wins.
 * - Otherwise the dominant side's top-ranked position. NOTE this is an SDK
 *   heuristic, not an on-chain rule: the engine pinned to the deployed wrapper
 *   (percolator@f53be74a) contains no long-vs-short OI comparison and no notion
 *   of a "dominant side" at all. It is a reasonable default for a client picking
 *   a candidate, nothing more.
 * - When `dominantSide` is null (engine unparseable, or a layout with no OI
 *   fields such as V0/V2/v12.15) fall back to the overall top-ranked position
 *   rather than guessing a side.
 */
export function selectAdlTarget(
  ranking: Pick<AdlRankingResult, "longs" | "shorts" | "ranked" | "dominantSide">,
  preferSide?: AdlSide,
): AdlRankedPosition | undefined {
  if (preferSide === "long") return ranking.longs[0];
  if (preferSide === "short") return ranking.shorts[0];
  if (ranking.dominantSide === "long") return ranking.longs[0];
  if (ranking.dominantSide === "short") return ranking.shorts[0];
  return ranking.ranked[0];
}

/**
 * Convenience builder: fetch slab, rank positions, pick the highest-ranked
 * target on the given side, and return a ready-to-send `TransactionInstruction`.
 *
 * Returns `null` when ADL is not triggered or no eligible positions exist.
 *
 * NOTE (v17): this cannot produce a usable transaction on the deployed program.
 * When a target IS found it calls `buildAdlInstruction`, which throws
 * V17_ADL_UNSUPPORTED_MESSAGE — the deployed wrapper percolator-prog@19d5d932 has
 * no ExecuteAdl handler. (This module never calls `encodeExecuteAdl`; an earlier
 * revision of this note claimed it did, which was simply wrong.) It is kept for
 * v12 slabs and for when an equivalent v17 instruction lands; the target
 * selection in `selectAdlTarget` stays valid either way.
 *
 * @param connection    - Solana connection.
 * @param caller        - Signer — must be the market keeper/admin authority.
 * @param slab          - Slab (market) public key.
 * @param oracle        - Primary oracle public key.
 * @param programId     - Percolator program ID.
 * @param preferSide    - Optional: target "long" or "short" side only.
 *                        If omitted, picks the dominant side's (greater net OI)
 *                        top-ranked position — or the overall top-ranked position
 *                        when dominantSide is null (engine unparseable, or a
 *                        layout with no OI fields such as V0/V2/v12.15).
 * @param backupOracles - Optional extra oracle accounts.
 *
 * @example
 * ```ts
 * const ix = await buildAdlTransaction(
 *   connection, caller.publicKey, slabKey, oracleKey, PROGRAM_ID
 * );
 * if (ix) {
 *   await sendAndConfirmTransaction(connection, new Transaction().add(ix), [caller]);
 * }
 * ```
 */
export async function buildAdlTransaction(
  connection: Connection,
  caller: PublicKey,
  slab: PublicKey,
  oracle: PublicKey,
  programId: PublicKey,
  preferSide?: AdlSide,
  backupOracles: PublicKey[] = []
): Promise<TransactionInstruction | null> {
  const ranking = await fetchAdlRankedPositions(connection, slab);

  if (!ranking.isTriggered) return null;

  const target = selectAdlTarget(ranking, preferSide);

  if (!target) return null;

  return buildAdlInstruction(caller, slab, oracle, programId, target.idx, backupOracles);
}

// ---------------------------------------------------------------------------
// AdlEvent — on-chain log decoder (PERC-8312)
// ---------------------------------------------------------------------------

/**
 * Decoded on-chain AdlEvent emitted by the `ExecuteAdl` instruction handler.
 *
 * The on-chain handler emits via `sol_log_64(0xAD1E_0001, target_idx, price, closed_lo, closed_hi)`.
 * `sol_log_64` prints 5 decimal u64 values separated by spaces on a single "Program log:" line.
 *
 * Fields:
 * - `tag`       — always `0xAD1E_0001` (2970353665n)
 * - `targetIdx` — slab account index that was deleveraged
 * - `price`     — oracle price used (in market price units, e.g. e6)
 * - `closedAbs` — absolute size of the position closed (i128, reassembled from lo+hi u64 parts)
 *
 * @example
 * ```ts
 * const logs = tx.meta?.logMessages ?? [];
 * const event = parseAdlEvent(logs);
 * if (event) {
 *   console.log("ADL closed position", event.targetIdx, "size", event.closedAbs);
 * }
 * ```
 */
export interface AdlEvent {
  /** Tag discriminator — always 0xAD1E_0001n (2970353665). */
  tag: bigint;
  /** Slab account index that was deleveraged. */
  targetIdx: number;
  /** Oracle price used for the deleverage (market-native units, e.g. lamports/e6). */
  price: bigint;
  /**
   * Absolute position size closed (reassembled from lo+hi u64).
   * This is the i128 absolute value — always non-negative.
   */
  closedAbs: bigint;
}

/** Magic discriminator for the ADL event log line. */
const ADL_EVENT_TAG = 0xAD1E_0001n;

/**
 * Parse the AdlEvent from a transaction's log messages.
 *
 * Searches for a "Program log: <a> <b> <c> <d> <e>" line where the first
 * decimal value equals `0xAD1E_0001` (2970353665). Returns `null` if not found.
 *
 * @param logs - Array of log message strings (from `tx.meta.logMessages`).
 * @param percolatorProgramId - When supplied, only ADL events emitted directly
 *   by this program ID are accepted. Events from CPI-called programs (which can
 *   produce identical `Program log:` lines) are silently ignored. Pass the
 *   program ID used to send the transaction (e.g. `getProgramId().toBase58()`).
 *   Omit only in contexts where the full log has already been filtered.
 * @returns Decoded `AdlEvent` or `null` if the log is not present.
 *
 * @example
 * ```ts
 * const event = parseAdlEvent(tx.meta?.logMessages ?? [], getProgramId().toBase58());
 * if (event) {
 *   console.log(`ADL: idx=${event.targetIdx} price=${event.price} closed=${event.closedAbs}`);
 * }
 * ```
 */
export function parseAdlEvent(
  logs: string[],
  percolatorProgramId?: string,
): AdlEvent | null {
  // Track the runtime invoke stack so we know which program emitted each line.
  // When percolatorProgramId is omitted we skip the filter (legacy behaviour).
  const stack: string[] = [];

  for (const line of logs) {
    if (typeof line !== "string") continue;

    if (percolatorProgramId !== undefined) {
      const inv = /^Program (\S+) invoke \[\d+\]$/.exec(line);
      if (inv) {
        stack.push(inv[1]);
        continue;
      }
      const exit = /^Program (\S+) (?:success|failed(?:: .*)?)$/.exec(line);
      if (exit) {
        // Only pop a matching frame: a stray exit must not unwind Percolator.
        if (stack[stack.length - 1] === exit[1]) stack.pop();
        continue;
      }
      // Only accept lines logged while Percolator itself is the running
      // program (not while a CPI callee is). A nested Percolator self-CPI or a
      // callee returning must not desync this (stack, not a counter).
      if (stack[stack.length - 1] !== percolatorProgramId) continue;
    }

    // sol_log_64 emits (agave syscalls/logging.rs): "Program log: 0xa, 0xb, 0xc, 0xd, 0xe"
    // (5 comma-separated lowercase hex values with 0x prefix).
    const match = line.match(
      /^Program log: (0x[0-9a-fA-F]+), (0x[0-9a-fA-F]+), (0x[0-9a-fA-F]+), (0x[0-9a-fA-F]+), (0x[0-9a-fA-F]+)$/,
    );
    if (!match) continue;

    let tag: bigint;
    try {
      tag = BigInt(match[1]);
    } catch {
      continue;
    }

    if (tag !== ADL_EVENT_TAG) continue;

    try {
      // sol_log_64 args are u64: reject anything wider (forged lines) rather
      // than OR-ing into neighbouring bits or losing Number precision.
      const U64_MAX = (1n << 64n) - 1n;
      const rawIdx = BigInt(match[2]);
      const price = BigInt(match[3]);
      const closedLo = BigInt(match[4]);
      const closedHi = BigInt(match[5]);
      if (
        rawIdx > BigInt(Number.MAX_SAFE_INTEGER) ||
        price > U64_MAX ||
        closedLo > U64_MAX ||
        closedHi > U64_MAX
      ) {
        continue;
      }
      const targetIdx = Number(rawIdx);
      // Reassemble i128 from lo/hi u64 parts (little-endian split).
      const closedAbs = (closedHi << 64n) | closedLo;
      return { tag, targetIdx, price, closedAbs };
    } catch {
      continue;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// fetchAdlRankings — HTTP client for /api/adl/rankings (PERC-8312)
// ---------------------------------------------------------------------------

/**
 * A single ranked position as returned by the /api/adl/rankings endpoint.
 */
export interface AdlApiRanking {
  /** 1-based rank (1 = highest PnL%, first to be deleveraged). */
  rank: number;
  /** Slab account index. Pass as `targetIdx` to `buildAdlInstruction`. */
  idx: number;
  /** Absolute PnL (lamports) as a decimal string. */
  pnlAbs: string;
  /** Capital at entry (lamports) as a decimal string. */
  capital: string;
  /** PnL as millionths of capital (pnl * 1_000_000 / capital). */
  pnlPctMillionths: string;
}

/**
 * Full result from the /api/adl/rankings endpoint.
 */
export interface AdlApiResult {
  slabAddress: string;
  /** pnl_pos_tot from slab engine state (decimal string). */
  pnlPosTot: string;
  /** max_pnl_cap from market config (decimal string, "0" if unconfigured). */
  maxPnlCap: string;
  /** Insurance fund balance (decimal string). */
  insuranceFundBalance: string;
  /** Insurance fund lifetime fee revenue (decimal string). */
  insuranceFundFeeRevenue: string;
  /** Insurance utilization in basis points (0–10000). */
  insuranceUtilizationBps: number;
  /** true if pnlPosTot > maxPnlCap. */
  capExceeded: boolean;
  /** true if insurance fund is fully depleted (balance == 0). */
  insuranceDepleted: boolean;
  /** true if utilization BPS exceeds the configured ADL threshold. */
  utilizationTriggered: boolean;
  /** true if ADL is needed (capExceeded or utilizationTriggered). */
  adlNeeded: boolean;
  /** Excess PnL above cap (decimal string). */
  excess: string;
  /** Ranked positions (empty if adlNeeded=false). */
  rankings: AdlApiRanking[];
}

/** Max chars of an HTTP error body kept in a fetchAdlRankings error message. */
const MAX_ERROR_BODY_CHARS = 200;

/**
 * Fetch ADL rankings from the Percolator API.
 *
 * Calls `GET <apiBase>/api/adl/rankings?slab=<address>` and returns the
 * parsed result. Use this from the frontend or keeper to determine ADL
 * trigger status and pick the target index.
 *
 * @param apiBase  - Base URL of the Percolator API (e.g. `https://api.percolator.io`).
 * @param slab     - Slab (market) public key or base58 address string.
 * @param fetchFn  - Optional custom fetch implementation (defaults to global `fetch`).
 * @returns Parsed `AdlApiResult`.
 * @throws On HTTP error or JSON parse failure.
 *
 * @example
 * ```ts
 * const result = await fetchAdlRankings("https://api.percolator.io", slabKey);
 * if (result.adlNeeded && result.rankings.length > 0) {
 *   const target = result.rankings[0]; // rank 1 = highest PnL%
 *   const ix = buildAdlInstruction(caller, slabKey, oracleKey, PROGRAM_ID, target.idx);
 * }
 * ```
 */
export async function fetchAdlRankings(
  apiBase: string,
  slab: PublicKey | string,
  fetchFn: typeof fetch = fetch,
): Promise<AdlApiResult> {
  const slabStr = typeof slab === "string" ? slab : slab.toBase58();
  const base = apiBase.replace(/\/$/, "");
  const url = `${base}/api/adl/rankings?slab=${encodeURIComponent(slabStr)}`;

  let res: Response;
  try {
    res = await fetchFn(url);
  } catch (err) {
    // Node's fetch repeats the raw URL in some errors ("Failed to parse URL from <url>").
    throw redactUrlError(err, apiBase, url);
  }
  if (!res.ok) {
    let body = "";
    try { body = await res.text(); } catch { /* ignore */ }
    // A gateway may echo the request URL/path (and so the key) on error: mask it, then cap.
    body = redactSecretsInText(body, apiBase, url);
    if (body.length > MAX_ERROR_BODY_CHARS) body = `${body.slice(0, MAX_ERROR_BODY_CHARS)}…`;
    throw new Error(
      `fetchAdlRankings: HTTP ${res.status} from ${redactUrl(url)}${body ? ` — ${body}` : ""}`,
    );
  }

  const json: unknown = await res.json();

  // Runtime validation — the API response shape is not guaranteed
  if (typeof json !== "object" || json === null) {
    throw new Error("fetchAdlRankings: API returned non-object response");
  }
  const obj = json as Record<string, unknown>;
  if (!Array.isArray(obj.rankings)) {
    throw new Error("fetchAdlRankings: API response missing rankings array");
  }
  if (typeof obj.adlNeeded !== "boolean") {
    throw new Error(`fetchAdlRankings: invalid adlNeeded field: ${obj.adlNeeded}`);
  }
  if (typeof obj.capExceeded !== "boolean") {
    throw new Error(`fetchAdlRankings: invalid capExceeded field: ${obj.capExceeded}`);
  }
  if (typeof obj.slabAddress !== "string") {
    throw new Error(`fetchAdlRankings: invalid slabAddress field: ${obj.slabAddress}`);
  }
  if (typeof obj.pnlPosTot !== "string") {
    throw new Error(`fetchAdlRankings: invalid pnlPosTot field: ${obj.pnlPosTot}`);
  }
  if (typeof obj.maxPnlCap !== "string") {
    throw new Error(`fetchAdlRankings: invalid maxPnlCap field: ${obj.maxPnlCap}`);
  }
  for (const entry of obj.rankings) {
    if (typeof entry !== "object" || entry === null) {
      throw new Error("fetchAdlRankings: invalid ranking entry (not an object)");
    }
    const r = entry as Record<string, unknown>;
    if (typeof r.idx !== "number" || !Number.isInteger(r.idx) || r.idx < 0) {
      throw new Error(`fetchAdlRankings: invalid ranking idx: ${r.idx}`);
    }
  }

  return json as AdlApiResult;
}
