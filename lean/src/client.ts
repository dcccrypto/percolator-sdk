/**
 * LeanClient: typed reads over a Lean deployment + instruction bundles for the user flows.
 *
 * Nothing here re-implements an encoder or a parser: every byte comes from the vendored percolator-cli modules. The
 * client only (a) knows which accounts belong to the deployment, (b) reads what the upstream helpers need
 * (leg sets, pool parameters, feeds) and (c) returns `TransactionInstruction[]` bundles in the order upstream's own
 * tooling sends them. It never signs and never sends.
 */
import { Connection, PublicKey, SystemProgram, TransactionInstruction, type AccountInfo } from "@solana/web3.js";
import type { LeanDeployment, LeanMarketRef } from "./deployment.js";
import { decodeAccount } from "./decode.js";
import {
  parseDex, parseMarket, parsePortfolio, parseOracleAmmCtx, parseAdapterConfig, checkDexInvariants,
  type Dex, type Market, type Portfolio, type OracleAmmCtx, type AdapterConfig, type Leg, type InvariantReport,
} from "../vendor/percolator-cli/lean/parsers.js";
import { legCloseCapU64, closeModeQtyAccepted, largestAcceptedCloseQty, type CloseLeg } from "./close-cap.js";
import { ADL_ONE, PORTFOLIO_SIZE, SIDE, TRADE_MODE } from "../vendor/percolator-cli/lean/constants.js";
import { discoverPortfolios, snapshotDex, type Row } from "../vendor/percolator-cli/lean/discover.js";
import { withLegRefresh, oracleAmmTradeFresh } from "../vendor/percolator-cli/lean/refresh.js";
import {
  initPortfolio, depositCollateral, withdrawCollateral, refreshLeg, closeAccount, type VaultAccounts,
} from "../vendor/percolator-cli/lean/instructions.js";
import {
  discoverVaultReceipts, pvDeposit, pvWithdraw, pvRequestWithdraw, pvCancelWithdraw, pvLiveMarkIxs,
  pvNav, pvDepositMint, PV_RECEIPT_SIZE,
} from "../vendor/percolator-cli/lean/percolator-vault.js";
import { parsePvVault, insDeposit, type PvVault } from "./dual.js";
import {
  parseInsPool, insWithdraw, insRequestWithdraw, insCancelWithdraw, insCloseReceipt, insPoolView,
  insDepositMint, insQueuedWithdrawPayout, parseModuleInsReceipt,
  MODULE_INS_RECEIPT_SIZE, discoverModuleInsReceipts, type InsPool, type InsPoolKind, type InsMarketView, type ModuleInsReceipt,
} from "../vendor/percolator-cli/lean/insurance-module.js";
import { type PriceUpdateV2 } from "./pyth-browser.js";

export type PoolKindName = "insurance" | "buffer";
const poolKindOf = (k: PoolKindName): InsPoolKind => (k === "buffer" ? 1 : 0);

export interface MarketState { symbol: string; ref: LeanMarketRef; address: PublicKey; market: Market }
export interface Position {
  symbol: string; side: "long" | "short"; market: PublicKey; marketId: bigint; leg: Leg;
  /** the leg's raw basis in POS_SCALE (1e6) units (before ADL scaling). NOT the close quantity on an ADL-reduced side: `closePosition` converts it to the effective close cap */
  rawBasis: bigint;
}
export interface OracleView {
  symbol: string; mark: bigint; lastOracleSlot: bigint; maxStaleness: bigint; adapter: AdapterConfig;
  /** the adapter's pinned feed as last written; null when the account is absent or not a Pyth PriceUpdateV2 */
  feed: PriceUpdateV2 | null;
}
export interface VaultView { address: PublicKey; state: PvVault; portfolioAddress: PublicKey; portfolio: Portfolio; nav: bigint }
export interface PoolView { address: PublicKey; kind: PoolKindName; pool: InsPool; market: Market; nav: bigint }

const bytes = (i: AccountInfo<Buffer | Uint8Array> | null, what: string): Buffer => {
  if (!i) throw new Error(`${what}: account not found`);
  return Buffer.from(i.data);
};

// ------------------------------------------------------------ default slippage floors (audit A-2)
/** default tolerance of the derived floors: 1% */
export const DEFAULT_MAX_SLIPPAGE_BPS = 100n;
const slippageBps = (fn: string, bps: bigint | undefined): bigint => {
  const b = bps ?? DEFAULT_MAX_SLIPPAGE_BPS;
  if (typeof b !== "bigint" || b < 0n || b > 10_000n) throw new RangeError(`${fn}: maxSlippageBps must be a bigint in 0..10000, got ${String(b)}`);
  return b;
};
const lessBps = (x: bigint, bps: bigint): bigint => x - (x * bps) / 10_000n;

