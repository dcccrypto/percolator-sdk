/**
 * LeanClient: typed reads over a deployment, and instruction bundles for the user flows. It never signs and never sends.
 * `signersOf(ixs)` lists every key that must sign (including a fresh account's own key).
 */
import { PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";
import type { LeanDeployment, LeanMakerRef, LeanMarketRef } from "./deployment.js";
import {
  parseDex, parseMarket, parsePortfolio, parsePropAmmCtx, parseInsPool, type Dex, type Market, type Portfolio, type Leg, type PropAmmCtx, type InsPool,
} from "./core2/accounts.js";
import { BPS_DEN, MODULE_INS_RECEIPT_SIZE, PORTFOLIO_SIZE, SIDE, STATUS } from "./core2/constants.js";
import {
  depositCollateral, withdrawCollateral, refreshPortfolio, liquidatePortfolio, tradeWithMatcher, takeover, claimResolved,
  closeAccount, clearDeadLeg, startWindDown, resolveMarket, initPortfolio, type VaultAccounts, type MatcherOrder,
} from "./core2/ix.js";
import { createProgramAccount } from "./core2/create.js";
import { marketsOf, openMarketsOf, passedMarkets } from "./core2/markets.js";
import { discoverPortfolios, loadMarkets, type Row } from "./core2/reads.js";
import { insDeposit, insWithdraw, insRequestWithdraw, insCancelWithdraw, insCloseReceipt, type PoolKindNo } from "./core2/programs.js";
import { young } from "./core2/math.js";
import { propAmmQuote, simulateRefresh, simulateTradeWithPropAmm, type TradeResult, type Result } from "./core2/simulate.js";
import { legCloseCapU64, legEffQty, legNotional, unsettledPnl, portfolioHealth, liquidationPrice, withdrawable, type PortfolioHealth, type Withdrawable } from "./core2/health.js";

export type PoolKindName = "insurance" | "buffer";
const poolKindOf = (k: PoolKindName): PoolKindNo => (k === "buffer" ? 1 : 0);

export interface MarketState { symbol: string; ref: LeanMarketRef; address: PublicKey; market: Market }
export interface Position {
  symbol: string; side: "long" | "short"; market: PublicKey; marketId: bigint; leg: Leg; rawBasis: bigint;
  /** contracts to show, and the most a trade can close */
  size: bigint; closeSize: bigint; notional: bigint; unsettledPnl: bigint;
}
export interface TradePreview {
  symbol: string; side: "long" | "short"; qty: bigint; limitPrice: bigint;
  /** what the maker would fill now */
  price: bigint; fillQty: bigint;
  /** the whole trade run on the present accounts: both portfolios after, or why the program would refuse */
  result: Result<TradeResult>;
}
export interface TradeArgs {
  portfolio: PublicKey; taker: PublicKey; symbol: string; side: "long" | "short"; qty: bigint;
  /** worst price taken; default: the maker's present price moved `maxSlippageBps` against the taker */
  limitPrice?: bigint; maxSlippageBps?: bigint;
}

export const DEFAULT_MAX_SLIPPAGE_BPS = 100n;

export class LeanClient {
  constructor(readonly conn: Connection, readonly deployment: LeanDeployment) {}

  get programs() { return this.deployment.programs; }
  private ref(symbol: string): LeanMarketRef {
    const r = this.deployment.markets[symbol];
    if (!r) throw new Error(`unknown market symbol "${symbol}" (this deployment has: ${Object.keys(this.deployment.markets).join(", ")})`);
    return r;
  }
  symbolOf(market: PublicKey): string | null {
    for (const r of Object.values(this.deployment.markets)) if (r.market.equals(market)) return r.symbol;
    return null;
  }
  private async bytes(address: PublicKey, what: string): Promise<Uint8Array> {
    const i = await this.conn.getAccountInfo(address, "confirmed");
    if (!i) throw new Error(`${what} ${address.toBase58()}: account not found`);
    return i.data;
  }
  /** an account of Core: bytes that look right in somebody else's account show nothing */
  private async core(address: PublicKey, what: string): Promise<Uint8Array | null> {
    const i = await this.conn.getAccountInfo(address, "confirmed");
    if (i && !i.owner.equals(this.programs.percolator)) throw new Error(`${what} ${address.toBase58()} is not an account of this deployment's Core`);
    return i ? i.data : null;
  }
  private ourDex(dex: PublicKey, what: string, address: PublicKey) {
    if (!dex.equals(this.deployment.dex)) throw new Error(`${what} ${address.toBase58()} belongs to another dex (${dex.toBase58()})`);
  }
  private async coreBytes(address: PublicKey, what: string): Promise<Uint8Array> {
    const d = await this.core(address, what);
    if (!d) throw new Error(`${what} ${address.toBase58()}: account not found`);
    return d;
  }

  // ------------------------------------------------------------ reads
  async getDex(): Promise<Dex> { return parseDex(await this.coreBytes(this.deployment.dex, "dex")); }
  async vaultAccounts(): Promise<VaultAccounts> {
    const dex = await this.getDex();
    return { dex: this.deployment.dex, mint: dex.quoteMint, vault: dex.vault };
  }
  async getSlot(): Promise<bigint> { return BigInt(await this.conn.getSlot("confirmed")); }
  async getMarket(symbol: string): Promise<MarketState> {
    const ref = this.ref(symbol);
    const market = parseMarket(await this.coreBytes(ref.market, `market ${symbol}`));
    this.ourDex(market.dex, `market ${symbol}`, ref.market);
    return { symbol, ref, address: ref.market, market };
  }
  async getMarkets(): Promise<Record<string, MarketState>> {
    const refs = Object.values(this.deployment.markets);
    const all = await loadMarkets(this.conn, this.programs.percolator, refs.map((r) => r.market));
    for (const r of refs) this.ourDex(all.get(r.market.toBase58())!.dex, `market ${r.symbol}`, r.market);
    return Object.fromEntries(refs.map((ref) => [ref.symbol, { symbol: ref.symbol, ref, address: ref.market, market: all.get(ref.market.toBase58())! }]));
  }
  async getPortfolio(address: PublicKey): Promise<Portfolio | null> {
    const d = await this.core(address, "portfolio"), p = d ? parsePortfolio(d) : null;
    if (p) this.ourDex(p.dex, "portfolio", address);
    return p;
  }
  async requirePortfolio(address: PublicKey): Promise<Portfolio> {
    const p = await this.getPortfolio(address);
    if (!p) throw new Error(`portfolio ${address.toBase58()} not found`);
    return p;
  }
  findPortfolios(opts: { owner?: PublicKey } = {}): Promise<Row<Portfolio>[]> {
    return discoverPortfolios(this.conn, this.programs.percolator, { dex: this.deployment.dex, owner: opts.owner });
  }
  /** every market any of these portfolios has a place in, plus `extra` */
  marketsFor(portfolios: readonly Portfolio[], extra: readonly PublicKey[] = []): Promise<Map<string, Market>> {
    return loadMarkets(this.conn, this.programs.percolator, [...portfolios.flatMap((p) => p.legs.map((l) => l.market)), ...extra]);
  }
  /** open positions, labelled by market symbol (`market#<id>` for a market outside the manifest) */
  async getPositions(portfolio: PublicKey): Promise<Position[]> {
    const p = await this.requirePortfolio(portfolio);
    const markets = await this.marketsFor([p]);
    return p.legs.filter((l) => l.side !== SIDE.FLAT).map((l) => {
      const m = markets.get(l.market.toBase58())!;
      const long = l.side === SIDE.LONG;
      return {
        symbol: this.symbolOf(l.market) ?? `market#${l.marketId}`, side: long ? ("long" as const) : ("short" as const),
        market: l.market, marketId: l.marketId, leg: l, rawBasis: l.rawBasis, size: legEffQty(m, l),
        closeSize: legCloseCapU64(l.rawBasis, long ? m.oiLong : m.oiShort, long ? m.rawBasisLong : m.rawBasisShort),
        notional: legNotional(m, l), unsettledPnl: unsettledPnl(m, l),
      };
    });
  }
  async getHealth(portfolio: PublicKey): Promise<PortfolioHealth> {
    const p = await this.requirePortfolio(portfolio);
    return portfolioHealth(p, await this.marketsFor([p]), await this.getSlot());
  }
  async getLiquidationPrice(portfolio: PublicKey, symbol: string): Promise<bigint | null> {
    const p = await this.requirePortfolio(portfolio), market = this.ref(symbol).market;
    return liquidationPrice(p, await this.marketsFor([p], [market]), await this.getSlot(), market);
  }
  async getWithdrawable(portfolio: PublicKey): Promise<Withdrawable> {
    const p = await this.requirePortfolio(portfolio);
    return withdrawable(p, await this.marketsFor([p]), await this.getSlot());
  }

  // ------------------------------------------------------------ accounts and money
  /** `portfolio` is a fresh keypair's public key: it signs. The rent is what the chain asks, unless `rentLamports` is given. */
  async createPortfolio(a: { owner: PublicKey; portfolio: PublicKey; payer?: PublicKey; rentLamports?: number }): Promise<TransactionInstruction[]> {
    const lamports = a.rentLamports ?? (await this.conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE));
    return [
      createProgramAccount({ payer: a.payer ?? a.owner, account: a.portfolio, programId: this.programs.percolator, space: PORTFOLIO_SIZE, lamports }),
      initPortfolio(this.programs.percolator, { dex: this.deployment.dex, portfolio: a.portfolio, owner: a.owner }),
    ];
  }
  /** anybody may pay into any portfolio */
  async deposit(a: { portfolio: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }): Promise<TransactionInstruction[]> {
    return [depositCollateral(this.programs.percolator, { ...(await this.vaultAccounts()), ...a })];
  }
  private refreshIx(portfolio: PublicKey, p: Portfolio): TransactionInstruction[] {
    return p.legs.length ? [refreshPortfolio(this.programs.percolator, { dex: this.deployment.dex, portfolio, markets: marketsOf(p).map((x) => x.market) })] : [];
  }
  /** RefreshPortfolio with all of its markets. Empty when the portfolio has no places. Anybody may send it. */
  async refresh(a: { portfolio: PublicKey }): Promise<TransactionInstruction[]> {
    return this.refreshIx(a.portfolio, await this.requirePortfolio(a.portfolio));
  }
  /** refresh, then withdraw. Default amount: all that may be withdrawn now; throws with the reason when that is nothing. */
  async withdraw(a: { portfolio: PublicKey; owner: PublicKey; destToken: PublicKey; amount?: bigint }): Promise<TransactionInstruction[]> {
    const p = await this.requirePortfolio(a.portfolio);
    let amount = a.amount;
    if (amount === undefined) {
      const w = withdrawable(p, await this.marketsFor([p]), await this.getSlot());
      if (w.amount === 0n) throw new Error(`nothing can be withdrawn: ${w.reason ?? "no free money"}`);
      amount = w.amount;
    }
    return [
      ...this.refreshIx(a.portfolio, p),
      withdrawCollateral(this.programs.percolator, {
        ...(await this.vaultAccounts()), portfolio: a.portfolio, owner: a.owner, destToken: a.destToken, amount,
        markets: openMarketsOf(p).map((x) => x.market),
      }),
    ];
  }
  /** only an empty portfolio (no money, no places); its rent goes to the owner */
  closePortfolio(a: { portfolio: PublicKey; owner: PublicKey }): TransactionInstruction[] {
    return [closeAccount(this.programs.percolator, { portfolio: a.portfolio, owner: a.owner })];
  }

  // ------------------------------------------------------------ trading against the PropAmm
  private makerOf(symbol: string): LeanMakerRef {
    const m = this.ref(symbol).maker ?? this.deployment.maker;
    if (!m) throw new Error(`no maker for ${symbol} in this deployment`);
    return m;
  }
  async getMakerCtx(symbol?: string): Promise<PropAmmCtx> {
    const maker = symbol ? this.makerOf(symbol) : this.deployment.maker;
    if (!maker) throw new Error("deployment has no maker");
    return parsePropAmmCtx(await this.bytes(maker.ctx, "maker settings"));
  }
  private async tradeContext(a: { portfolio: PublicKey; symbol: string }) {
    const maker = this.makerOf(a.symbol), market = this.ref(a.symbol).market;
    const [taker, makerPfl, ctx, slot] = await Promise.all([
      this.requirePortfolio(a.portfolio), this.requirePortfolio(maker.portfolio), this.getMakerCtx(a.symbol), this.getSlot(),
    ]);
    const markets = await this.marketsFor([taker, makerPfl], [market]);
    const m = markets.get(market.toBase58())!, id = this.ref(a.symbol).marketId;
    // a closed market's address can be made again with other terms and another price key, and on another dex with the same number
    this.ourDex(m.dex, `market ${a.symbol}`, market);
    if (m.marketId !== id) throw new Error(`market ${a.symbol} at ${market.toBase58()} has number ${m.marketId}, the manifest says ${id}: it was closed and made again`);
    return { maker, market, taker, makerPfl, ctx, slot, markets, m };
  }
  private quoteAndLimit(x: Awaited<ReturnType<LeanClient["tradeContext"]>>, a: TradeArgs) {
    if (a.qty <= 0n) throw new RangeError("qty must be above 0");
    const bps = a.maxSlippageBps ?? DEFAULT_MAX_SLIPPAGE_BPS;
    if (bps < 0n || bps > BPS_DEN) throw new RangeError(`maxSlippageBps must be 0..10000, got ${bps}`);
    const buy = a.side === "long";
    const oldPrice = !(x.m.status === STATUS.ACTIVE && young(x.m.markPrice, x.slot, x.m.lastOracleSlot, x.m.maxStaleness));
    const [q] = propAmmQuote(x.ctx, [{ marketId: x.m.marketId, takerBuys: buy, qty: a.qty, mark: x.m.markPrice, bandBps: x.m.imBps - x.m.mmBps, oldPrice }]);
    if (a.limitPrice !== undefined && a.limitPrice <= 0n) throw new RangeError(`limitPrice must be above 0, got ${a.limitPrice}: a sell limit of 0 takes any price`);
    const slip = (q.price * bps) / BPS_DEN;
    const limit = a.limitPrice ?? (buy ? q.price + slip : q.price - slip);
    return { quote: q, limit: limit > 0n ? limit : 1n, buy };
  }
  private order(x: Awaited<ReturnType<LeanClient["tradeContext"]>>, o: { buy: boolean; qty: bigint; limit: bigint; onlyReduce?: boolean }) {
    const passed = passedMarkets([x.taker, x.makerPfl], [{ market: x.market, marketId: x.m.marketId }]);
    return passed.map((k): MatcherOrder => (k.market.equals(x.market) ? { market: k.market, ...o } : { market: k.market, qty: 0n }));
  }
  private tradeIxs(x: Awaited<ReturnType<LeanClient["tradeContext"]>>, a: { portfolio: PublicKey; taker: PublicKey }, orders: MatcherOrder[]): TransactionInstruction[] {
    return [
      ...this.refreshIx(a.portfolio, x.taker),
      ...this.refreshIx(x.maker.portfolio, x.makerPfl),
      tradeWithMatcher(this.programs.percolator, {
        dex: this.deployment.dex, takerPortfolio: a.portfolio, taker: a.taker, makerPortfolio: x.maker.portfolio,
        matcherProgram: this.programs.propAmm, matcherCtx: x.maker.ctx, orders,
      }),
    ];
  }
  /** the price the maker would give now and both portfolios after the trade; nothing is built */
  async previewTrade(a: Omit<TradeArgs, "taker">): Promise<TradePreview> {
    const x = await this.tradeContext(a), q = this.quoteAndLimit(x, { ...a, taker: PublicKey.default });
    // the transaction refreshes both first, so the preview does too
    const after = (p: Portfolio, markets: ReadonlyMap<string, Market>) => {
      const r = simulateRefresh(p, markets, x.slot);
      return r.ok ? r : { portfolio: p, markets: new Map(markets) };
    };
    const t = after(x.taker, x.markets), m = after(x.makerPfl, t.markets);
    const result = simulateTradeWithPropAmm({
      taker: t.portfolio, maker: m.portfolio, ctx: x.ctx, markets: m.markets, slot: x.slot, orders: this.order(x, { buy: q.buy, qty: a.qty, limit: q.limit }),
    });
    return { symbol: a.symbol, side: a.side, qty: a.qty, limitPrice: q.limit, price: q.quote.price, fillQty: q.quote.qty, result };
  }
  /** buy (long) or sell (short) `qty` against the maker. Reduces an opposite position first. */
  async openPosition(a: TradeArgs): Promise<TransactionInstruction[]> {
    const x = await this.tradeContext(a), q = this.quoteAndLimit(x, a);
    return this.tradeIxs(x, a, this.order(x, { buy: q.buy, qty: a.qty, limit: q.limit }));
  }
  /** close `qty` (default: all that can be closed) of the position in `symbol`; never opens one the other way. The default limit (1 %) holds here too, so in
   *  a fast market the close can be refused: to get out at any price give `limitPrice` 1n for a long, `MAX_PRICE` for a short. */
  async closePosition(a: Omit<TradeArgs, "side" | "qty"> & { qty?: bigint }): Promise<TransactionInstruction[]> {
    const x = await this.tradeContext(a);
    const leg = x.taker.legs.find((l) => l.market.equals(x.market) && l.side !== SIDE.FLAT);
    if (!leg) throw new Error(`no open ${a.symbol} position in portfolio ${a.portfolio.toBase58()}`);
    const long = leg.side === SIDE.LONG;
    const cap = legCloseCapU64(leg.rawBasis, long ? x.m.oiLong : x.m.oiShort, long ? x.m.rawBasisLong : x.m.rawBasisShort);
    if (cap === 0n) throw new Error(`the ${a.symbol} position is too small to trade; a keeper can clear it (ClearDeadLeg)`);
    if (a.qty !== undefined && a.qty <= 0n) throw new RangeError("qty must be above 0");
    const qty = a.qty === undefined || a.qty > cap ? cap : a.qty;
    const q = this.quoteAndLimit(x, { ...a, side: long ? "short" : "long", qty });
    return this.tradeIxs(x, a, this.order(x, { buy: q.buy, qty, limit: q.limit, onlyReduce: true }));
  }

  // ------------------------------------------------------------ keeper calls
  async liquidate(a: { portfolio: PublicKey }): Promise<TransactionInstruction[]> {
    const p = await this.requirePortfolio(a.portfolio);
    return [liquidatePortfolio(this.programs.percolator, { dex: this.deployment.dex, portfolio: a.portfolio, markets: marketsOf(p).map((x) => x.market) })];
  }
  /** refresh both, then take over up to `contracts` of the loser's position in `market` */
  async takeover(a: { loser: PublicKey; takerPortfolio: PublicKey; taker: PublicKey; market: PublicKey; contracts: bigint }): Promise<TransactionInstruction[]> {
    const [l, t] = await Promise.all([this.requirePortfolio(a.loser), this.requirePortfolio(a.takerPortfolio)]);
    return [
      ...this.refreshIx(a.loser, l),
      ...this.refreshIx(a.takerPortfolio, t),
      takeover(this.programs.percolator, {
        dex: this.deployment.dex, loserPortfolio: a.loser, takerPortfolio: a.takerPortfolio, taker: a.taker,
        markets: passedMarkets([l, t]).map((x) => x.market), market: a.market, contracts: a.contracts,
      }),
    ];
  }
  clearDeadLeg(a: { portfolio: PublicKey; market: PublicKey }): TransactionInstruction[] { return [clearDeadLeg(this.programs.percolator, a)]; }
  startWindDown(a: { market: PublicKey }): TransactionInstruction[] { return [startWindDown(this.programs.percolator, a)]; }
  resolveMarket(a: { market: PublicKey }): TransactionInstruction[] { return [resolveMarket(this.programs.percolator, a)]; }
  /** after a market is resolved: move the unpaid gain of that market into the portfolio's free money */
  async claimResolved(a: { portfolio: PublicKey; market: PublicKey }): Promise<TransactionInstruction[]> {
    const leg = (await this.requirePortfolio(a.portfolio)).legs.find((l) => l.market.equals(a.market));
    if (!leg) throw new Error("the portfolio has no place in that market");
    return [claimResolved(this.programs.percolator, { market: a.market, portfolio: a.portfolio, place: leg.index })];
  }

  // ------------------------------------------------------------ insurance / buffer pools
  private async pool(symbol: string, kind: PoolKindName): Promise<{ address: PublicKey; pool: InsPool }> {
    const ref = this.ref(symbol), address = kind === "buffer" ? ref.bufPool : ref.insPool;
    if (!address) throw new Error(`market ${symbol} has no ${kind} pool in this deployment`);
    return { address, pool: parseInsPool(await this.bytes(address, `${kind} pool ${symbol}`)) };
  }
  private async poolAccounts(symbol: string, kind: PoolKindName, owner: PublicKey, receipt: PublicKey) {
    const { address } = await this.pool(symbol, kind);
    return { ...(await this.vaultAccounts()), pool: address, receipt, owner, market: this.ref(symbol).market, percolatorProgram: this.programs.percolator };
  }
  /** `minShares` is the least number of shares accepted, and has to be named (0n = any). `freshReceipt` creates the receipt, which then signs. */
  async poolDeposit(a: { symbol: string; kind: PoolKindName; owner: PublicKey; receipt: PublicKey; freshReceipt: boolean; sourceToken: PublicKey; amount: bigint; minShares: bigint }): Promise<TransactionInstruction[]> {
    const pre = a.freshReceipt
      ? [createProgramAccount({ payer: a.owner, account: a.receipt, programId: this.programs.insuranceModule, space: MODULE_INS_RECEIPT_SIZE })] : [];
    return [...pre, insDeposit(this.programs.insuranceModule, {
      ...(await this.poolAccounts(a.symbol, a.kind, a.owner, a.receipt)), sourceToken: a.sourceToken, amount: a.amount, minShares: a.minShares, freshReceipt: a.freshReceipt,
    })];
  }
  async poolRequestWithdraw(a: { symbol: string; kind: PoolKindName; owner: PublicKey; receipt: PublicKey; shares: bigint }): Promise<TransactionInstruction[]> {
    const { address } = await this.pool(a.symbol, a.kind);
    return [insRequestWithdraw(this.programs.insuranceModule, { pool: address, receipt: a.receipt, owner: a.owner, market: this.ref(a.symbol).market, shares: a.shares })];
  }
  /** `minPayout` is the least money accepted: at least 1, because the program refuses 0 (103). There is no default; this throws below 1. */
  async poolWithdraw(a: { symbol: string; kind: PoolKindName; owner: PublicKey; receipt: PublicKey; destToken: PublicKey; burnShares: bigint; minPayout: bigint }): Promise<TransactionInstruction[]> {
    return [insWithdraw(this.programs.insuranceModule, {
      ...(await this.poolAccounts(a.symbol, a.kind, a.owner, a.receipt)), destToken: a.destToken, shares: a.burnShares, minPayout: a.minPayout, poolKind: poolKindOf(a.kind),
    })];
  }
  poolCancelWithdraw(a: { owner: PublicKey; receipt: PublicKey }): TransactionInstruction[] { return [insCancelWithdraw(this.programs.insuranceModule, a)]; }
  poolCloseReceipt(a: { owner: PublicKey; receipt: PublicKey }): TransactionInstruction[] { return [insCloseReceipt(this.programs.insuranceModule, a)]; }
}

/** the instructions that book a portfolio's closed positions (their unpaid gain), or none */
export async function realizeFlatLegs(conn: Connection, portfolio: PublicKey, a: { percolator: PublicKey }): Promise<TransactionInstruction[]> {
  const i = await conn.getAccountInfo(portfolio, "confirmed");
  if (!i) return [];
  const p = parsePortfolio(i.data);
  return p.legs.some((l) => l.side === SIDE.FLAT)
    ? [refreshPortfolio(a.percolator, { dex: p.dex, portfolio, markets: marketsOf(p).map((x) => x.market) })] : [];
}
