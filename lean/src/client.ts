/**
 * LeanClient: typed reads over a deployment, and instruction bundles for the user flows. It never signs and never sends.
 * `signersOf(ixs)` lists every key that must sign (including a fresh account's own key).
 */
import { PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";
import type { LeanDeployment, LeanMakerRef, LeanMarketRef } from "./deployment.js";
import { parseDex, parsePortfolio, parsePropAmmCtx, type Dex, type Market, type Portfolio, type Leg, type PropAmmCtx } from "./core2/accounts.js";
import { BPS_DEN, MAX_PRICE, MODULE_INS_RECEIPT_SIZE, PORTFOLIO_SIZE, SIDE, STATUS } from "./core2/constants.js";
import {
  depositCollateral, withdrawCollateral, refreshPortfolio, liquidatePortfolio, tradeWithMatcher, takeover, claimResolved,
  closeAccount, clearDeadLeg, startWindDown, resolveMarket, initPortfolio, type VaultAccounts, type MatcherOrder,
} from "./core2/ix.js";
import { errorHelp } from "./core2/errors.js";
import { Refused } from "./core2/u64.js";
import { createProgramAccount, rentAt } from "./core2/create.js";
import { marketsOf, openMarketsOf, passedMarkets } from "./core2/markets.js";
import { discoverPortfolios, loadMarkets, type Row } from "./core2/reads.js";
import {
  checkedMarket, checkedPortfolio, isEmpty, ownedData, readSnapshot, readTogether, type CoreKeys, type Snapshot, type WantedMarket,
} from "./core2/snapshot.js";
import { young } from "./core2/math.js";
import { propAmmQuote, simulateLiquidate, simulateRefresh, simulateTradeWithPropAmm, type TradeResult, type Result } from "./core2/simulate.js";
import { legCloseCapU64, legEffQty, legNotional, unsettledPnl, portfolioHealth, liquidationPrice, withdrawable, type PortfolioHealth, type Withdrawable } from "./core2/health.js";
import { legacySize, MAX_TX_BYTES } from "./tx.js";
import {
  findStakes, poolCancelIxs, poolCloseIxs, poolDepositIxs, poolRequestIxs, poolWithdrawIxs, quoteDeposit, readPool, readStake,
  type DepositQuote, type PoolDepositArgs, type PoolKind, type PoolPrograms, type PoolView, type StakeView,
} from "./pool.js";

export interface MarketState { symbol: string; ref: LeanMarketRef; address: PublicKey; market: Market }
export interface Position {
  symbol: string; side: "long" | "short"; market: PublicKey; marketId: bigint; leg: Leg; rawBasis: bigint;
  /** contracts to show, and the most a trade can close */
  size: bigint; closeSize: bigint; notional: bigint; unsettledPnl: bigint;
}
/**
 * What a trade would do now. It is also the order to sign: `openPosition({ ...preview, taker })` carries the limit that was shown.
 */
export interface TradePreview {
  portfolio: PublicKey; symbol: string; side: "long" | "short"; qty: bigint; limitPrice: bigint;
  /** what the maker would fill now, and at which price; less than `qty` when the maker fills less in one transaction */
  price: bigint; fillQty: bigint;
  /**
   * the whole trade run on the present accounts: both portfolios after, or why the program would refuse. `market` is then the one that is the
   * reason; with 106 it can be another one than the one traded, in which a side has a position and whose price is old
   */
  result: Result<TradeResult>;
}
export interface TradeArgs {
  portfolio: PublicKey; taker: PublicKey; symbol: string; side: "long" | "short"; qty: bigint;
  /**
   * Worst price taken. Give the one that the user saw (`TradePreview.limitPrice`). Without it the limit is worked out from the maker's price at the
   * moment of this call, moved `maxSlippageBps` (default 1 %) against the taker, and that price can have moved since the user looked.
   */
  limitPrice?: bigint; maxSlippageBps?: bigint;
  /** the maker fills only so much in one transaction. An order for more throws, unless this is set: then the rest has to be ordered again */
  partial?: boolean;
  /** false leaves out the two refreshes, for a caller that sends them in a transaction of its own because one does not hold them all */
  refresh?: boolean;
}

export const DEFAULT_MAX_SLIPPAGE_BPS = 100n;

export class LeanClient {
  constructor(readonly conn: Connection, readonly deployment: LeanDeployment) {}

  get programs() { return this.deployment.programs; }
  /** this deployment's Core and dex: what the add-on readers are given */
  get coreKeys(): CoreKeys { return { core: this.programs.percolator, dex: this.deployment.dex }; }
  private ref(symbol: string): LeanMarketRef {
    const all = this.deployment.markets, r = Object.hasOwn(all, symbol) ? all[symbol] : undefined;
    if (!r) throw new Error(`unknown market symbol "${symbol}" (this deployment has: ${Object.keys(this.deployment.markets).join(", ")})`);
    return r;
  }
  private wanted(symbol: string): WantedMarket { const r = this.ref(symbol); return { market: r.market, marketId: r.marketId, name: symbol }; }
  /** the name in the manifest; null for a market it does not have, and for one that was made again at the address (another number) */
  symbolOf(market: PublicKey, marketId: bigint): string | null {
    for (const r of Object.values(this.deployment.markets)) if (r.market.equals(market) && r.marketId === marketId) return r.symbol;
    return null;
  }

  // ------------------------------------------------------------ reads
  /**
   * Portfolios with all of their markets, and the markets of `symbols`, checked and all of one moment. Everything that this client shows or builds comes
   * from this; use it for figures of your own too, rather than several reads one after the other.
   */
  snapshot(portfolios: readonly PublicKey[], symbols: readonly string[] = []): Promise<Snapshot> {
    return readSnapshot(this.conn, this.coreKeys, { portfolios, markets: symbols.map((x) => this.wanted(x)) });
  }
  async getDex(): Promise<Dex> {
    const k = this.deployment.dex;
    return parseDex(ownedData((await readTogether(this.conn, [k])).account(k), k, this.programs.percolator, "dex"));
  }
  async vaultAccounts(): Promise<VaultAccounts> {
    const dex = await this.getDex();
    return { dex: this.deployment.dex, mint: dex.quoteMint, vault: dex.vault };
  }
  async getSlot(): Promise<bigint> { return (await readTogether(this.conn, [])).slot; }
  /** throws when the market is closed, or when another one was made at its address */
  async getMarket(symbol: string): Promise<MarketState> {
    const ref = this.ref(symbol), r = await readTogether(this.conn, [ref.market]);
    return { symbol, ref, address: ref.market, market: checkedMarket(r.account(ref.market), this.wanted(symbol), this.coreKeys) };
  }
  /** the manifest's markets by symbol. One that is closed, or that was made again at its address, is not in it: `skipped` is told which and why */
  async getMarkets(skipped?: (symbol: string, why: string) => void): Promise<Record<string, MarketState>> {
    const refs = Object.values(this.deployment.markets), all = await loadMarkets(this.conn, this.coreKeys, refs.map((r) => this.wanted(r.symbol)), (w, why) => skipped?.(w.name!, why));
    return Object.fromEntries(refs.flatMap((ref): [string, MarketState][] => {
      const market = all.get(ref.market.toBase58());
      return market ? [[ref.symbol, { symbol: ref.symbol, ref, address: ref.market, market }]] : [];
    }));
  }
  async getPortfolio(address: PublicKey): Promise<Portfolio | null> {
    const a = (await readTogether(this.conn, [address])).account(address);
    return isEmpty(a) ? null : checkedPortfolio(a, address, this.coreKeys);
  }
  async requirePortfolio(address: PublicKey): Promise<Portfolio> {
    const p = await this.getPortfolio(address);
    if (!p) throw new Error(`portfolio ${address.toBase58()} not found`);
    return p;
  }
  findPortfolios(opts: { owner?: PublicKey } = {}): Promise<Row<Portfolio>[]> {
    return discoverPortfolios(this.conn, this.programs.percolator, { dex: this.deployment.dex, owner: opts.owner });
  }
  /** open positions, labelled by market symbol (`market#<id>` for a market outside the manifest) */
  async getPositions(portfolio: PublicKey): Promise<Position[]> {
    const s = await this.snapshot([portfolio]);
    return s.portfolio(portfolio).legs.filter((l) => l.side !== SIDE.FLAT).map((l) => {
      const m = s.market(l.market), long = l.side === SIDE.LONG;
      return {
        symbol: this.symbolOf(l.market, l.marketId) ?? `market#${l.marketId}`, side: long ? ("long" as const) : ("short" as const),
        market: l.market, marketId: l.marketId, leg: l, rawBasis: l.rawBasis, size: legEffQty(m, l),
        closeSize: legCloseCapU64(l.rawBasis, long ? m.oiLong : m.oiShort, long ? m.rawBasisLong : m.rawBasisShort),
        notional: legNotional(m, l), unsettledPnl: unsettledPnl(m, l),
      };
    });
  }
  async getHealth(portfolio: PublicKey): Promise<PortfolioHealth> {
    const s = await this.snapshot([portfolio]);
    return portfolioHealth(s.portfolio(portfolio), s.markets, s.slot);
  }
  /**
   * null: no price does it, no position there, or the market does not take prices any more. `lineBps`: for the trading account of a seat give
   * `companions.poolOrders.closeLine`, because a pool closes a seat of a user's market before Core would.
   */
  async getLiquidationPrice(portfolio: PublicKey, symbol: string, lineBps?: (m: Market) => bigint): Promise<bigint | null> {
    const s = await this.snapshot([portfolio], [symbol]);
    return liquidationPrice(s.portfolio(portfolio), s.markets, s.slot, this.ref(symbol).market, lineBps);
  }
  async getWithdrawable(portfolio: PublicKey): Promise<Withdrawable> {
    const s = await this.snapshot([portfolio]);
    return withdrawable(s.portfolio(portfolio), s.markets, s.slot);
  }

  // ------------------------------------------------------------ accounts and money
  /** In a closed dex a wallet has no trading account of its own, only the seat of a pool (`companions.poolOrders`). The chain refuses the rest; this says it before. */
  private async onlySeatsIn(what: string): Promise<void> {
    if ((await this.getDex()).closed) throw new Error(`${what}: not on this dex. It is closed: you trade here from a seat in a market's pool (companions.poolOrders.newSeatIxs), not from an account of your own`);
  }
  /** `portfolio` is a fresh keypair's public key: it signs. The rent is what the chain asks, unless `rentLamports` is given. Throws on a closed dex. */
  async createPortfolio(a: { owner: PublicKey; portfolio: PublicKey; payer?: PublicKey; rentLamports?: number }): Promise<TransactionInstruction[]> {
    await this.onlySeatsIn("a trading account of a wallet");
    const lamports = a.rentLamports ?? (await rentAt(this.conn, PORTFOLIO_SIZE));
    return [
      createProgramAccount({ payer: a.payer ?? a.owner, account: a.portfolio, programId: this.programs.percolator, space: PORTFOLIO_SIZE, lamports }),
      initPortfolio(this.programs.percolator, { dex: this.deployment.dex, portfolio: a.portfolio, owner: a.owner }),
    ];
  }
  /** anybody may pay into any portfolio */
  async deposit(a: { portfolio: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }): Promise<TransactionInstruction[]> {
    if (a.amount <= 0n) throw new RangeError(`amount must be above 0, got ${a.amount}`);
    return [depositCollateral(this.programs.percolator, { ...(await this.vaultAccounts()), ...a })];
  }
  private refreshIx(portfolio: PublicKey, p: Portfolio): TransactionInstruction[] {
    return p.legs.length ? [refreshPortfolio(this.programs.percolator, { dex: this.deployment.dex, portfolio, markets: marketsOf(p).map((x) => x.market) })] : [];
  }
  /** RefreshPortfolio with all of its markets. Empty when the portfolio has no places. Anybody may send it. */
  async refresh(a: { portfolio: PublicKey }): Promise<TransactionInstruction[]> {
    return this.refreshIx(a.portfolio, await this.requirePortfolio(a.portfolio));
  }
  /** `refresh` when it books something: the unpaid gain of a position that is closed already. Else nothing, also where there is no such account */
  async realizeFlat(a: { portfolio: PublicKey }): Promise<TransactionInstruction[]> {
    const p = await this.getPortfolio(a.portfolio);
    return p?.legs.some((l) => l.side === SIDE.FLAT) ? this.refreshIx(a.portfolio, p) : [];
  }
  /** refresh, then withdraw. Default amount: all that may be withdrawn now. Throws when that is nothing, with the reason, or less than `amount`. */
  async withdraw(a: { portfolio: PublicKey; owner: PublicKey; destToken: PublicKey; amount?: bigint }): Promise<TransactionInstruction[]> {
    const s = await this.snapshot([a.portfolio]), p = s.portfolio(a.portfolio);
    const w = withdrawable(p, s.markets, s.slot), amount = a.amount ?? w.amount;
    if (w.amount === 0n) throw new Error(`nothing can be withdrawn: ${w.reason ?? "no free money"}`);
    if (amount <= 0n) throw new RangeError(`amount must be above 0, got ${amount}`);
    if (amount > w.amount) throw new Error(`at most ${w.amount} can be withdrawn now, not ${amount}`);
    return [
      ...this.refreshIx(a.portfolio, p),
      withdrawCollateral(this.programs.percolator, {
        ...(await this.vaultAccounts()), portfolio: a.portfolio, owner: a.owner, destToken: a.destToken, amount,
        markets: openMarketsOf(p).map((x) => x.market),
      }),
    ];
  }
  /**
   * Close the account; its rent goes to the owner. Core closes only an empty one, and anybody can pay a little into it, so what is in it is taken out in the
   * same transaction, to `destToken`. Throws while it has places in markets, or holds money and no `destToken` is given.
   */
  async closePortfolio(a: { portfolio: PublicKey; owner: PublicKey; destToken?: PublicKey }): Promise<TransactionInstruction[]> {
    const p = await this.requirePortfolio(a.portfolio), close = closeAccount(this.programs.percolator, { portfolio: a.portfolio, owner: a.owner });
    if (p.legs.length) throw new Error(`the portfolio still has places in ${p.legs.length} market(s): close the positions, then refresh or claim`);
    if (p.capital === 0n) return [close];
    if (!a.destToken) throw new Error(`the portfolio holds ${p.capital} units of money: name destToken, the token account that gets them`);
    return [withdrawCollateral(this.programs.percolator, { ...(await this.vaultAccounts()), portfolio: a.portfolio, owner: a.owner, destToken: a.destToken, amount: p.capital }), close];
  }

  // ------------------------------------------------------------ trading against the PropAmm
  private makerOf(symbol: string): LeanMakerRef {
    const m = this.ref(symbol).maker ?? this.deployment.maker;
    if (!m) throw new Error(`${symbol} has no PropAmm maker: it trades against its pool (companions.poolOrders, or riskExit.buildTrade for a pool of version 7)`);
    return m;
  }
  private get propAmm(): PublicKey {
    if (!this.programs.propAmm) throw new Error("this deployment has no PropAmm: markets of the Launcher trade against their pool (companions.poolOrders, or riskExit.buildTrade for a pool of version 7)");
    return this.programs.propAmm;
  }
  /** the maker's settings: an account of this deployment's PropAmm */
  async getMakerCtx(symbol?: string): Promise<PropAmmCtx> {
    const maker = symbol ? this.makerOf(symbol) : this.deployment.maker;
    if (!maker) throw new Error("deployment has no maker");
    return this.ctxOf(await readTogether(this.conn, [maker.ctx]), maker);
  }
  private ctxOf(r: Pick<Snapshot, "account">, maker: LeanMakerRef): PropAmmCtx {
    return parsePropAmmCtx(ownedData(r.account(maker.ctx), maker.ctx, this.propAmm, "maker settings", "PropAmm"));
  }
  private async tradeContext(a: { portfolio: PublicKey; symbol: string }) {
    const maker = this.makerOf(a.symbol), w = this.wanted(a.symbol);
    const s = await readSnapshot(this.conn, this.coreKeys, { portfolios: [a.portfolio, maker.portfolio], markets: [w], also: [maker.ctx] });
    const makerPfl = s.portfolio(maker.portfolio);
    if (!makerPfl.matcherCtx.equals(maker.ctx)) throw new Error(`the maker ${maker.portfolio.toBase58()} does not take orders through the settings ${maker.ctx.toBase58()} at present`);
    return { maker, market: w.market, taker: s.portfolio(a.portfolio), makerPfl, ctx: this.ctxOf(s, maker), slot: s.slot, markets: s.markets, m: s.market(w.market) };
  }
  private quoteAndLimit(x: Awaited<ReturnType<LeanClient["tradeContext"]>>, a: Omit<TradeArgs, "taker">) {
    if (a.qty <= 0n) throw new RangeError("qty must be above 0");
    const bps = a.maxSlippageBps ?? DEFAULT_MAX_SLIPPAGE_BPS;
    if (bps < 0n || bps > BPS_DEN) throw new RangeError(`maxSlippageBps must be 0..10000, got ${bps}`);
    if (a.limitPrice !== undefined && a.limitPrice <= 0n) throw new RangeError(`limitPrice must be above 0, got ${a.limitPrice}: a sell limit of 0 takes any price`);
    if (x.m.status !== STATUS.ACTIVE) throw new Error(`the market ${a.symbol} is ending and takes no more orders. A position in it leaves with refresh() and clearDeadLeg() in one transaction`);
    const buy = a.side === "long";
    const oldPrice = !(young(x.m.markPrice, x.slot, x.m.lastOracleSlot, x.m.maxStaleness));
    if (oldPrice) throw new Refused(106, `the last price of ${a.symbol} is too old for an order, it has to be updated first`);
    const [q] = propAmmQuote(x.ctx, [{ marketId: x.m.marketId, takerBuys: buy, qty: a.qty, mark: x.m.markPrice, bandBps: x.m.imBps - x.m.mmBps, oldPrice: false }]);
    const slip = (q.price * bps) / BPS_DEN; // rounded down: never more than the user agreed to
    const limit = a.limitPrice ?? (buy ? q.price + slip : q.price - slip);
    return { quote: q, limit: limit < 1n ? 1n : limit > MAX_PRICE ? MAX_PRICE : limit, buy };
  }
  private order(x: Awaited<ReturnType<LeanClient["tradeContext"]>>, o: { buy: boolean; qty: bigint; limit: bigint; onlyReduce?: boolean }) {
    const passed = passedMarkets([x.taker, x.makerPfl], [{ market: x.market, marketId: x.m.marketId }]);
    return passed.map((k): MatcherOrder => (k.market.equals(x.market) ? { market: k.market, ...o } : { market: k.market, qty: 0n }));
  }
  private tradeIxs(x: Awaited<ReturnType<LeanClient["tradeContext"]>>, a: Omit<TradeArgs, "side">, o: { quote: { qty: bigint }; limit: bigint; buy: boolean; onlyReduce?: boolean }): TransactionInstruction[] {
    if (o.quote.qty < a.qty && !a.partial)
      throw new Error(`the maker fills at most ${o.quote.qty} in one transaction, ${a.qty} asked: order that much, or set partial and order the rest afterwards`);
    const orders = this.order(x, { buy: o.buy, qty: a.qty, limit: o.limit, ...(o.onlyReduce ? { onlyReduce: true } : {}) });
    const ixs = [
      ...(a.refresh === false ? [] : [...this.refreshIx(a.portfolio, x.taker), ...this.refreshIx(x.maker.portfolio, x.makerPfl)]),
      tradeWithMatcher(this.programs.percolator, {
        dex: this.deployment.dex, takerPortfolio: a.portfolio, taker: a.taker, makerPortfolio: x.maker.portfolio,
        matcherProgram: this.propAmm, matcherCtx: x.maker.ctx, orders,
      }),
    ];
    const size = legacySize(ixs, a.taker);
    if (size > MAX_TX_BYTES)
      throw new Error(`the order needs a transaction of ${size} bytes, ${MAX_TX_BYTES} fit: you and the maker have places in ${orders.length} markets. Send refresh() of both portfolios in a transaction of its own, then order with refresh: false`);
    return ixs;
  }
  /** the price the maker would give now, the limit that goes with it and both portfolios after the trade; nothing is built */
  async previewTrade(a: Omit<TradeArgs, "taker" | "partial" | "refresh">): Promise<TradePreview> {
    const x = await this.tradeContext(a), q = this.quoteAndLimit(x, a);
    return { portfolio: a.portfolio, symbol: a.symbol, side: a.side, qty: a.qty, limitPrice: q.limit, price: q.quote.price, fillQty: q.quote.qty, result: this.tried(x, a.qty, q) };
  }
  /** the order as the program would run it now */
  private tried(x: Awaited<ReturnType<LeanClient["tradeContext"]>>, qty: bigint, q: { buy: boolean; limit: bigint }): Result<TradeResult> {
    // the transaction refreshes both first, so this does too; a refresh that is refused refuses the trade
    const t = simulateRefresh(x.taker, x.markets, x.slot);
    if (!t.ok) return { ...t, reason: `${t.reason} (taker)` };
    const m = simulateRefresh(x.makerPfl, t.markets, x.slot);
    if (!m.ok) return { ...m, reason: `${m.reason} (maker)` };
    return simulateTradeWithPropAmm({ taker: t.portfolio, maker: m.portfolio, ctx: x.ctx, markets: m.markets, slot: x.slot, orders: this.order(x, { buy: q.buy, qty, limit: q.limit }) });
  }
  /** buy (long) or sell (short) `qty` against the maker. Reduces an opposite position first. After a preview: `openPosition({ ...preview, taker })`. */
  async openPosition(a: TradeArgs): Promise<TransactionInstruction[]> {
    const x = await this.tradeContext(a), q = this.quoteAndLimit(x, a), t = this.tried(x, a.qty, q);
    if (!t.ok) throw new Error(`the program would refuse this order now: ${t.reason}${t.code === null ? "" : ` (${t.code}): ${/\(maker\)$/.test(t.reason) ? "the maker cannot take so much, try a smaller size" : errorHelp(t.code)}`}`);
    return this.tradeIxs(x, a, q);
  }
  /**
   * Close `qty` (default: all that can be closed) of the position in `symbol`; never opens one the other way. The default limit (1 %) holds here too, so in
   * a fast market the close can be refused: to get out at any price give `limitPrice` 1n for a long, `MAX_PRICE` for a short.
   */
  async closePosition(a: Omit<TradeArgs, "side" | "qty"> & { qty?: bigint }): Promise<TransactionInstruction[]> {
    const x = await this.tradeContext(a);
    const leg = x.taker.legs.find((l) => l.market.equals(x.market) && l.side !== SIDE.FLAT);
    if (!leg) throw new Error(`no open ${a.symbol} position in portfolio ${a.portfolio.toBase58()}`);
    const long = leg.side === SIDE.LONG;
    const cap = legCloseCapU64(leg.rawBasis, long ? x.m.oiLong : x.m.oiShort, long ? x.m.rawBasisLong : x.m.rawBasisShort);
    if (cap === 0n) throw new Error(`the ${a.symbol} position is too small to trade; a keeper can clear it (ClearDeadLeg)`);
    if (a.qty !== undefined && a.qty <= 0n) throw new RangeError("qty must be above 0");
    const o = { ...a, side: long ? ("short" as const) : ("long" as const), qty: a.qty === undefined || a.qty > cap ? cap : a.qty };
    return this.tradeIxs(x, o, { ...this.quoteAndLimit(x, o), onlyReduce: true });
  }

  // ------------------------------------------------------------ the pool behind a market (InsuranceModule)
  private get poolPrograms(): PoolPrograms { return { ...this.coreKeys, insuranceModule: this.programs.insuranceModule }; }
  /** The pool that the market names: money, shares, waiting times. Throws when there is none: a users' market can have no `buffer` pool yet. One without shares is empty. */
  async getPool(a: { market: PublicKey; kind: PoolKind }): Promise<PoolView> { return (await readPool(this.conn, this.poolPrograms, a)).pool; }
  /** One holder's receipt with its pool: what it is worth, what is asked for, from which slot it can be taken. */
  async getStake(receipt: PublicKey): Promise<StakeView> { return (await readStake(this.conn, this.poolPrograms, receipt)).stake; }
  /** all receipts of a holder; `market` and `kind`: only those. A receipt stays in the list when its market is gone. `skipped`: is told of each receipt that cannot be read, and why; without it such receipts are left out of the list and nothing says so */
  findStakes(a: { owner: PublicKey; market?: PublicKey; kind?: PoolKind }, skipped?: (receipt: PublicKey, why: string) => void): Promise<StakeView[]> { return findStakes(this.conn, this.poolPrograms, a, skipped); }
  /** What a deposit gives now, and the fewest shares taken. It is also the order to sign: `poolDeposit({ ...quote, owner, sourceToken, receipt })`. */
  async previewPoolDeposit(a: { market: PublicKey; kind: PoolKind; amount: bigint; maxSlippageBps?: bigint }): Promise<DepositQuote> {
    return quoteDeposit(await this.getPool(a), a.amount, a.maxSlippageBps);
  }
  /** Put money into the pool of a market. `receipt`: the holder's own in this pool, or a new key pair's public key, which then signs. */
  poolDeposit(a: PoolDepositArgs): Promise<TransactionInstruction[]> {
    return poolDepositIxs(this.conn, this.poolPrograms, a, () => rentAt(this.conn, MODULE_INS_RECEIPT_SIZE));
  }
  /** Ask for shares (default all). What they can pay at most is fixed now; losses until the withdrawal still count. */
  poolRequestWithdraw(a: { receipt: PublicKey; owner: PublicKey; shares?: bigint }): Promise<TransactionInstruction[]> { return poolRequestIxs(this.conn, this.poolPrograms, a); }
  poolCancelRequest(a: { receipt: PublicKey; owner: PublicKey }): Promise<TransactionInstruction[]> { return poolCancelIxs(this.conn, this.poolPrograms, a); }
  /** Take out what was asked for (default all of it), once the waiting times are over. Throws with the reason and the slots that are left. */
  poolWithdraw(a: { receipt: PublicKey; owner: PublicKey; destToken: PublicKey; shares?: bigint; minPayout?: bigint; maxSlippageBps?: bigint; paidInFront?: bigint }): Promise<TransactionInstruction[]> { return poolWithdrawIxs(this.conn, this.poolPrograms, a); }
  /** Close a receipt that is empty or worth nothing; its rent goes to the owner. */
  poolClose(a: { receipt: PublicKey; owner: PublicKey; paidInFront?: bigint }): Promise<TransactionInstruction[]> { return poolCloseIxs(this.conn, this.poolPrograms, a); }

  // ------------------------------------------------------------ keeper calls
  async liquidate(a: { portfolio: PublicKey }): Promise<TransactionInstruction[]> {
    const s = await this.snapshot([a.portfolio]), p = s.portfolio(a.portfolio), r = simulateLiquidate(p, s.markets, s.slot);
    if (!r.ok) throw new Error(r.code === 116 ? "the portfolio can pay what it owes: nothing to close" : `the program would refuse this now: ${r.reason}`);
    return [liquidatePortfolio(this.programs.percolator, { dex: this.deployment.dex, portfolio: a.portfolio, markets: marketsOf(p).map((x) => x.market) })];
  }
  /** refresh both, then take over up to `contracts` of the loser's position in `market`. Throws on a closed dex */
  async takeover(a: { loser: PublicKey; takerPortfolio: PublicKey; taker: PublicKey; market: PublicKey; contracts: bigint }): Promise<TransactionInstruction[]> {
    await this.onlySeatsIn("taking over a position");
    const s = await this.snapshot([a.loser, a.takerPortfolio]), l = s.portfolio(a.loser), t = s.portfolio(a.takerPortfolio);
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
    const s = await this.snapshot([a.portfolio]), leg = s.portfolio(a.portfolio).legs.find((l) => l.market.equals(a.market));
    if (!leg) throw new Error("the portfolio has no place in that market");
    if (s.market(a.market).status !== STATUS.RESOLVED) throw new Error("the market is not resolved yet: until then a refresh pays what the market has");
    return [claimResolved(this.programs.percolator, { market: a.market, portfolio: a.portfolio, place: leg.index })];
  }
}
