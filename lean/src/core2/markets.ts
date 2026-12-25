/**
 * The markets a call has to be given: all of them, in ascending market number. A portfolio's places already carry the
 * market's address and number, so nothing has to be read for this.
 */
import { PublicKey } from "@solana/web3.js";
import type { Portfolio } from "./accounts.js";
import { MAX_PASSED_MARKETS } from "./constants.js";

export interface MarketKey { market: PublicKey; marketId: bigint }

/** every place in use of a portfolio (also a flat one that still holds an unpaid gain) */
export const marketsOf = (p: Pick<Portfolio, "legs">): MarketKey[] => sortMarkets(p.legs);
/** places that hold a position: what WithdrawCollateral is given */
export const openMarketsOf = (p: Pick<Portfolio, "legs">): MarketKey[] => sortMarkets(p.legs.filter((l) => l.side !== 0));

/** unique by address, ascending by market number */
export function sortMarkets(list: readonly MarketKey[]): MarketKey[] {
  const seen = new Map<string, MarketKey>();
  for (const x of list) {
    const k = x.market.toBase58(), had = seen.get(k);
    if (x.marketId <= 0n) throw new RangeError(`market ${k}: number ${x.marketId}; numbers start at 1`);
    if (had && had.marketId !== x.marketId) throw new Error(`market ${k}: two different market numbers (${had.marketId}, ${x.marketId}); read the accounts again`);
    seen.set(k, { market: x.market, marketId: x.marketId });
  }
  const out = [...seen.values()].sort((a, b) => (a.marketId < b.marketId ? -1 : a.marketId > b.marketId ? 1 : 0));
  for (let i = 1; i < out.length; i++) if (out[i].marketId === out[i - 1].marketId) throw new Error(`two markets with number ${out[i].marketId}: they are not of one Dex`);
  return out;
}

/** all markets of the given portfolios, plus the ones being traded: what Trade, TradeWithMatcher and Takeover are given */
export function passedMarkets(portfolios: readonly Pick<Portfolio, "legs">[], extra: readonly MarketKey[] = []): MarketKey[] {
  const all = sortMarkets([...portfolios.flatMap((p) => p.legs), ...extra]);
  if (all.length > MAX_PASSED_MARKETS) throw new Error(`${all.length} markets: one call takes at most ${MAX_PASSED_MARKETS}`);
  return all;
}
