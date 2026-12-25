/**
 * The 23 instructions of the rewritten Core. Account lists and data exactly as Percolator/Core/Impl/*.lean read them.
 * Every builder takes the program id first. Market lists must be in ascending market number (`markets.ts`).
 */
import { PublicKey, SystemProgram, TransactionInstruction, SYSVAR_INSTRUCTIONS_PUBKEY, type AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { pack, type Field } from "./bytes.js";
import { IX, MAX_FUND_8H_BPS, MAX_LEGS } from "./constants.js";
import { deriveDexVault } from "./pda.js";

const r = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });
const w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const s = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: true, isWritable: false });
const sw = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: true, isWritable: true });
const make = (programId: PublicKey, keys: AccountMeta[], ...data: Field[]) => new TransactionInstruction({ programId, keys, data: pack(...data) });

/** what every call that moves tokens needs of the Dex */
export interface VaultAccounts { dex: PublicKey; mint: PublicKey; vault: PublicKey }

export const initDex = (core: PublicKey, a: { dex: PublicKey; payer: PublicKey; mint: PublicKey; allowFreeze?: boolean }) =>
  make(core, [sw(a.dex), sw(a.payer), r(a.mint), w(deriveDexVault(core, a.dex)[0]), r(TOKEN_PROGRAM_ID), r(SystemProgram.programId)],
    { u8: IX.InitDex }, { u8: a.allowFreeze ? 1 : 0 });

export interface MarketTerms {
  imBps: bigint; mmBps: bigint; liqFeeBps: bigint; tradeFeeBps: bigint; maxMoveBps: bigint; maxOi: bigint;
  maxStaleness: bigint; minMm: bigint;
  /** 0 = no funding; else (decaySlots << 48) | (capBpsPer8h << 32), see `fundingCfg` */
  fundingCfg: bigint;
  maxFrontBps: bigint;
  /** null = nobody */
  rewardRecipient: PublicKey | null; insuranceAuth: PublicKey | null; bufferAuth: PublicKey | null;
  /** who gets the market account's lamports when it is closed; required */
  rentTo: PublicKey;
}
/** without a trade the premium of a market falls to about a third in this many slots, if its creator names no other number */
export const PREMIUM_DECAY_SLOTS = 3_600n;
/**
 * The funding terms, which a market keeps for ever. `capBpsPer8h`: 0 (no funding) to MAX_FUND_8H_BPS.
 * `premiumDecaySlots`: 1 to 65,535. Each new price takes (slots since the last one) / this off the premium. Core also
 * takes 0, but then the premium of the last trade never fades: one small trade makes one side pay the other for as long
 * as nobody trades.
 */
export const fundingCfg = (capBpsPer8h: bigint, premiumDecaySlots = capBpsPer8h === 0n ? 0n : PREMIUM_DECAY_SLOTS): bigint => {
  if (capBpsPer8h < 0n || capBpsPer8h > MAX_FUND_8H_BPS) throw new RangeError(`fundingCfg: the cap is 0 to ${MAX_FUND_8H_BPS} bps in 8 h, got ${capBpsPer8h}`);
  if (premiumDecaySlots < 0n || premiumDecaySlots > 0xffffn) throw new RangeError(`fundingCfg: the premium decays in 0 to 65535 slots, got ${premiumDecaySlots}`);
  if (capBpsPer8h === 0n && premiumDecaySlots !== 0n) throw new RangeError("fundingCfg: a premium without funding (cap 0) does nothing");
  if (capBpsPer8h !== 0n && premiumDecaySlots === 0n) throw new RangeError("fundingCfg: a premium that never fades (0 slots) lets one trade set the funding for ever");
  return (premiumDecaySlots << 48n) | (capBpsPer8h << 32n);
};

export const createMarket = (core: PublicKey, a: { dex: PublicKey; market: PublicKey; mint: PublicKey; oracleAuth: PublicKey; terms: MarketTerms }) => {
  const t = a.terms;
  return make(core, [w(a.dex), sw(a.market), r(a.mint), r(a.oracleAuth)], { u8: IX.CreateMarket },
    { u64: t.imBps }, { u64: t.mmBps }, { u64: t.liqFeeBps }, { u64: t.tradeFeeBps }, { u64: t.maxMoveBps }, { u64: t.maxOi },
    { u64: t.maxStaleness }, { u64: t.minMm }, { u64: t.fundingCfg }, { u64: t.maxFrontBps },
    { key: t.rewardRecipient }, { key: t.insuranceAuth }, { key: t.bufferAuth }, { key: t.rentTo });
};

/**
 * The price key gives the price. `funding` is what longs pay shorts (`side` 1: shorts pay longs) for this update, in
 * index units: 1/10,000 of a price unit per contract. (The older Core took whole price units.)
 */
