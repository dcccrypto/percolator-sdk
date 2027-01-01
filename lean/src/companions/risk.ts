/**
 * Client for Companions.RiskController (risk_controller.so): instruction builders, cfg parser and the pure model
 * (same formulas as the Lean `*N` model functions in Companions/RiskController.lean) used by the e2e to predict outcomes.
 * Account orders / data layouts mirror the op table in the Lean file header and `CfgOff`.
 */
import { PublicKey, TransactionInstruction, AccountMeta, SystemProgram } from "@solana/web3.js";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });
const u64 = (b: Buffer, o: number, v: bigint) => b.writeBigUInt64LE(v, o);

export const RC_CFG_SIZE = 472; // v9: one LP, the rewritten Core
export const RC_CFG_VERSION = 7;
/** a pool that trades only by priced orders (orders.ts): what InitRisk makes */
export const RC_CFG_ORDERS = 8;
export const RC_SEED = Buffer.from("plrc");
export const REC_SEED = Buffer.from("plrt");
export const CFG_SEED = Buffer.from("plrk");
export const REC_SIZE = 80;
/** the most other markets of a taker that one Trade can carry */
export const MAX_OTHERS = 8;
export const U64_MAX = (1n << 64n) - 1n;
/** events (log64 `[tag, a, b, c, d]`) */
export const EVT_FILL = 152; // [152, qty, px, crowd fee bps, buys]; before it the gate's [152, W, N, rcLong, rcShort] or [152, 0, covered units, rcLong, rcShort]
export const EVT_ROUTE = 161; // [161, 1 = covered exit, qty sent, what the reduced position was worth, units it gives up]
/** stress band of the LP lock in bps of the mark (0 at InitRisk = PAD_DEFAULT). What the lock buys: docs/risk-spec-2.11.md only. */
export const PAD_MAX = 5000n, PAD_MIN = 2000n, PAD_DEFAULT = 2000n;
export const RERR = {
  progMismatch: 1020, bindMismatch: 1021, badPda: 1022, badParams: 1023, capacityFull: 1024, leverage: 1025,
  tooYoung: 1026, limitPrice: 1027, unauthorized: 1028, oiLock: 1029, birthMismatch: 1030, lpCapacity: 1031, recMismatch: 1032,
  lpLock: 1035,
  /** FeedCheck: not this market's relay account and price account */ feedProof: 1033,
  /** no opening now: the price is catching up (mark further from the source than the pool's spread, at most 0.3 %), the source is old, unsure or halted, there is no FeedCheck in this slot, or (user market) open interest over the cap; a covered close still works */ feedGate: 1034,
  /** v8h (option B): LpWithdraw or a SetDials σ lowering while holder records are open (rcLong + rcShort > 0) on an ACTIVE market. docs/risk-spec-2.11.md "The LP lock while records are open" */
  recordsOpen: 1036,
  /** InitRisk (op 0) payer does not control the market's immutable rewardRecipient (directly, or through a Launcher MarketRecord that names it creator) */
  notAuthority: 1039,
} as const;
/** Launcher MarketRecord layout the RC reads for InitRisk authority (Companions/Launcher.lean RecOff; ci/check-rc-launcher-layout.sh keeps them equal). */
export const MREC = { size: 272, magic: 0x524d4c50, splitBump: 4, market: 40, creator: 72, splitSeed: Buffer.from("lspl") } as const;

/** the one cfg that `creator` can have for `market`: canonical PDA ["plrk", market, creator] */
export function deriveRiskCfg(program: PublicKey, market: PublicKey, creator: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([CFG_SEED, market.toBuffer(), creator.toBuffer()], program);
}

export function deriveRcPda(program: PublicKey, cfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([RC_SEED, cfg.toBuffer()], program);
}

/** v2 coverage record of a taker portfolio: canonical PDA ["plrt", rcfg, takerPfl]. */
export function deriveTakerRec(program: PublicKey, cfg: PublicKey, takerPortfolio: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([REC_SEED, cfg.toBuffer(), takerPortfolio.toBuffer()], program);
}

export interface Dials {
  lambdaBps: bigint; kinkBps: bigint; utilMaxBps: bigint; spreadBps: bigint; lLaunch: bigint;
  thr: [bigint, bigint, bigint]; lev: [bigint, bigint, bigint]; epochSlots: bigint; minAgeSlots: bigint;
  reportTtl: bigint; nFloorAtoms: bigint; venueMode: number; attMaxTier: number;
  riskAuth: PublicKey; lpAuth: PublicKey; riskKey: PublicKey;
  /** σ of the LP lock's stress requirement (bps of mark, PAD_MIN..PAD_MAX); 0 / absent = PAD_DEFAULT (2000) */
  padBps?: bigint;
}

/**
 * Op 8 PrepareCfg `[cfg(W), market, creator, systemProgram]`, anybody, nobody signs: one step (Allocate, Assign, nothing) towards the empty
 * cfg account that InitRisk wants. Send the rent and this TWICE; `prepareCfgIxs` does it.
 */
