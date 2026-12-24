/** Instructions of the InsuranceModule, the Reward module, the OracleAdapter and the PropAmm. */
import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { pack, type Field } from "./bytes.js";
import { deriveInsPool, deriveOracleAuth, deriveRewardAuthority } from "./pda.js";
import type { VaultAccounts } from "./ix.js";

const r = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });
const w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const s = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: true, isWritable: false });
const sw = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: true, isWritable: true });
const make = (programId: PublicKey, keys: AccountMeta[], ...data: Field[]) => new TransactionInstruction({ programId, keys, data: pack(...data) });

// ---------------------------------------------------------------- InsuranceModule
export const INS_MODULE_IX = { InitPool: 0, Deposit: 1, Withdraw: 2, CloseReceipt: 3, RequestWithdraw: 4, CancelWithdraw: 5, Forfeit: 6, InitBufferPool: 7, WithdrawBuffer: 8 } as const;
export const DEAD_INS_SHARES = 1_000n;
export const INS_MAX_COOLDOWN_SLOTS = 1_512_000n;
/** 0 = insurance pool, 1 = buffer pool */
export type PoolKindNo = 0 | 1;

/** The market must already name this pool's address as its insuranceAuth (kind 0) or bufferAuth (kind 1). */
export function insInitPool(module: PublicKey, a: { payer: PublicKey; market: PublicKey; dex: PublicKey; quoteMint: PublicKey; percolatorProgram: PublicKey; cooldownSlots: bigint; withdrawDelaySlots?: bigint; poolKind?: PoolKindNo }) {
  const kind = a.poolKind ?? 0, delay = a.withdrawDelaySlots ?? 0n;
  const [pool] = deriveInsPool(module, a.market, a.cooldownSlots, delay, kind);
  return make(module, [w(pool), sw(a.payer), r(a.market), r(a.dex), r(a.quoteMint), r(a.percolatorProgram), r(SystemProgram.programId)],
    { u8: kind === 1 ? INS_MODULE_IX.InitBufferPool : INS_MODULE_IX.InitPool }, { u64: a.cooldownSlots }, { u64: delay });
}
interface PoolAccounts extends VaultAccounts { pool: PublicKey; receipt: PublicKey; owner: PublicKey; market: PublicKey; percolatorProgram: PublicKey }
/**
 * a new receipt is a fresh account of the module (MODULE_INS_RECEIPT_SIZE) and signs: `freshReceipt`.
 * `minShares`: the fewest shares accepted; it has to be named (0n = any).
 */
export const insDeposit = (module: PublicKey, a: PoolAccounts & { sourceToken: PublicKey; amount: bigint; minShares: bigint; freshReceipt?: boolean }) => {
  if (typeof a.minShares !== "bigint") throw new Error("insDeposit: name minShares, the fewest shares accepted (0n = any)");
  return make(module, [w(a.pool), a.freshReceipt ? sw(a.receipt) : w(a.receipt), s(a.owner), w(a.dex), w(a.market), w(a.sourceToken), r(a.mint), w(a.vault), r(TOKEN_PROGRAM_ID), r(a.percolatorProgram)],
    { u8: INS_MODULE_IX.Deposit }, { u64: a.amount }, { u64: a.minShares });
};
/** `minPayout`: the least money accepted, at least 1 (the program refuses 0 with 103). There is no default. */
export const insWithdraw = (module: PublicKey, a: PoolAccounts & { destToken: PublicKey; shares: bigint; minPayout: bigint; poolKind?: PoolKindNo }) => {
  if (typeof a.minPayout !== "bigint" || a.minPayout < 1n) throw new RangeError(`insWithdraw: minPayout must be at least 1 (the program refuses 0), got ${a.minPayout}`);
  return make(module, [w(a.pool), w(a.receipt), s(a.owner), r(a.dex), w(a.market), w(a.destToken), r(a.mint), w(a.vault), r(TOKEN_PROGRAM_ID), r(a.percolatorProgram)],
    { u8: a.poolKind === 1 ? INS_MODULE_IX.WithdrawBuffer : INS_MODULE_IX.Withdraw }, { u64: a.shares }, { u64: a.minPayout });
};
export const insCloseReceipt = (module: PublicKey, a: { receipt: PublicKey; owner: PublicKey }) =>
  make(module, [w(a.receipt), sw(a.owner)], { u8: INS_MODULE_IX.CloseReceipt });
export const insRequestWithdraw = (module: PublicKey, a: { pool: PublicKey; receipt: PublicKey; owner: PublicKey; market: PublicKey; shares: bigint }) =>
  make(module, [r(a.pool), w(a.receipt), s(a.owner), r(a.market)], { u8: INS_MODULE_IX.RequestWithdraw }, { u64: a.shares });
export const insCancelWithdraw = (module: PublicKey, a: { receipt: PublicKey; owner: PublicKey }) =>
  make(module, [w(a.receipt), s(a.owner)], { u8: INS_MODULE_IX.CancelWithdraw });
