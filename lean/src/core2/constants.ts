/**
 * Constants of the rewritten Core, from Percolator/Layout.lean and the Records.lean files. Nothing here touches the network.
 */

export const POS_SCALE = 1_000_000n;
export const ADL_ONE = 1_000_000_000n;
export const ADL_MIN = 1_000_000n;
/** index units per price unit: price counters (kLong / kShort) and funding are counted in 1/10,000 of a price unit */
export const K_SCALE = 10_000n;
export const BPS_DEN = 10_000n;
export const K_ZERO = 1n << 62n;
export const PREM_ZERO = 1n << 62n;
export const MAX_PRICE = 1_000_000_000_000n;
export const MAX_OI = 10_000_000_000_000n;
export const MAX_MKT_NOTIONAL = 100_000_000_000_000_000n;
export const MAX_RAW = 10_000_000_000_000_000n;
export const MAX_STALENESS = 1_512_000n;
export const MAX_LEGS = 8;
export const MAX_PASSED_MARKETS = 2 * MAX_LEGS;
export const SLOTS_PER_8H = 72_000n;
export const FUND_DEN_K = 7_200_000n;
export const MAX_FUND_8H_BPS = 1_000n;
export const MAX_PREM_WEIGHT_E6 = 250_000n;
export const U64_MAX = (1n << 64n) - 1n;

export const STATUS = { ACTIVE: 0, WINDDOWN: 1, RESOLVED: 2, TOMBSTONED: 3 } as const;
export const STATUS_NAMES = ["Active", "WindDown", "Resolved", "Tombstoned"] as const;
export const SIDE = { FLAT: 0, LONG: 1, SHORT: 2 } as const;
export const SIDE_NAMES = ["flat", "long", "short"] as const;

/** account markers (first 4 bytes, little endian) */
export const MAGIC = {
  DEX: 0x58454450, MARKET: 0x50544b4d, PORTFOLIO: 0x4f4c4650, CLOSED: 0x44454144, MRET: 0x5445524d,
  ADAPTER: 0x5044414f, FEED: 0x44454546, INS_POOL: 0x50534e49, INS_RECEIPT: 0x52534e49, REWARD: 0x4d574552,
  EPOCH: 0x48435045, BID: 0x52444942,
} as const;

/** Core operation numbers (the first data byte) */
export const IX = {
  InitDex: 0, CreateMarket: 2, UpdateOracle: 4, InitPortfolio: 5, DepositCollateral: 6, WithdrawCollateral: 7,
  DepositInsurance: 8, WithdrawInsurance: 9, RefreshPortfolio: 10, Trade: 11, Liquidate: 12, ClearDeadLeg: 13,
  StartWindDown: 14, Takeover: 15, ResolveMarket: 16, ClaimResolved: 17, CloseAccount: 19, ClaimReward: 21,
  SetPortfolioMatcher: 22, TradeWithMatcher: 23, DepositBuffer: 24, WithdrawBuffer: 25, CloseMarket: 26,
} as const;

export const DEX_SIZE = 80;
export const MARKET_SIZE = 424;
export const PORTFOLIO_HEADER_SIZE = 136;
export const LEG_SIZE = 96;
export const PORTFOLIO_SIZE = PORTFOLIO_HEADER_SIZE + MAX_LEGS * LEG_SIZE; // 904
export const ADAPTER_CFG_SIZE = 472;
export const FEED_SIZE = 32;
export const INS_POOL_SIZE = 168;
export const MODULE_INS_RECEIPT_SIZE = 128;
export const REWARD_CFG_SIZE = 368;
export const EPOCH_STATE_SIZE = 96;
export const BID_RECEIPT_SIZE = 120;
export const PROPAMM_CTX_SIZE = 272;
export const MINT_SIZE = 82;

export const DexOff = { vaultBump: 4, decimals: 5, allowFreeze: 6, quoteMint: 8, vaultPda: 40, nextMarketId: 72 } as const;
export const MktOff = {
  magic: 0, status: 4, maxFrontBps: 6, marketId: 8, dex: 16, oracleAuth: 48, rewardRecipient: 80, insuranceAuth: 112,
  bufferAuth: 144, rentTo: 176, imBps: 208, mmBps: 216, liqFeeBps: 224, tradeFeeBps: 232, maxMoveBps: 240, maxOi: 248,
  minMm: 256, maxStaleness: 264, fundingCfg: 272, markPrice: 280, lastOracleSlot: 288, premiumEwma: 296, kLong: 304,
  kShort: 312, oiLong: 320, oiShort: 328, rawBasisLong: 336, rawBasisShort: 344, activeLegs: 352, realizedPool: 360,
  insurance: 368, totalPosPnl: 376, insFronted: 384, buffer: 392, rewardAccrued: 400, resolvedNum: 408, resolvedDen: 416,
} as const;
export const PflOff = {
  magic: 0, dex: 8, owner: 40, matcherCtx: 72, capital: 104, totalLockedMm: 112, totalMm: 120, totalIm: 128,
  headerSize: PORTFOLIO_HEADER_SIZE, legStride: LEG_SIZE,
} as const;
export const LegOff = {
  active: 0, side: 1, marketId: 8, market: 16, rawBasis: 48, entryK: 56, posPnl: 64, cachedMm: 72, cachedIm: 80, lockedMm: 88,
} as const;
export const AdapterOff = {
  pdaBump: 4, feedType: 5, quoteFeedType: 6, flags: 7, percProg: 8, market: 40, feedAccount: 72, maxFeedAge: 104,
  maxConfBps: 112, fundingBps: 120, feedOwner: 128, feedId: 160, quoteFeed: 192, quoteFeedOwner: 224, quoteFeedId: 256,
  ewmaAlphaBps: 288, average: 296, ewmaMaxDevBps: 304, movedAt: 312, baseSeen: 320, baseLive: 328, baseId: 336,
  basePrice: 344, baseConf: 352, baseTime: 360, baseLookedAt: 368, quoteSeen: 376, quoteLive: 384, quoteId: 392,
  quotePrice: 400, quoteConf: 408, quoteTime: 416, quoteLookedAt: 424, dex: 432, marketId: 464,
} as const;
export const FEED_TYPE = { CUSTOM: 0, PYTH_V2: 1, CHAINLINK: 2, SWITCHBOARD: 3 } as const;

/** Which Core rule set the stack runs. This package speaks only the rewritten Core; the older rules are on the SDK's main branch. */
export const CORE_RULES = ["rewrite-v1"] as const;
export type CoreRules = (typeof CORE_RULES)[number];
export function parseCoreRules(v: unknown, where = "coreRules"): CoreRules {
  if (v === "rewrite-v1") return v;
  throw new Error(`${where}: this SDK speaks only "rewrite-v1", got "${String(v ?? "(missing)")}"`);
}