export function prepareCfg(program: PublicKey, a: { market: PublicKey; creator: PublicKey }) {
  return new TransactionInstruction({ programId: program, data: Buffer.from([8]), keys: [w(deriveRiskCfg(program, a.market, a.creator)[0]), r(a.market), r(a.creator), r(SystemProgram.programId)] });
}
/** The closed dex of a Core program and a mint. In it only this program opens portfolios: pools and seats. */
export const deriveClosedDex = (program: PublicKey, percolator: PublicKey, mint: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("pldx"), percolator.toBuffer(), mint.toBuffer()], program)[0];
/** is this Core dex closed? */
export const dexIsClosed = (dexData: Uint8Array) => dexData[7] !== 0;
/** Makes the closed dex: the rent (`lamports` = rent of 80 bytes), then op 26 three times (Allocate, Assign, Core's InitDex). Anybody may send it.
 *  All of it only for a new address: if a stranger did the first step or two, send only the missing ones; one too many is refused and nothing of the transaction stays. */
export function makeDexIxs(program: PublicKey, a: { percolator: PublicKey; mint: PublicKey; payer: PublicKey; tokenProgram: PublicKey; lamports: number }) {
  const dex = deriveClosedDex(program, a.percolator, a.mint), vault = PublicKey.findProgramAddressSync([Buffer.from("dvlt"), dex.toBuffer()], a.percolator)[0];
  const step = () => new TransactionInstruction({ programId: program, data: Buffer.from([26]), keys: [w(dex), w(a.payer, true), r(a.percolator), r(a.mint), w(vault), r(a.tokenProgram), r(SystemProgram.programId)] });
  return [SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: dex, lamports: a.lamports }), step(), step(), step()];
}
/** What goes before InitRisk in the same transaction: always these three, whatever strangers sent to the address or called before.
 *  `lamports` = rent of `RC_CFG_SIZE` bytes. */
export function prepareCfgIxs(program: PublicKey, a: { market: PublicKey; creator: PublicKey; payer: PublicKey; lamports: number }) {
  const step = prepareCfg(program, a);
  return [SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: step.keys[0].pubkey, lamports: a.lamports }), step, step];
}

/**
 * Op 0 InitRisk. Accounts `[cfg(W), payer(S), percolator, dex, market, lpPortfolio(W,S), rcPda, launcherRecord?]`. `cfg` =
 * `deriveRiskCfg(program, market, payer)`, made by `prepareCfgIxs` just before. It works ONCE per market and creator; put the creator's
 * first Core Deposit into the same transaction, so that a second press cannot deposit twice. `lpPortfolio` is a fresh zeroed account
 * of 904 bytes of Core and signs.
 * Authority (RErr.notAuthority 1039 otherwise): `payer` must control the market's immutable `rewardRecipient`: either it IS the
 * recipient (wallet-fee markets), or `launcherRecord` (the Launcher MarketRecord of a launched market, read-only, 8th account) is
 * bound to the market and names `payer` as its creator. The record is owned by whatever program created the market, bound by the PDA
 * ["lspl", record, record.splitBump] == market.rewardRecipient; the RC pins no Launcher id.
 */
export function initRisk(program: PublicKey, a: {
  cfg: PublicKey; payer: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey; rcPda: PublicKey;
  bump: number; dials: Dials; launcherRecord?: PublicKey;
}) {
  const d = Buffer.alloc(232); const x = a.dials;
  d.writeUInt8(0, 0); d.writeUInt8(a.bump, 1); d.writeUInt8(x.venueMode, 2); d.writeUInt8(x.attMaxTier, 3);
  u64(d, 8, x.lambdaBps); u64(d, 16, x.kinkBps); u64(d, 24, x.utilMaxBps); u64(d, 32, x.spreadBps); u64(d, 40, x.lLaunch);
  u64(d, 48, x.thr[0]); u64(d, 56, x.thr[1]); u64(d, 64, x.thr[2]); u64(d, 72, x.lev[0]); u64(d, 80, x.lev[1]); u64(d, 88, x.lev[2]);
  u64(d, 96, x.epochSlots); u64(d, 104, x.minAgeSlots); u64(d, 112, x.reportTtl); u64(d, 120, x.nFloorAtoms);
  x.riskAuth.toBuffer().copy(d, 128); x.lpAuth.toBuffer().copy(d, 160); x.riskKey.toBuffer().copy(d, 192);
  u64(d, 224, x.padBps ?? 0n);
  return new TransactionInstruction({ programId: program, data: d,
    keys: [w(a.cfg), r(a.payer, true), r(a.percolator), r(a.dex), r(a.market), w(a.lpPortfolio, true), r(a.rcPda),
      ...(a.launcherRecord ? [r(a.launcherRecord)] : [])] });
}

/** a market with its number in the Dex; `marketsOf(portfolio)` of the Core client returns these */
export interface HeldMarket { market: PublicKey; marketId: bigint }

/**
 * The taker's other markets as Trade wants them: every place in use except the traded market, ascending by market number, and how
 * many of them come before the traded one.
 */