/**
 * The smallest number of PercolatorVault shares a deposit of `amount` may mint: what the vault's state mints right now
 * (`amount * totalShares / nav`, the program's DepositVault formula = vendored `pvDepositMint`) less `maxSlippageBps`
 * (default 100 = 1%), never below 1. An empty vault (`totalShares` 0) mints `amount` less the 1000 dead shares.
 * The floor is rounded DOWN, so it can never exceed the exact mint: an unchanged vault cannot reject it.
 * Throws when the vault cannot price the deposit: shares outstanding but no NAV, `amount` mints 0 shares, or a first
 * deposit under `minDeposit`. (The deposit cap and the posPnl rule are the chain's to check.)
 */
export function defaultMinSharesOut(a: { totalShares: bigint; nav: bigint; amount: bigint; minDeposit?: bigint; maxSlippageBps?: bigint }): bigint {
  const bps = slippageBps("defaultMinSharesOut", a.maxSlippageBps);
  const q = pvDepositMint({ totalShares: a.totalShares, depositCap: 0n, minDeposit: a.minDeposit ?? 0n }, { capital: a.nav, totalLockedMm: 0n, totalIm: 0n, posPnlSum: 0n }, a.amount);
  if (!q.ok) throw new Error(`vault deposit: cannot derive a minSharesOut (${q.why}); the deposit was not built. Pass minSharesOut explicitly (0n = no floor) to override.`);
  const f = lessBps(q.minted, bps);
  return f > 0n ? f : 1n;
}
/**
 * The smallest number of pool shares a deposit of `amount` may mint into an InsuranceModule pool: the module's Deposit
 * formula (vendored `insDepositMint`: `amount * totalShares / NAV`, NAV = I + F for an insurance pool, B for a buffer
 * pool; an empty pool mints `amount - 1000`) less `maxSlippageBps` (default 1%), never below 1, rounded down.
 * `view` = `insPoolView(kind, market)`. Throws on a pool with shares but no NAV (the module says 508) or a deposit that mints 0.
 */
export function defaultPoolMinShares(a: { totalShares: bigint; view: InsMarketView; amount: bigint; maxSlippageBps?: bigint }): bigint {
  const bps = slippageBps("defaultPoolMinShares", a.maxSlippageBps);
  const q = insDepositMint(a.totalShares, a.view, a.amount);
  if (!q.ok) throw new Error(`pool deposit: cannot derive a minShares (${q.why}); the deposit was not built. Pass minShares explicitly (0n = no floor) to override.`);
  const f = lessBps(q.minted, bps);
  return f > 0n ? f : 1n;
}
/**
 * The smallest payout a pool withdrawal of `burnShares` may pay: exactly what the module pays now, less `maxSlippageBps`
 * (default 1%), rounded down. The module pays `min(floor(burn * cash / totalShares), floor(burn * exitCapPayout / pending))`;
 * cash = I (insurance) or B (buffer) only, never the fronted part. On a pool with a withdraw delay the second term is
 * the queued request's cap, so `receipt` (the owner's parsed receipt) is REQUIRED there; without a pending request
 * covering `burnShares` this throws (the module would refuse with 511 / 512). Throws too when the pool holds shares but no cash.
 */
export function defaultPoolMinPayout(a: {
  pool: Pick<InsPool, "withdrawDelaySlots" | "totalShares">; view: InsMarketView;
  receipt?: Pick<ModuleInsReceipt, "pendingWithdrawShares" | "exitCapPayout"> | null; burnShares: bigint; maxSlippageBps?: bigint;
}): bigint {
  const bps = slippageBps("defaultPoolMinPayout", a.maxSlippageBps), fix = "Pass minPayout explicitly (0n = no floor) to override.";
  if (a.pool.totalShares === 0n) throw new Error(`pool withdraw: the pool has no shares; the withdrawal was not built. ${fix}`);
  if (a.view.insurance === 0n) throw new Error(`pool withdraw: the pool holds shares but no cash (I == 0), so it cannot price a payout; the withdrawal was not built. ${fix}`);
  let receipt: Pick<ModuleInsReceipt, "pendingWithdrawShares" | "exitCapPayout"> = { pendingWithdrawShares: 0n, exitCapPayout: 0n };
  if (a.pool.withdrawDelaySlots > 0n) {
    if (!a.receipt || a.receipt.pendingWithdrawShares === 0n) throw new Error(`pool withdraw: this pool has a withdraw delay and the receipt has no pending request, so the payout cannot be derived (the module would refuse with 511); the withdrawal was not built. ${fix}`);
    if (a.burnShares > a.receipt.pendingWithdrawShares) throw new Error(`pool withdraw: burnShares ${a.burnShares} exceeds the requested ${a.receipt.pendingWithdrawShares} (the module would refuse with 512); the withdrawal was not built. ${fix}`);
    receipt = a.receipt;
  }
  const payout = insQueuedWithdrawPayout(a.pool, receipt, a.burnShares, a.view.insurance).payout;
  // a quote of 0 would put a zero floor on the wire by default (and burn shares for nothing): refuse like the deposits do
  if (payout === 0n) throw new Error(`pool withdraw: burning ${a.burnShares} shares pays 0 at the current pool, so no floor can be derived; the withdrawal was not built. ${fix}`);
  return lessBps(payout, bps);
}

