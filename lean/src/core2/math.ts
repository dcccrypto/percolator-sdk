/**
 * The Core's money math in bigint, one function for one function of Percolator/Core/Impl/{Settle,Portfolio,Position,
 * NewPrice,TradeStep,TradeMoney,TradeSides,TradeBook,TradeFill,Takeover}.lean, with the same rounding and the same
 * refusals. Nothing here builds or sends anything.
 */
import { BPS_DEN, POS_SCALE, K_SCALE } from "./constants.js";
import { need, add, sub, min, max, excess, plus, MOST, mulDivFloor, mulDivCeil, shareDown, shareUp } from "./u64.js";

const PNL_DEN = POS_SCALE * K_SCALE;

export interface Terms { mark: bigint; imBps: bigint; mmBps: bigint; minMargin: bigint; lendBps: bigint; active: boolean }
/** one side of a market: its price counter, the contracts open, and the units its traders hold */
export interface Side { k: bigint; contracts: bigint; units: bigint }
export interface Pool { cash: bigint; insurance: bigint; owed: bigint; lent: bigint }
/** `cash` is the free money plus the margin locked for this market */
export interface Trader { cash: bigint; units: bigint; entryK: bigint; unpaid: bigint; im: bigint; mm: bigint }

export function collect(p: Pool, money: bigint): Pool {
  const repaid = min(money, p.lent);
  return { ...p, insurance: add(p.insurance, repaid), cash: add(p.cash, money - repaid), lent: p.lent - repaid };
}
export function settle(k: bigint, p: Pool, x: Trader): { pool: Pool; trader: Trader; unpayable: bigint } {
  const won0 = shareDown(x.units, excess(k, x.entryK), PNL_DEN);
  const lost = shareUp(x.units, excess(x.entryK, k), PNL_DEN);
  const won = min(won0, MOST - max(p.owed, x.unpaid));
  const gains = x.unpaid + won;
  const fromGains = min(lost, gains);
  const fromCash = min(lost - fromGains, x.cash);
  const owed = sub(p.owed + won, fromGains);
  const pool = collect({ ...p, owed }, fromCash);
  return { pool, trader: { ...x, cash: x.cash - fromCash, entryK: k, unpaid: gains - fromGains }, unpayable: lost - fromGains - fromCash };
}
export function poolFunds(t: Pick<Terms, "lendBps">, p: Pool): bigint {
  const all = p.insurance + min(p.lent, MOST - p.insurance);
  const limit = mulDivFloor(all, t.lendBps, BPS_DEN);
  return add(p.cash, min(p.insurance, excess(limit, p.lent)));
}
/** what an unpaid gain counts towards initial margins: nothing (devnet track) */
export const credit = (_unpaid: bigint): bigint => 0n;

export function payGains(t: Terms, p: Pool, x: Trader): { pool: Pool; trader: Trader } {
  const money = poolFunds(t, p);
  const paid = t.active && p.owed <= money ? x.unpaid : 0n;
  const fromPool = min(paid, p.cash);
  const lent = paid - fromPool;
  const insurance = sub(p.insurance, lent);
  const owed = sub(p.owed, paid);
  return { pool: { owed, cash: p.cash - fromPool, insurance, lent: p.lent + lent }, trader: { ...x, cash: add(x.cash, paid), unpaid: x.unpaid - paid } };
}
/** `bps` of the value of `contracts` at the mark, both rounded up */
export const shareOfValue = (mark: bigint, contracts: bigint, bps: bigint): bigint =>
  mulDivCeil(mulDivCeil(contracts, mark, POS_SCALE), bps, BPS_DEN);
/** contracts that `units` of this side stand for, rounded up */
export const contractsOf = (s: Side, units: bigint): bigint => (s.units <= s.contracts ? units : mulDivCeil(units, s.contracts, s.units));
/** contracts that `units` of a side are worth, rounded down: what can be closed */
export const worth = (s: Side, units: bigint): bigint => (s.units <= s.contracts ? units : mulDivFloor(units, s.contracts, s.units));
export function marginFor(t: Pick<Terms, "mark" | "minMargin">, s: Side, units: bigint, contracts: bigint, bps: bigint): bigint {
  const share = shareOfValue(t.mark, contracts, bps);
  const extra = s.units <= s.contracts || contracts === 0n ? 0n : (contracts - 1n) / 2_000_000n + 1n;
  const margin = add(share, extra);
  return units === 0n ? 0n : max(margin, t.minMargin);
}
export function setMargins(t: Terms, s: Side, x: Trader): Trader {
  const contracts = contractsOf(s, x.units);
  const mm = marginFor(t, s, x.units, contracts, t.mmBps);
  const im = marginFor(t, s, x.units, contracts, t.imBps);
  return { ...x, mm, im };
}
export function refreshOne(t: Terms, s: Side, p: Pool, x: Trader): { pool: Pool; trader: Trader; unpayable: bigint } {
  const a = settle(s.k, p, x);
  const b = payGains(t, a.pool, a.trader);
  return { pool: b.pool, trader: setMargins(t, s, b.trader), unpayable: a.unpayable };
}
export const young = (mark: bigint, slot: bigint, last: bigint, maxAge: bigint): boolean => mark !== 0n && excess(slot, last) <= maxAge;

