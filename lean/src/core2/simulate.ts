/**
 * Whole operations on parsed accounts, without sending anything: refresh, closing broke positions, trade (Op 11 and 23)
 * and takeover, each with the program's checks in the program's order of markets. Inputs are never changed.
 * `markets` is keyed by the market's address (base58).
 */
import { PublicKey } from "@solana/web3.js";
import type { Leg, Market, Portfolio, PropAmmCtx } from "./accounts.js";
import { BPS_DEN, MAX_LEGS, MAX_PASSED_MARKETS, MAX_PRICE, POS_SCALE, U64_MAX, SIDE, SIDE_NAMES, STATUS } from "./constants.js";
import { passedMarkets, sortMarkets, type MarketKey } from "./markets.js";
import { need, add, sub, min, max, excess, plus, MOST, mulDivFloor, mulDivCeil, Refused } from "./u64.js";
import * as M from "./math.js";

export type Markets = ReadonlyMap<string, Market>;
export type Result<T> = ({ ok: true } & T) | { ok: false; code: number | null; reason: string; market?: PublicKey };

export function attempt<T>(f: () => T, at?: () => PublicKey | undefined): Result<T> {
  try { return { ok: true, ...f() }; }
  catch (e) {
    if (e instanceof Refused) return { ok: false, code: e.code, reason: e.reason, market: at?.() };
    throw e;
  }
}

const key = (k: PublicKey) => k.toBase58();
const get = (markets: Markets, k: PublicKey): Market => {
  const m = markets.get(key(k));
  if (!m) throw new Error(`market ${key(k)} was not given`);
  return m;
};
export const termsOf = (m: Market): M.FillTerms => ({
  mark: m.markPrice, imBps: m.imBps, mmBps: m.mmBps, minMargin: m.minMm, lendBps: m.maxFrontBps, active: m.status === STATUS.ACTIVE,
  feeBps: m.tradeFeeBps, maxContracts: m.maxOi, maxMoveBps: m.maxMoveBps, premium: m.tradeFeeBps !== 0n,
});
const poolOf = (m: Market): M.Pool => ({ cash: m.realizedPool, insurance: m.insurance, owed: m.totalPosPnl, lent: m.insFronted });
const bookOf = (m: Market): M.Book => ({
  long: { k: m.kLong, contracts: m.oiLong, units: m.rawBasisLong }, short: { k: m.kShort, contracts: m.oiShort, units: m.rawBasisShort },
  pool: poolOf(m), openLegs: m.activeLegs, fees: m.rewardAccrued, premium: m.premiumEwma,
});
const withPool = (m: Market, p: M.Pool): Market => ({ ...m, realizedPool: p.cash, insurance: p.insurance, totalPosPnl: p.owed, insFronted: p.lent });
const withBook = (m: Market, b: M.Book): Market => ({
  ...withPool(m, b.pool), oiLong: b.long.contracts, rawBasisLong: b.long.units, oiShort: b.short.contracts, rawBasisShort: b.short.units,
  activeLegs: b.openLegs, rewardAccrued: b.fees, premiumEwma: b.premium,
});
export const sideOfMarket = (m: Market, side: number): M.Side =>
  side === SIDE.LONG ? { k: m.kLong, contracts: m.oiLong, units: m.rawBasisLong } : { k: m.kShort, contracts: m.oiShort, units: m.rawBasisShort };
const youngAt = (m: Market, slot: bigint) => M.young(m.markPrice, slot, m.lastOracleSlot, m.maxStaleness);
const sortedLegs = (p: Portfolio): Leg[] => [...p.legs].sort((a, b) => (a.marketId < b.marketId ? -1 : 1));
const header = (p: Portfolio, capital: bigint, legs: Leg[]): Portfolio => {
  const sum = (f: (l: Leg) => bigint) => legs.reduce((s, l) => add(s, f(l)), 0n);
  return { ...p, capital, legs: [...legs].sort((a, b) => a.index - b.index), totalLockedMm: sum((l) => l.lockedMm), totalMm: sum((l) => l.cachedMm), totalIm: sum((l) => l.cachedIm) };
};