export class LeanClient {
  constructor(readonly conn: Connection, readonly deployment: LeanDeployment) {}

  // ------------------------------------------------------------ small lookups
  get programs() { return this.deployment.programs; }
  private ref(symbol: string): LeanMarketRef {
    const r = this.deployment.markets[symbol];
    if (!r) throw new Error(`unknown market symbol "${symbol}" (this deployment has: ${Object.keys(this.deployment.markets).join(", ")})`);
    return r;
  }
  /** symbol of a market account of this deployment, or null */
  symbolOf(market: PublicKey): string | null {
    for (const r of Object.values(this.deployment.markets)) if (r.market.equals(market)) return r.symbol;
    return null;
  }
  /** accounts every token-moving Core instruction needs (dex, quote mint, dex vault token account) */
  async vaultAccounts(): Promise<VaultAccounts> {
    const dex = await this.getDex();
    return { dex: this.deployment.dex, mint: dex.quoteMint, vault: dex.vault };
  }

  // ------------------------------------------------------------ reads
  async getDex(): Promise<Dex> {
    return parseDex(bytes(await this.conn.getAccountInfo(this.deployment.dex, "confirmed"), "dex"));
  }
  async getMarket(symbol: string): Promise<MarketState> {
    const ref = this.ref(symbol);
    return { symbol, ref, address: ref.market, market: parseMarket(bytes(await this.conn.getAccountInfo(ref.market, "confirmed"), `market ${symbol}`)) };
  }
  async getMarkets(): Promise<Record<string, MarketState>> {
    const refs = Object.values(this.deployment.markets);
    const infos = await this.conn.getMultipleAccountsInfo(refs.map((r) => r.market), "confirmed");
    return Object.fromEntries(refs.map((ref, i) => [ref.symbol, { symbol: ref.symbol, ref, address: ref.market, market: parseMarket(bytes(infos[i], `market ${ref.symbol}`)) }]));
  }
  async getPortfolio(address: PublicKey): Promise<Portfolio | null> {
    const i = await this.conn.getAccountInfo(address, "confirmed");
    return i ? parsePortfolio(Buffer.from(i.data)) : null;
  }
  /** every portfolio of this deployment's Dex, optionally of one owner (getProgramAccounts with memcmp filters) */
  findPortfolios(opts: { owner?: PublicKey } = {}): Promise<Row<Portfolio>[]> {
    return discoverPortfolios(this.conn, this.programs.percolator, { dex: this.deployment.dex, owner: opts.owner });
  }
  /** open (non-flat, active) legs of a portfolio, labelled by market symbol */
  async getPositions(portfolio: PublicKey): Promise<Position[]> {
    const p = await this.getPortfolio(portfolio);
    if (!p) throw new Error(`portfolio ${portfolio.toBase58()} not found`);
    return p.legs.filter((l) => l.side !== SIDE.FLAT).map((l) => ({
      symbol: this.symbolOf(l.market) ?? `market#${l.marketId}`, side: l.side === SIDE.LONG ? "long" as const : "short" as const,
      market: l.market, marketId: l.marketId, leg: l, rawBasis: l.rawBasis,
    }));
  }
  async getOracle(symbol: string): Promise<OracleView> {
    const ref = this.ref(symbol);
    const [mi, ci] = await this.conn.getMultipleAccountsInfo([ref.market, ref.adapterCfg], "confirmed");
    const market = parseMarket(bytes(mi, `market ${symbol}`));
    const adapter = parseAdapterConfig(bytes(ci, `adapter cfg ${symbol}`));
    const fi = await this.conn.getAccountInfo(adapter.feed, "confirmed");
    const d = fi ? decodeAccount(Buffer.from(fi.data)) : null;
    return { symbol, mark: market.markPrice, lastOracleSlot: market.lastOracleSlot, maxStaleness: market.maxStaleness, adapter, feed: d?.kind === "priceUpdateV2" ? d.data : null };
  }
  async getOracleAmmCtx(): Promise<OracleAmmCtx> {
    if (!this.deployment.ammCtx) throw new Error("deployment has no OracleAmm ctx");
    return parseOracleAmmCtx(bytes(await this.conn.getAccountInfo(this.deployment.ammCtx, "confirmed"), "OracleAmm ctx"));
  }
  async getVault(): Promise<VaultView> {
    const v = this.deployment.vault;
    if (!v) throw new Error("deployment has no PercolatorVault");
    const [vi, pi] = await this.conn.getMultipleAccountsInfo([v.state, v.portfolio], "confirmed");
    const portfolio = parsePortfolio(bytes(pi, "vault portfolio"));
    return { address: v.state, state: parsePvVault(bytes(vi, "vault")), portfolioAddress: v.portfolio, portfolio, nav: pvNav(portfolio) };
  }
  async getVaultReceipts(opts: { owner?: PublicKey } = {}) {
    const v = this.deployment.vault;
    if (!v) throw new Error("deployment has no PercolatorVault");
    return discoverVaultReceipts(this.conn, this.programs.percolatorVault, { vault: v.state, owner: opts.owner });
  }
  /** an insurance or buffer pool of one market (the LP share pools of the InsuranceModule) */
  async getPool(symbol: string, kind: PoolKindName): Promise<PoolView> {
    const ref = this.ref(symbol), address = kind === "buffer" ? ref.bufPool : ref.insPool;
    if (!address) throw new Error(`market ${symbol} has no ${kind} pool in this deployment`);
    const [pi, mi] = await this.conn.getMultipleAccountsInfo([address, ref.market], "confirmed");
    const pool = parseInsPool(bytes(pi, `${kind} pool ${symbol}`)), market = parseMarket(bytes(mi, `market ${symbol}`));
    const view = insPoolView(poolKindOf(kind), market);
    return { address, kind, pool, market, nav: view.insurance + view.insFronted };
  }
  async getPoolReceipts(symbol: string, kind: PoolKindName, opts: { owner?: PublicKey } = {}) {
    const { address } = await this.getPool(symbol, kind);
    return discoverModuleInsReceipts(this.conn, this.programs.insuranceModule, { pool: address, owner: opts.owner });
  }
  /** conservation + per-market + per-portfolio invariants over everything the Dex holds (needs RPC getProgramAccounts) */
  async checkInvariants(): Promise<InvariantReport> {
    const s = await snapshotDex(this.conn, this.programs.percolator, this.deployment.dex);
    return checkDexInvariants(s.dex, s.vaultTokenBalance, s.markets.map((m) => m.data), s.portfolios.map((p) => p.data));
  }

