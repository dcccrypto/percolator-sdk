/**
 * Parsers of every account of the rewritten Core and of the Insurance, Reward, OracleAdapter and PropAmm programs, from
 * Percolator/Records.lean and the Records.lean beside each program. Input: the raw bytes (Buffer or Uint8Array).
 * A parser throws on a wrong size or marker.
 */
import { PublicKey } from "@solana/web3.js";
import { u8, u16, u32, u64, pk, isZero, expectAccount } from "./bytes.js";
import {
  MAGIC, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, PORTFOLIO_HEADER_SIZE, LEG_SIZE, MAX_LEGS, ADAPTER_CFG_SIZE, FEED_SIZE,
  INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, REWARD_CFG_SIZE, EPOCH_STATE_SIZE, BID_RECEIPT_SIZE, PROPAMM_CTX_SIZE,
  DexOff, MktOff, PflOff, LegOff, AdapterOff, STATUS_NAMES, SIDE_NAMES,
} from "./constants.js";

export interface Dex { vaultBump: number; decimals: number; allowFreeze: number; quoteMint: PublicKey; vault: PublicKey; nextMarketId: bigint }
export function parseDex(b: Uint8Array): Dex {
  expectAccount(b, MAGIC.DEX, DEX_SIZE, "Dex");
  return {
    vaultBump: u8(b, DexOff.vaultBump), decimals: u8(b, DexOff.decimals), allowFreeze: u8(b, DexOff.allowFreeze),
    quoteMint: pk(b, DexOff.quoteMint), vault: pk(b, DexOff.vaultPda), nextMarketId: u64(b, DexOff.nextMarketId),
  };
}

export interface Market {
  status: number; statusName: string; reserved: number;
  /** share of the insurance that may be lent to pay winners, in bps */
  maxFrontBps: bigint;
  marketId: bigint; dex: PublicKey; oracleAuth: PublicKey;
  /** zero key = nobody */
  rewardRecipient: PublicKey;
  insuranceAuth: PublicKey | null; bufferAuth: PublicKey | null; rentTo: PublicKey;
  imBps: bigint; mmBps: bigint; liqFeeBps: bigint; tradeFeeBps: bigint; maxMoveBps: bigint; maxOi: bigint; minMm: bigint;
  maxStaleness: bigint;
  /** packed: bits 32..47 = cap of the funding in bps per 8 h, bits 48..63 = slots over which the premium decays */
  fundingCfg: bigint; maxFund8hBps: number; premiumDecaySlots: bigint;
  markPrice: bigint; lastOracleSlot: bigint; premiumEwma: bigint;
  /** price + funding counters, biased by K_ZERO, in 1/10,000 of a price unit */
  kLong: bigint; kShort: bigint;
  /** contracts open on each side, and units that the traders of that side hold */
  oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint;
  activeLegs: bigint; realizedPool: bigint; insurance: bigint;
  /** gains owed to traders and not yet paid */
  totalPosPnl: bigint;
  insFronted: bigint; buffer: bigint; rewardAccrued: bigint; resolvedNum: bigint; resolvedDen: bigint;
}
export function parseMarket(b: Uint8Array): Market {
  expectAccount(b, MAGIC.MARKET, MARKET_SIZE, "Market");
  const O = MktOff, status = u8(b, O.status), fundingCfg = u64(b, O.fundingCfg);
  const w = (o: number) => u64(b, o);
  return {
    status, statusName: STATUS_NAMES[status] ?? `?${status}`, reserved: u8(b, 5), maxFrontBps: BigInt(u16(b, O.maxFrontBps)),
    marketId: w(O.marketId), dex: pk(b, O.dex), oracleAuth: pk(b, O.oracleAuth), rewardRecipient: pk(b, O.rewardRecipient),
    insuranceAuth: isZero(b, O.insuranceAuth) ? null : pk(b, O.insuranceAuth),
    bufferAuth: isZero(b, O.bufferAuth) ? null : pk(b, O.bufferAuth), rentTo: pk(b, O.rentTo),
    imBps: w(O.imBps), mmBps: w(O.mmBps), liqFeeBps: w(O.liqFeeBps), tradeFeeBps: w(O.tradeFeeBps),
    maxMoveBps: w(O.maxMoveBps), maxOi: w(O.maxOi), minMm: w(O.minMm), maxStaleness: w(O.maxStaleness),
    fundingCfg, maxFund8hBps: Number((fundingCfg >> 32n) & 0xffffn), premiumDecaySlots: (fundingCfg >> 48n) & 0xffffn,
    markPrice: w(O.markPrice), lastOracleSlot: w(O.lastOracleSlot), premiumEwma: w(O.premiumEwma),
    kLong: w(O.kLong), kShort: w(O.kShort), oiLong: w(O.oiLong), oiShort: w(O.oiShort),
    rawBasisLong: w(O.rawBasisLong), rawBasisShort: w(O.rawBasisShort), activeLegs: w(O.activeLegs),
    realizedPool: w(O.realizedPool), insurance: w(O.insurance), totalPosPnl: w(O.totalPosPnl), insFronted: w(O.insFronted),
    buffer: w(O.buffer), rewardAccrued: w(O.rewardAccrued), resolvedNum: w(O.resolvedNum), resolvedDen: w(O.resolvedDen),
  };
}