// ---------------------------------------------------------------- Op 10 / 12
interface Walked { terms: M.Terms; side: M.Side; pool: M.Pool; trader: M.Trader; debt: bigint }
const seen = (l: Leg, m: Market): Walked => {
  const s = sideOfMarket(m, l.side);
  return {
    terms: termsOf(m), side: l.side === SIDE.FLAT ? { ...s, k: l.entryK } : s, pool: poolOf(m),
    trader: { cash: l.lockedMm, units: l.rawBasis, entryK: l.entryK, unpaid: l.posPnl, im: 0n, mm: 0n }, debt: 0n,
  };
};
function settleOne(free: bigint, debtSum: bigint, q: Walked): { free: bigint; debtSum: bigint; q: Walked } {
  const a = M.settle(q.side.k, q.pool, q.trader);
  const x = M.setMargins(q.terms, q.side, a.trader);
  const lock = min(x.cash, x.mm);
  const paid = M.payGains(q.terms, a.pool, { ...x, cash: 0n });
  return {
    free: add(add(free, x.cash - lock), paid.trader.cash), debtSum: plus(debtSum, a.unpayable),
    q: { ...q, pool: paid.pool, trader: { ...paid.trader, cash: lock }, debt: a.unpayable },
  };
}
/** does a refresh leave a gain of this position unpaid? Core pays a market's gains all or not at all, by what the market has (depends on this market only) */
export const keepsUnpaid = (l: Leg, m: Market): boolean => settleOne(0n, 0n, seen(l, m)).q.trader.unpaid !== 0n;
const cutTooFar = (contracts: bigint, units: bigint) => (contracts === 0n ? units !== 0n : contracts * 1000n < units);

export interface RefreshResult {
  portfolio: Portfolio; markets: Map<string, Market>;
  /** free money found by the first pass, and what was owed beyond the locks */
  found: bigint; debt: bigint;
  /** markets whose position was closed (Op 12 only) */
  closed: PublicKey[];
}
function walk(p: Portfolio, markets: Markets, slot: bigint, closing: boolean): RefreshResult {
  const legs = sortedLegs(p);
  for (const l of legs) {
    const m = get(markets, l.market);
    need(m.dex.equals(p.dex), null, "the market is of another dex");
    need(m.marketId === l.marketId, 125);
  }
  let free = p.capital, debt = 0n;
  for (const l of legs) ({ free, debtSum: debt } = settleOne(free, debt, seen(l, get(markets, l.market))));
  let spare = excess(free, debt);
  if (closing) need(free < debt, 116);
  else need(debt <= free && debt !== MOST, 107);
  const out = new Map(markets), after: Leg[] = [], closed: PublicKey[] = [], found = free, owedBeyond = debt;
  for (const l of legs) {
    const m = get(markets, l.market);
    let { q } = settleOne(0n, 0n, seen(l, m));
    const pay = min(free, q.debt);
    q = { ...q, pool: M.collect(q.pool, pay), debt: q.debt - pay };
    free -= pay;
    const more = min(spare, excess(q.trader.mm, q.trader.cash));
    spare -= more;
    q = { ...q, trader: { ...q.trader, cash: q.trader.cash + more } };
    if (closing && q.debt !== 0n) {
      const active0 = m.status === STATUS.ACTIVE;
      need(m.status === STATUS.WINDDOWN || (active0 && youngAt(m, slot)), 106);
      const long = l.side === SIDE.LONG;
      const otherContracts = long ? m.oiShort : m.oiLong, otherUnits = long ? m.rawBasisShort : m.rawBasisLong;
      const fromBuffer = min(q.debt, m.buffer), buffer = m.buffer - fromBuffer;
      const pool = M.collect(q.pool, fromBuffer);
      const gone = q.side.units <= q.side.contracts ? q.trader.units : mulDivFloor(q.trader.units, q.side.contracts, q.side.units);
      const contracts = sub(q.side.contracts, gone), units = sub(q.side.units, q.trader.units), open = sub(m.activeLegs, 1n);
      const active = active0 && buffer !== 0n && (q.side.contracts === 0n || (!cutTooFar(contracts, units) && (contracts === 0n || !cutTooFar(contracts, otherUnits))));
      const others = sub(otherContracts, active ? gone : 0n);
      const next: Market = {
        ...withPool(m, pool), buffer, activeLegs: open, status: active ? STATUS.ACTIVE : STATUS.WINDDOWN,
        statusName: active ? "Active" : "WindDown",
        ...(long ? { oiLong: contracts, rawBasisLong: units, oiShort: others } : { oiShort: contracts, rawBasisShort: units, oiLong: others }),
      };
      out.set(key(l.market), next);
      closed.push(l.market);
      continue;
    }
    out.set(key(l.market), withPool(m, q.pool));
    if (l.side === SIDE.FLAT && l.rawBasis === 0n && q.trader.unpaid === 0n && q.trader.cash === 0n) continue;
    after.push({ ...l, entryK: q.trader.entryK, posPnl: q.trader.unpaid, cachedMm: q.trader.mm, cachedIm: q.trader.im, lockedMm: q.trader.cash });
  }
  return { portfolio: header(p, spare, after), markets: out, found, debt: owedBeyond, closed };
}
/** Op 10 on parsed accounts */
export const simulateRefresh = (p: Portfolio, markets: Markets, slot: bigint): Result<RefreshResult> => attempt(() => walk(p, markets, slot, false));
/** Op 12 on parsed accounts: refused (116) when nothing is broke */
export const simulateLiquidate = (p: Portfolio, markets: Markets, slot: bigint): Result<RefreshResult> => attempt(() => walk(p, markets, slot, true));

