/** A state from a random run (seed 4) in which a long in one market lives on the gain of a short in another. */
import { expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { liquidationPrice, moveCounters, simulateRefresh, type Market, type Portfolio } from "../../src/index.js";

const key = (n: number) => new PublicKey(Buffer.alloc(32, n)), dex = key(9), slot = 479_952_693n;
const market = (n: number, over: Partial<Market>): Market => ({
  status: 0, statusName: "Active", reserved: 0, maxFrontBps: 5000n, marketId: BigInt(n), dex, oracleAuth: dex, rewardRecipient: dex, insuranceAuth: null, bufferAuth: null, rentTo: dex,
  imBps: 1000n, mmBps: 500n, liqFeeBps: 50n, tradeFeeBps: 10n, maxMoveBps: 75n, maxOi: 1_000_000_000_000n, minMm: 1000n, maxStaleness: 500n, fundingCfg: 0n, maxFund8hBps: 0, premiumDecaySlots: 0n,
  lastOracleSlot: slot, premiumEwma: 1n << 62n, oiLong: 25_000_000n, oiShort: 25_000_000n, rawBasisLong: 25_000_000n, rawBasisShort: 25_000_000n, activeLegs: 2n,
  totalPosPnl: 0n, insFronted: 0n, buffer: 0n, rewardAccrued: 0n, resolvedNum: 0n, resolvedDen: 0n, insurance: 0n, ...over,
} as Market);
const gains = market(1, { markPrice: 88_596_189n, kLong: 4611686904389277904n, kShort: 4611685132465497904n, realizedPool: 1_396_807n, insurance: 71_000_000n });
const loses = market(3, { markPrice: 26_708_790n, kLong: 4611686285519191351n, kShort: 4611685751335584457n, realizedPool: 26_019_738n, totalPosPnl: 97_885_436n, imBps: 500n, mmBps: 300n, minMm: 2_000_000n });
const leg = (index: number, side: 1 | 2, m: number, rawBasis: bigint, entryK: bigint, mm: bigint, im: bigint) =>
  ({ index, side, sideName: side === 1 ? "long" : "short", marketId: BigInt(m), market: key(m), rawBasis, entryK, posPnl: 0n, cachedMm: mm, cachedIm: im, lockedMm: mm });
const p = {
  dex, owner: key(8), matcherCtx: PublicKey.default, capital: 51_778_130n, totalLockedMm: 74_006_637n, totalMm: 74_006_637n, totalIm: 140_547_462n,
  legs: [leg(0, 1, 3, 25_000_000n, 4611686317056522929n, 22_397_433n, 37_329_054n), leg(1, 2, 1, 10_542_575n, 4611685039364797904n, 51_609_204n, 103_218_408n)],
} as Portfolio;
const markets = new Map([[key(1).toBase58(), gains], [key(3).toBase58(), loses]]);
const refresh = (price: bigint) => simulateRefresh(p, new Map(markets).set(key(1).toBase58(), { ...gains, ...moveCounters(gains, price, false, 0n), markPrice: price }), slot);

it("the first bad price counts, also when a higher one is good again because the market can then pay the smaller gain", () => {
  const L = 89_051_182n; // broke from here to 94.3, well up to 97.4, then broke for good
  expect([refresh(gains.markPrice), refresh(L - 1n), refresh(L), refresh(91_710_124n), refresh(97_000_000n), refresh(97_484_589n)].map((r) => r.ok)).toEqual([true, true, false, false, true, false]);
  expect(liquidationPrice(p, markets, slot, key(1))).toBe(L);
});
