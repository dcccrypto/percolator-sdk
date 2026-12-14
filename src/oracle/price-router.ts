/**
 * Smart Price Router — automatic oracle selection for any token.
 *
 * Given a token mint, discovers all available price sources (DexScreener, Pyth, Jupiter),
 * ranks them by liquidity/reliability, and returns the best oracle config.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type PriceSourceType = "pyth" | "dex" | "jupiter";

export interface PriceSource {
  type: PriceSourceType;
  /** Pool address (dex), Pyth feed ID (pyth), or mint (jupiter) */
  address: string;
  /** DEX id for dex sources */
  dexId?: string;
  /** Pair label e.g. "SOL / USDC" */
  pairLabel?: string;
  /** USD liquidity depth — higher is better */
  liquidity: number;
  /** Latest spot price in USD */
  price: number;
  /** Confidence score 0-100 (composite of liquidity, staleness, reliability) */
  confidence: number;
}

export interface PriceRouterResult {
  mint: string;
  bestSource: PriceSource | null;
  allSources: PriceSource[];
  /** ISO timestamp of resolution */
  resolvedAt: string;
}

/** Options for {@link resolvePrice}. */
export interface ResolvePriceOptions {
  timeoutMs?: number;
}

const DEFAULT_RESOLVE_TIMEOUT_MS = 15_000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const STRICT_DECIMAL = /^\d+(\.\d+)?([eE][+-]?\d+)?$|^\.\d+([eE][+-]?\d+)?$/;

/** Strict decimal parse: rejects trailing junk ('12abc', '1.5.3'); returns 0 if invalid. */
function parseStrictPrice(v: unknown): number {
  const str = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!STRICT_DECIMAL.test(str)) return 0;
  const n = Number(str);
  return Number.isFinite(n) ? n : 0;
}

function combineAbortSignals(signals: AbortSignal[]): AbortSignal {
  const already = signals.find((s) => s.aborted);
  if (already) {
    const c = new AbortController();
    c.abort(already.reason);
    return c.signal;
  }
  const active = signals.filter((s) => !s.aborted);
  // Defensive: resolvePrice always passes two signals, so these are unreachable via the public API.
  /* v8 ignore start */
  if (active.length === 0) {
    const c = new AbortController();
    c.abort();
    return c.signal;
  }
  if (active.length === 1) return active[0];
  /* v8 ignore stop */
  const ctrl = new AbortController();
  for (const s of active) {
    s.addEventListener("abort", () => ctrl.abort(s.reason), { once: true });
  }
  return ctrl.signal;
}

const SUPPORTED_DEX_IDS = new Set(["pumpswap", "raydium", "meteora"]);

/**
 * Parse DexScreener pairs for a queried mint.
 *
 * DexScreener's `priceUsd` is ALWAYS the price of the pair's BASE token. A pair returned for
 * `/tokens/<mint>` may have the queried mint on the quote side, in which case `priceUsd` is the
 * price of the OTHER token. #353: only pairs whose `baseToken.address` equals `mint` are
 * attributed (no quote-side inversion), so a quote-side match can never become a wrong price.
 *
 * @param json - Raw DexScreener response body.
 * @param mint - The queried mint (base58). Compared exactly (base58 is case-sensitive).
 * @returns Up to 10 sources, sorted by liquidity descending.
 */