// ---------------------------------------------------------------- a fill (Op 11 / 23 / 15)
export interface FillTerms extends Terms { feeBps: bigint; maxContracts: bigint; maxMoveBps: bigint; premium: boolean }
export interface Book { long: Side; short: Side; pool: Pool; openLegs: bigint; fees: bigint; premium: bigint }
/** a trader's position in one market: units on each side (at most one is not 0) */
export interface Position { long: bigint; short: bigint; entryK: bigint; unpaid: bigint; mm: bigint; im: bigint; lock: bigint }
export interface Tally { debt: bigint; freed: bigint; gets: bigint; pays: bigint; needsInitial: boolean }
export interface Purse { free: bigint; locked: bigint; allMm: bigint; allIm: bigint; sum: Tally }
export const noTally = (): Tally => ({ debt: 0n, freed: 0n, gets: 0n, pays: 0n, needsInitial: false });

const PREM_ZERO = 1n << 62n, MAX_PREM_WEIGHT = 250_000n;
export function movePremium(t: FillTerms, qty: bigint, contracts: bigint, price: bigint, old: bigint): bigint {
  const gap = excess(price, t.mark) + excess(t.mark, price);
  const distance = min((gap * POS_SCALE) / t.mark, t.maxMoveBps * 100n);
  const target = t.mark <= price ? PREM_ZERO + distance : PREM_ZERO - distance;
  const weight = min((qty * POS_SCALE) / contracts, MAX_PREM_WEIGHT);
  if (t.feeBps === 0n || !t.premium) return old;
  return old <= target ? old + ((target - old) * weight) / POS_SCALE : old - ((old - target) * weight) / POS_SCALE;
}
export interface Split { closes: bigint; over: bigint; opens: bigint; buyerTakes: boolean }
export function split(qty: bigint, buyerShort: bigint, sellerLong: bigint): Split {
  const closes = min(qty, min(buyerShort, sellerLong));
  const over = min(qty - closes, max(buyerShort, sellerLong) - closes);
  return { closes, over, opens: qty - closes - over, buyerTakes: closes < sellerLong };
}
const charged = (s: Split, buyer: boolean) => s.opens + (buyer === s.buyerTakes ? s.over : 0n);
const takenOff = (s: Split, buyer: boolean) => s.closes + (buyer === s.buyerTakes ? 0n : s.over);