export interface Leg {
  /** place in the portfolio, 0..7 (ClaimResolved names it) */
  index: number;
  side: number; sideName: "flat" | "long" | "short";
  marketId: bigint; market: PublicKey;
  /** units held (contracts, unless a liquidation has cut the side) */
  rawBasis: bigint;
  entryK: bigint;
  /** gain that is booked and not yet paid */
  posPnl: bigint;
  cachedMm: bigint; cachedIm: bigint; lockedMm: bigint;
}
export interface Portfolio {
  dex: PublicKey; owner: PublicKey;
  /** zero key = no matcher */
  matcherCtx: PublicKey;
  /** free money */
  capital: bigint;
  totalLockedMm: bigint; totalMm: bigint; totalIm: bigint;
  /** places in use only (a flat one still holds an unpaid gain) */
  legs: Leg[];
}
export function parseLeg(b: Uint8Array, index: number): Leg {
  const at = PORTFOLIO_HEADER_SIZE + index * LEG_SIZE, side = u8(b, at + LegOff.side);
  return {
    index, side, sideName: SIDE_NAMES[side] ?? "flat", marketId: u64(b, at + LegOff.marketId), market: pk(b, at + LegOff.market),
    rawBasis: u64(b, at + LegOff.rawBasis), entryK: u64(b, at + LegOff.entryK), posPnl: u64(b, at + LegOff.posPnl),
    cachedMm: u64(b, at + LegOff.cachedMm), cachedIm: u64(b, at + LegOff.cachedIm), lockedMm: u64(b, at + LegOff.lockedMm),
  };
}
export function parsePortfolio(b: Uint8Array): Portfolio {
  expectAccount(b, MAGIC.PORTFOLIO, PORTFOLIO_SIZE, "Portfolio");
  const legs: Leg[] = [];
  for (let i = 0; i < MAX_LEGS; i++) if (u8(b, PORTFOLIO_HEADER_SIZE + i * LEG_SIZE + LegOff.active) !== 0) legs.push(parseLeg(b, i));
  return {
    dex: pk(b, PflOff.dex), owner: pk(b, PflOff.owner), matcherCtx: pk(b, PflOff.matcherCtx), capital: u64(b, PflOff.capital),
    totalLockedMm: u64(b, PflOff.totalLockedMm), totalMm: u64(b, PflOff.totalMm), totalIm: u64(b, PflOff.totalIm), legs,
  };
}
/** places with a position (not flat) */
export const openLegs = (p: Portfolio): Leg[] => p.legs.filter((l) => l.side !== 0);

export interface AdapterSide { seen: bigint; live: boolean; id: bigint; price: bigint; conf: bigint; time: bigint; lookedAt: bigint }
export interface AdapterConfig {
  pdaBump: number; feedType: number; quoteFeedType: number; flags: number;
  percolator: PublicKey; market: PublicKey; feed: PublicKey; feedOwner: PublicKey; feedId: Uint8Array;
  maxFeedAge: bigint; maxConfBps: bigint; fundingBps: bigint;
  hasQuote: boolean; quoteFeed: PublicKey | null; quoteFeedOwner: PublicKey | null; quoteFeedId: Uint8Array | null;
  hybridAfterHours: boolean; ewmaAlphaBps: bigint; ewmaMaxDevBps: bigint;
  /** the adapter's running average and the slot it last moved */
  average: bigint; movedAt: bigint;
  base: AdapterSide; quote: AdapterSide;
  /** the Dex and market number seen at Init: a crank is refused for any other market at that address */
  dex: PublicKey; marketId: bigint;
}
export function parseAdapterConfig(b: Uint8Array): AdapterConfig {
  expectAccount(b, MAGIC.ADAPTER, ADAPTER_CFG_SIZE, "AdapterConfig");
  const O = AdapterOff, flags = u8(b, O.flags), hasQuote = (flags & 1) !== 0;
  const side = (at: number): AdapterSide => ({
    seen: u64(b, at), live: u64(b, at + 8) !== 0n, id: u64(b, at + 16), price: u64(b, at + 24), conf: u64(b, at + 32),
    time: u64(b, at + 40), lookedAt: u64(b, at + 48),
  });
  return {
    pdaBump: u8(b, O.pdaBump), feedType: u8(b, O.feedType), quoteFeedType: u8(b, O.quoteFeedType), flags,
    percolator: pk(b, O.percProg), market: pk(b, O.market), feed: pk(b, O.feedAccount), feedOwner: pk(b, O.feedOwner),
    feedId: b.slice(O.feedId, O.feedId + 32), maxFeedAge: u64(b, O.maxFeedAge), maxConfBps: u64(b, O.maxConfBps),
    fundingBps: u64(b, O.fundingBps), hasQuote, quoteFeed: hasQuote ? pk(b, O.quoteFeed) : null,
    quoteFeedOwner: hasQuote ? pk(b, O.quoteFeedOwner) : null,
    quoteFeedId: hasQuote ? b.slice(O.quoteFeedId, O.quoteFeedId + 32) : null,
    hybridAfterHours: (flags & 8) !== 0, ewmaAlphaBps: u64(b, O.ewmaAlphaBps), ewmaMaxDevBps: u64(b, O.ewmaMaxDevBps),
    average: u64(b, O.average), movedAt: u64(b, O.movedAt), base: side(O.baseSeen), quote: side(O.quoteSeen),
    dex: pk(b, O.dex), marketId: u64(b, O.marketId),
  };
}