  // ------------------------------------------------------------ builders: Core user flows
  // All builders return the instructions in the order upstream's own tooling sends them (percolator-cli scripts/_ub3-devnet.ts);
  // `signersOf(ixs)` lists every key that must sign the transaction (including a fresh account's own key).
  private async rent(space: number, given?: number): Promise<number> {
    return given ?? this.conn.getMinimumBalanceForRentExemption(space);
  }
  /** Create + initialise a trading portfolio. `portfolio` is a fresh keypair's public key: it signs the transaction. */
  async createPortfolio(a: { owner: PublicKey; portfolio: PublicKey; payer?: PublicKey; rentLamports?: number }): Promise<TransactionInstruction[]> {
    return [
      SystemProgram.createAccount({ fromPubkey: a.payer ?? a.owner, newAccountPubkey: a.portfolio, lamports: await this.rent(PORTFOLIO_SIZE, a.rentLamports), space: PORTFOLIO_SIZE, programId: this.programs.percolator }),
      initPortfolio(this.programs.percolator, { dex: this.deployment.dex, portfolio: a.portfolio, owner: a.owner }),
    ];
  }
  /** Core op 6. Anyone may fund any portfolio. */
  async deposit(a: { portfolio: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }): Promise<TransactionInstruction[]> {
    return [depositCollateral(this.programs.percolator, await this.vaultAccounts(), a)];
  }
  /** Core op 7 with every open leg refreshed in the same transaction (upstream withLegRefresh). Default amount = all capital. */
  async withdraw(a: { portfolio: PublicKey; owner: PublicKey; destToken: PublicKey; amount?: bigint }): Promise<TransactionInstruction[]> {
    const amount = a.amount ?? (await this.requirePortfolio(a.portfolio)).capital;
    const ix = withdrawCollateral(this.programs.percolator, await this.vaultAccounts(), { portfolio: a.portfolio, owner: a.owner, destToken: a.destToken, amount });
    return (await withLegRefresh(this.conn, [ix], { percolator: this.programs.percolator })).instructions;
  }
  /** Core op 19 on an EMPTY portfolio (capital 0, no legs): returns its rent to `rentDestination`. */
  closePortfolio(a: { portfolio: PublicKey; owner: PublicKey; rentDestination: PublicKey }): TransactionInstruction[] {
    return [closeAccount(this.programs.percolator, { account: a.portfolio, authority: a.owner, destination: a.rentDestination })];
  }
  private async requirePortfolio(k: PublicKey): Promise<Portfolio> {
    const p = await this.getPortfolio(k);
    if (!p) throw new Error(`portfolio ${k.toBase58()} not found`);
    return p;
  }
  /** `mode`: NETTED (default) = buy/sell `qty`; CLOSE = both sides reduce (wire `takerIsLong` then means "the taker HOLDS the long", Core TradeAndLiqOps takerIsBuying); `buying` = the taker's economic direction (limit price side) */
  private async tradeAgainstAmm(a: { portfolio: PublicKey; taker: PublicKey; symbol: string; takerIsLong: boolean; qty: bigint; limitPrice?: bigint; maxSlippageBps?: bigint; mode?: number; buying?: boolean }) {
    if (!this.deployment.ammCtx) throw new Error("deployment has no OracleAmm ctx");
    const { market } = await this.getMarket(a.symbol), ref = this.ref(a.symbol);
    const ctx = await this.getOracleAmmCtx();
    if (!ctx.lpPfl) throw new Error("OracleAmm ctx has no LP portfolio");
    const slip = (market.markPrice * (a.maxSlippageBps ?? 50n)) / 10_000n;
    const buying = a.buying ?? a.takerIsLong;
    const limitPrice = a.limitPrice ?? (buying ? market.markPrice + slip : market.markPrice - slip);
    return oracleAmmTradeFresh(this.conn, this.programs.percolator, {
      dex: this.deployment.dex, takerPortfolio: a.portfolio, taker: a.taker, lpPortfolio: ctx.lpPfl,
      matcherProgram: this.programs.oracleAmmMatcher, matcherCtx: this.deployment.ammCtx,
      leg: { market: ref.market, mode: a.mode ?? TRADE_MODE.NETTED, takerIsLong: a.takerIsLong, maxQty: a.qty, limitPrice },
    });
  }
  /**
   * ONE fill against the OracleAmm (Core op 23, NETTED): [RefreshLeg for every other open leg of taker and LP, TradeWithMatcher].
   * The matcher clamps each fill to its maxFillQty, so a large position needs several of these (read the portfolio between them).
   * `qty` is in POS_SCALE (1e6) units of the base asset; the limit defaults to mark +/- maxSlippageBps (default 50).
   */
  openPosition(a: { portfolio: PublicKey; taker: PublicKey; symbol: string; side: "long" | "short"; qty: bigint; limitPrice?: bigint; maxSlippageBps?: bigint }): Promise<TransactionInstruction[]> {
    return this.tradeAgainstAmm({ ...a, takerIsLong: a.side === "long" });
  }
  /**
   * ONE fill closing (part of) the portfolio's position on `symbol`. A close never opens a position:
   *  - Core's NETTED trade works in EFFECTIVE (ADL-scaled) units: it closes min(qty, legCloseCapU64) and opens any surplus as a fresh position the other way,
   *    so the default qty is the leg's close cap (= the raw basis on an unreduced side) and an explicit `qty` is clamped to it.
   *  - While ADL is active on the market, the OracleAmm refuses (600) a NETTED fill that reduces ITS inventory, which is what closing against its opposite leg does.
   *    Then the close is sent as TRADE_MODE.CLOSE (both legs reduce), whose qty must not exceed EITHER side's close cap: qty = min(taker cap, AMM leg cap).
   * A leg whose cap is 0 (an ADL dust remainder) cannot be reduced by a trade (Core ClearDeadLeg, op 13, removes it). The caps are read from a snapshot: if ADL or
   * another close lands before the transaction, it can revert (it does not open a position beyond a 1-unit rounding surplus in Core's own hand-off).
   */
  async closePosition(a: { portfolio: PublicKey; taker: PublicKey; symbol: string; qty?: bigint; limitPrice?: bigint; maxSlippageBps?: bigint }): Promise<TransactionInstruction[]> {
    const held = (await this.getPositions(a.portfolio)).find((p) => p.symbol === a.symbol && p.rawBasis > 0n);
    if (!held) throw new Error(`no open ${a.symbol} position in portfolio ${a.portfolio.toBase58()}`);
    if (a.qty !== undefined && a.qty <= 0n) throw new Error("qty must be > 0");
    const { market } = await this.getMarket(a.symbol);
    const long = held.side === "long";
    const sideCap = (leg: { rawBasis: bigint }, isLong: boolean) => legCloseCapU64(leg.rawBasis, isLong ? market.oiLong : market.oiShort, isLong ? market.rawBasisLong : market.rawBasisShort);
    let cap = sideCap(held, long), mode: number = TRADE_MODE.NETTED;
    let takerLeg: CloseLeg | undefined, ammLeg: CloseLeg | undefined;
    if (cap > 0n && (market.adlLong < ADL_ONE || market.adlShort < ADL_ONE)) {
      // ADL active (the matcher's flag bit 1): is the AMM's own leg on this market the opposite of the taker's, i.e. is this fill a REDUCTION of the AMM's inventory?
      const ctx = await this.getOracleAmmCtx();
      const lp = ctx.lpPfl ? await this.getPortfolio(ctx.lpPfl) : null;
      const lpLeg = lp?.legs.find((l) => l.market.equals(held.market) && l.side !== SIDE.FLAT && l.rawBasis > 0n);
      if (lpLeg && (lpLeg.side === SIDE.LONG) !== long) {
        const ammCap = sideCap(lpLeg, !long);
        if (ammCap === 0n) throw new Error(`the ${a.symbol} position cannot be closed against the AMM right now: the AMM's opposite ${a.symbol} leg is an ADL dust remainder (ADL-scaled size 0). Clear it first with ClearDeadLeg (Core op 13) on the AMM's LP portfolio ${ctx.lpPfl!.toBase58()} (a keeper can do this), then retry`);
        cap = cap < ammCap ? cap : ammCap;
        mode = TRADE_MODE.CLOSE;
        takerLeg = { rawBasis: held.rawBasis, oiSide: long ? market.oiLong : market.oiShort, rawSide: long ? market.rawBasisLong : market.rawBasisShort };
        ammLeg = { rawBasis: lpLeg.rawBasis, oiSide: long ? market.oiShort : market.oiLong, rawSide: long ? market.rawBasisShort : market.rawBasisLong };
      }
    }
    if (cap === 0n) throw new Error(`the ${a.symbol} position cannot be reduced by a trade right now (its ADL-scaled size, or the AMM's, is 0)`);
    let qty = a.qty === undefined || a.qty > cap ? cap : a.qty;
    if (takerLeg && ammLeg && !closeModeQtyAccepted(qty, takerLeg, ammLeg)) {
      // Core's mode 1 also rejects a trade that leaves a non-empty leg with a close cap of 0 (the two caps differ by one unit): look for a smaller qty it accepts
      const ok = largestAcceptedCloseQty(qty, takerLeg, ammLeg);
      if (ok === 0n) throw new Error(`the ${a.symbol} position cannot be closed against the AMM right now: every close size would leave an untradeable ADL remainder on one side. Retry after the AMM's ${a.symbol} inventory changes, or after ADL ends`);
      qty = ok;
    }
    // NETTED: takerIsLong = the taker BUYS (closing a short). CLOSE: takerIsLong = the taker HOLDS the long. Either way the price limit is on the economic direction: closing a long sells.
    return this.tradeAgainstAmm({ portfolio: a.portfolio, taker: a.taker, symbol: a.symbol, takerIsLong: mode === TRADE_MODE.CLOSE ? long : !long, buying: !long, qty, limitPrice: a.limitPrice, maxSlippageBps: a.maxSlippageBps, mode });
  }