export const insForfeit = (module: PublicKey, a: { pool: PublicKey; receipt: PublicKey; owner: PublicKey; market: PublicKey }) =>
  make(module, [w(a.pool), w(a.receipt), s(a.owner), r(a.market)], { u8: INS_MODULE_IX.Forfeit });

// ---------------------------------------------------------------- Reward
export const REWARD_IX = { InitReward: 0, StartEpoch: 1, SubmitBid: 2, SettleEpoch: 3, ClaimQuote: 4 } as const;
/** `config` is a fresh account of the module (REWARD_CFG_SIZE) and signs; the market's rewardRecipient is the reward authority */
export const rewardInit = (reward: PublicKey, a: { config: PublicKey; percolatorProgram: PublicKey; dex: PublicKey; market: PublicKey; quoteMint: PublicKey; quoteVault: PublicKey; targetMint: PublicKey; targetEscrow: PublicKey; epochSlots: bigint; minBatch: bigint; rate: bigint; minRate: bigint }) =>
  make(reward, [sw(a.config), r(a.percolatorProgram), r(a.dex), r(a.market), r(deriveRewardAuthority(reward, a.config)[0]), r(a.quoteMint), r(a.quoteVault), r(a.targetMint), r(a.targetEscrow), r(TOKEN_PROGRAM_ID)],
    { u8: REWARD_IX.InitReward }, { u64: a.epochSlots }, { u64: a.minBatch }, { u64: a.rate }, { u64: a.minRate });
/** `epoch` is a fresh account of the module (EPOCH_STATE_SIZE) and signs */
export const rewardStartEpoch = (reward: PublicKey, a: { config: PublicKey; epoch: PublicKey; dex: PublicKey; market: PublicKey; quoteMint: PublicKey; dexVault: PublicKey; quoteVault: PublicKey; percolatorProgram: PublicKey }) =>
  make(reward, [w(a.config), sw(a.epoch), w(a.dex), w(a.market), r(deriveRewardAuthority(reward, a.config)[0]), r(a.quoteMint), w(a.dexVault), w(a.quoteVault), r(TOKEN_PROGRAM_ID), r(a.percolatorProgram)],
    { u8: REWARD_IX.StartEpoch });
export const rewardSubmitBid = (reward: PublicKey, a: { config: PublicKey; epoch: PublicKey; receipt: PublicKey; bidder: PublicKey; source: PublicKey; escrow: PublicKey; mint: PublicKey; amount: bigint; freshReceipt?: boolean }) =>
  make(reward, [r(a.config), w(a.epoch), a.freshReceipt ? sw(a.receipt) : w(a.receipt), s(a.bidder), w(a.source), w(a.escrow), r(a.mint), r(TOKEN_PROGRAM_ID)],
    { u8: REWARD_IX.SubmitBid }, { u64: a.amount });
export const rewardSettleEpoch = (reward: PublicKey, a: { config: PublicKey; epoch: PublicKey; escrow: PublicKey; targetMint: PublicKey }) =>
  make(reward, [w(a.config), w(a.epoch), r(deriveRewardAuthority(reward, a.config)[0]), w(a.escrow), w(a.targetMint), r(TOKEN_PROGRAM_ID)],
    { u8: REWARD_IX.SettleEpoch });
export const rewardClaimQuote = (reward: PublicKey, a: { config: PublicKey; epoch: PublicKey; receipt: PublicKey; bidder: PublicKey; quoteVault: PublicKey; bidderToken: PublicKey; quoteMint: PublicKey }) =>
  make(reward, [w(a.config), r(a.epoch), w(a.receipt), sw(a.bidder), r(deriveRewardAuthority(reward, a.config)[0]), w(a.quoteVault), w(a.bidderToken), r(a.quoteMint), r(TOKEN_PROGRAM_ID)],
    { u8: REWARD_IX.ClaimQuote });

// ---------------------------------------------------------------- OracleAdapter
export const ADAPTER_IX = { Init: 0, Crank: 1, Record: 2 } as const;
export const ADAPTER_MAX_FEED_AGE = 9_000n;
/**
 * `cfg` is a fresh account of the adapter (ADAPTER_CFG_SIZE) and signs. The market's oracleAuth must be
 * `deriveOracleAuth(adapter, cfg)`. `payer` is not used any more (kept so that existing callers compile).
 */