export interface Feed { price: bigint; conf: bigint; publishSlot: bigint }
export function parseFeed(b: Uint8Array): Feed {
  if (b.length < FEED_SIZE || u32(b, 0) !== MAGIC.FEED) throw new Error("Feed: not a custom feed account");
  return { price: u64(b, 8), conf: u64(b, 16), publishSlot: u64(b, 24) };
}

export interface InsPool {
  bump: number; poolKind: number; cooldownSlots: bigint; totalShares: bigint; percolator: PublicKey; dex: PublicKey;
  market: PublicKey; quoteMint: PublicKey; withdrawDelaySlots: bigint; marketId: bigint;
}
export function parseInsPool(b: Uint8Array): InsPool {
  expectAccount(b, MAGIC.INS_POOL, INS_POOL_SIZE, "InsPool");
  return {
    bump: u8(b, 4), poolKind: u8(b, 5), cooldownSlots: u64(b, 8), totalShares: u64(b, 16), percolator: pk(b, 24),
    dex: pk(b, 56), market: pk(b, 88), quoteMint: pk(b, 120), withdrawDelaySlots: u64(b, 152), marketId: u64(b, 160),
  };
}

export interface ModuleInsReceipt {
  shares: bigint; pool: PublicKey; owner: PublicKey; lastDepositSlot: bigint; pendingWithdrawShares: bigint;
  withdrawUnlockSlot: bigint; startSlot: bigint; exitCapPayout: bigint; minShares: bigint;
}
export function parseModuleInsReceipt(b: Uint8Array): ModuleInsReceipt {
  expectAccount(b, MAGIC.INS_RECEIPT, MODULE_INS_RECEIPT_SIZE, "InsReceipt");
  return {
    shares: u64(b, 8), pool: pk(b, 16), owner: pk(b, 48), lastDepositSlot: u64(b, 80), pendingWithdrawShares: u64(b, 88),
    withdrawUnlockSlot: u64(b, 96), startSlot: u64(b, 104), exitCapPayout: u64(b, 112), minShares: u64(b, 120),
  };
}

export interface RewardCfg {
  pdaBump: number; quoteDecimals: number; targetDecimals: number; percolator: PublicKey; dex: PublicKey; market: PublicKey;
  quoteMint: PublicKey; quoteVault: PublicKey; targetMint: PublicKey; targetEscrow: PublicKey; targetTokProg: PublicKey;
  activeEpochAcc: PublicKey; epochSlots: bigint; minBatch: bigint; rate: bigint; activeEpochId: bigint; activeQuote: bigint;
  rollover: bigint; pendingClaims: bigint; marketId: bigint; minRate: bigint;
}
export function parseRewardCfg(b: Uint8Array): RewardCfg {
  expectAccount(b, MAGIC.REWARD, REWARD_CFG_SIZE, "RewardCfg");
  return {
    pdaBump: u8(b, 4), quoteDecimals: u8(b, 6), targetDecimals: u8(b, 7), percolator: pk(b, 8), dex: pk(b, 40),
    market: pk(b, 72), quoteMint: pk(b, 104), quoteVault: pk(b, 136), targetMint: pk(b, 168), targetEscrow: pk(b, 200),
    targetTokProg: pk(b, 232), activeEpochAcc: pk(b, 264), epochSlots: u64(b, 296), minBatch: u64(b, 304),
    rate: u64(b, 312), activeEpochId: u64(b, 320), activeQuote: u64(b, 328), rollover: u64(b, 336),
    pendingClaims: u64(b, 344), marketId: u64(b, 352), minRate: u64(b, 360),
  };
}