// ---------------------------------------------------------------- trades
type Table = (Leg | undefined)[];
const tableOf = (p: Portfolio): Table => {
  const t: Table = Array.from({ length: MAX_LEGS }, () => undefined);
  for (const l of p.legs) t[l.index] = l;
  return t;
};
const find = (t: Table, market: PublicKey): number => t.findIndex((l) => l !== undefined && l.market.equals(market));
const positionOf = (l: Leg | undefined): M.Position => ({
  long: l?.side === SIDE.LONG ? l.rawBasis : 0n, short: l?.side === SIDE.SHORT ? l.rawBasis : 0n,
  entryK: l?.entryK ?? 0n, unpaid: l?.posPnl ?? 0n, mm: l?.cachedMm ?? 0n, im: l?.cachedIm ?? 0n, lock: l?.lockedMm ?? 0n,
});
function put(t: Table, m: MarketKey, x: M.Position): void {
  let j = find(t, m.market);
  if (j < 0) j = t.findIndex((l) => l === undefined);
  need(j >= 0, null, "noFreePlace");
  const side = x.long !== 0n ? SIDE.LONG : x.short !== 0n ? SIDE.SHORT : SIDE.FLAT;
  t[j] = {
    index: j, side, sideName: SIDE_NAMES[side], marketId: m.marketId, market: m.market, rawBasis: x.long + x.short,
    entryK: x.entryK, posPnl: x.unpaid, cachedMm: x.mm, cachedIm: x.im, lockedMm: x.lock,
  };
}
const eraseIfEmpty = (t: Table, market: PublicKey) => {
  const j = find(t, market), l = j < 0 ? undefined : t[j];
  if (l && l.lockedMm === 0n && l.rawBasis === 0n && l.posPnl === 0n) t[j] = undefined;
};
/** the program refuses a trade or takeover while a record is not at the present index and margins */
export function checkUpToDate(m: Market, l: Leg | undefined, capital: bigint): void {
  const p = positionOf(l);
  const side: M.Side = p.long !== 0n ? sideOfMarket(m, SIDE.LONG) : p.short !== 0n ? sideOfMarket(m, SIDE.SHORT) : { k: 0n, contracts: 0n, units: 0n };
  const units = add(p.long, p.short), contracts = M.contractsOf(side, units);
  const mm = M.marginFor(termsOf(m), side, units, contracts, m.mmBps), im = M.marginFor(termsOf(m), side, units, contracts, m.imBps);
  need((units === 0n || p.entryK === side.k) && p.mm === mm && p.im === im && p.lock <= p.mm && (capital === 0n || p.lock === p.mm), null, "stalePosition");
}
const staleMarket = (m: Market, slot: bigint) => m.status === STATUS.ACTIVE && !youngAt(m, slot);

