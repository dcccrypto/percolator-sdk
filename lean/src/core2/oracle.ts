/** The price move of Op 4 (Percolator/Core/Impl/NewPrice.lean): the clamp, funding in index units, and the premium. */
import type { Market } from "./accounts.js";
import { BPS_DEN, FUND_DEN_K, K_SCALE, MAX_MKT_NOTIONAL, MAX_PRICE, POS_SCALE, PREM_ZERO, SLOTS_PER_8H, STATUS } from "./constants.js";
import { add, sub, mul, min, max, mulDivCeil, mulDivFloor, need } from "./u64.js";

const nobody = (m: Market) => m.oiLong === 0n && m.oiShort === 0n && m.rawBasisLong === 0n && m.rawBasisShort === 0n;

/** no update can set a higher price: Core's limit, and the largest value that one side may have (else 114) */
export function maxPriceOf(m: Market): bigint {
  const most = m.oiLong > m.oiShort ? m.oiLong : m.oiShort;
  return most === 0n ? MAX_PRICE : max(m.markPrice, min(MAX_PRICE, (MAX_MKT_NOTIONAL * POS_SCALE) / most));
}

/** how far the price may move in an update at `slot`, and the largest funding (index units) that goes with `price` */
export function priceBounds(m: Market, price: bigint, slot: bigint): { minPrice: bigint; maxPrice: bigint; maxFunding: bigint } {
  if (nobody(m)) return { minPrice: 1n, maxPrice: MAX_PRICE, maxFunding: 0n };
  const step = slot === m.lastOracleSlot + 1n && m.maxMoveBps > 1n ? m.maxMoveBps >> 1n : m.maxMoveBps;
  const budget = mulDivFloor(m.markPrice, step, BPS_DEN);
  const diff = price >= m.markPrice ? price - m.markPrice : m.markPrice - price;
  let maxFunding = 0n;
  if (m.fundingCfg !== 0n && diff <= budget && slot > m.lastOracleSlot) {
    const left = (budget - diff) * K_SCALE, dt = slot - m.lastOracleSlot;
    const counted = min(dt, SLOTS_PER_8H * 10n);
    const cap = mulDivFloor(m.markPrice, ((m.fundingCfg >> 32n) & 0xffffn) * 100n * counted, FUND_DEN_K);
    maxFunding = min(cap, left);
  }
  return {
    minPrice: m.markPrice > budget ? m.markPrice - budget : 1n,
    maxPrice: min(m.markPrice + budget, maxPriceOf(m)), maxFunding,
  };
}

/** funding as index units for one update: `bpsPer8h` of the price, over `dt` slots */
export const fundingIndexUnits = (price: bigint, bpsPer8h: bigint, dt: bigint): bigint => (price * bpsPer8h * 100n * dt) / FUND_DEN_K;
/** index units (1/10,000 of a price unit per contract) as price units, rounded down */
export const indexToPriceUnits = (funding: bigint): bigint => funding / K_SCALE;

function premium(empty: boolean, cfg: bigint, dt: bigint, stored: bigint): bigint {
  const slots = (cfg >> 48n) & 0xffffn;
  if (empty) return PREM_ZERO;
  if (slots === 0n || dt === 0n) return stored;
  if (dt >= slots || stored === 0n) return PREM_ZERO;
  return stored >= PREM_ZERO ? PREM_ZERO + ((stored - PREM_ZERO) * (slots - dt)) / slots : PREM_ZERO - ((PREM_ZERO - stored) * (slots - dt)) / slots;
}

/** how the price counters of both sides move from the mark to `price` with `funding`, without the clamp checks */
export function moveCounters(m: Market, price: bigint, shortsPay: boolean, funding: bigint): { kLong: bigint; kShort: bigint } {
  const rises = price >= m.markPrice;
  const change = mul(rises ? price - m.markPrice : m.markPrice - price, K_SCALE);
  const longsWin = rises === shortsPay ? rises : rises ? change >= funding : funding > change;
  const step = rises === shortsPay ? change + funding : change >= funding ? change - funding : funding - change;
  const up = (oi: bigint, raw: bigint) => (raw === 0n || oi >= raw ? step : mulDivFloor(oi, step, raw));
  const down = (oi: bigint, raw: bigint) => (raw === 0n ? step : mulDivCeil(oi, step, raw));
  return longsWin
    ? { kLong: add(m.kLong, up(m.oiLong, m.rawBasisLong)), kShort: sub(m.kShort, down(m.oiShort, m.rawBasisShort)) }
    : { kLong: sub(m.kLong, down(m.oiLong, m.rawBasisLong)), kShort: add(m.kShort, up(m.oiShort, m.rawBasisShort)) };
}

/** Op 4: the market as it is after the update, or the refusal */
export function applyPrice(m: Market, a: { price: bigint; side?: 0 | 1; funding?: bigint }, slot: bigint): Market {
  const price = a.price, side = a.side ?? 0, funding = a.funding ?? 0n;
  need(m.status === STATUS.ACTIVE, 101);
  need(slot > m.lastOracleSlot, 126);
  need(price > 0n && price <= MAX_PRICE, 103);
  const diff = price >= m.markPrice ? price - m.markPrice : m.markPrice - price;
  if (nobody(m)) need(side === 0 && funding === 0n, 104);
  else {
    const b = priceBounds(m, price, slot);
    const step = slot === m.lastOracleSlot + 1n && m.maxMoveBps > 1n ? m.maxMoveBps >> 1n : m.maxMoveBps;
    need(diff <= mulDivFloor(m.markPrice, step, BPS_DEN), 104);
    if (m.fundingCfg === 0n) need(side === 0 && funding === 0n, 104);
    else need(funding <= b.maxFunding, 104);
  }
  need(mulDivCeil(m.oiLong > m.oiShort ? m.oiLong : m.oiShort, price, POS_SCALE) <= MAX_MKT_NOTIONAL, 114);
  const k = moveCounters(m, price, side !== 0, funding);
  return { ...m, ...k, premiumEwma: premium(nobody(m), m.fundingCfg, slot - m.lastOracleSlot, m.premiumEwma), markPrice: price, lastOracleSlot: slot };
}