export interface EpochState {
  settled: boolean; cfg: PublicKey; epochId: bigint; pot: bigint; virtBids: bigint; totalBids: bigint; quotePaid: bigint;
  startSlot: bigint; endSlot: bigint;
}
export function parseEpochState(b: Uint8Array): EpochState {
  expectAccount(b, MAGIC.EPOCH, EPOCH_STATE_SIZE, "EpochState");
  return {
    settled: u8(b, 4) !== 0, cfg: pk(b, 8), epochId: u64(b, 40), pot: u64(b, 48), virtBids: u64(b, 56),
    totalBids: u64(b, 64), quotePaid: u64(b, 72), startSlot: u64(b, 80), endSlot: u64(b, 88),
  };
}

export interface BidReceipt { cfg: PublicKey; epochAcc: PublicKey; bidder: PublicKey; epochId: bigint; amount: bigint }
export function parseBidReceipt(b: Uint8Array): BidReceipt {
  expectAccount(b, MAGIC.BID, BID_RECEIPT_SIZE, "BidReceipt");
  return { cfg: pk(b, 8), epochAcc: pk(b, 40), bidder: pk(b, 72), epochId: u64(b, 104), amount: u64(b, 112) };
}

export interface PropAmmCtx {
  /** number of the last request answered */
  seq: bigint;
  owner: PublicKey; halfSpreadBps: bigint; impactBps: bigint; maxFillQty: bigint; paused: boolean;
  /** numbers of the markets it quotes (1..8) */
  markets: bigint[];
}
export function parsePropAmmCtx(b: Uint8Array): PropAmmCtx {
  expectAccount(b, MAGIC.MRET, PROPAMM_CTX_SIZE, "PropAmm context");
  return {
    seq: u64(b, 8), owner: pk(b, 144), halfSpreadBps: u64(b, 176), impactBps: u64(b, 184), maxFillQty: u64(b, 192),
    paused: u8(b, 200) !== 0, markets: Array.from({ length: Math.min(u8(b, 201), 8) }, (_, i) => u64(b, 208 + 8 * i)),
  };
}

export type DecodedAccount =
  | { kind: "dex"; data: Dex } | { kind: "market"; data: Market } | { kind: "portfolio"; data: Portfolio }
  | { kind: "adapterCfg"; data: AdapterConfig } | { kind: "feed"; data: Feed } | { kind: "insPool"; data: InsPool }
  | { kind: "insReceipt"; data: ModuleInsReceipt } | { kind: "rewardCfg"; data: RewardCfg }
  | { kind: "epochState"; data: EpochState } | { kind: "bidReceipt"; data: BidReceipt }
  | { kind: "propAmmCtx"; data: PropAmmCtx };
export type AccountKind = DecodedAccount["kind"];

/** Typed value of any account of these programs, by marker and exact size; null when it is none of them. */
export function decodeAccount(b: Uint8Array): DecodedAccount | null {
  if (b.length < 8) return null;
  const is = (magic: number, size: number) => b.length === size && u32(b, 0) === magic;
  if (is(MAGIC.DEX, DEX_SIZE)) return { kind: "dex", data: parseDex(b) };
  if (is(MAGIC.MARKET, MARKET_SIZE)) return { kind: "market", data: parseMarket(b) };
  if (is(MAGIC.PORTFOLIO, PORTFOLIO_SIZE)) return { kind: "portfolio", data: parsePortfolio(b) };
  if (is(MAGIC.ADAPTER, ADAPTER_CFG_SIZE)) return { kind: "adapterCfg", data: parseAdapterConfig(b) };
  if (is(MAGIC.FEED, FEED_SIZE)) return { kind: "feed", data: parseFeed(b) };
  if (is(MAGIC.INS_POOL, INS_POOL_SIZE)) return { kind: "insPool", data: parseInsPool(b) };
  if (is(MAGIC.INS_RECEIPT, MODULE_INS_RECEIPT_SIZE)) return { kind: "insReceipt", data: parseModuleInsReceipt(b) };
  if (is(MAGIC.REWARD, REWARD_CFG_SIZE)) return { kind: "rewardCfg", data: parseRewardCfg(b) };
  if (is(MAGIC.EPOCH, EPOCH_STATE_SIZE)) return { kind: "epochState", data: parseEpochState(b) };
  if (is(MAGIC.BID, BID_RECEIPT_SIZE)) return { kind: "bidReceipt", data: parseBidReceipt(b) };
  if (is(MAGIC.MRET, PROPAMM_CTX_SIZE)) return { kind: "propAmmCtx", data: parsePropAmmCtx(b) };
  return null;
}