export function otherMarkets(market: PublicKey, marketId: bigint, held: readonly HeldMarket[]): { others: PublicKey[]; pos: number } {
  const o = held.filter((h) => !h.market.equals(market)).sort((a, b) => (a.marketId < b.marketId ? -1 : a.marketId > b.marketId ? 1 : 0));
  if (o.length > MAX_OTHERS) throw new RangeError(`trade: ${o.length} other markets, at most ${MAX_OTHERS}`);
  if (o.some((h, i) => h.marketId === marketId || (i > 0 && h.marketId === o[i - 1].marketId))) throw new Error("trade: two markets with one number: read the accounts again");
  return { others: o.map((h) => h.market), pos: o.filter((h) => h.marketId < marketId).length };
}

/** `limitPx: NO_LIMIT` = take any price inside Core's band around the mark. It has to be said: see `limitWord`. */
export const NO_LIMIT = "none";
/** The price accounts of a market: its FeedRelay cfg (= the market's `oracleCfg` of the launch) and the price account that the cfg names (`sourceAccount`). */
export type FeedProof = { relayCfg: PublicKey; feed: PublicKey };
export const USER_MOVE_BPS = 90n, FEED_AGE = 100n, PYTH_AGE_SECS = 40n, GAP_MAX_BPS = 30n;
/** Op 9 FeedCheck (anybody): right before every `trade` that is not a covered close, in the same transaction. One check serves one trade. */
export function feedCheck(program: PublicKey, a: { cfg: PublicKey; market: PublicKey } & FeedProof) {
  return new TransactionInstruction({ programId: program, data: Buffer.from([9]), keys: [w(a.cfg), r(a.market), r(a.relayCfg), r(a.feed)] });
}
/** The ticket that `feedCheck` leaves in `lastTarget` until the next trade or crank: null = none. `stepped`: the mark had its price update of the slot. */
export const parseTicket = (lastTarget: bigint): { slot: bigint; stepped: boolean; capUsd: bigint } | null =>
  (lastTarget >> 27n === 0n ? null : { slot: lastTarget >> 28n, stepped: ((lastTarget >> 27n) & 1n) === 1n, capUsd: (lastTarget & 0x7ffffffn) * 1_000_000n });
/** A market of a user on a PushFeed feed. */
export const isUserMarket = (m: { maxMoveBps: bigint }): boolean => m.maxMoveBps === USER_MOVE_BPS;
/** How far the mark may be from the source for an opening order, bps of the mark: the pool's spread, at most 0.3 %. */
export const gapBps = (spreadBps: bigint): bigint => (spreadBps < GAP_MAX_BPS ? spreadBps : GAP_MAX_BPS);
/** `ended` (Core's 101) and `asleep` (Core's 106) are about the market, the others (1034) about the source of its price. */
export type Refusal = "halted" | "no-price" | "old" | "far" | "cap" | "ended" | "asleep";
/** What to tell the user. None of these states stops a close of what was opened with the pool. */
export const REFUSAL_TEXT: Record<Refusal, string> = {
  far: "The price is catching up. New positions open again when it has arrived: seconds, after a big jump minutes. This does not stop you from closing.",
  old: "No fresh price right now. You can close, not open.",
  "no-price": "No price right now. You can close, not open.",
  halted: "This market is paused for new positions. You can close.",
  cap: "This market is full.",
  ended: "This market is ending. You can close, not open.",
  asleep: "This market's price has not been updated for a while. New positions open again with the next update. This does not stop you from closing.",
};
/** The source as FeedCheck reads it. `price`: 0 = none (also: too uncertain); `capUsd`: user markets only. */
export type SourceNow = { price: bigint; old: boolean; halted: boolean; capUsd?: bigint };
/** Mirror of FeedCheck and of the gate in Trade (never `ended` or `asleep`: those are Core's, see `priceGate`); null = allowed, else the reason. `oi`: the larger side after the order, contract atoms. */
export function openRefusal(s: SourceNow, mark: bigint, spreadBps: bigint, oi = 0n): Refusal | null {
  if (s.halted) return "halted";
  if (s.old) return "old";
  if (s.price === 0n) return "no-price";
  if ((mark >= s.price ? mark - s.price : s.price - mark) > (mark * gapBps(spreadBps)) / BPS) return "far";
  return s.capUsd !== undefined && (oi * mark + 999_999n) / 1_000_000n > (s.capUsd / 1_000_000n) * 1_000_000n ? "cap" : null;
}
/** the worst price taken (above 0), or `NO_LIMIT` */
export type LimitPx = bigint | typeof NO_LIMIT;
/**
 * The limit word of a Trade. The program reads 0 as no limit, so 0 is written only when the caller says `NO_LIMIT`, or for a
 * reduce-only order that names no limit (a close must always be possible). `0n` is refused: it is what a wrong sum gives.
 */
function limitWord(limitPx: LimitPx | undefined, reduceOnly: boolean): bigint {
  if (limitPx === NO_LIMIT) return 0n;
  if (limitPx === undefined) {
    if (reduceOnly) return 0n;
    throw new Error("trade: an order that is not reduce-only needs limitPx, the worst price taken (NO_LIMIT to take any price)");
  }
  if (limitPx <= 0n) throw new RangeError(`trade: limitPx must be above 0, got ${limitPx} (NO_LIMIT to take any price)`);
  return limitPx;
}