export const updateOracle = (core: PublicKey, a: { market: PublicKey; oracle: PublicKey; price: bigint; side?: 0 | 1; funding?: bigint }) =>
  make(core, [w(a.market), s(a.oracle)], { u8: IX.UpdateOracle }, { u64: a.price }, { u8: a.side ?? 0 }, { u64: a.funding ?? 0n });

/** the portfolio is a fresh account of the program (see `createPortfolioIxs`) and signs */
export const initPortfolio = (core: PublicKey, a: { dex: PublicKey; portfolio: PublicKey; owner: PublicKey }) =>
  make(core, [r(a.dex), sw(a.portfolio), s(a.owner)], { u8: IX.InitPortfolio });

const payIn = (op: number) => (core: PublicKey, a: VaultAccounts & { goal: PublicKey; payer: PublicKey; source: PublicKey; amount: bigint }) =>
  make(core, [r(a.dex), w(a.goal), s(a.payer), w(a.source), r(a.mint), w(a.vault), r(TOKEN_PROGRAM_ID)], { u8: op }, { u64: a.amount });

export const depositCollateral = (core: PublicKey, a: VaultAccounts & { portfolio: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }) =>
  payIn(IX.DepositCollateral)(core, { ...a, goal: a.portfolio, payer: a.depositor, source: a.sourceToken });
export const depositInsurance = (core: PublicKey, a: VaultAccounts & { market: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }) =>
  payIn(IX.DepositInsurance)(core, { ...a, goal: a.market, payer: a.depositor, source: a.sourceToken });
export const depositBuffer = (core: PublicKey, a: VaultAccounts & { market: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }) =>
  payIn(IX.DepositBuffer)(core, { ...a, goal: a.market, payer: a.depositor, source: a.sourceToken });

/**
 * `markets`: those of the open positions (`openMarketsOf`), ascending. Each of these positions must be settled at the
 * present index and its market's price young: put `refreshPortfolio` before it in the same transaction.
 */
export const withdrawCollateral = (core: PublicKey, a: VaultAccounts & { portfolio: PublicKey; owner: PublicKey; destToken: PublicKey; amount: bigint; markets?: readonly PublicKey[] }) =>
  make(core, [r(a.dex), w(a.portfolio), s(a.owner), w(a.destToken), r(a.mint), w(a.vault), r(TOKEN_PROGRAM_ID), ...(a.markets ?? []).map(r)],
    { u8: IX.WithdrawCollateral }, { u64: a.amount });

const potOut = (op: number) => (core: PublicKey, a: VaultAccounts & { market: PublicKey; auth: PublicKey; destToken: PublicKey; amount: bigint }) =>
  make(core, [r(a.dex), w(a.market), s(a.auth), w(a.destToken), r(a.mint), w(a.vault), r(TOKEN_PROGRAM_ID)], { u8: op }, { u64: a.amount });
export const withdrawInsurance = potOut(IX.WithdrawInsurance);
export const withdrawBuffer = potOut(IX.WithdrawBuffer);

const whole = (op: number) => (core: PublicKey, a: { dex: PublicKey; portfolio: PublicKey; markets: readonly PublicKey[] }) =>
  make(core, [r(a.dex), w(a.portfolio), ...a.markets.map(w)], { u8: op });
/** Op 10: settle the whole portfolio. `markets`: all of `marketsOf(portfolio)`. Anybody may call. Refused when a position is broke. */
export const refreshPortfolio = whole(IX.RefreshPortfolio);
/** Op 12: close the positions whose debt the free money cannot pay. Refused when there is none. Anybody may call. */
export const liquidatePortfolio = whole(IX.Liquidate);

/** one market of a Trade: `qty` 0 = only look. `price` 0 = the mark. */
export interface TradeOrder { market: PublicKey; qty: bigint; price?: bigint; buyerOnlyReduces?: boolean; sellerOnlyReduces?: boolean }
/** `orders`: one per passed market (all traded or held by either side), ascending by market number */
export const trade = (core: PublicKey, a: { dex: PublicKey; buyerPortfolio: PublicKey; sellerPortfolio: PublicKey; buyer: PublicKey; seller: PublicKey; orders: readonly TradeOrder[] }) =>
  make(core, [r(a.dex), w(a.buyerPortfolio), w(a.sellerPortfolio), s(a.buyer), s(a.seller), ...a.orders.map((o) => w(o.market))],
    { u8: IX.Trade }, ...a.orders.flatMap((o): Field[] => [
      { u8: o.buyerOnlyReduces ? 1 : 0 }, { u8: o.sellerOnlyReduces ? 1 : 0 }, { u64: o.qty }, { u64: o.price ?? 0n }]));