export function adapterInit(adapter: PublicKey, a: {
  cfg: PublicKey; percolator: PublicKey; market: PublicKey; feed: PublicKey; feedType: number; maxFeedAge: bigint; maxConfBps: bigint;
  fundingBpsPerStep: bigint; feedId?: Uint8Array; quoteFeed?: PublicKey; quoteFeedType?: number; quoteFeedId?: Uint8Array;
  hybridAfterHours?: boolean; ewmaAlphaBps?: bigint; ewmaMaxDevBps?: bigint; payer?: PublicKey;
}) {
  if (a.maxFeedAge > ADAPTER_MAX_FEED_AGE) throw new RangeError(`adapterInit: maxFeedAge ${a.maxFeedAge} > ${ADAPTER_MAX_FEED_AGE}`);
  for (const id of [a.feedId, a.quoteFeedId]) if (id && id.length !== 32) throw new Error("a feed id is 32 bytes");
  if (a.quoteFeedId && !a.quoteFeed) throw new Error("adapterInit: quoteFeedId requires quoteFeed");
  const keys = [sw(a.cfg), r(deriveOracleAuth(adapter, a.cfg)[0]), r(a.percolator), r(a.market), r(a.feed)];
  if (a.quoteFeed) keys.push(r(a.quoteFeed));
  return make(adapter, keys, { u8: ADAPTER_IX.Init }, { u8: a.quoteFeed ? 1 : 0 }, { u8: a.feedType }, { u8: a.quoteFeedType ?? 0 },
    { u64: a.maxFeedAge }, { u64: a.maxConfBps }, { u64: a.fundingBpsPerStep },
    { bytes: a.feedId ?? new Uint8Array(32) }, { bytes: a.quoteFeedId ?? new Uint8Array(32) },
    { u8: a.hybridAfterHours ? 1 : 0 }, { u64: a.ewmaAlphaBps ?? 0n }, { u64: a.ewmaMaxDevBps ?? 0n });
}
/** read one side's feed into the adapter. Anybody may call. */
export const adapterRecord = (adapter: PublicKey, a: { cfg: PublicKey; feed: PublicKey; feedType: number; quote?: boolean }) =>
  make(adapter, [w(a.cfg), r(a.feed)], { u8: ADAPTER_IX.Record }, { u8: a.feedType + (a.quote ? 4 : 0) });
/** price the market from what was recorded. Anybody may call. It reads no feed: record first. */
export const adapterCrankRecorded = (adapter: PublicKey, a: { cfg: PublicKey; market: PublicKey; percolator: PublicKey }) =>
  make(adapter, [r(a.cfg), w(a.market), r(deriveOracleAuth(adapter, a.cfg)[0]), r(a.percolator)], { u8: ADAPTER_IX.Crank });
/** the usual keeper step: record the feed(s), then crank, in one transaction */
export function adapterRecordAndCrank(adapter: PublicKey, a: { cfg: PublicKey; market: PublicKey; percolator: PublicKey; feed: PublicKey; feedType: number; quoteFeed?: PublicKey | null; quoteFeedType?: number }) {
  const out = [adapterRecord(adapter, a)];
  if (a.quoteFeed) out.push(adapterRecord(adapter, { cfg: a.cfg, feed: a.quoteFeed, feedType: a.quoteFeedType ?? 0, quote: true }));
  out.push(adapterCrankRecorded(adapter, a));
  return out;
}

// ---------------------------------------------------------------- PropAmm
export const PROPAMM_IX = { Init: 0, Update: 1, Quote: 2 } as const;
export interface PropAmmSettings { paused?: boolean; halfSpreadBps: bigint; impactBps: bigint; maxFillQty: bigint }
/** `ctx` is a fresh account of the PropAmm (PROPAMM_CTX_SIZE) and signs. 1..8 market numbers. */
export function propAmmInit(propAmm: PublicKey, a: PropAmmSettings & { ctx: PublicKey; owner: PublicKey; marketIds: readonly bigint[] }) {
  if (a.marketIds.length < 1 || a.marketIds.length > 8 || a.marketIds.some((m) => m <= 0n)) throw new RangeError("propAmmInit: 1 to 8 market numbers above 0");
  return make(propAmm, [sw(a.ctx), s(a.owner)], { u8: PROPAMM_IX.Init }, { u8: a.paused ? 1 : 0 }, { u8: a.marketIds.length }, { u8: 0 },
    { u64: a.halfSpreadBps }, { u64: a.impactBps }, { u64: a.maxFillQty },
    ...Array.from({ length: 8 }, (_, i): Field => ({ u64: a.marketIds[i] ?? 0n })));
}
/** writes all settings; `paused` has to be named, because leaving it out would start a paused maker again */
export const propAmmUpdate = (propAmm: PublicKey, a: PropAmmSettings & { ctx: PublicKey; owner: PublicKey; paused: boolean }) => {
  if (typeof a.paused !== "boolean") throw new Error("propAmmUpdate: name paused (true or false)");
  return make(propAmm, [w(a.ctx), s(a.owner)], { u8: PROPAMM_IX.Update }, { u8: a.paused ? 1 : 0 }, { u8: 0 }, { u8: 0 },
    { u64: a.halfSpreadBps }, { u64: a.impactBps }, { u64: a.maxFillQty });
};