/**
 * Op 1 Trade: the taker against the pool's LP, one Core trade in one market. Data `[1, takerBuys, pos, flags, 0 x4, qty @8,
 * limitPx @16]`. `held`: ALL places in use of the taker's portfolio (Core client `marketsOf(portfolio)`; the traded market may be
 * among them). If it names any OTHER market, a Core RefreshPortfolio of the taker must come before this in the same transaction
 * (`risk-exit.ts` `buildTrade` does both).
 * `reduceOnly` (flag bit 0): the program cuts `qty` to what the position is worth and refuses (1023) an order that would not reduce;
 * `qty: U64_MAX` closes all. A reducing order that the record covers trades at exactly the mark, for free.
 * `limitPx`: an order that is not reduce-only must name it, or say `NO_LIMIT`; else this throws.
 * Accounts `[cfg(W), percolator, dex, market(W), lp(W), rcPda, takerPfl(W), takerOwner(S,W), takerRec(W), systemProgram, others(W)..]`.
 */
export function trade(program: PublicKey, a: {
  cfg: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; marketId: bigint; lpPortfolio: PublicKey; rcPda: PublicKey;
  takerPortfolio: PublicKey; takerOwner: PublicKey; takerBuys: boolean; qty: bigint; limitPx?: LimitPx; held: readonly HeldMarket[];
  takerRec?: PublicKey; reduceOnly?: boolean; flags?: number;
}) {
  const { others, pos } = otherMarkets(a.market, a.marketId, a.held);
  const flags = a.flags ?? (a.reduceOnly ? 1 : 0);
  const d = Buffer.alloc(24); d.writeUInt8(1, 0); d.writeUInt8(a.takerBuys ? 1 : 0, 1); d.writeUInt8(pos, 2); d.writeUInt8(flags, 3);
  u64(d, 8, a.qty); u64(d, 16, limitWord(a.limitPx, (flags & 1) !== 0));
  const rec = a.takerRec ?? deriveTakerRec(program, a.cfg, a.takerPortfolio)[0];
  return new TransactionInstruction({ programId: program, data: d, keys: [
    w(a.cfg), r(a.percolator), r(a.dex), w(a.market), w(a.lpPortfolio), r(a.rcPda), w(a.takerPortfolio),
    w(a.takerOwner, true), w(rec), r(SystemProgram.programId), ...others.map((m) => w(m)),
  ] });
}

// ---------------- model of the LP lock on SETTLED equity (Lean `settledEq`, `freshEquity`, `lpCovers`)
const cdivN = (a: bigint, b: bigint) => (a + b - 1n) / b;
/** a margin or fee: ⌈⌈eff·mark/1e6⌉·bps/1e4⌉. */
export const marginReq = (eff: bigint, mark: bigint, bps: bigint) => (eff === 0n ? 0n : cdivN(cdivN(eff * mark, 1_000_000n) * bps, 10_000n));
/** Core's extra margin on a side that a liquidation has cut (`Position.marginOf`). */
export const adlDust = (eff: bigint, oi: bigint, raw: bigint) => (raw === 0n || oi >= raw || eff === 0n ? 0n : (eff - 1n) / 2_000_000n + 1n);
type MktLike = { markPrice: bigint; imBps: bigint; minMm: bigint; tradeFeeBps: bigint; oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint; kLong: bigint; kShort: bigint };
/** Lean `settledEq`. */
export const settledEq = (eq: bigint, loss: bigint, posPnl: bigint) => { const net = loss > posPnl ? loss - posPnl : 0n; return net >= eq ? 0n : eq - net; };
/** Lean `freshEquity`: a book's capital + totalLockedMm after Core would settle its leg on `market` (pending gains not counted). */
export function freshState(m: MktLike, f: { capital: bigint; totalLockedMm: bigint; legs: { market: PublicKey; sideName: string; rawBasis: bigint; entryK: bigint; posPnl: bigint }[] }, market: PublicKey) {
  const eq = f.capital + f.totalLockedMm; const l = f.legs.find((x) => x.market.equals(market) && x.sideName !== "flat" && x.rawBasis > 0n);
  if (!l) return { eq, debt: 0n }; const k = l.sideName === "long" ? m.kLong : m.kShort; if (l.entryK <= k) return { eq, debt: 0n };
  const loss = cdivN(l.rawBasis * (l.entryK - k), 1_000_000n * 10_000n); const net = loss > l.posPnl ? loss - l.posPnl : 0n;
  return { eq: settledEq(eq, loss, l.posPnl), debt: net > eq ? net - eq : 0n };
}
export const freshEq = (m: MktLike, f: Parameters<typeof freshState>[1], market: PublicKey) => freshState(m, f, market).eq;

export type PflLike = Parameters<typeof freshEq>[1];
const effLeg = (m: MktLike, f: PflLike, market: PublicKey) => { const l = f.legs.find((x) => x.market.equals(market) && x.sideName !== "flat" && x.rawBasis > 0n);
  if (!l) return { long: false, eff: 0n, raw: 0n }; const long = l.sideName === "long"; return { long, raw: l.rawBasis, eff: effCeil(l.rawBasis, long ? m.oiLong : m.oiShort, long ? m.rawBasisLong : m.rawBasisShort) }; };