function parseDexScreenerPairs(json: unknown, mint: string): PriceSource[] {
  if (!isRecord(json)) return [];
  const rawPairs = json.pairs;
  if (!Array.isArray(rawPairs)) return [];
  const sources: PriceSource[] = [];

  for (const pair of rawPairs) {
    if (!isRecord(pair)) continue;
    if (pair.chainId !== "solana") continue;
    // #353: priceUsd is the base token's price; require the queried mint to BE the base token.
    if (!isRecord(pair.baseToken) || pair.baseToken.address !== mint) continue;
    const dexId = String(pair.dexId || "").toLowerCase();
    if (!SUPPORTED_DEX_IDS.has(dexId)) continue;

    let liquidity = 0;
    if (isRecord(pair.liquidity) && typeof pair.liquidity.usd === "number" && Number.isFinite(pair.liquidity.usd)) {
      liquidity = pair.liquidity.usd;
    }
    if (liquidity < 100) continue;

    let confidence = 30;
    if (liquidity > 1_000_000) confidence = 90;
    else if (liquidity > 100_000) confidence = 75;
    else if (liquidity > 10_000) confidence = 60;
    else if (liquidity > 1_000) confidence = 45;

    const priceUsd = pair.priceUsd;
    const price =
      typeof priceUsd === "string" || typeof priceUsd === "number"
        ? parseStrictPrice(priceUsd)
        : 0;

    // #222: priceUsd of "0" / non-numeric / missing parses to 0. Confidence derives
    // from liquidity, so a high-liquidity zero-price pair would sort to the top and
    // become bestSource with price 0, outranking a valid Jupiter/Pyth fallback. Skip
    // any source without a usable positive price.
    if (!Number.isFinite(price) || !(price > 0)) continue;

    let baseSym = "?";
    let quoteSym = "?";
    if (isRecord(pair.baseToken) && typeof pair.baseToken.symbol === "string") {
      baseSym = pair.baseToken.symbol;
    }
    if (isRecord(pair.quoteToken) && typeof pair.quoteToken.symbol === "string") {
      quoteSym = pair.quoteToken.symbol;
    }

    const addr = pair.pairAddress;
    sources.push({
      type: "dex",
      address: typeof addr === "string" ? addr : "",
      dexId,
      pairLabel: `${baseSym} / ${quoteSym}`,
      liquidity,
      price,
      confidence,
    });
  }

  sources.sort((a, b) => b.liquidity - a.liquidity);
  return sources.slice(0, 10);
}

/**
 * Parse a Jupiter price row.
 *
 * Handles BOTH shapes:
 *   v3 (current): { "<mint>": { usdPrice, liquidity, decimals, ... } }
 *   v2 (retired): { data: { "<mint>": { price, mintSymbol } } }
 *
 * v2 was retired — `https://api.jup.ag/price/v2` returns HTTP 404 — which meant
 * `fetchJupiterSource` returned null on every real call and EVERY Jupiter
 * cross-validation in this module was silently inert, including the #227/#315
 * Pyth enrichment guard. The v2 branch is kept only so a caller pinning an old
 * mock or a proxy that still speaks v2 keeps working.
 */
function parseJupiterMintEntry(
  json: unknown,
  mint: string,
): { price: number; mintSymbol: string; liquidity: number } | null {
  if (!isRecord(json)) return null;

  // v3: the mint is a top-level key.
  const v3Row = json[mint];
  if (isRecord(v3Row) && v3Row.usdPrice !== undefined && v3Row.usdPrice !== null) {
    const price = parseStrictPrice(v3Row.usdPrice);
    if (!Number.isFinite(price) || price <= 0) return null;
    const liquidity =
      typeof v3Row.liquidity === "number" && Number.isFinite(v3Row.liquidity)
        ? v3Row.liquidity
        : 0;
    return { price, mintSymbol: "?", liquidity };
  }

  // v2 (retired): rows live under `data`.
  const data = json.data;
  if (!isRecord(data)) return null;
  const row = data[mint];
  if (!isRecord(row)) return null;
  const rawPrice = row.price;
  if (rawPrice === undefined || rawPrice === null) return null;
  const price = parseStrictPrice(rawPrice);
  if (!Number.isFinite(price) || price <= 0) return null;
  let mintSymbol = "?";
  if (typeof row.mintSymbol === "string") mintSymbol = row.mintSymbol;
  return { price, mintSymbol, liquidity: 0 };
}

// ---------------------------------------------------------------------------
// Top Solana tokens with known Pyth feeds (feed ID → symbol)
// ---------------------------------------------------------------------------