/** what the PropAmm answers for the rows of one request (Percolator/PropAmm*) */
export interface QuoteRow { marketId: bigint; takerBuys: boolean; qty: bigint; mark: bigint; bandBps: bigint; oldPrice?: boolean }
export function propAmmQuote(ctx: PropAmmCtx, rows: readonly QuoteRow[]): { price: bigint; qty: bigint }[] {
  need(rows.length >= 1 && rows.length <= 8, null, "badRequest");
  need(!ctx.paused, 200);
  // settings that no quote can be made from
  need(ctx.halfSpreadBps <= BPS_DEN && ctx.maxFillQty > 0n && (ctx.impactBps === 0n || ctx.maxFillQty <= (U64_MAX - ctx.halfSpreadBps) / ctx.impactBps), 103);
  return rows.map((r) => {
    need(!r.oldPrice, 106);
    need(r.qty > 0n && r.mark > 0n && r.mark <= MAX_PRICE && r.bandBps <= 10_000n, 103);
    need(ctx.markets.includes(r.marketId), 201);
    let mine = 0n, other = 0n;
    for (const x of rows) {
      const v = min(x.qty, ctx.maxFillQty) * x.mark;
      if (x.takerBuys === r.takerBuys) mine += v; else other += v;
    }
    const h = ctx.halfSpreadBps;
    const half = mine === 0n || other === 0n ? h : h - (mine <= other ? h / 2n : ((h / 2n) * other) / mine);
    const qty = min(r.qty, ctx.maxFillQty);
    const distance = min(add(half, mulDivFloor(qty, ctx.impactBps, POS_SCALE)), r.bandBps);
    const delta = mulDivFloor(r.mark, distance, 10_000n);
    const price = r.takerBuys ? add(r.mark, delta) : max(1n, r.mark - delta);
    need(price <= MAX_PRICE, 103);
    return { price, qty };
  });
}