/** Lean `stressReq` (v8b, PROD-016): Core's buyer requirement on `w` at the stressed mark `pS = mark + ⌈mark·σ/1e4⌉` with the
 *  worst-case ADL dust margin and the minMm floor, plus the buyer fee at pS, plus the loss of the loss leg `l` (L*, `lpModel`)
 *  over a K move of `up` either way (price + funding, PROD-018 / PROD-020) `⌈l·up/1e6⌉`. */
export function stressReq(m: MktLike, w: bigint, sigma: bigint, l: bigint = w) {
  if (w === 0n) return 0n;
  const up = cdivN(m.markPrice * sigma, 10_000n), pS = m.markPrice + up; const notional = cdivN(w * pS, 1_000_000n);
  let imW = cdivN(notional * m.imBps, 10_000n) + ((w - 1n) / 2_000_000n + 1n); if (imW < m.minMm) imW = m.minMm;
  return imW + cdivN(notional * m.tradeFeeBps, 10_000n) + cdivN(l * up, 1_000_000n);
}
/** The LP lock as the program computes it (Lean `lpCovers`, `stressReq`): records at the live ratio, settled equity. */
export function lpModel(m: MktLike, c: { rcLong: bigint; rcShort: bigint; padBps: bigint }, lp: PflLike, market: PublicKey) {
  const s = effLeg(m, lp, market);
  const aL = effCeil(c.rcLong, m.oiLong, m.rawBasisLong), aS = effCeil(c.rcShort, m.oiShort, m.rawBasisShort);
  const wL = s.long ? s.eff + aL : (aL >= s.eff ? aL - s.eff : 0n), wS = s.long ? (aS >= s.eff ? aS - s.eff : 0n) : aS + s.eff;
  // margin and fee on W = max(wL, wS), the loss on L* = max(wL + aL, wS + aS)
  const f = freshState(m, lp, market), W = wL > wS ? wL : wS, lL = wL + aL, lS = wS + aS, L = lL > lS ? lL : lS;
  const req = stressReq(m, W, c.padBps, L);
  return { long: s.long, eff: s.eff, wL, wS, W, L, eq: f.eq, debt: f.debt, req, ok: req <= f.eq, free: lp.capital };
}

/** Op 6 SyncRec (permissionless): clamp a record to its portfolio's live position. */
export function syncRec(program: PublicKey, a: { cfg: PublicKey; takerPortfolio: PublicKey; market: PublicKey; takerRec?: PublicKey }) {
  const rec = a.takerRec ?? deriveTakerRec(program, a.cfg, a.takerPortfolio)[0];
  return new TransactionInstruction({ programId: program, data: Buffer.from([6]), keys: [w(a.cfg), w(rec), r(a.takerPortfolio), r(a.market)] });
}

/** Op 7 InitRec: create a record ahead of the first fill (fresh address: one call). For an address someone pre-funded,
 *  top it up to the rent minimum and call twice (Allocate, then Assign). */
export function initRec(program: PublicKey, a: { cfg: PublicKey; payer: PublicKey; takerPortfolio: PublicKey; takerRec?: PublicKey }) {
  const rec = a.takerRec ?? deriveTakerRec(program, a.cfg, a.takerPortfolio)[0];
  return new TransactionInstruction({ programId: program, data: Buffer.from([7]), keys: [r(a.cfg), w(a.payer, true), r(a.takerPortfolio), w(rec), r(SystemProgram.programId)] });
}
export const REC_RENT = 1_447_680n;
/** What must come before the first order of a portfolio whose record address somebody has sent lamports to: the program refuses that order (1032)
 *  until the record is made. `rec` = the account at `deriveTakerRec(..)` as read (null = none). Empty for a record of ours and for a free address.
 *  Safe to send in any case: InitRec does nothing to a record that exists. */
export function recordFirst(program: PublicKey, a: { cfg: PublicKey; payer: PublicKey; takerPortfolio: PublicKey }, rec: { owner: PublicKey; lamports: number | bigint } | null): TransactionInstruction[] {
  if (!rec || rec.owner.equals(program) || BigInt(rec.lamports) === 0n) return [];
  // (the balance is a node's word: one below nothing is refused as `readSnapshot` does, else more than the rent would leave the payer)
  if (BigInt(rec.lamports) < 0n) throw new Error(`the node says that the record's address holds ${rec.lamports} lamports: ask another node`);
  const missing = REC_RENT - BigInt(rec.lamports), make = initRec(program, a);
  return [...(missing > 0n ? [SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: deriveTakerRec(program, a.cfg, a.takerPortfolio)[0], lamports: missing })] : []), make, make]; // Allocate, then Assign
}
/** is there a record that SyncRec would take? A stranger's lamports at the address are none */
export const isRecord = (program: PublicKey, rec: { owner: PublicKey } | null): boolean => !!rec && rec.owner.equals(program);