export const PYTH_SOLANA_FEEDS: Record<string, { symbol: string; mint: string }> = {
  // SOL
  "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d": { symbol: "SOL", mint: "So11111111111111111111111111111111111111112" },
  // BTC
  "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43": { symbol: "BTC", mint: "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E" },
  // ETH
  "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace": { symbol: "ETH", mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs" },
  // USDC
  "eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a": { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
  // USDT
  "2b89b9dc8fdf9f34709a5b106b472f0f39bb6ca9ce04b0fd7f2e971688e2e53b": { symbol: "USDT", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB" },
  // BONK
  "72b021217ca3fe68922a19aaf990109cb9d84e9ad004b4d2025ad6f529314419": { symbol: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  // JTO
  "b43660a5f790c69354b0729a5ef9d50d68f1df92107540210b9cccba1f947cc2": { symbol: "JTO", mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL" },
  // JUP
  "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996": { symbol: "JUP", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  // PYTH
  "0bbf28e9a841a1cc788f6a361b17ca072d0ea3098a1e5df1c3922d06719579ff": { symbol: "PYTH", mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3" },
  // RAY
  "91568bae053f70f0c3fbf32eb55df25ec609fb8a21cfb1a0e3b34fc3caa1eab0": { symbol: "RAY", mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R" },
  // ORCA
  "37505261e557e251f40c2c721e52c4c8bfb2e54a12f450d0e24078276ad51b95": { symbol: "ORCA", mint: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE" },
  // MNGO
  "f9abf5eb70a2e68e21b72b68cc6e0a4d25e1d77e1ec16eae5b93068a2cb81f90": { symbol: "MNGO", mint: "MangoCzJ36AjZyKwVj3VnYU4GTonjfVEnJmvvWaxLac" },
  // MSOL
  "c2289a6a43d2ce91c6f55caec370f4acc38a2ed477f58813334c6d03749ff2a4": { symbol: "MSOL", mint: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So" },
  // JITOSOL
  "67be9f519b95cf24338801051f9a808eff0a578ccb388db73b7f6fe1de019ffb": { symbol: "JITOSOL", mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn" },
  // WIF
  "4ca4beeca86f0d164160323817a4e42b10010a724c2217c6ee41b54e6c5c4b03": { symbol: "WIF", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  // RENDER
  "3573eb14b04aa0e4f7cf1e7ae1c2a0e3bc6100b2e476876ca079e10e2c42d7c6": { symbol: "RENDER", mint: "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof" },
  // W
  "eff7446475e218517566ea99e72a4abec2e1bd8498b43b7d8331e29dcb059389": { symbol: "W", mint: "85VBFQZC9TZkfaptBWjvUw7YbZjy52A6mjtPGjstQAmQ" },
  // TNSR
  "05ecd4597cd48fe13d6cc3596c62af4f9675aee06e2e0ca164a73be4b0813f3b": { symbol: "TNSR", mint: "TNSRxcUxoT9xBG3de7PiJyTDYu7kskLqcpddxnEJAS6" },
  // HNT
  "649fdd7ec08e8e2a20f425729854e90293dcbe2376abc47197a14da6ff339756": { symbol: "HNT", mint: "hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux" },
  // MOBILE
  "ff4c53361e36a9b1caa490f1e46e07e3c472d54d2a4856a1e4609bd4db36bff0": { symbol: "MOBILE", mint: "mb1eu7TzEc71KxDpsmsKoucSSuuoGLv1drys1oP2jh6" },
  // IOT
  "8bdd20f0c68bf7370a19389bbb3d17c1db7956c38efa08b2f3dd0e5db9b8c1ef": { symbol: "IOT", mint: "iotEVVZLEywoTn1QdwNPddxPWszn3zFhEot3MfL9fns" },
};
Object.freeze(PYTH_SOLANA_FEEDS);

// Reverse lookup: mint → feed ID
const MINT_TO_PYTH_FEED = new Map<string, { feedId: string; symbol: string }>();
for (const [feedId, info] of Object.entries(PYTH_SOLANA_FEEDS)) {
  MINT_TO_PYTH_FEED.set(info.mint, { feedId, symbol: info.symbol });
}

// ---------------------------------------------------------------------------
// DexScreener fetcher
// ---------------------------------------------------------------------------

const DEFAULT_FETCH_TIMEOUT_MS = 10_000;

function effectiveSignal(signal?: AbortSignal): AbortSignal {
  // resolvePrice always supplies a signal; the fallback is defensive only.
  /* v8 ignore start */
  return signal ?? AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS);
  /* v8 ignore stop */
}

async function fetchDexSources(mint: string, signal?: AbortSignal): Promise<PriceSource[]> {
  try {
    const resp = await fetch(
      `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(mint)}`,
      {
        signal: effectiveSignal(signal),
        headers: { "User-Agent": "percolator/1.0" },
      },
    );
    if (!resp.ok) return [];
    const json: unknown = await resp.json();
    return parseDexScreenerPairs(json, mint);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Pyth lookup
// ---------------------------------------------------------------------------

function lookupPythSource(mint: string): PriceSource | null {
  const entry = MINT_TO_PYTH_FEED.get(mint);
  if (!entry) return null;
  return {
    type: "pyth",
    address: entry.feedId,
    pairLabel: `${entry.symbol} / USD (Pyth)`,
    liquidity: Infinity, // Pyth is considered deep liquidity
    price: 0, // We don't fetch live price here; caller can enrich
    confidence: 95, // Pyth is highest reliability for supported tokens
  };
}

// ---------------------------------------------------------------------------
// Jupiter price fallback
// ---------------------------------------------------------------------------

async function fetchJupiterSource(mint: string, signal?: AbortSignal): Promise<PriceSource | null> {
  try {
    const resp = await fetch(
      `https://api.jup.ag/price/v3?ids=${encodeURIComponent(mint)}`,
      {
        signal: effectiveSignal(signal),
        headers: { "User-Agent": "percolator/1.0" },
      },
    );
    if (!resp.ok) return null;
    const json: unknown = await resp.json();
    const row = parseJupiterMintEntry(json, mint);
    if (!row) return null;
    return {
      type: "jupiter",
      address: mint,
      pairLabel: `${row.mintSymbol} / USD (Jupiter)`,
      // v3 reports aggregate routable liquidity; v2 did not (falls back to 0).
      // Used below to decide whether Jupiter is a credible enough reference to
      // demote a disagreeing pool.
      liquidity: row.liquidity,
      price: row.price,
      confidence: 40, // Fallback — lower confidence
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Main resolver
// ---------------------------------------------------------------------------

export async function resolvePrice(
  mint: string,
  signal?: AbortSignal,
  options?: ResolvePriceOptions,
): Promise<PriceRouterResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_RESOLVE_TIMEOUT_MS;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal
    ? combineAbortSignals([signal, timeoutSignal])
    : timeoutSignal;

  const [dexSources, jupiterSource] = await Promise.all([
    fetchDexSources(mint, combinedSignal),
    fetchJupiterSource(mint, combinedSignal),
  ]);

  // #227: cross-validate a manipulable DEX source against an independent Jupiter
  // reference. Originally this threshold (now tightened to 5% by #315) only gated
  // whether a Pyth source got enriched (see below), so a token with NO Pyth feed —
  // the common case for permissionless markets — had its top DEX source ranked
  // purely on self-reported liquidity, with no check against an independent price
  // at all. A single high-liquidity-labeled pool (manipulable via flash loan, per
  // the SECURITY NOTE in dex-oracle.ts) could win bestSource outright even when
  // Jupiter's aggregated price disagreed by an arbitrary amount. Cap the top DEX
  // source's confidence to Jupiter's when they diverge beyond the same tightened
  // threshold used for Pyth enrichment, so it can no longer outrank a disagreeing
  // independent reference purely on liquidity. The source stays in allSources for
  // transparency; only its ranking weight is reduced.
  const MAX_ENRICHMENT_DEVIATION = 0.05; // 5% (#315)
  // How far below Jupiter's own confidence a distrusted DEX source is placed. It
  // must be STRICTLY below, not equal: allSources is [...dexSources, jupiterSource]
  // and Array.prototype.sort is stable, so an equal score leaves the DEX source
  // ahead and bestSource unchanged.
  const DISTRUST_CONFIDENCE_MARGIN = 1;
  // Pools demoted for diverging from a credible Jupiter price. Enrichment must not
  // use them as its reference.
  const demotedDex = new Set<PriceSource>();
  if (jupiterSource && jupiterSource.price > 0) {
    // SCOPE: this runs before the Pyth branch and therefore also reorders sources
    // for Pyth-listed mints. Enrichment below skips demoted pools (see
    // `demotedDex`), so a divergent deepest pool cannot block an honest pair;
    // Pyth's own confidence (95) still outranks everything here.
    //
    // CREDIBILITY GATE: only demote when Jupiter reports real routable liquidity.
    // Jupiter is an aggregate across venues, so it is normally the better
    // reference — but with v2 retired a malformed/empty response used to yield a
    // liquidity-0 row, and demoting a deep honest pool in favour of that would
    // make the resolved price WORSE. If Jupiter reports no depth we leave the
    // ranking alone rather than trust it.
    const jupiterIsCredible = jupiterSource.liquidity > 0;
    const distrusted = Math.max(0, jupiterSource.confidence - DISTRUST_CONFIDENCE_MARGIN);
    if (jupiterIsCredible) {
      // Demote EVERY divergent DEX source, not just dexSources[0]: fetchDexSources
      // returns up to 10 pools and confidence is a step function of liquidity, so a
      // second pool in the same tier would otherwise keep its score and win
      // bestSource at the divergent price.
      for (const dex of dexSources) {
        const nonPythMid = (dex.price + jupiterSource.price) / 2;
        const nonPythDeviation = Math.abs(dex.price - jupiterSource.price) / nonPythMid;
        if (nonPythDeviation > MAX_ENRICHMENT_DEVIATION) {
          dex.confidence = Math.min(dex.confidence, distrusted);
          demotedDex.add(dex);
        }
      }
    }
  }

  const pythSource = lookupPythSource(mint);

  const allSources: PriceSource[] = [];

  // Add Pyth if available (highest priority for supported tokens)
  if (pythSource) {
    // Enrich Pyth price from Jupiter or DEX if available.
    // Guard: only push a Pyth source when we have at least one live price
    // reference — pushing price=0 would cause encodePushOraclePrice to throw
    // at crank time on devnet/mainnet.
    // Reference pool: the deepest pool NOT demoted above. dexSources is sorted by
    // liquidity, so dexSources[0] may be a demoted (divergent) pool while a shallower
    // pool agrees with Jupiter; using [0] then skipped Pyth for no reason.
    // If every pool was demoted, fall back to [0] so the divergence check below
    // still refuses enrichment.
    const enrichDex = dexSources.find((d) => !demotedDex.has(d)) ?? dexSources[0];
    const dexPrice = enrichDex?.price ?? 0;
    const jupPrice = jupiterSource?.price ?? 0;
    // #227: cross-validate the enrichment reference so a single manipulable DEX
    // source cannot poison the Pyth price. When BOTH DEX and Jupiter are present,
    // require agreement within 5% and use the mid; if they diverge, skip enrichment
    // entirely (don't push a Pyth source). With exactly one source, use it at reduced
    // confidence. Never push price=0 — encodePushOraclePrice throws on it at crank time.
    //
    // The original 50% tolerance allowed a pool operator to manipulate a low-TVL
    // DEX pool to +49% of true price while Jupiter remained at true price — a deviation
    // of ~39% passes the 50% gate — causing the enriched Pyth price to be 24.5% above
    // true, which can trigger mass incorrect liquidations on markets using EWMA oracle mode.
    let enrichedPrice = 0;
    let singleSource = false;
    if (dexPrice > 0 && jupPrice > 0) {
      const mid = (dexPrice + jupPrice) / 2;
      const deviation = Math.abs(dexPrice - jupPrice) / mid;
      if (deviation <= MAX_ENRICHMENT_DEVIATION) {
        enrichedPrice = mid;
      } else {
        // Sources disagree beyond 5% — refuse to enrich the Pyth source.
        // DEX and Jupiter are still added below at their own confidence levels.
        console.warn(
          `[percolator-sdk] resolvePrice: DEX (${dexPrice}) and Jupiter (${jupPrice}) ` +
          `diverge by ${(deviation * 100).toFixed(1)}% > ${MAX_ENRICHMENT_DEVIATION * 100}% ` +
          `— Pyth enrichment skipped to prevent oracle manipulation.`,
        );
      }
    } else if (dexPrice > 0 || jupPrice > 0) {
      enrichedPrice = dexPrice > 0 ? dexPrice : jupPrice;
      singleSource = true;
    }
    if (enrichedPrice > 0) {
      pythSource.price = enrichedPrice;
      if (singleSource) {
        pythSource.confidence = Math.min(pythSource.confidence, 50);
      }
      allSources.push(pythSource);
    }
  }

  // Add DEX sources
  allSources.push(...dexSources);

  // Add Jupiter as fallback
  if (jupiterSource) {
    allSources.push(jupiterSource);
  }

  // Sort by confidence descending (already accounts for liquidity/reliability)
  allSources.sort((a, b) => b.confidence - a.confidence);

  return {
    mint,
    bestSource: allSources[0] || null,
    allSources,
    resolvedAt: new Date().toISOString(),
  };
}