export interface TradeOrderSim {
  market: PublicKey; qty: bigint;
  /** Op 11: agreed price, 0 = mark */
  price?: bigint; buyerOnlyReduces?: boolean; sellerOnlyReduces?: boolean;
  /** Op 23: side of the taker, worst price, only-reduce */
  buy?: boolean; limit?: bigint; onlyReduce?: boolean;
}
export interface TradeResult {
  /** buyer and seller (Op 11), or taker and maker (Op 23) */
  a: Portfolio; b: Portfolio; markets: Map<string, Market>;
  /** what each traded market filled at */
  fills: { market: PublicKey; price: bigint; qty: bigint }[];
}
function tradeRun(pa: Portfolio, pb: Portfolio, markets: Markets, slot: bigint, orders: readonly TradeOrderSim[], matcher: PropAmmCtx | null, at: { m?: PublicKey }): TradeResult {
  need(!pa.owner.equals(pb.owner), null, "both sides have one owner");
  need(pa.dex.equals(pb.dex), null, "the portfolios are of two dexes");
  need(matcher === null || !pb.matcherCtx.equals(PublicKey.default), null, "the maker takes no orders");
  need(new Set(orders.map((o) => key(o.market))).size === orders.length, null, "a market is ordered twice");
  need(new Set([...pa.legs, ...pb.legs, ...orders].map((x) => key(x.market))).size <= MAX_PASSED_MARKETS, null, "too many markets for one call");
  const extra = orders.map((o) => ({ market: o.market, marketId: get(markets, o.market).marketId }));
  const passed = passedMarkets([pa, pb], extra);
  const orderOf = (k: PublicKey) => orders.find((o) => o.market.equals(k));
  const A = tableOf(pa), B = tableOf(pb);
  const traded = passed.filter((x) => (orderOf(x.market)?.qty ?? 0n) > 0n);
  need(matcher === null || traded.length <= 8, null, "moreThanEightTradedMarkets");
  /** a market with an old price in which the side has or gets a position */
  let staleA: PublicKey | undefined, staleB: PublicKey | undefined;
  for (const x of passed) {
    const m = get(markets, x.market), qty = orderOf(x.market)?.qty ?? 0n;
    at.m = x.market;
    const la = find(A, x.market) < 0 ? undefined : A[find(A, x.market)], lb = find(B, x.market) < 0 ? undefined : B[find(B, x.market)];
    if (matcher) checkUpToDate(m, lb, pb.capital);
    if (staleMarket(m, slot)) {
      if (qty > 0n || (la && la.side !== SIDE.FLAT)) staleA ??= x.market;
      if (qty > 0n || (lb && lb.side !== SIDE.FLAT)) staleB ??= x.market;
    }
    if (qty === 0n) { checkUpToDate(m, la, pa.capital); if (!matcher) checkUpToDate(m, lb, pb.capital); }
  }
  let quotes: { price: bigint; qty: bigint }[] = [];
  at.m = undefined;
  if (matcher) {
    const rows = traded.map((x): QuoteRow => {
      const m = get(markets, x.market), o = orderOf(x.market)!;
      at.m = x.market;
      need((o.limit ?? 0n) !== 0n, null, "limitPriceMissing");
      return { marketId: m.marketId, takerBuys: !!o.buy, qty: o.qty, mark: m.markPrice, bandBps: sub(m.imBps, m.mmBps), oldPrice: !(m.status === STATUS.ACTIVE && youngAt(m, slot)) };
    });
    quotes = propAmmQuote(matcher, rows);
  }
  const out = new Map(markets), fills: TradeResult["fills"] = [];
  let sa = M.noTally(), sb = M.noTally();
  const addTally = (s: M.Tally, n: M.Tally): M.Tally => ({
    debt: add(s.debt, n.debt), freed: add(s.freed, n.freed), gets: add(s.gets, n.gets), pays: add(s.pays, n.pays), needsInitial: s.needsInitial || n.needsInitial,
  });
  traded.forEach((x, i) => {
    const m = get(markets, x.market), o = orderOf(x.market)!, t = termsOf(m), book = bookOf(m);
    at.m = x.market;
    need(t.mark !== 0n && m.status <= 1, null, "noPrice");
    const xa = positionOf(A[find(A, x.market)]), xb = positionOf(B[find(B, x.market)]);
    let f: M.Filled;
    if (matcher) {
      const q = quotes[i], buy = !!o.buy;
      const had = M.worth(buy ? book.short : book.long, buy ? xa.short : xa.long);
      need(q.qty > 0n && q.qty <= o.qty && q.price > 0n && q.price <= MAX_PRICE, null, "badQuote");
      need(buy ? q.price <= o.limit! : o.limit! <= q.price, null, "limitPrice");
      need(!o.onlyReduce || q.qty <= had, null, "onlyReduce");
      f = M.fillTaker(buy, t, { qty: q.qty, price: q.price }, book, xa, xb);
      fills.push({ market: x.market, price: q.price, qty: q.qty });
    } else {
      const price = o.price ?? 0n;
      need(price <= MAX_PRICE, null, "badPrice");
      need(!o.buyerOnlyReduces || o.qty <= M.worth(book.short, xa.short), null, "onlyReduce");
      need(!o.sellerOnlyReduces || o.qty <= M.worth(book.long, xb.long), null, "onlyReduce");
      f = M.fill(t, { qty: o.qty, price }, book, xa, xb);
      fills.push({ market: x.market, price: price || t.mark, qty: o.qty });
    }
    put(A, x, f.a);
    put(B, x, f.b);
    out.set(key(x.market), withBook(m, f.book));
    sa = addTally(sa, f.aTally);
    sb = addTally(sb, f.bTally);
  });
  at.m = undefined;
  let fa = M.purseSettled(pa.capital, sa), fb = M.purseSettled(pb.capital, sb);
  const top = (t: Table, free: bigint, k: PublicKey): bigint => {
    const j = find(t, k);
    if (j < 0) return free;
    const l = t[j]!, more = min(sub(l.cachedMm, l.lockedMm), free);
    t[j] = { ...l, lockedMm: l.lockedMm + more };
    eraseIfEmpty(t, k);
    return free - more;
  };
  for (const x of traded) { fa = top(A, fa, x.market); fb = top(B, fb, x.market); }
  const done = (p: Portfolio, t: Table, free: bigint) => header(p, free, t.filter((l): l is Leg => l !== undefined));
  const a = done(pa, A, fa), b = done(pb, B, fb);
  // a refusal here is about one side's whole account: it says whose, and for an old price in which market, which need not be the one traded
  const check = (who: string, p: M.Purse, old: PublicKey | undefined) => {
    try { M.purseCheck(p, !old, 0n); } catch (e) {
      if (!(e instanceof Refused)) throw e;
      at.m = e.code === 106 ? old : undefined;
      throw new Refused(e.code, `${e.reason} (${who})`);
    }
  };
  check(matcher ? "taker" : "buyer", { free: fa, locked: a.totalLockedMm, allMm: a.totalMm, allIm: a.totalIm, sum: sa }, staleA);
  check(matcher ? "maker" : "seller", { free: fb, locked: b.totalLockedMm, allMm: b.totalMm, allIm: b.totalIm, sum: sb }, staleB);
  return { a, b, markets: out, fills };
}
/** Op 11: two signers. Both portfolios must already be up to date in the markets that are not traded. */
export function simulateTrade(a: { buyer: Portfolio; seller: Portfolio; markets: Markets; slot: bigint; orders: readonly TradeOrderSim[] }): Result<TradeResult> {
  const at: { m?: PublicKey } = {};
  return attempt(() => tradeRun(a.buyer, a.seller, a.markets, a.slot, a.orders, null, at), () => at.m);
}
/** Op 23 against a PropAmm. The maker must be up to date in all its markets, the taker in those it does not trade. */
export function simulateTradeWithPropAmm(a: { taker: Portfolio; maker: Portfolio; ctx: PropAmmCtx; markets: Markets; slot: bigint; orders: readonly TradeOrderSim[] }): Result<TradeResult> {
  const at: { m?: PublicKey } = {};
  return attempt(() => tradeRun(a.taker, a.maker, a.markets, a.slot, a.orders, a.ctx, at), () => at.m);
}