/** `mag`: units (`Leg.rawBasis`) that this portfolio opened through the program and still holds */
export interface TakerRec { bump: number; isLong: boolean; version: number; mag: bigint; cfg: PublicKey; portfolio: PublicKey }
export function parseTakerRec(b: Buffer): TakerRec {
  if (b.length !== REC_SIZE || b.readUInt32LE(0) !== 0x54524c50) throw new Error("not a TakerRec");
  return { bump: b.readUInt8(4), isLong: b.readUInt8(5) === 1, version: b.readUInt8(6), mag: b.readBigUInt64LE(8), cfg: new PublicKey(b.subarray(16, 48)), portfolio: new PublicKey(b.subarray(48, 80)) };
}

export function crank(program: PublicKey, a: { cfg: PublicKey; market: PublicKey; lpPortfolio: PublicKey }) {
  return new TransactionInstruction({ programId: program, data: Buffer.from([2]), keys: [w(a.cfg), r(a.market), r(a.lpPortfolio)] });
}

export function report(program: PublicKey, a: { cfg: PublicKey; riskKey: PublicKey; lCapX100: bigint; nMultBps: bigint; attestedDepth: bigint }) {
  const d = Buffer.alloc(32); d.writeUInt8(3, 0); u64(d, 8, a.lCapX100); u64(d, 16, a.nMultBps); u64(d, 24, a.attestedDepth);
  return new TransactionInstruction({ programId: program, data: d, keys: [w(a.cfg), r(a.riskKey, true)] });
}

/** Op 4 SetDials `[cfg(W), riskAuth(S), market]`, and `lpPortfolio` (read only) if the stress band is raised: then the LP lock must
 *  hold at the new band (1035). Lowering it is refused (1036) while records are open on an ACTIVE market. */
export function setDials(program: PublicKey, a: { cfg: PublicKey; riskAuth: PublicKey; market: PublicKey; lambdaBps: bigint; kinkBps: bigint; utilMaxBps: bigint;
  thr: [bigint, bigint, bigint]; lev: [bigint, bigint, bigint]; padBps?: bigint; lpPortfolio?: PublicKey }) {
  const d = Buffer.alloc(a.padBps !== undefined ? 88 : 80); d.writeUInt8(4, 0); if (a.padBps !== undefined) u64(d, 80, a.padBps);
  u64(d, 8, a.lambdaBps); u64(d, 16, a.kinkBps); u64(d, 24, a.utilMaxBps);
  u64(d, 32, a.thr[0]); u64(d, 40, a.thr[1]); u64(d, 48, a.thr[2]); u64(d, 56, a.lev[0]); u64(d, 64, a.lev[1]); u64(d, 72, a.lev[2]);
  return new TransactionInstruction({ programId: program, data: d, keys: [w(a.cfg), r(a.riskAuth, true), r(a.market),
    ...(a.lpPortfolio ? [r(a.lpPortfolio)] : [])] });
}

/** Op 5 LpWithdraw `[cfg, percolator, dex, lp(W), rcPda, lpAuth(S), destTok(W), mint, vault(W), tokenProgram, market]`, data
 *  `[5, 0 x7, amount @8]` (the LP authority): Core Op 7 from the LP, then W <= N and the LP lock must hold (both 1029). Refused first
 *  with 1036 while `lpWithdrawLocked(cfg, market)`. If the LP holds a position, a Core RefreshPortfolio of the LP must come before it in
 *  the same transaction. */
export function lpWithdraw(program: PublicKey, a: { cfg: PublicKey; percolator: PublicKey; dex: PublicKey; lpPortfolio: PublicKey; rcPda: PublicKey;
  lpAuth: PublicKey; destTok: PublicKey; mint: PublicKey; vault: PublicKey; tokenProgram: PublicKey; market: PublicKey; amount: bigint }) {
  const d = Buffer.alloc(16); d.writeUInt8(5, 0); u64(d, 8, a.amount);
  return new TransactionInstruction({ programId: program, data: d, keys: [
    r(a.cfg), r(a.percolator), r(a.dex), w(a.lpPortfolio), r(a.rcPda), r(a.lpAuth, true), w(a.destTok), r(a.mint), w(a.vault), r(a.tokenProgram), r(a.market),
  ] });
}

/** v8h (option B, `lpWdUnlocked`): true while LpWithdraw and a SetDials σ lowering are refused (RErr.recordsOpen 1036): the cfg has an open holder
 *  record (`rcLong` + `rcShort` > 0; u64 @440 / @448) and the market status byte (`status` @ the Core market account, 0 ACTIVE) is ACTIVE. WINDDOWN (1),
 *  RESOLVED (2) and TOMBSTONED (3) release it; a CLOSED bound market takes the flat-portfolio branch and never reaches it. `mktStatus` = the market's status byte.
 *  THE COST, which a caller showing this to an LP must not hide: while true, the LP's whole principal is locked, whatever the size of the record (one atom is enough) and with no time limit of its own (a stale oracle lets anyone StartWindDown, which releases it);
 *  whoever opened a record keeps the lock up until that record closes. Escapes: the holders close, anyone SyncRecs a record whose leg was moved away or liquidated, the market status is not ACTIVE (the older withdrawal checks still apply there),
 *  or the bound market is CLOSED. Every RC LP is affected while records are open and the market is ACTIVE (LpWithdraw), not only an LTV creator. What the lock costs an attacker, and the premises, are in docs/risk-spec-2.11.md "The LP lock while records are open". */
