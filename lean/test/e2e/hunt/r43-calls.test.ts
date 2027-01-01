/** README, "Without the price servers": what the programs do with each raw call, one row for each line of the table, on both kinds of market */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { portfolioHealth } from "../../../src/core2/health.js";
import { haveOrders } from "../launch-world.js";
import { PRICE, U, buy, companions, kinds, other, po, sides, stale, world } from "./r40-kit.js";
import { failed } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); });
type W = Awaited<ReturnType<typeof world>>;
const { feedRelay, riskExit } = companions, off = (long: boolean, x: bigint) => (PRICE * (long ? 1000n - x : 1000n + x)) / 1000n, near = (is: bigint, want: bigint) => expect(Number(is - want), `${is} for ${want}`).toBeCloseTo(0, -2);
/** what an account is worth at the market's price */
const worth = (a: W, who = a.t.account) => portfolioHealth(a.w.portfolio(who), new Map([[a.x.market.toBase58(), a.w.market(a.x.market)]]) as never, a.w.slot).equity;
/** new prices, and the fill after each one with nothing in front of it, sent by a stranger, until one lands. Nobody moves the market's own price */
const land = async (a: W, px: bigint) => { for (let i = 0; i < 40; i++) { a.post(px); if (a.w.send([po.settleClose(a.pool, { seat: a.mine.seat, portfolio: a.t.account, relayCfg: a.pool.feedProof!.relayCfg, price: a.pool.feedProof!.feed })]).ok) return; } throw new Error("no price was taken"); };
const crank = (a: W) => a.w.send([po.look(a.pool), feedRelay.crank(a.addons.programs.feedRelay!, { cfg: a.pool.feedProof!.relayCfg, market: a.pool.market, source: a.pool.feedProof!.feed, relayPda: a.w.market(a.x.market).oracleAuth, percolator: a.pool.percolator, pool: a.pool })]);

describe.skipIf(!haveOrders).each(kinds)("the raw calls, %s market", (kind) => {
  for (const [who, long] of sides) it(`askClose, ${who}: only the wallet or a trading key, it closes nothing by itself, and while it stands orders and withdrawals are refused; dropClose takes it off, not while it is too young`, async () => {
    const a = await world(kind, long), no = Keypair.generate(), key = Keypair.generate(); for (const k of [no, key]) a.w.fund(k.publicKey); a.w.send([po.setKey(a.pool, { wallet: a.s.me, place: 0, key: key.publicKey, keyEnd: a.w.slot + 1_000n })], [a.s.wallet]).must();
    const ask = (k: Keypair) => a.w.send([po.askClose(a.pool, { seat: a.mine.seat, signer: k.publicKey, qty: po.ALL, worst: long ? 1n : PRICE * 9n })], [k]); expect(ask(no).ok).toBe(false); expect((await a.t.seat()).asked).toBe(false); ask(key).must();
    expect(a.drop().ok).toBe(false); for (let i = 0; i < 4; i++) a.post(); expect([a.t.size(), (await a.t.seat()).asked]).toEqual([buy.qty, true]); expect((await a.take(U)).ok).toBe(false); expect(await a.order({ buys: !long, qty: po.ALL, reduceOnly: true })).toEqual({ filled: false, code: "asked" });
    a.w.warp(100n); a.drop().must(); expect([a.t.size(), (await a.t.seat()).asked]).toEqual([buy.qty, false]); a.post(); (await a.take(U)).must();
  });
  for (const [who, long] of sides) it(`settleClose, ${who}: sent by a stranger, at the worse one of the two prices, and with \`worst\` left out at any`, async () => {
    for (const x of [-30n, 0n, 30n]) {
      const a = await world(kind, long), was = worth(a), mark = a.w.mark(a.x), px = off(long, x); a.w.send([po.askClose(a.pool, { ...a.mine, qty: po.ALL })], [a.s.wallet]).must(); await land(a, px);
      expect([a.t.size(), (await a.t.seat()).asked]).toEqual([0n, false]); expect(a.w.mark(a.x)).toBe(mark); const lost = long ? mark - px : px - mark; near(worth(a), was - (lost > 0n ? (lost * buy.qty) / U : 0n));
    }
  });
  for (const [who, long] of sides) it(`settleClose, ${who}: whichever of the two prices is past \`worst\`, it lands, closes nothing, and the wish is over`, async () => {
    // [the new price, the limit]: the new one is 3 % worse than the market's and past a limit 1 % away; it is 3 % better and holds the limit, and the market's own does not
    for (const [x, limit] of [[30n, 10n], [-30n, -10n]] as const) { const a = await world(kind, long); a.ask({ worst: off(long, limit) }).must(); await land(a, off(long, x)); expect([a.t.size(), (await a.t.seat()).asked]).toEqual([buy.qty, false]); }
  });
  for (const [who, long] of sides) it(`look and crank, ${who}: sent by a stranger, the market's price goes towards the account's, not past it, and both sides gain or lose at once`, async () => {
    for (const x of [-30n, 30n]) { const a = await world(kind, long), mark = a.w.mark(a.x), px = off(long, x), was = worth(a), pool = worth(a, a.pool.lpPortfolio); a.post(px, 60n); crank(a).must(); const now = a.w.mark(a.x), won = ((now - mark) * (long ? buy.qty : -buy.qty)) / U; expect(now > mark).toBe(px > mark); expect(px > mark ? now <= px : now >= px).toBe(true); near(worth(a), was + won); expect(worth(a, a.pool.lpPortfolio) > pool).toBe(x > 0n); }
  });
  for (const [who, long] of sides) it(`buildExit, ${who}: throws while the market has a price or its price is not over maxStaleness; after that it takes the position out at the last price and ends the market with the others still in it, and so it does where the market is ending already`, async () => {
    for (const ended of [false, true]) {
      const a = await world(kind, long), b = await other(a.s, long, buy.qty), was = worth(a); expect(await failed(a.exit())).toMatch(/signed orders only/); a.w.warp(a.w.market(a.x.market).maxStaleness - 10n); expect(await failed(a.exit())).toMatch(/signed orders only/);
      stale(a); if (ended) a.w.send(a.client.startWindDown({ market: a.x.market })).must(); const e = await a.exit(); expect(e.steps.some((s) => s.op === "windDown")).toBe(!ended); a.w.send(e.ixs).must(); expect([a.t.size(), a.w.market(a.x.market).statusName]).toEqual([0n, "WindDown"]); near(worth(a), was); expect(a.w.portfolio(b.account).legs[0].rawBasis).toBeGreaterThan(0n);
    }
  });
});