// ---------------------------------------------------------------- Op 15
export interface TakeoverResult {
  loser: Portfolio; taker: Portfolio; markets: Map<string, Market>;
  /** contracts taken, and the fee the taker got out of the position's lock */
  contracts: bigint; fee: bigint;
}
function takeoverRun(loser: Portfolio, taker: Portfolio, markets: Markets, slot: bigint, market: PublicKey, asks: bigint): TakeoverResult {
  need(asks > 0n, null, "nothingAsked");
  need(loser !== taker, null, "a portfolio cannot take over itself");
  const m = get(markets, market);
  const passed = passedMarkets([loser, taker]); // a market in which neither has a place is refused below
  const X = tableOf(loser), Y = tableOf(taker);
  const rec = (t: Table, k: PublicKey) => (find(t, k) < 0 ? undefined : t[find(t, k)]);
  let gains = 0n, staleTaker = false;
  for (const x of passed) {
    const mx = get(markets, x.market), lx = rec(X, x.market), ly = rec(Y, x.market);
    checkUpToDate(mx, ly, taker.capital);
    checkUpToDate(mx, lx, loser.capital);
    const unpaid = (lx?.posPnl ?? 0n) | (ly?.posPnl ?? 0n);
    const active = mx.status === STATUS.ACTIVE;
    need(!(active && mx.totalPosPnl <= M.poolFunds({ lendBps: mx.maxFrontBps }, poolOf(mx)) && unpaid !== 0n), null, "refreshFirst");
    if (active && youngAt(mx, slot)) gains = plus(gains, lx?.posPnl ?? 0n);
    if (active && !youngAt(mx, slot) && ly && ly.side !== SIDE.FLAT) staleTaker = true;
  }
  need(m.status === STATUS.ACTIVE, null, "marketNotActive");
  need(!staleTaker && youngAt(m, slot), 106);
  const t = termsOf(m), book = bookOf(m), x = positionOf(rec(X, market)), y = positionOf(rec(Y, market));
  const purse = (p: Portfolio): M.Purse => ({ free: p.capital, locked: p.totalLockedMm, allMm: p.totalMm, allIm: p.totalIm, sum: M.noTally() });
  let p = purse(loser), q = purse(taker);
  need(M.takeoverAllowed(p.free, p.locked, p.allMm, x, gains), 116);
  need((x.long === 0n || y.short === 0n) && (x.short === 0n || y.long === 0n), 103);
  const long = x.long !== 0n;
  const side: M.Side = long ? { ...book.long, k: 0n } : { ...book.short, k: 0n };
  const units = x.long + x.short, held = M.worth(side, units);
  need(held > 0n, 103);
  const smallest = M.smallestPiece(t, m.liqFeeBps, side);
  const qty = M.taken(held, asks, M.needed(t, m.liqFeeBps, side, held, sub(x.mm, x.lock), smallest), smallest);
  const fee = M.feeFor(t, m.liqFeeBps, side, units, held, x.lock, qty);
  const paid = { ...x, lock: x.lock - fee };
  const f = M.fillTaker(long, { ...t, feeBps: 0n }, { qty, price: 0n }, book, y, paid);
  p = M.purseAdd(p, x, f.b, f.bTally);
  p = { ...p, free: M.purseSettled(p.free, p.sum) };
  const takerTally = { ...f.aTally, gets: add(f.aTally.gets, fee) };
  q = M.purseAdd(q, y, f.a, takerTally);
  q = { ...q, free: M.purseSettled(q.free, q.sum) };
  const tl = M.topUp(p, f.b), tt = M.topUp(q, f.a);
  p = tl.purse; q = tt.purse;
  need(q.locked === q.allMm, 107);
  need(excess(q.allIm, add(q.free, q.locked)) <= 0n, 107);
  const key_: MarketKey = { market, marketId: m.marketId };
  put(X, key_, tl.pos);
  put(Y, key_, tt.pos);
  eraseIfEmpty(X, market);
  eraseIfEmpty(Y, market);
  const done = (pf: Portfolio, table: Table, free: bigint) => header(pf, free, table.filter((l): l is Leg => l !== undefined));
  return { loser: done(loser, X, p.free), taker: done(taker, Y, q.free), markets: new Map(markets).set(key(market), withBook(m, f.book)), contracts: qty, fee };
}
/** Op 15 on two portfolios that are already refreshed */
export function simulateTakeover(a: { loser: Portfolio; taker: Portfolio; markets: Markets; slot: bigint; market: PublicKey; contracts: bigint }): Result<TakeoverResult> {
  return attempt(() => takeoverRun(a.loser, a.taker, a.markets, a.slot, a.market, a.contracts), () => a.market);
}
export { sortMarkets };