export function lpWithdrawLocked(rcfg: Buffer, mktStatus: number): boolean {
  const c = parseRiskCfg(rcfg);
  return (c.rcLong !== 0n || c.rcShort !== 0n) && mktStatus === 0;
}

export interface RiskCfg {
  bump: number; venueMode: number; attMaxTier: number; /** 8: this pool trades only by priced orders (orders.ts); 7: an older pool, `trade` */ version: number;
  percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey; riskAuth: PublicKey; lpAuth: PublicKey; riskKey: PublicKey;
  marketId: bigint; lambdaBps: bigint; kinkBps: bigint; utilMaxBps: bigint; spreadBps: bigint; lLaunch: bigint; lTier: bigint;
  thr: bigint[]; lev: bigint[]; epochSlots: bigint; minAgeSlots: bigint; t0Slot: bigint; ceilX100: bigint; ceilSlot: bigint;
  /** the market's buffer when it was last looked at; a fall means bad debt (or its owner took money out) */
  bufferSeen: bigint; badDebtSlot: bigint; repLCap: bigint; repNMult: bigint; repDepth: bigint; repSlot: bigint; reportTtl: bigint;
  nFloorAtoms: bigint; rcLong: bigint; rcShort: bigint; lastTarget: bigint;
  /** stress band of the LP lock, bps of the mark */
  padBps: bigint;
}
export function parseRiskCfg(b: Buffer): RiskCfg {
  if (b.length !== RC_CFG_SIZE || b.readUInt32LE(0) !== 0x43524c50 || (b.readUInt8(7) !== RC_CFG_VERSION && b.readUInt8(7) !== RC_CFG_ORDERS)) throw new Error("not a RiskCfg of this version");
  const pk = (o: number) => new PublicKey(b.subarray(o, o + 32)); const q = (o: number) => b.readBigUInt64LE(o);
  return {
    bump: b.readUInt8(4), venueMode: b.readUInt8(5), attMaxTier: b.readUInt8(6), version: b.readUInt8(7),
    percolator: pk(8), dex: pk(40), market: pk(72), lpPortfolio: pk(104), riskAuth: pk(136), lpAuth: pk(168), riskKey: pk(200),
    marketId: q(232), lambdaBps: q(240), kinkBps: q(248), utilMaxBps: q(256), spreadBps: q(264), lLaunch: q(272), lTier: q(280),
    thr: [q(288), q(296), q(304)], lev: [q(312), q(320), q(328)], epochSlots: q(336), minAgeSlots: q(344), t0Slot: q(352),
    ceilX100: q(360), ceilSlot: q(368), bufferSeen: q(376), badDebtSlot: q(384), repLCap: q(392), repNMult: q(400), repDepth: q(408),
    repSlot: q(416), reportTtl: q(424), nFloorAtoms: q(432), rcLong: q(440), rcShort: q(448), lastTarget: q(456),
    padBps: q(464),
  };
}

// ---------------- pure model (mirrors the Lean runtime; used to PREDICT, the chain decides) ----------------
const BPS = 10_000n;
const cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
export const NCAP_MAX = 1_000_000_000_000_000_000n, NSCALE = 1_000_000_000_000_000n;
/** N = min(floor(C·λ·100/P), 1e18) (v2: one floor, total over u64; Lean `nCapN`). */
export const nCap = (c: bigint, lam: bigint, price: bigint) => { if (price === 0n || lam === 0n) return 0n; const l = lam < 100_000n ? lam : 100_000n; const v = (c * l * 100n) / price; return v < NCAP_MAX ? v : NCAP_MAX; };
/** (min(users, n), n), both divided by s = n/1e15 + 1 when n > 1e15 (Lean `scaleU`). */
export function scaleU(users: bigint, n: bigint): [bigint, bigint] {
  const u = users < n ? users : n; if (n <= NSCALE) return [u, n]; const s = n / NSCALE + 1n; return [u / s, n / s];
}
/** contracts that a position stands for, rounded up of `rawB` raw basis on a side with `(oi, raw)`. */
export const effCeil = (rawB: bigint, oi: bigint, raw: bigint) => (raw === 0n ? 0n : oi >= raw ? rawB : (rawB * oi + raw - 1n) / raw);
/** what a position is worth in contracts, rounded down (Core `TradeFill.worth`): what a full close sends; 0 = Core ClearPosition */
export const closeCap = (rawB: bigint, oi: bigint, raw: bigint) => { if (raw === 0n || oi === 0n) return 0n; if (oi >= raw) return rawB < oi ? rawB : oi; const q = (rawB * oi) / raw; return q < oi ? q : oi; };
/** v3 live W (Lean `wLive`): LP effective leg; raw record aggregates converted with each side's live (oi, raw).
 *  `rawRecords = false` for v2 cfgs (aggregates already effective). */