  // ------------------------------------------------------------ builders: PercolatorVault (the LP vault)
  private async vaultCtx() {
    const v = await this.getVault(), d = this.deployment;
    const legs = v.portfolio.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
    const refs = legs.map((l) => {
      const sym = this.symbolOf(l.market);
      const ref = sym ? this.ref(sym) : null;
      if (!ref?.feed) throw new Error(`vault leg on market ${l.market.toBase58()} has no known symbol/feed in this deployment`);
      return ref;
    });
    return { v, legs: legs.map((l) => l.market), refs, vaultAccounts: await this.vaultAccounts(), d };
  }
  private vaultMoveBase(v: VaultView, owner: PublicKey, receipt: PublicKey, openLegMarkets: PublicKey[]) {
    return { vault: v.address, receipt, owner, vaultPortfolio: v.portfolioAddress, percolatorProgram: this.programs.percolator, openLegMarkets };
  }
  /** Oracle updates (adapter Crank of each leg's market) + RefreshLeg of each of the vault's legs: what the LIVE MARK rule asks before a deposit / request. */
  private vaultPrelude(x: Awaited<ReturnType<LeanClient["vaultCtx"]>>, withCranks: boolean): TransactionInstruction[] {
    const crank = withCranks ? pvLiveMarkIxs(this.programs.oracleAdapter, this.programs.percolator, x.refs.map((r) => ({ market: r.market, adapterCfg: r.adapterCfg, feed: r.feed! }))) : [];
    return [...crank, ...x.legs.map((m) => refreshLeg(this.programs.percolator, { dex: this.deployment.dex, market: m, portfolio: x.v.portfolioAddress }))];
  }
  /**
   * PercolatorVault DepositVault. `freshReceipt`: create the 152 B receipt account (its key must sign). The adapter's persistent feed must be fresh (a keeper pushes it).
   * SLIPPAGE: `minSharesOut` omitted => the floor is derived from the vault as read now (`defaultMinSharesOut`: amount * totalShares / NAV less `maxSlippageBps`,
   * default 100 = 1%), and a vault that cannot price the deposit makes this throw. NAV is read before the live-mark cranks / leg refreshes
   * of the same transaction run, so a vault with open legs may price a little differently on chain: widen `maxSlippageBps` if that matters.
   * Pass `minSharesOut: 0n` for NO floor; an explicit value is sent as given.
   */
  async vaultDeposit(a: { owner: PublicKey; receipt: PublicKey; freshReceipt: boolean; sourceToken: PublicKey; amount: bigint; minSharesOut?: bigint; maxSlippageBps?: bigint; rentLamports?: number }): Promise<TransactionInstruction[]> {
    const x = await this.vaultCtx();
    const minSharesOut = a.minSharesOut ?? defaultMinSharesOut({ totalShares: x.v.state.totalShares, nav: x.v.nav, amount: a.amount, minDeposit: x.v.state.minDeposit, maxSlippageBps: a.maxSlippageBps });
    const pre = a.freshReceipt ? [SystemProgram.createAccount({ fromPubkey: a.owner, newAccountPubkey: a.receipt, lamports: await this.rent(PV_RECEIPT_SIZE, a.rentLamports), space: PV_RECEIPT_SIZE, programId: this.programs.percolatorVault })] : [];
    const spotAlign = x.legs.length ? { ammCtx: this.deployment.ammCtx!, feeds: x.refs.map((r) => r.feed!) } : undefined;
    return [
      ...this.vaultPrelude(x, true), ...pre,
      pvDeposit(this.programs.percolatorVault, x.vaultAccounts, { ...this.vaultMoveBase(x.v, a.owner, a.receipt, x.legs), sourceToken: a.sourceToken, amount: a.amount, receiptSigner: a.freshReceipt, minSharesOut, spotAlign }),
    ];
  }
  /** Queue `shares` for withdrawal (vaults with a withdraw delay). */
  async vaultRequestWithdraw(a: { owner: PublicKey; receipt: PublicKey; shares: bigint }): Promise<TransactionInstruction[]> {
    const x = await this.vaultCtx();
    const active = (await Promise.all(x.refs.map((r) => this.getMarket(r.symbol)))).some((m) => m.market.status === 0);
    return [...this.vaultPrelude(x, active), pvRequestWithdraw(this.programs.percolatorVault, { ...this.vaultMoveBase(x.v, a.owner, a.receipt, x.legs), shares: a.shares })];
  }
  /** Burn `burnShares` (a matured queued request on a vault with a delay). */
  async vaultWithdraw(a: { owner: PublicKey; receipt: PublicKey; destToken: PublicKey; burnShares: bigint }): Promise<TransactionInstruction[]> {
    const x = await this.vaultCtx();
    const active = (await Promise.all(x.refs.map((r) => this.getMarket(r.symbol)))).some((m) => m.market.status === 0);
    const spotAlign = x.legs.length ? { ammCtx: this.deployment.ammCtx!, feeds: x.refs.map((r) => r.feed!) } : undefined;
    return [
      ...this.vaultPrelude(x, active),
      pvWithdraw(this.programs.percolatorVault, x.vaultAccounts, { ...this.vaultMoveBase(x.v, a.owner, a.receipt, x.legs), destToken: a.destToken, burnShares: a.burnShares, spotAlign }),
    ];
  }
  vaultCancelWithdraw(a: { owner: PublicKey; receipt: PublicKey }): TransactionInstruction[] {
    const v = this.deployment.vault;
    if (!v) throw new Error("deployment has no PercolatorVault");
    return [pvCancelWithdraw(this.programs.percolatorVault, { vault: v.state, receipt: a.receipt, owner: a.owner })];
  }