/** one market of a TradeWithMatcher: `qty` 0 = only look; else `limit` is the worst price taken and must not be 0 */
export interface MatcherOrder { market: PublicKey; qty: bigint; buy?: boolean; limit?: bigint; onlyReduce?: boolean }
export const tradeWithMatcher = (core: PublicKey, a: { dex: PublicKey; takerPortfolio: PublicKey; taker: PublicKey; makerPortfolio: PublicKey; matcherProgram: PublicKey; matcherCtx: PublicKey; orders: readonly MatcherOrder[] }) =>
  make(core, [r(a.dex), w(a.takerPortfolio), s(a.taker), w(a.makerPortfolio), r(a.matcherProgram), w(a.matcherCtx), r(SYSVAR_INSTRUCTIONS_PUBKEY), ...a.orders.map((o) => w(o.market))],
    { u8: IX.TradeWithMatcher }, ...a.orders.flatMap((o): Field[] => {
      if (o.qty > 0n && !(o.limit && o.limit > 0n)) throw new RangeError("tradeWithMatcher: a traded market needs a limit price above 0");
      return [{ u8: o.onlyReduce ? 1 : 0 }, { u8: o.buy ? 1 : 0 }, { u64: o.qty }, { u64: o.limit ?? 0n }];
    }));

/**
 * Op 15: the taker takes over (part of) a loser's position below maintenance, at the mark, and gets a fee.
 * `markets`: all of either portfolio, ascending; `contracts` is what is asked in `market` (at most what is needed is taken).
 */
export const takeover = (core: PublicKey, a: { dex: PublicKey; loserPortfolio: PublicKey; takerPortfolio: PublicKey; taker: PublicKey; markets: readonly PublicKey[]; market: PublicKey; contracts: bigint }) => {
  if (a.contracts <= 0n) throw new RangeError("takeover: contracts must be above 0");
  if (!a.markets.some((m) => m.equals(a.market))) throw new Error("takeover: the market asked for is not in the list");
  if (new Set(a.markets.map((m) => m.toBase58())).size !== a.markets.length) throw new Error("takeover: a market is in the list twice");
  return make(core, [r(a.dex), w(a.loserPortfolio), w(a.takerPortfolio), s(a.taker), ...a.markets.map(w)],
    { u8: IX.Takeover }, ...a.markets.map((m): Field => ({ u64: m.equals(a.market) ? a.contracts : 0n })));
};

export const clearDeadLeg = (core: PublicKey, a: { market: PublicKey; portfolio: PublicKey }) =>
  make(core, [w(a.market), w(a.portfolio)], { u8: IX.ClearDeadLeg });
export const startWindDown = (core: PublicKey, a: { market: PublicKey }) => make(core, [w(a.market)], { u8: IX.StartWindDown });
export const resolveMarket = (core: PublicKey, a: { market: PublicKey }) => make(core, [w(a.market)], { u8: IX.ResolveMarket });
/** `place`: the leg's index in the portfolio */
export const claimResolved = (core: PublicKey, a: { market: PublicKey; portfolio: PublicKey; place: number }) => {
  if (!(a.place >= 0 && a.place < MAX_LEGS)) throw new RangeError(`claimResolved: place ${a.place}`);
  return make(core, [w(a.market), w(a.portfolio)], { u8: IX.ClaimResolved }, { u8: a.place });
};
/** the owner closes an empty portfolio and gets its lamports */
export const closeAccount = (core: PublicKey, a: { portfolio: PublicKey; owner: PublicKey }) =>
  make(core, [w(a.portfolio), sw(a.owner)], { u8: IX.CloseAccount });
export const closeMarket = (core: PublicKey, a: { market: PublicKey; rentTo: PublicKey }) =>
  make(core, [w(a.market), w(a.rentTo)], { u8: IX.CloseMarket });
/** the market's reward recipient takes the fees; amount 0 = all */
export const claimReward = (core: PublicKey, a: VaultAccounts & { market: PublicKey; auth: PublicKey; destToken: PublicKey; amount?: bigint }) =>
  make(core, [r(a.dex), w(a.market), s(a.auth), r(a.mint), w(a.vault), w(a.destToken), r(TOKEN_PROGRAM_ID)], { u8: IX.ClaimReward }, { u64: a.amount ?? 0n });
/** `matcherCtx` null removes the matcher */
export const setPortfolioMatcher = (core: PublicKey, a: { portfolio: PublicKey; owner: PublicKey; matcherCtx: PublicKey | null }) =>
  make(core, [w(a.portfolio), s(a.owner), r(a.matcherCtx ?? SystemProgram.programId)], { u8: IX.SetPortfolioMatcher });