function moveSide(s: Side, had: bigint, held: bigint, removes: bigint, adds: bigint): { side: Side; taken: bigint; added: bigint } {
  const added = adds === 0n || s.units === s.contracts ? adds : mulDivFloor(adds, s.units, s.contracts);
  const taken = removes === held ? had : mulDivCeil(removes, s.units, s.contracts);
  const contracts = add(s.contracts - removes, adds);
  const units = add(s.units - taken, added);
  need(units <= 10_000_000_000_000_000n, 114);
  return { side: { ...s, contracts, units }, taken, added };
}
function bookOne(k: bigint, p: Pool, x: Trader) {
  const a = settle(k, p, x);
  return { pool: collect(a.pool, a.unpayable), trader: a.trader, debt: a.unpayable };
}
function bookBoth(t: Terms, kA: bigint, kB: bigint, p: Pool, a: Trader, b: Trader) {
  const x = bookOne(kA, p, a);
  const y = bookOne(kB, x.pool, b);
  const gains = add(x.trader.unpaid, y.trader.unpaid);
  const paid = payGains(t, y.pool, { cash: 0n, units: 0n, entryK: 0n, unpaid: gains, im: 0n, mm: 0n });
  const toA = min(x.trader.unpaid, paid.trader.cash), toB = paid.trader.cash - toA;
  return {
    pool: paid.pool, debtA: x.debt, debtB: y.debt,
    a: { ...x.trader, cash: add(x.trader.cash, toA), unpaid: x.trader.unpaid - toA },
    b: { ...y.trader, cash: add(y.trader.cash, toB), unpaid: y.trader.unpaid - toB },
  };
}
function place(t: FillTerms, b: Book, lock: bigint, money: bigint, unpaid: bigint, long: bigint, short: bigint): { pos: Position; freed: bigint } {
  const side: Side = long !== 0n ? b.long : { k: short !== 0n ? b.short.k : 0n, contracts: b.short.contracts, units: b.short.units };
  const y = setMargins(t, side, { cash: 0n, units: long + short, entryK: 0n, unpaid: 0n, im: 0n, mm: 0n });
  const locked = min(min(lock, money), y.mm);
  return { pos: { long, short, entryK: side.k, unpaid, mm: y.mm, im: y.im, lock: locked }, freed: money - locked };
}
export interface Filled { book: Book; a: Position; aTally: Tally; b: Position; bTally: Tally }
/** the buyer `a` buys `qty` from the seller `b` at `price` (0 = the mark) in one market */
export function fill(t: FillTerms, order: { qty: bigint; price: bigint }, m: Book, a: Position, b: Position): Filled {
  const price = order.price !== 0n ? order.price : t.mark;
  const heldShort = worth(m.short, a.short), heldLong = worth(m.long, b.long);
  need(order.qty > 0n, 103);
  const s = split(order.qty, heldShort, heldLong);
  const maxGap = mulDivFloor(t.mark, sub(t.imBps, t.mmBps), BPS_DEN);
  const near = excess(price, t.mark) + excess(t.mark, price) <= maxGap;
  need(s.closes === order.qty || near, 130);
  need(s.opens === 0n || t.active, 101);
  const booked = bookBoth(t, a.long !== 0n ? m.long.k : m.short.k, b.long !== 0n ? m.long.k : m.short.k, m.pool,
    { cash: a.lock, units: a.long + a.short, entryK: a.entryK, unpaid: a.unpaid, im: 0n, mm: 0n },
    { cash: b.lock, units: b.long + b.short, entryK: b.entryK, unpaid: b.unpaid, im: 0n, mm: 0n });
  const L = moveSide(m.long, b.long, heldLong, takenOff(s, false), charged(s, true));
  const S = moveSide(m.short, a.short, heldShort, takenOff(s, true), charged(s, false));
  const contracts = max(L.side.contracts, S.side.contracts);
  const value = mulDivCeil(contracts, t.mark, POS_SCALE);
  need(s.opens === 0n || (contracts <= t.maxContracts && contracts <= 10_000_000_000_000n && value <= 100_000_000_000_000_000n), 114);
  // money: one price difference for the whole quantity, one fee for each trader
  const diff = mulDivCeil(order.qty, excess(price, t.mark) + excess(t.mark, price), POS_SCALE);
  const buyerPaysDiff = t.mark <= price ? diff : 0n, sellerPaysDiff = diff - buyerPaysDiff;
  const buyerFee = shareOfValue(t.mark, charged(s, true), t.feeBps), sellerFee = shareOfValue(t.mark, charged(s, false), t.feeBps);
  const buyerAll = add(buyerPaysDiff, buyerFee), sellerAll = add(sellerPaysDiff, sellerFee);
  const fees = add(m.fees, add(buyerFee, sellerFee));
  const moved = s.over + s.opens;
  const premium = moved === 0n ? m.premium : movePremium(t, moved, contracts, price, m.premium);
  const count = (n: bigint) => (n === 0n ? 0n : 1n);
  const sold = L.taken, bought = L.added, covered = S.taken, shorted = S.added;
  const fewer = sub(m.openLegs, count(a.long + a.short) + count(b.long + b.short));
  const openLegs = add(fewer, count(a.long + bought + (a.short - covered)) + count(b.long - sold + (b.short + shorted)));
  const book: Book = { long: L.side, short: S.side, pool: booked.pool, openLegs, fees, premium };
  const A = place(t, book, a.lock, booked.a.cash, booked.a.unpaid, a.long + bought, a.short - covered);
  const B = place(t, book, b.lock, booked.b.cash, booked.b.unpaid, b.long - sold, b.short + shorted);
  const needsA = charged(s, true) !== 0n || !(near || buyerAll <= sellerPaysDiff);
  const needsB = charged(s, false) !== 0n || !(near || sellerAll <= buyerPaysDiff);
  return {
    book,
    a: A.pos, aTally: { debt: booked.debtA, freed: A.freed, gets: sellerPaysDiff, pays: buyerAll, needsInitial: needsA },
    b: B.pos, bTally: { debt: booked.debtB, freed: B.freed, gets: buyerPaysDiff, pays: sellerAll, needsInitial: needsB },
  };
}
/** the same fill seen from the taker `x` and the maker `y`; the taker buys if `buys` */
export function fillTaker(buys: boolean, t: FillTerms, order: { qty: bigint; price: bigint }, m: Book, x: Position, y: Position): Filled {
  if (buys) return fill(t, order, m, x, y);
  const f = fill(t, order, m, y, x);
  return { book: f.book, a: f.b, aTally: f.bTally, b: f.a, bTally: f.aTally };
}
export function purseAdd(p: Purse, x: Position, y: Position, n: Tally): Purse {
  return {
    free: p.free, locked: add(p.locked - x.lock, y.lock), allMm: add(p.allMm - x.mm, y.mm), allIm: add(p.allIm - x.im, y.im),
    sum: {
      debt: add(p.sum.debt, n.debt), freed: add(p.sum.freed, n.freed), gets: add(p.sum.gets, n.gets), pays: add(p.sum.pays, n.pays),
      needsInitial: p.sum.needsInitial || n.needsInitial,
    },
  };
}
/** free money after all fills: losses come from what one had before */
export function purseSettled(free: bigint, sum: Tally): bigint {
  let f = sub(free, sum.debt, 107);
  f = add(add(f, sum.freed), sum.gets);
  return sub(f, sum.pays, 108);
}
export function topUp(p: Purse, x: Position): { purse: Purse; pos: Position } {
  const more = min(sub(x.mm, x.lock), p.free);
  return { purse: { ...p, free: p.free - more, locked: p.locked + more }, pos: { ...x, lock: x.lock + more } };
}
/** at the mark one can always get out; who opens or takes over needs initial margin and young prices */
export function purseCheck(p: Purse, youngAll: boolean, creditSum: bigint): void {
  const free = !(p.sum.needsInitial || p.sum.gets < p.sum.pays);
  const money = add(p.free, p.locked);
  need(free || youngAll, 106);
  need(free || p.locked === p.allMm, 107);
  need(!p.sum.needsInitial || excess(p.allIm, money) <= creditSum, 107);
}