  // ------------------------------------------------------------ builders: InsuranceModule pools (insurance = kind 0, buffer = kind 1)
  private async poolMove(symbol: string, kind: PoolKindName, owner: PublicKey, receipt: PublicKey, p?: PoolView) {
    p ??= await this.getPool(symbol, kind);
    return { market: this.ref(symbol).market, receipt, owner, percolatorProgram: this.programs.percolator, poolCooldownSlots: p.pool.cooldownSlots, poolWithdrawDelaySlots: p.pool.withdrawDelaySlots, poolKind: poolKindOf(kind) };
  }
  /**
   * Deposit into a market's insurance / buffer pool and receive pool shares on `receipt` (136 B; fresh => its key signs).
   * SLIPPAGE: `minShares` omitted => the floor is derived from the pool as read now (`defaultPoolMinShares`: amount * totalShares / NAV less
   * `maxSlippageBps`, default 100 = 1%) and sent in the 17-byte form; a pool that cannot price the deposit makes this throw.
   * Pass `minShares: 0n` for NO floor; an explicit value is sent as given.
   */
  async poolDeposit(a: { symbol: string; kind: PoolKindName; owner: PublicKey; receipt: PublicKey; freshReceipt: boolean; sourceToken: PublicKey; amount: bigint; minShares?: bigint; maxSlippageBps?: bigint; rentLamports?: number }): Promise<TransactionInstruction[]> {
    const p = await this.getPool(a.symbol, a.kind);
    const minShares = a.minShares ?? defaultPoolMinShares({ totalShares: p.pool.totalShares, view: insPoolView(poolKindOf(a.kind), p.market), amount: a.amount, maxSlippageBps: a.maxSlippageBps });
    const pre = a.freshReceipt ? [SystemProgram.createAccount({ fromPubkey: a.owner, newAccountPubkey: a.receipt, lamports: await this.rent(MODULE_INS_RECEIPT_SIZE, a.rentLamports), space: MODULE_INS_RECEIPT_SIZE, programId: this.programs.insuranceModule })] : [];
    return [...pre, insDeposit(this.programs.insuranceModule, await this.vaultAccounts(), { ...(await this.poolMove(a.symbol, a.kind, a.owner, a.receipt, p)), sourceToken: a.sourceToken, amount: a.amount, minShares, receiptSigner: a.freshReceipt })];
  }
  async poolRequestWithdraw(a: { symbol: string; kind: PoolKindName; owner: PublicKey; receipt: PublicKey; shares: bigint }): Promise<TransactionInstruction[]> {
    return [insRequestWithdraw(this.programs.insuranceModule, { ...(await this.poolMove(a.symbol, a.kind, a.owner, a.receipt)), shares: a.shares })];
  }
  /**
   * Burn `burnShares` of `receipt` for cash (a matured request on a pool with a withdraw delay).
   * SLIPPAGE: `minPayout` omitted => the floor is the payout the module computes from the pool (and, on a pool with a delay, the receipt's queued
   * request cap) as read now, less `maxSlippageBps` (default 100 = 1%) (`defaultPoolMinPayout`), sent in the 17-byte form. Throws when that cannot be
   * derived: a delay pool whose receipt has no pending request, a pool with shares but no cash, or `burnShares` above the request.
   * Pass `minPayout: 0n` for NO floor; an explicit value is sent as given (and the receipt is not read).
   */
  async poolWithdraw(a: { symbol: string; kind: PoolKindName; owner: PublicKey; receipt: PublicKey; destToken: PublicKey; burnShares: bigint; minPayout?: bigint; maxSlippageBps?: bigint }): Promise<TransactionInstruction[]> {
    const p = await this.getPool(a.symbol, a.kind);
    let minPayout = a.minPayout;
    if (minPayout === undefined) {
      const ri = p.pool.withdrawDelaySlots > 0n ? await this.conn.getAccountInfo(a.receipt, "confirmed") : null;
      const receipt = ri ? parseModuleInsReceipt(Buffer.from(ri.data)) : null;
      // a market closed / re-created under the pool pays 0 (the module treats I as 0 on a marketId mismatch)
      const view = p.market.marketId === p.pool.marketId ? insPoolView(poolKindOf(a.kind), p.market) : { insurance: 0n, insFronted: 0n };
      minPayout = defaultPoolMinPayout({ pool: p.pool, view, receipt, burnShares: a.burnShares, maxSlippageBps: a.maxSlippageBps });
    }
    return [insWithdraw(this.programs.insuranceModule, await this.vaultAccounts(), { ...(await this.poolMove(a.symbol, a.kind, a.owner, a.receipt, p)), destToken: a.destToken, burnShares: a.burnShares, minPayout })];
  }
  poolCancelWithdraw(a: { owner: PublicKey; receipt: PublicKey }): TransactionInstruction[] {
    return [insCancelWithdraw(this.programs.insuranceModule, a)];
  }
  poolCloseReceipt(a: { owner: PublicKey; receipt: PublicKey }): TransactionInstruction[] {
    return [insCloseReceipt(this.programs.insuranceModule, a)];
  }
}

/** every distinct key that must sign a transaction made of `ixs` (the fee payer is added by the caller) */
export function signersOf(ixs: TransactionInstruction[]): PublicKey[] {
  const out = new Map<string, PublicKey>();
  for (const ix of ixs) for (const k of ix.keys) if (k.isSigner) out.set(k.pubkey.toBase58(), k.pubkey);
  return [...out.values()];
}
