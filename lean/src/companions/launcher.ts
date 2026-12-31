/**
 * Client for Companions.Launcher v11 (launcher.so), for the rewritten Core: instruction builders and account parsers. Account orders and
 * data layouts mirror Companions/Launcher.lean (`InitIx`, `LaunchIx`, `CfgOff`, `RecOff`).
 * `isOurMarket` is the client's listing rule; it reads the record, the market, the launcher cfg, the registry, the oracle cfg and
 * the leg feed accounts. Its unit rows are e2e/launcher-client12-unit.ts (identity) and e2e/launcher-client16-unit.ts (reason strings);
 * its e2e rows are e2e/launcher-findings12-e2e.ts.
 * Claims: see the header of Companions/Launcher.lean; ci/launcher_claims.py checks the prose of this file.
 */
import { PublicKey, TransactionInstruction, AccountMeta } from "@solana/web3.js";
/** browser-safe little-endian signed i64 read (no Buffer BigInt method; the app's Buffer polyfill lacks them). */
const i64 = (b: Uint8Array, o: number): bigint => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigInt64(o, true);

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

export const LAUNCHER_CFG_SIZE = 544;
export const FEED_REGISTRY_SIZE = 11_328;
export const REG_MAX = 64;
export const FEED_TYPE = { pyth: 1, chainlink: 2, switchboard: 3 } as const;
export const MARKET_RECORD_SIZE = 272;
export const LAUNCHER_VERSION = 11;
/** Core's market account, which the creator makes in the same transaction: owned by Core, zeroed, and it signs. */
export const MARKET_SIZE = 424;
/** Pyth push oracle (writes the price-feed PDAs) and receiver (owns them): the same ids on devnet and mainnet. */
export const PYTH_PUSH_PROGRAM = new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
export const PYTH_RECEIVER = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
/** Pyth sponsored push feeds (shard 0) on devnet (looked up 15 Dec 2026): feed id, PDA, bump. */
export const PYTH_DEVNET_FEEDS = {
  SOL: { feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d", pda: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE", bump: 252 },
  BTC: { feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", pda: "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo", bump: 254 },
  ETH: { feedId: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace", pda: "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC", bump: 255 },
} as const;
/** v7 canonical Core mark terms of a verified market (Launcher.lean CANON_*_STALENESS / MOVE / FUND). */
export const CANON_MARK = { minStaleness: 300n, maxStaleness: 1500n, minMoveBps: 2n, maxMoveBps: 100n, maxFund8hBps: 100n, maxFundStepBps: 5n } as const;
/** v6 canonical oracle terms of a verified market (Launcher.lean CANON_*). */
export const CANON = { maxAgeSecs: 60n, maxAgeSlots: 150n, maxConfBps: 200n, /** v10 (r6 #2) */ minConfBps: 50n, minAlphaBps: 5000n, minDevBps: 10n,
  minMultBps: 5000n, maxMultBps: 20000n, minFundDt: 1n, maxFundDt: 600n } as const;
export const BPF_UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
export const ORACLE_CLASS = { oracleAdapter: 0, feedRelay: 1 } as const;
export const SPLIT_SEED = Buffer.from("lspl");
export const LERR = {
  progMismatch: 900, dexMismatch: 901, mintMismatch: 902, mktMismatch: 903, cfgMismatch: 904, badSplitPda: 905,
  feeTooLow: 906, badParams: 907, badDestination: 908, nothingAccrued: 909, birthMismatch: 910,
  badBufferAuth: 911, badInsuranceAuth: 912, badAdapter: 913, feedNotAllowed: 914, alreadyActive: 915,
  gateMismatch: 918, notAuthorized: 919, badRelay: 913,
  oracleTerms: 1090, feedNotPinned: 1091, badVersion: 1092,
  feedNotRegistered: 1094, markTerms: 1095, badRegistry: 1096, stillValid: 1097, notPushFeed: 1099,
  markOffFeed: 1130, notPinnable: 1131, markResolution: 1132, mktNotActive: 1133, markHeadroom: 1134, markStale: 1135,
  badRiskCfg: 1136,
} as const;
/** v10 (council lean-launcher-r6) liveness terms of a verified mark (Launcher.lean CANON_MAX_MARK_AGE / CANON_MAX_MARK). */
export const CANON_LIVE = { maxMarkAge: 150n, maxMark: 500_000_000_000n, /** v10 r8: Launcher.lean CANON_MAX_MARK_DEV_BPS (bps of the source price) */ maxMarkDevBps: 200n } as const;
/** Core MAX_PRICE (E6, Percolator Layout.lean). */
export const MAX_PRICE = 1_000_000_000_000n;
/** Pyth push-oracle price-feed PDA [shard u16 LE, feed_id] (Toly percolator-cli src/lean/pyth.ts `derivePythPriceFeedAccount`). */
export function derivePushFeed(pushProg: PublicKey, shard: number, feedId: Buffer): [PublicKey, number] {
  const s = Buffer.alloc(2); s.writeUInt16LE(shard, 0);
  return PublicKey.findProgramAddressSync([s, feedId], pushProg);
}

export function deriveSplitPda(launcher: PublicKey, record: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([SPLIT_SEED, record.toBuffer()], launcher);
}

/** The launcher program's BPF-upgradeable ProgramData address (holds its upgrade authority). */
export function deriveProgramData(lp: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([lp.toBuffer()], BPF_UPGRADEABLE_LOADER)[0];
}

/** The buffer pool of a market (InsuranceModule Op 7): `LaunchMarket` accepts only this address, with the cooldown and delay of the cfg. */
export function deriveBufferPool(insuranceModule: PublicKey, market: PublicKey, cooldown: bigint, delay: bigint): [PublicKey, number] {
  const n = Buffer.alloc(16); n.writeBigUInt64LE(cooldown, 0); n.writeBigUInt64LE(delay, 8);
  return PublicKey.findProgramAddressSync([Buffer.from("bufp"), market.toBuffer(), n.subarray(0, 8), n.subarray(8, 16)], insuranceModule);
}

/** The one split of the trading fee of a new launch, bps; the creator gets the rest, 16 %. */
export const FEE_SPLIT = { protocolBps: 2000n, bufferBps: 1600n, liquidityBps: 4800n } as const;

/** Op 0. `protocolBps + bufferBps + liquidityBps <= 10_000`; the creator receives the rest. */
export function initLauncher(lp: PublicKey, a: {
  cfg: PublicKey; percolator: PublicKey; dex: PublicKey; protocolOwner: PublicKey; insuranceModule: PublicKey; oracleAdapter: PublicKey;
  protocolBps: bigint; bufferBps: bigint; minTradeFeeBps: bigint; bufCooldown: bigint; bufDelay: bigint; feedOwners: PublicKey[];
  /** signer, the launcher program's upgrade authority. */
  authority: PublicKey;
  /** the cfg's fresh FeedRegistry account (owned by the launcher, FEED_REGISTRY_SIZE, signs). */
  registry: PublicKey;
  /** the FeedRelay program; with it LaunchMarket accepts oracle class 1 and `activate` a FeedRelay mode-1 cfg (record.verified = 2). */
  feedRelay?: PublicKey;
  /** BetaGate GateCfg pin (zero = no gate). */
  gateCfg?: PublicKey;
  /** the Pyth push-oracle program (zero disables Pyth registration). */
  pythPushProg?: PublicKey;
  /** the part of the pools' liquidity, and the RiskController whose pools get it; without it the split is the older one, of three parts. */
  liquidity?: { bps: bigint; riskController: PublicKey };
}) {
  const d = Buffer.alloc(a.liquidity ? 248 : 240);   // Launcher.lean InitIx
  [a.protocolBps, a.bufferBps, a.minTradeFeeBps, a.bufCooldown, a.bufDelay].forEach((v, i) => d.writeBigUInt64LE(v, 8 + 8 * i));
  if (a.feedOwners.length > 3) throw new Error("initLauncher: feedOwners length above 3");
  a.feedOwners.forEach((k, i) => k.toBuffer().copy(d, 48 + 32 * i));
  a.gateCfg?.toBuffer().copy(d, 144);
  a.feedRelay?.toBuffer().copy(d, 176);
  a.pythPushProg?.toBuffer().copy(d, 208);
  if (a.liquidity) d.writeBigUInt64LE(a.liquidity.bps, 240);
  return new TransactionInstruction({ programId: lp,
    keys: [w(a.cfg, true), r(a.percolator), r(a.dex), r(a.protocolOwner), r(a.insuranceModule), r(a.oracleAdapter),
      r(lp), r(deriveProgramData(lp)), r(a.authority, true), w(a.registry, true), ...(a.liquidity ? [r(a.liquidity.riskController)] : [])], data: d });
}

/** The terms of a market. There is no first price here: the market has none until its oracle gives one. */
export interface LaunchParams {
  imBps: bigint; mmBps: bigint; liqFeeBps: bigint; tradeFeeBps: bigint; maxMoveBps: bigint;
  maxOi: bigint; maxStaleness: bigint; minMm: bigint; fundingCfg?: bigint; insuranceAuth?: PublicKey; bufferAuth?: PublicKey;
}

/** Op 1. `market` is a fresh Core account (MARKET_SIZE) and signs; its rent goes back to `creator` when it closes (`rentTo`). */
export function launchMarket(lp: PublicKey, a: {
  cfg: PublicKey; record: PublicKey; creator: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey;
  mint: PublicKey; oracleAuth: PublicKey; splitPda: PublicKey; bump: number; bufBump: number; params: LaunchParams;
  /** v5: the oracle cfg whose PDA is `oracleAuth` (Toly OracleAdapter cfg for class 0, FeedRelay cfg for class 1) and its bump. */
  oracleCfg: PublicKey; oracleBump: number; oracleClass?: 0 | 1;
  /** BetaGate accounts (`gateProg`, `gateCfg`, `permit`), for a cfg that pins a gate. */
  gate?: { gateProg: PublicKey; gateCfg: PublicKey; permit: PublicKey };
}) {
  const p = a.params, d = Buffer.alloc(176);
  d.writeUInt8(1, 0);
  d.writeUInt8(a.bump, 1);
  d.writeUInt8(a.bufBump, 2);
  d.writeUInt8(a.oracleClass ?? 0, 3);
  d.writeUInt8(a.oracleBump, 4);
  a.oracleCfg.toBuffer().copy(d, 144);
  [p.imBps, p.mmBps, p.liqFeeBps, p.tradeFeeBps, p.maxMoveBps, p.maxOi, p.maxStaleness, p.minMm, p.fundingCfg ?? 0n]
    .forEach((v, i) => d.writeBigUInt64LE(v, 8 + 8 * i));
  (p.insuranceAuth ?? PublicKey.default).toBuffer().copy(d, 80);
  (p.bufferAuth ?? PublicKey.default).toBuffer().copy(d, 112);
  return new TransactionInstruction({
    programId: lp,
    keys: [w(a.cfg), w(a.record, true), r(a.creator, true), r(a.percolator), w(a.dex), w(a.market, true), r(a.mint), r(a.oracleAuth), r(a.splitPda),
      ...(a.gate ? [r(a.gate.gateProg), r(a.gate.gateCfg), w(a.gate.permit)] : [])],
    data: d,
  });
}

/** The shortest waits of the buffer pool of a launched market, in slots: InitLauncher and LaunchMarket refuse shorter ones (badParams). The
 *  waits of a launcher are in its cfg (`parseLauncherCfg`: bufCooldown, bufDelay). */
export const MIN_BUF_COOLDOWN = 150n, MIN_BUF_DELAY = 1500n;

/** Op 2. Anybody may call it; everything the market accrued is paid out at once (`feeParts` says to whom). `bufPool`: the market's `bufferAuth`.
 *  `liquidity`: for every record with `liquidityBps` above 0: the pool's config (`deriveRiskCfg` in risk.ts) and, once the pool is there, its portfolio
 *  (`lpPfl` at byte 104 of the config). Send it in the transaction of every deposit into the buffer, before the deposit: whoever comes in has a
 *  share of what waits otherwise. */
export const MIN_POOL_SHARES = 2_000n;
export function distribute(lp: PublicKey, a: {
  cfg: PublicKey; record: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; splitPda: PublicKey;
  mint: PublicKey; dexVault: PublicKey; protocolTok: PublicKey; creatorTok: PublicKey; tokenProgram: PublicKey; bufTok: PublicKey; bufPool: PublicKey;
  liquidity?: { cfg: PublicKey; portfolio?: PublicKey | null };
}) {
  return new TransactionInstruction({
    programId: lp,
    keys: [r(a.cfg), w(a.record), r(a.percolator), r(a.dex), w(a.market), r(a.splitPda), r(a.mint), w(a.dexVault),
      w(a.protocolTok), w(a.creatorTok), r(a.tokenProgram), w(a.bufTok), r(a.bufPool),
      ...(a.liquidity ? [r(a.liquidity.cfg), ...(a.liquidity.portfolio ? [w(a.liquidity.portfolio)] : [])] : [])],
    data: Buffer.from([2]),
  });
}
/** Who gets what of `fees`, as the program pays it (Launcher.lean `splitProtocol`, `planBuffer`, `splitLiquidity`, `splitCreator`).
 *  `buffer`: the buffer can be paid (its pool is its own by `isOurBufferPool` and has `MIN_POOL_SHARES` or more; the market's status does not matter); `pool`: the creator's liquidity pool is there. */
export function feeParts(rec: { protocolBps: bigint; bufferBps: bigint; liquidityBps: bigint }, fees: bigint, x: { buffer: boolean; pool: boolean }) {
  const part = (bps: bigint) => (fees * bps) / 10_000n, lb = rec.liquidityBps, buffer = x.buffer ? part(rec.bufferBps) : 0n;
  const protocol = part(rec.protocolBps) + (lb === 0n && !x.buffer ? part(rec.bufferBps) : 0n);
  const liquidity = lb === 0n || !x.pool ? 0n : fees - protocol - buffer - part(10_000n - rec.protocolBps - rec.bufferBps - lb);
  return { protocol, buffer, liquidity, creator: fees - protocol - buffer - liquidity };
}
/** the InsuranceModule's pool account: its size, magic and field offsets (`InsuranceModule.Rec.Pool`; `parseInsPool` in core2/accounts.ts reads all of it) */
const IM_POOL = { size: 168, magic: 0x50534e49, kind: 5, percolator: 24, dex: 56, market: 88, mint: 120, marketId: 160 } as const;
/** Is this account the buffer pool of this market (Launcher.lean `bufOurs`)? The address alone does not say it: a market's key can have been used
 *  before, on another dex or for an older market. Ask before you show, fill or pay a buffer. `market`: the Core account, `cfg`: `parseLauncherCfg`. */
export function isOurBufferPool(cfg: ReturnType<typeof parseLauncherCfg>, market: { key: PublicKey; data: Buffer }, pool: { owner: PublicKey; data: Buffer } | null): boolean {
  if (!pool || !pool.owner.equals(cfg.insuranceModule) || pool.data.length !== IM_POOL.size) return false;
  const p = pool.data;
  return p.readUInt32LE(0) === IM_POOL.magic && p[IM_POOL.kind] === 1 && pk(p, IM_POOL.market).equals(market.key) && u64(p, IM_POOL.marketId) === u64(market.data, 8)
    && pk(p, IM_POOL.percolator).equals(cfg.percolator) && pk(p, IM_POOL.dex).equals(cfg.dex) && pk(p, IM_POOL.mint).equals(cfg.quoteMint);
}

/** one instruction byte: a number outside 0..255 is an error, not its last eight bits */
const u8 = (v: number, what: string): number => { if (!Number.isInteger(v) || v < 0 || v > 255) throw new Error(`${what} must be 0..255, got ${v}`); return v; };
/** Op 3. `legs`: the adapter base feed [and quote feed], or the relay source, each with its registry entry index. */
export function activate(lp: PublicKey, a: { cfg: PublicKey; record: PublicKey; market: PublicKey; adapterCfg: PublicKey; bufPool: PublicKey;
  registry: PublicKey; legs: { feed: PublicKey; idx: number }[] }) {
  if (a.legs.length < 1 || a.legs.length > 2) throw new Error("activate: 1 or 2 legs");
  return new TransactionInstruction({ programId: lp,
    keys: [r(a.cfg), w(a.record), r(a.market), r(a.adapterCfg), r(a.bufPool), r(a.registry), ...a.legs.map((l) => r(l.feed))],
    data: Buffer.from([3, u8(a.legs[0].idx, "activate: idx"), u8(a.legs[1]?.idx ?? 0, "activate: idx")]) });
}

/** v7 Op 5: protocolOwner registers one feed account (Pyth: the push-oracle PDA for (shard, feed id), with its bump). */
export function registerFeed(lp: PublicKey, a: { cfg: PublicKey; registry: PublicKey; protocolOwner: PublicKey; feed: PublicKey; feedType: number; shard?: number; bump?: number }) {
  const d = Buffer.alloc(5); d.writeUInt8(5, 0); d.writeUInt8(a.feedType, 1); d.writeUInt16LE(a.shard ?? 0, 2); d.writeUInt8(a.bump ?? 0, 4);
  return new TransactionInstruction({ programId: lp, keys: [r(a.cfg), w(a.registry), r(a.protocolOwner, true), r(a.feed)], data: d });
}
/** v8 Op 8: protocolOwner re-attests registry entry `idx` against the live push-feed account (`bump` = its push PDA bump) and makes it
 *  live again (revives a retired entry in place). */
export function refreshFeed(lp: PublicKey, a: { cfg: PublicKey; registry: PublicKey; protocolOwner: PublicKey; feed: PublicKey; idx: number; bump: number }) {
  return new TransactionInstruction({ programId: lp, keys: [r(a.cfg), w(a.registry), r(a.protocolOwner, true), r(a.feed)], data: Buffer.from([8, u8(a.idx, "refreshFeed: idx"), u8(a.bump, "refreshFeed: bump")]) });
}
/** v7 Op 6: protocolOwner retires registry entry `idx` (Op 8 `refreshFeed` re-attests an entry). */
export function retireFeed(lp: PublicKey, a: { cfg: PublicKey; registry: PublicKey; protocolOwner: PublicKey; idx: number }) {
  return new TransactionInstruction({ programId: lp, keys: [r(a.cfg), w(a.registry), r(a.protocolOwner, true)], data: Buffer.from([6, u8(a.idx, "retireFeed: idx")]) });
}
/** v7 Op 7 `Unverify`: the record, its oracle cfg, the registry and the leg feed accounts with their entry indexes. */
export function unverify(lp: PublicKey, a: { cfg: PublicKey; record: PublicKey; oracleCfg: PublicKey; registry: PublicKey; legs: { feed: PublicKey; idx: number }[] }) {
  return new TransactionInstruction({ programId: lp, keys: [r(a.cfg), w(a.record), r(a.oracleCfg), r(a.registry), ...a.legs.map((l) => r(l.feed))],
    data: Buffer.from([7, u8(a.legs[0].idx, "unverify: idx"), u8(a.legs[1]?.idx ?? 0, "unverify: idx")]) });
}
/** Op 9 `UnverifyMark`, short form (accounts: cfg, record, market). */
export function unverifyMark(lp: PublicKey, a: { cfg: PublicKey; record: PublicKey; market: PublicKey }) {
  return new TransactionInstruction({ programId: lp, keys: [r(a.cfg), w(a.record), r(a.market)], data: Buffer.from([9]) });
}
/** v10 r7: Op 9 `UnverifyMark`, extended form: the short form's accounts plus the oracle cfg (record.adapterCfg) and the leg feed
 *  account(s) (adapter base [, quote]; relay source). */
export function unverifyMarkDeviation(lp: PublicKey, a: { cfg: PublicKey; record: PublicKey; market: PublicKey; oracleCfg: PublicKey; feeds: PublicKey[] }) {
  return new TransactionInstruction({ programId: lp, keys: [r(a.cfg), w(a.record), r(a.market), r(a.oracleCfg), ...a.feeds.map((f) => r(f))], data: Buffer.from([9]) });
}
/** v10 r7: the registered price legs of an oracle cfg (adapter: feedAccount [, quoteFeed]; relay: sourceAccount), in the order Op 9 / Activate take them. */
export function oracleLegKeys(oracleClass: number, oracleCfgData: Buffer): PublicKey[] {
  const legs = [pk(oracleCfgData, 72)];
  if (oracleClass !== 1 && (oracleCfgData[7] & 1) !== 0) legs.push(pk(oracleCfgData, 192));
  return legs;
}
/** a display read of a Pyth PriceUpdateV2 account: the floor price in E6 from i64 price @73 and i32 expo @89; null when the data is under
 *  133 bytes, byte 40 (verification level) is not 1, or the price is <= 0, the exponent is outside -18..6 or the price above MAX_PRICE, as in `pythLegE6`. The discriminator is not checked here. */
export function pythPriceE6(b: Buffer): bigint | null {
  if (b.length < 133 || b[40] !== 1) return null;
  const price = i64(b, 73), expo = b.readInt32LE(89);
  if (price <= 0n || expo < -18 || expo > 6) return null;
  const e6 = expo < 0 ? (price * 1_000_000n) / 10n ** BigInt(-expo) : price * 1_000_000n * 10n ** BigInt(expo);
  return e6 <= MAX_PRICE ? e6 : null;
}
/** v10 r7: the price from the leg data by `pythPriceE6`, with no key / owner / feed-id / freshness / confidence checks (for display;
 *  `isOurMarket` uses `oracleSpotChecked`); null when a needed leg is missing or its `pythPriceE6` is null or 0. */
export function oracleSpotE6(oracleClass: number, oracleCfgData: Buffer, feedData: Buffer[]): bigint | null {
  const base = feedData[0] && pythPriceE6(feedData[0]);
  if (!base) return null;
  if (oracleClass === 1 || (oracleCfgData[7] & 1) === 0) return base;
  const q = feedData[1] && pythPriceE6(feedData[1]);
  return q ? (base * 1_000_000n) / q : null;
}
/** v10 r8: client copy of Launcher.lean `markBandU` (the rule is stated there). */
export function markBandOk(mark: bigint, spot: bigint): boolean {
  if (mark > MAX_PRICE || spot > MAX_PRICE) return false;
  const d = mark >= spot ? mark - spot : spot - mark;
  return d * 10_000n <= CANON_LIVE.maxMarkDevBps * spot;
}
/** @deprecated v10 r7 name; r8 replaced the catch-up-time rule with the distance band `markBandOk` (maxMoveBps is ignored). */
export function trackingOk(mark: bigint, spot: bigint, _maxMoveBps?: bigint): boolean { return markBandOk(mark, spot); }
/** a live feed account as the chain sees it (getAccountInfo: key, owner, data) */
export type FeedAccount = { key: PublicKey; owner: PublicKey; data: Buffer };
const DISC_PYTH_V2 = 0xcdf47e9d6323f122n;
/** v10 r8 (council r8 LOW #5): one Pyth PriceUpdateV2 leg, the client copy of Launcher.lean `legReadInto` (the read `verifiedNow` uses; the
 *  rule is stated there, not here). Returns the E6 price, or a string naming the clause that failed. */
export function pythLegE6(f: FeedAccount, pin: { key: PublicKey; owner: PublicKey; feedId: Buffer | null }, maxAge: bigint, maxConfBps: bigint, curTs: bigint, curSlot: bigint): bigint | string {
  if (!f.key.equals(pin.key)) return `leg ${f.key.toBase58()} is not the pinned feed ${pin.key.toBase58()}`;
  if (!f.owner.equals(pin.owner)) return `leg ${f.key.toBase58()} owner ${f.owner.toBase58()} is not the pinned owner`;
  const b = f.data;
  if (b.length < 133 || b.readBigUInt64LE(0) !== DISC_PYTH_V2 || b[40] !== 1) return `leg ${f.key.toBase58()} fails the Full PriceUpdateV2 read (data under 133 bytes, discriminator, or verification level not Full)`;
  if (pin.feedId && !b.subarray(41, 73).equals(pin.feedId)) return `leg ${f.key.toBase58()} has another feed id`;
  const price = i64(b, 73), conf = b.readBigUInt64LE(81), expo = b.readInt32LE(89), pub = i64(b, 93), posted = b.readBigUInt64LE(125);
  if (price <= 0n) return `leg ${f.key.toBase58()} price <= 0`;
  const fresh = pub >= 0n && curTs >= 0n && ((curTs >= pub && curTs - pub <= maxAge) || (pub > curTs && pub - curTs <= 30n)) && posted <= curSlot;
  if (!fresh) return `leg ${f.key.toBase58()} fails the freshness clause (publishTime ${pub}, now ${curTs}, max age ${maxAge} s, postedSlot ${posted}, slot ${curSlot})`;
  let pE6: bigint, cE6: bigint;
  if (expo < 0) { const n = -expo; if (n > 18) return "bad exponent";
    if (n >= 6) { const d = 10n ** BigInt(n - 6); pE6 = BigInt.asUintN(64, price) / d; cE6 = conf / d + (conf % d !== 0n ? 1n : 0n); }
    else { const m = 10n ** BigInt(6 - n); pE6 = price * m; cE6 = conf * m; } }
  else { if (expo > 6) return "bad exponent"; const m = 10n ** BigInt(expo + 6); pE6 = price * m; cE6 = conf * m; }
  if (pE6 <= 0n || pE6 > MAX_PRICE) return `leg ${f.key.toBase58()} price ${pE6} outside (0, MAX_PRICE]`;
  if (cE6 > (pE6 * maxConfBps) / 10_000n) return `leg ${f.key.toBase58()} confidence ${cE6} wider than ${maxConfBps} bps of ${pE6}`;
  return pE6;
}
/** v10 r8: the price the pinned oracle cfg targets now from its live leg accounts, the client copy of Launcher.lean `adapterReadInto` /
 *  `relayReadInto` (the reads `verifiedNow` uses). The chain also checks the oracle cfg's key, owner and size; this function does not
 *  (the caller supplies `cfgData`; it reads a minimum length):
 *  adapter base [/ quote] with the cfg's age / confidence terms and pins; relay: its Pyth source with the relay's terms.
 *  Returns the E6 spot or a string naming the clause that failed or the input not supplied. `feeds` in `oracleLegKeys` order. */
export function oracleSpotChecked(oracleClass: number, cfgData: Buffer, feeds: FeedAccount[], curTs: bigint, curSlot: bigint): bigint | string {
  if (oracleClass === 1) {   // FeedRelay CfgOff: sourceType @5, sourceAccount @72, sourceOwner @104, sourceFeedId @136, maxSourceAge @200, maxConfBps @208
    if (cfgData.length < 216 || cfgData[5] !== FEED_TYPE.pyth) return "relay cfg is under 216 bytes or its source type is not Pyth";
    if (cfgData[7] !== 0) return "relay halt byte is nonzero (FeedRelay CfgOff.halt @7)";   // v10 r9: Launcher.lean `relayReadInto`
    if (!feeds[0]) return "relay source account not supplied";
    return pythLegE6(feeds[0], { key: pk(cfgData, 72), owner: pk(cfgData, 104), feedId: Buffer.from(cfgData.subarray(136, 168)) }, u64(cfgData, 200), u64(cfgData, 208), curTs, curSlot);
  }
  // OracleAdapter AdpOff: feedType @5, quoteFeedType @6, flags @7, feedAccount @72, maxFeedAge @104, maxConfBps @112, feedOwner @128, feedId @160,
  // quoteFeed @192, quoteFeedOwner @224, quoteFeedId @256; FLAG_HAS_QUOTE 1, FLAG_PIN_FID 2, FLAG_PIN_QFID 4
  if (cfgData.length < 432) return "adapter cfg is under 432 bytes";
  const flags = cfgData[7], maxAge = u64(cfgData, 104), maxConf = u64(cfgData, 112);
  if (cfgData[5] !== FEED_TYPE.pyth) return "adapter base leg is not Pyth";
  if (!feeds[0]) return "adapter base feed account not supplied";
  const base = pythLegE6(feeds[0], { key: pk(cfgData, 72), owner: pk(cfgData, 128), feedId: (flags & 2) ? Buffer.from(cfgData.subarray(160, 192)) : null }, maxAge, maxConf, curTs, curSlot);
  if (typeof base === "string" || (flags & 1) === 0) return base;
  if (cfgData[6] !== FEED_TYPE.pyth) return "adapter quote leg is not Pyth";
  if (!feeds[1]) return "adapter quote feed account not supplied";
  const q = pythLegE6(feeds[1], { key: pk(cfgData, 192), owner: pk(cfgData, 224), feedId: (flags & 4) ? Buffer.from(cfgData.subarray(256, 288)) : null }, maxAge, maxConf, curTs, curSlot);
  if (typeof q === "string") return q;
  const r = (base * 1_000_000n) / q;
  return r > 0n && r <= MAX_PRICE ? r : `ratio ${r} outside (0, MAX_PRICE]`;
}
/** v9: Core's clamp step at `mark` is nonzero at the halved (consecutive-slot) rate (Launcher.lean `resolvedU`). */
export function markResolved(mark: bigint, maxMoveBps: bigint): boolean { return (mark * (maxMoveBps >> 1n)) / 10_000n >= 1n; }
/** v10 (r6 #4): resolution with headroom, halved step >= 2 (Launcher.lean `headroomU`). */
export function markHeadroomOk(mark: bigint, maxMoveBps: bigint): boolean { return (mark * (maxMoveBps >> 1n)) / 10_000n >= 2n; }
/** v10 (relay class): client copy of Launcher.lean `markAgeLimitU` (the rule is stated there). */
export function markAgeLimit(oracleClass: number, maxStaleness: bigint): bigint {
  return oracleClass === 1 ? maxStaleness - (maxStaleness >> 4n) : CANON_LIVE.maxMarkAge;
}
/** v10 r11: FeedRelay `holdDtOf`: maxStaleness - max(1, maxStaleness/8). */
export function relayHoldDt(maxStaleness: bigint): bigint { const w = (maxStaleness >> 3n) < 1n ? 1n : maxStaleness >> 3n; return maxStaleness > w ? maxStaleness - w : 0n; }
/** Launcher.lean `CANON_GRACE_SLOTS`. */
export const CANON_GRACE_SLOTS = 316n;
/** v10 r11: client copy of Launcher.lean `unverifyAgeLimitU` (Op 9's limit, not a client rule; the rule is stated there). */
export function unverifyAgeLimit(oracleClass: number, maxStaleness: bigint): bigint {
  const g = (oracleClass === 1 ? relayHoldDt(maxStaleness) : 0n) + CANON_GRACE_SLOTS, m = markAgeLimit(oracleClass, maxStaleness);
  return m <= g ? g : m;
}
/** v10 (r6 root): Launcher.lean `markLiveU` at `markAgeLimit`, as Activate / verifiedNow apply it (Op 9 uses `unverifyAgeLimit`): ACTIVE, mark age <= markAgeLimit,
 *  mark <= CANON_LIVE.maxMark, canonical maxMoveBps, resolution with headroom. Returns the failing clause or null. */
export function markLive(status: number, mark: bigint, maxMoveBps: bigint, curSlot: bigint, lastOracleSlot: bigint, oracleClass = 0, maxStaleness = 0n): string | null {
  const age = curSlot >= lastOracleSlot ? curSlot - lastOracleSlot : 0n, lim = markAgeLimit(oracleClass, maxStaleness);
  if (status !== 0) return `Core market status ${status} is not ACTIVE`;
  if (age > lim) return `mark age ${age} slots exceeds the markAgeLimit ${lim}`;
  if (mark > CANON_LIVE.maxMark) return `mark ${mark} above CANON_LIVE.maxMark ${CANON_LIVE.maxMark}`;
  if (maxMoveBps > CANON_MARK.maxMoveBps) return `maxMoveBps ${maxMoveBps} above canonical`;
  if (!markHeadroomOk(mark, maxMoveBps)) return "clamp-resolution headroom: Core's halved step is below 2";
  return null;
}
/** v9: a seeded EWMA terms check as Activate runs it (Launcher.lean `ewmaTermsU`). */
export function ewmaTermsOk(alpha: bigint, maxDev: bigint, maxMoveBps: bigint): boolean {
  return alpha === 0n || (alpha >= CANON.minAlphaBps && alpha <= 10_000n && (maxDev === 0n || (maxDev >= CANON.minDevBps && maxDev <= 10_000n && alpha * maxDev >= maxMoveBps * 10_000n)));
}
export function parseFeedRegistry(b: Buffer) {
  if (b.length !== FEED_REGISTRY_SIZE || b.readUInt32LE(0) !== 0x52464c50) throw new Error("not a FeedRegistry");
  const count = Number(b.readBigUInt64LE(8)), entries = [];
  if (64 + 176 * count > b.length) throw new Error(`not a FeedRegistry: it counts ${count} feeds, more than fit`);
  for (let i = 0; i < count; i++) { const o = 64 + 176 * i;
    entries.push({ idx: i, feed: pk(b, o), owner: pk(b, o + 32), feedId: Buffer.from(b.subarray(o + 64, o + 96)), ctl1: pk(b, o + 96), ctl2: Buffer.from(b.subarray(o + 128, o + 160)),
      feedType: b[o + 160], status: b[o + 161], shard: b.readUInt16LE(o + 162), regSlot: b.readBigUInt64LE(o + 168) }); }
  return { version: b[4], count, cfg: pk(b, 16), entries };
}
/** the registry index of `feed` (live or retired), or -1 */
export function registryIndex(b: Buffer, feed: PublicKey): number { const e = parseFeedRegistry(b).entries.find((x) => x.feed.equals(feed)); return e ? e.idx : -1; }

const u64 = (b: Buffer, o: number) => b.readBigUInt64LE(o);
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
export function parseLauncherCfg(b: Buffer) {
  if (b.length !== LAUNCHER_CFG_SIZE || b.readUInt32LE(0) !== 0x46434c50) throw new Error("not a LauncherCfg");
  return { version: b[4], feedRegistry: pk(b, 472), pythPushProg: pk(b, 504), percolator: pk(b, 8), dex: pk(b, 40), quoteMint: pk(b, 72), protocolOwner: pk(b, 104),
    insuranceModule: pk(b, 136), oracleAdapter: pk(b, 168), protocolBps: u64(b, 200), bufferBps: u64(b, 208),
    minTradeFeeBps: u64(b, 216), bufCooldown: u64(b, 224), bufDelay: u64(b, 232), marketCount: u64(b, 240),
    feedOwners: [pk(b, 248), pk(b, 280), pk(b, 312)], betaGate: pk(b, 344), feedRelay: pk(b, 376), riskController: pk(b, 408), liquidityBps: u64(b, 440) };
}
export function parseMarketRecord(b: Buffer) {
  if (b.length !== MARKET_RECORD_SIZE || b.readUInt32LE(0) !== 0x524d4c50) throw new Error("not a MarketRecord");
  return { splitBump: b[4], verified: b[5], oracleClass: b[6], oracleBump: b[7], cfg: pk(b, 8), market: pk(b, 40), creator: pk(b, 72), marketId: u64(b, 104),
    protocolBps: u64(b, 112), cumProtocol: u64(b, 120), cumCreator: u64(b, 128), distributions: u64(b, 136),
    launchSlot: u64(b, 144), tradeFeeBps: u64(b, 152), bufferBps: u64(b, 160), cumBuffer: u64(b, 168), adapterCfg: pk(b, 176), liquidityBps: u64(b, 208), cumLiquidity: u64(b, 216) };
}

/**
 * Is this market OURS (`ours`: the flag an indexer / app uses to list, label or route it)? The checks run in the order of the code below;
 * `why` is the first clause that failed, or the input that was not supplied. Related definitions in Launcher.lean: `markLiveU` (this
 * function uses `markAgeLimit`; Op 9 uses `unverifyAgeLimitU`), `markBandU`, `marketBound`. The other clauses have no theorem named here.
 * Rows: client units launcher-client12 U1.* (e2e/launcher-client12-unit.ts) and e2e/launcher-client16-unit.ts, client mutants make-client-mutants-launcher.sh,
 * e2e f12:I1 f12:I2 f12:I3 f12:I4 f12:I5 f12:X1 f12:X3 f12:X5.
 * Fetching: take `marketData` and `marketOwner` from one getAccountInfo(record.market) response, and `cfgData` from
 * getAccountInfo(record.cfg). This function does not check that they come from one instance.
 */
export function isOurMarket(a: {
  recordOwner: PublicKey; recordData: Buffer; market: PublicKey; launcherId: PublicKey; canonicalCfgs: PublicKey[];
  /** the cfg's FeedRegistry account data (cfg.feedRegistry) */ registryData?: Buffer;
  /** record.adapterCfg account data: an OracleAdapter cfg (class 0) or a FeedRelay cfg (class 1) */ oracleCfgData?: Buffer;
  /** v9: the Core market account data (record.market): status and mark resolution */ marketData?: Buffer;
  /** v10: the current cluster slot (getSlot), for the mark's age and the legs' postedSlot clause */ curSlot?: bigint;
  /** v10 r7: the live leg account data in `oracleLegKeys` order (r8: superseded by `feedAccounts`; data alone is not enough) */ feedData?: Buffer[];
  /** v10 r8: the live leg accounts {key, owner, data} in `oracleLegKeys` order (adapter base [, quote]; relay source) */ feedAccounts?: FeedAccount[];
  /** v10 r8: the cluster unix time (Clock sysvar unixTimestamp), for the legs' freshness as the chain checks it */ curTs?: bigint;
  /** v10 r12: the Core market account's owner (getAccountInfo(record.market).owner), for its identity */ marketOwner?: PublicKey;
  /** v10 r12: the record's launcher cfg account data (record.cfg): dex, Core and oracle program ids, for the market's identity */ cfgData?: Buffer;
}): { ours: boolean; launchedByUs: boolean; verified: boolean; listable: boolean; why?: string } {
  const no = (why: string, launchedByUs = false, verified = false) => ({ ours: false, launchedByUs, verified, listable: false, why });
  if (!a.recordOwner.equals(a.launcherId)) return no("record not owned by our launcher program");
  if (a.recordData.length !== MARKET_RECORD_SIZE) return no("not a MarketRecord");
  let rec; try { rec = parseMarketRecord(a.recordData); } catch { return no("not a MarketRecord"); }
  if (!a.canonicalCfgs.some((c) => c.equals(rec.cfg))) return no("cfg is not a canonical launcher cfg");
  if (!rec.market.equals(a.market)) return no("record is for another market");
  const verified = rec.verified === 1 || rec.verified === 2;
  if (!verified) return no("record.verified is not 1 or 2", true, false);
  if (!a.registryData || !a.oracleCfgData) return no("registry or oracle cfg not supplied: leg liveness not checked", true, true);
  let reg; try { reg = parseFeedRegistry(a.registryData); } catch { return no("not a FeedRegistry", true, true); }
  if (!reg.cfg.equals(rec.cfg)) return no("registry belongs to another cfg", true, true);
  const o = a.oracleCfgData, legs: PublicKey[] = [];
  if (rec.oracleClass === 1) legs.push(pk(o, 72));                                 // FeedRelay CfgOff.sourceAccount
  else { legs.push(pk(o, 72)); if ((o[7] & 1) !== 0) legs.push(pk(o, 192)); }     // OracleAdapter feedAccount, quoteFeed (FLAG_HAS_QUOTE)
  for (const leg of legs) {
    const e = reg.entries.find((x) => x.feed.equals(leg));
    if (!e || e.status !== 1 || e.feedType !== FEED_TYPE.pyth) return no(`leg ${leg.toBase58()} is not a live Pyth entry of the registry`, true, true);
  }
  if (!a.marketData) return no("market data not supplied: mark state not checked", true, true);
  const m = a.marketData;
  if (m.length < MKT.size || m.readUInt32LE(0) !== MKT_MAGIC) return no(`market data is shorter than ${MKT.size} bytes or lacks the MKTP magic`, true, true);
  const idWhy = marketIdentity(rec, m, a.marketOwner, a.cfgData);
  if (idWhy) return no(idWhy, true, true);
  if (a.curSlot === undefined) return no("current slot not supplied: mark age not checked", true, true);
  const why = markLive(m[4], u64(m, MKT.markPrice), u64(m, MKT.maxMoveBps), a.curSlot, u64(m, MKT.lastOracleSlot), rec.oracleClass, u64(m, MKT.maxStaleness));
  if (why) return no(why, true, true);
  // v10 r8: the band against the price the pinned oracle reads now (`oracleSpotChecked`)
  if (!a.feedAccounts || a.curTs === undefined) return no("live feed accounts (key, owner, data) or curTs not supplied: distance to the source not checked", true, true);
  const spot = oracleSpotChecked(rec.oracleClass, a.oracleCfgData, a.feedAccounts, a.curTs, a.curSlot);
  if (typeof spot === "string") return no(`oracle price not obtained (${spot}): distance to the source not checked`, true, true);
  const mark = u64(m, MKT.markPrice);
  if (!markBandOk(mark, spot)) return no(`mark ${mark} and source price ${spot} fail markBandOk`, true, true);
  return { ours: true, launchedByUs: true, verified: true, listable: true };
}
/** Core's Market record (Percolator/Records.lean): status u8 @4, marketId @8, dex @16, oracleAuth @48, and these. */
const MKT = { size: MARKET_SIZE, maxMoveBps: 240, maxStaleness: 264, markPrice: 280, lastOracleSlot: 288 } as const;
/**
 * Identity fields of the market account at record.market against the record and the launcher cfg (related: Launcher.lean `marketBound`,
 * `instanceBound`, `identityU`; those state the identity rule, this comment does not). Compares in this order: owner with cfg.percolator;
 * size and magic with MKT.size and MKT_MAGIC; dex with cfg.dex; marketId with the record's; oracleAuth with the PDA for the record's stored
 * oracleBump byte. Returns null when each passes, else the message of the first that fails ("identity mismatch: ..."), or "identity not
 * checked: ..." when owner or cfg is not supplied or the cfg does not parse. A record whose stored byte is 0, with the earlier comparisons
 * passing and the oracle PDA's bump not 0, returns the oracleAuth message for the market the record was written for (row f12:X1). `rec` = parseMarketRecord(record), `m` the market data.
 */
export function marketIdentity(rec: ReturnType<typeof parseMarketRecord>, m: Buffer, marketOwner?: PublicKey, cfgData?: Buffer): string | null {
  if (!marketOwner || !cfgData) return "identity not checked: market owner or launcher cfg not supplied";
  let cfg; try { cfg = parseLauncherCfg(cfgData); } catch { return "identity not checked: the supplied launcher cfg does not parse"; }
  if (!marketOwner.equals(cfg.percolator)) return "identity mismatch: the market account owner differs from cfg.percolator";
  if (m.length !== MKT.size || m.readUInt32LE(0) !== MKT_MAGIC) return "identity mismatch: the market account size or magic differs from a Core market";
  if (!pk(m, 16).equals(cfg.dex)) return "identity mismatch: the market is on another dex";
  if (u64(m, 8) !== rec.marketId) return `identity mismatch: the market marketId ${u64(m, 8)} differs from the recorded ${rec.marketId}`;
  const relay = rec.oracleClass === 1;
  const prog = relay ? cfg.feedRelay : cfg.oracleAdapter;
  let want: PublicKey | null = null;
  try { want = PublicKey.createProgramAddressSync([Buffer.from(relay ? "frly" : "orac"), rec.adapterCfg.toBuffer(), Buffer.from([rec.oracleBump])], prog); } catch { want = null; }
  if (!want || !pk(m, 48).equals(want)) return `identity mismatch: the market oracleAuth is not PDA[tag, record.adapterCfg, oracleBump ${rec.oracleBump}] of the class program, or that PDA does not exist`;
  return null;
}
/** Core Market magic "MKTP" (u32 LE @0) */
const MKT_MAGIC = 0x50544b4d;