export const wLive = (m: { oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint }, lpLong: boolean, lpEff: bigint, rcL: bigint, rcS: bigint, rawRecords = true) =>
  wOf(lpLong, lpEff, rawRecords ? effCeil(rcL, m.oiLong, m.rawBasisLong) : rcL, rawRecords ? effCeil(rcS, m.oiShort, m.rawBasisShort) : rcS);
/** v3 λ tie (Lean `tieOk`): λ·(imBps + tradeFeeBps) ≤ 1e8. */
export const tieOk = (lam: bigint, im: bigint, fee: bigint) => lam <= 100_000n && im <= BPS && fee <= BPS && lam * (im + fee) <= 100_000_000n;
/** LP worst-case exposure W = max(s + rcL, rcS - s), s = signed LP (Lean `wOf`). */
export const wOf = (lpLong: boolean, m: bigint, rcL: bigint, rcS: bigint) => {
  const s = lpLong ? m : -m; const x = s + rcL, y = rcS - s; return x > y ? x : y;
};
/** The RC's LP-side decision on every fill that is not a pure covered exit (Lean `wGateOk`): a hand-off may not grow W. */
export const wGateOk = (wb: bigint, wa: bigint, n: bigint, active: boolean, handoff: boolean) => wa <= wb || (!handoff && active && wa <= n);
/** A cfg is only as trustworthy as the Core it is bound to: callers MUST check it against their Core / market. */
export function assertCfgBound(c: RiskCfg, want: { percolator: PublicKey; dex: PublicKey; market: PublicKey; /** the number that the market has now: a closed market can be made again at its address, and its old cfg stays */ marketId: bigint }) {
  if (!want.dex || !want.market || typeof want.marketId !== "bigint") throw new Error("assertCfgBound: name percolator, dex, market and marketId");
  if (!c.percolator.equals(want.percolator)) throw new Error(`RiskCfg bound to Core ${c.percolator.toBase58()}, expected ${want.percolator.toBase58()}`);
  if (!c.dex.equals(want.dex)) throw new Error(`RiskCfg bound to dex ${c.dex.toBase58()}`);
  if (!c.market.equals(want.market)) throw new Error(`RiskCfg bound to market ${c.market.toBase58()}`);
  if (c.marketId !== want.marketId) throw new Error(`RiskCfg is for market number ${c.marketId}, the market has ${want.marketId}: it was closed and made again`);
}
/**
 * The canonical cfg of a market (M4b): among `cands` (every account of the pinned RC program whose cfg.market is `want.market`; e.g.
 * getProgramAccounts memcmp @72) exactly one must be owned by `want.rcProgram` and bound to the pinned Core / dex / market. The RC
 * refuses InitRisk by anyone but the market's creator (RErr.notAuthority), so every cfg of the NEW program was made by the creator;
 * a cfg under any other program id (the retired RC ids accept strangers) is never canonical. The program allows one cfg per market and
 * creator (`deriveRiskCfg`), so two should be impossible; if two are found anyway, refuse to trade.
 */
export function pickCanonicalCfg(cands: { key: PublicKey; owner: PublicKey; data: Buffer }[],
  want: { rcProgram: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; marketId: bigint }): { key: PublicKey; cfg: RiskCfg } {
  const ok: { key: PublicKey; cfg: RiskCfg }[] = [];
  for (const c of cands) {
    if (!c.owner.equals(want.rcProgram)) continue;
    let cfg: RiskCfg; try { cfg = parseRiskCfg(c.data); } catch { continue; }
    try { assertCfgBound(cfg, want); } catch { continue; }
    ok.push({ key: c.key, cfg });
  }
  if (ok.length === 0) throw new Error(`no RiskCfg owned by the pinned RC ${want.rcProgram.toBase58()} for market ${want.market.toBase58()}`);
  if (ok.length > 1) throw new Error(`ambiguous: ${ok.length} RiskCfgs of the pinned RC for market ${want.market.toBase58()} (${ok.map((x) => x.key.toBase58()).join(", ")})`);
  return ok[0];
}
export const baseImr = (engineImr: bigint, l: bigint) => { const x = cdiv(1_000_000n, l); return x < engineImr ? engineImr : x; };
export function dynImr(users0: bigint, n0: bigint, base: bigint, kink: bigint) {
  const [users, n] = scaleU(users0, n0); const lhs = users * BPS, rhs = kink * n; if (lhs <= rhs) return base;
  const v = base + cdiv((BPS - base) * (lhs - rhs), n * (BPS - kink)); return v < BPS ? v : BPS;
}
export function utilFee(users0: bigint, n0: bigint, kink: bigint, max: bigint) {
  if (n0 === 0n || max === 0n) return 0n; const [users, n] = scaleU(users0, n0); const lhs = users * BPS, rhs = kink * n; if (lhs <= rhs) return 0n;
  const f = cdiv(max * (lhs - rhs), n * (BPS - kink)); return f < max ? f : max;
}
export const tierOf = (d: bigint, t: bigint[]) => (d === 0n ? 0 : d >= t[2] ? 3 : d >= t[1] ? 2 : d >= t[0] ? 1 : 0);