// ---------------------------------------------------------------- takeover (Op 15)
export const contractsFor = (mark: bigint, money: bigint): bigint => shareUp(money, POS_SCALE, mark);
const rounding = (mark: bigint, s: Side): bigint => (s.units <= s.contracts ? 6n : 6n + 2n * (mark / POS_SCALE));
export function enoughFor(t: FillTerms, feeBps: bigint, s: Side, short: bigint): bigint {
  const money = add(short, rounding(t.mark, s));
  return contractsFor(t.mark, shareUp(money, BPS_DEN, excess(t.mmBps, feeBps)));
}
export function smallestPiece(t: FillTerms, feeBps: bigint, s: Side): bigint {
  const priced = contractsFor(t.mark, shareUp(t.minMargin, BPS_DEN, t.mmBps));
  const helps = enoughFor(t, feeBps, s, 0n);
  return t.mmBps <= feeBps ? MOST : max(1n, max(priced, helps));
}
export function needed(t: FillTerms, feeBps: bigint, s: Side, held: bigint, short: bigint, smallest: bigint): bigint {
  const enough = max(smallest, enoughFor(t, feeBps, s, short));
  return excess(held, enough) <= smallest ? held : enough;
}
export function taken(held: bigint, asks: bigint, want: bigint, smallest: bigint): bigint {
  const qty = min(asks, want);
  need(qty === want || (smallest <= qty && smallest <= (held - qty) / 2n), 103);
  return qty;
}
export function feeFor(t: FillTerms, feeBps: bigint, s: Side, had: bigint, held: bigint, lock: bigint, qty: bigint): bigint {
  const fee = mulDivFloor(mulDivFloor(qty, t.mark, POS_SCALE), feeBps, BPS_DEN);
  const units = qty === held ? had : mulDivCeil(qty, s.units, s.contracts);
  return min(fee, mulDivFloor(lock, units, had));
}
/** three fifths of the maintenance margin: below it unpaid gains elsewhere do not protect a position */
export const floorOf = (mm: bigint): bigint => mulDivFloor(mm, 3n, 5n);
/** may somebody take this position over? `gains`: the loser's unpaid gains in active markets with a young price */
export function takeoverAllowed(free: bigint, locked: bigint, allMm: bigint, x: { lock: bigint; mm: bigint; unpaid: bigint }, gains: bigint): boolean {
  const all = add(free, locked), reach = add(free, x.lock);
  const own = reach + min(x.unpaid, MOST - reach);
  return x.lock < x.mm && (all + min(gains, MOST - all) < allMm || own < floorOf(x.mm));
}
export { plus, MOST };
