/**
 * Random stories against the real programs. Before each call the math says what will happen (the accounts after, or the
 * error number); then the call is sent and compared. FUZZ_SEEDS / FUZZ_STEPS / FUZZ_FROM change the size.
 */
import { describe, expect, it } from "vitest";
import type { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { World, haveElfs, U, type Trader, type TestMarket, type Sent } from "./world.js";
import { plain, samePortfolio, sameMarkets } from "./same.js";
import {
  SIDE, STATUS, applyPrice, attempt, canClearPosition, claimResolved, claimable, clearDeadLeg, depositBuffer,
  depositInsurance, fundingCfg, legCloseCapU64, marketActions, marketsOf, passedMarkets, priceBounds, propAmmQuote,
  refreshPortfolio, resolveMarket, simulateLiquidate, simulateRefresh, simulateTakeover, simulateTrade,
  simulateTradeWithPropAmm, startWindDown, takeover, trade, tradeWithMatcher, updateOracle, withdrawable,
  type Market, type Portfolio, type MatcherOrder, type TradeOrder,
} from "../../src/index.js";

/** for program builds that still take funding in whole price units */
const NO_FUNDING = process.env.FUZZ_NO_FUNDING === "1";
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 12), STEPS = Number(process.env.FUZZ_STEPS ?? 250), FROM = Number(process.env.FUZZ_FROM ?? 1);
const tally = new Map<string, number>();
const count = (op: string, r: { ok: boolean; code?: number | null; reason?: string }) => {
  const k = `${op} ${r.ok ? "ok" : r.code ?? r.reason ?? "refused"}`;
  tally.set(k, (tally.get(k) ?? 0) + 1);
};

function rng(seed: number) {
  let a = seed >>> 0;
  const f = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (n: number) => Math.floor(f() * n),
    chance: (p: number) => f() < p,
    pick: <T>(l: readonly T[]) => l[Math.floor(f() * l.length)],
    big: (lo: bigint, hi: bigint) => lo + (hi <= lo ? 0n : BigInt(Math.floor(f() * Number(hi - lo + 1n)))),
  };
}

/** what the math expects of one transaction */
type Expect = { ok: boolean; code?: number | null; reason?: string; portfolios?: [PublicKey, Portfolio][]; markets?: ReadonlyMap<string, Market> };

async function story(seed: number) {
  const R = rng(seed), w = new World();
  const core = () => w.programs.percolator;
  const A = w.addMarket("AAA", { insuranceAuth: w.admin.publicKey, maxStaleness: 500n });
  const B = w.addMarket("BBB", { tradeFeeBps: 0n, insuranceAuth: w.admin.publicKey, maxStaleness: 80n }, 7n * U);
  const C = w.addMarket("CCC", { tradeFeeBps: 30n, fundingCfg: fundingCfg(500n, 100n), maxOi: 400n * U, maxStaleness: 500n }, 33n * U);
  const markets: TestMarket[] = [A, B, C];
  const people: Trader[] = [];
  for (const money of [60n, 120n, 400n, 3000n]) people.push(await w.trader(money * U));
  const maker = (await w.addMaker((R.chance(0.3) ? 700n : 50_000n) * U, { maxFillQty: 25n * U, halfSpreadBps: BigInt(R.int(40)), impactBps: BigInt(R.int(5)) })).trader;
  const everyone = [...people, maker];
  const pots = w.tokenAccount(w.admin.publicKey, 1_000_000n * U);
  const vault = await w.client.vaultAccounts();
  const insure = (m: TestMarket, amount: bigint, op = depositInsurance) =>
    w.send([op(core(), { ...vault, market: m.key, depositor: w.admin.publicKey, sourceToken: pots, amount })], [w.admin]).must();
  insure(A, BigInt(1 + R.int(300)) * U);
  insure(C, 5_000n * U);
  insure(A, BigInt(1 + R.int(20)) * U, depositBuffer);
  insure(C, BigInt(1 + R.int(100)) * U, depositBuffer);
  const trend = new Map(markets.map((m) => [m, R.chance(0.5) ? 1 : -1]));

  const mk = () => w.allMarkets();
  const check = (op: string, e: Expect, sent: Sent) => {
    const where = `seed ${seed} ${op}: expected ${e.ok ? "ok" : e.code ?? e.reason}, chain ${sent.ok ? "ok" : sent.code}\n${sent.ok ? "" : sent.logs}`;
    expect(sent.ok, where).toBe(e.ok);
    if (!e.ok && e.code != null) expect(sent.code, where).toBe(e.code);
    if (e.ok) {
      for (const [k, p] of e.portfolios ?? []) samePortfolio(w, k, p, where);
      if (e.markets) sameMarkets(w, e.markets, where);
    }
    count(op, e);
  };
  const run = (op: string, e: Expect, ixs: TransactionInstruction[], signers: Keypair[] = []) => check(op, e, w.send(ixs, signers));

  /** the refreshes a bundle starts with: the state after them, or the first refusal */
  const refreshed = (list: PublicKey[], start = mk()) => {
    let markets: ReadonlyMap<string, Market> = start;
    const portfolios: Portfolio[] = [], ixs: TransactionInstruction[] = [];
    let refusal: Expect | null = null;
    for (const k of list) {
      const p = w.portfolio(k);
      if (!p.legs.length) { portfolios.push(p); continue; }
      ixs.push(refreshPortfolio(core(), { dex: w.dex.publicKey, portfolio: k, markets: marketsOf(p).map((x) => x.market) }));
      const r = simulateRefresh(p, markets, w.slot);
      if (!r.ok) { refusal ??= r; portfolios.push(p); continue; }
      portfolios.push(r.portfolio);
      markets = r.markets;
    }
    return { portfolios, markets, ixs, refusal };
  };

  /** walk the price against one position until it is below maintenance */
  const squeeze = () => {
    const open = people.flatMap((t) => w.portfolio(t.portfolio).legs.filter((l) => l.side !== SIDE.FLAT).map((l) => ({ t, l })));
    if (!open.length) return;
    const { t, l } = R.pick(open), m = markets.find((x) => x.key.equals(l.market))!;
    for (let i = 0; i < 120; i++) {
      const r = simulateRefresh(w.portfolio(t.portfolio), mk(), w.slot);
      if (w.market(m.key).status !== STATUS.ACTIVE || !r.ok || r.portfolio.totalLockedMm < r.portfolio.totalMm) return;
      w.warp(2n);
      const before = w.market(m.key), slot = w.slot, b = priceBounds(before, before.markPrice, slot);
      const price = l.side === SIDE.LONG ? b.minPrice : b.maxPrice;
      const e = attempt(() => ({ next: applyPrice(before, { price }, slot) }));
      run("price", e.ok ? { ok: true, markets: new Map([[m.key.toBase58(), e.next]]) } : e,
        [updateOracle(core(), { market: m.key, oracle: m.oracle.publicKey, price })], [m.oracle]);
    }
  };

  const ops: [number, () => void | Promise<void>][] = [
    [4, squeeze],
    // one to many oracle updates of one market
    [24, () => {
      const m = R.pick(markets);
      if (w.market(m.key).status !== STATUS.ACTIVE) return;
      if (R.chance(0.1)) trend.set(m, -trend.get(m)!);
      for (let i = 0, n = 1 + R.int(R.chance(0.2) ? 60 : 8); i < n; i++) {
        w.warp(R.chance(0.3) ? 1n : BigInt(2 + R.int(6)));
        const before = w.market(m.key), slot = w.slot, b = priceBounds(before, before.markPrice, slot);
        const up = trend.get(m)! > 0 ? !R.chance(0.2) : R.chance(0.2);
        let price = R.big(up ? before.markPrice : b.minPrice, up ? b.maxPrice : before.markPrice);
        if (R.chance(0.03)) price = up ? b.maxPrice + 1n : b.minPrice - 1n;
        const room = priceBounds(before, price, slot).maxFunding;
        const funding = !NO_FUNDING && before.fundingCfg !== 0n && room > 0n && R.chance(0.7)
          ? { side: R.int(2) as 0 | 1, funding: R.chance(0.05) ? room + 1n : R.big(0n, room) } : { side: 0 as const, funding: 0n };
        const e = attempt(() => ({ next: applyPrice(before, { price, ...funding }, slot) }));
        run("price", e.ok ? { ok: true, markets: new Map([[m.key.toBase58(), e.next]]) } : e,
          [updateOracle(core(), { market: m.key, oracle: m.oracle.publicKey, price, ...funding })], [m.oracle]);
      }
    }],
    // the keeper keeps the prices young
    [8, () => {
      for (const m of markets) {
        const s = w.market(m.key);
        if (s.status !== STATUS.ACTIVE) continue;
        w.warp(2n);
        const before = w.market(m.key), slot = w.slot, b = priceBounds(before, before.markPrice, slot);
        const price = R.big(b.minPrice, b.maxPrice);
        const e = attempt(() => ({ next: applyPrice(before, { price }, slot) }));
        run("price", e.ok ? { ok: true, markets: new Map([[m.key.toBase58(), e.next]]) } : e,
          [updateOracle(core(), { market: m.key, oracle: m.oracle.publicKey, price })], [m.oracle]);
      }
    }],
    // as large as the money allows
    [8, () => {
      const t = R.pick(people.slice(0, 3)), m = R.pick(markets), s = w.market(m.key), free = w.portfolio(t.portfolio).capital;
      const qty = (free * (85n + BigInt(R.int(15))) * U) / (s.markPrice * 10n);
      if (qty > 0n) trade23(t, m, R.chance(0.5), qty, false, "open");
    }],
    // open or flip against the maker
    [30, () => {
      const t = R.pick(people), m = R.pick(markets), buy = R.chance(0.5);
      trade23(t, m, buy, R.big(1n, R.chance(0.2) ? 60n * U : 8n * U), false, "open");
    }],
    [10, () => {
      const t = R.pick(people), legs = w.portfolio(t.portfolio).legs.filter((l) => l.side !== SIDE.FLAT);
      if (!legs.length) return;
      const l = R.pick(legs), m = markets.find((x) => x.key.equals(l.market))!, s = w.market(l.market), long = l.side === SIDE.LONG;
      const cap = legCloseCapU64(l.rawBasis, long ? s.oiLong : s.oiShort, long ? s.rawBasisLong : s.rawBasisShort);
      if (cap === 0n) return;
      trade23(t, m, !long, R.chance(0.6) ? cap : R.big(1n, cap + (R.chance(0.1) ? 2n : 0n)), true, "close");
    }],
    // two traders with each other
    [10, () => {
      const a = R.pick(people), b = R.pick(people.filter((x) => x !== a)), m = R.pick(markets), s = w.market(m.key);
      const r = refreshed([a.portfolio, b.portfolio]);
      if (r.refusal) return;
      const passed = passedMarkets(r.portfolios, [{ market: m.key, marketId: m.id }]);
      const gap = (s.markPrice * (s.imBps - s.mmBps)) / 10_000n;
      const price = R.chance(0.4) ? 0n : R.big(s.markPrice - gap - (R.chance(0.1) ? gap : 0n), s.markPrice + gap);
      const orders: TradeOrder[] = passed.map((k) => (k.market.equals(m.key)
        ? { market: k.market, qty: R.big(1n, 6n * U), price, buyerOnlyReduces: R.chance(0.1), sellerOnlyReduces: R.chance(0.1) }
        : { market: k.market, qty: 0n }));
      const e = simulateTrade({ buyer: r.portfolios[0], seller: r.portfolios[1], markets: r.markets, slot: w.slot, orders });
      run("trade11", e.ok ? { ok: true, portfolios: [[a.portfolio, e.a], [b.portfolio, e.b]], markets: e.markets } : e, [...r.ixs,
        trade(core(), { dex: w.dex.publicKey, buyerPortfolio: a.portfolio, sellerPortfolio: b.portfolio, buyer: a.kp.publicKey, seller: b.kp.publicKey, orders })], [a.kp, b.kp]);
    }],
    [6, () => {
      const t = R.pick(everyone);
      if (!w.portfolio(t.portfolio).legs.length) return;
      const r = refreshed([t.portfolio]);
      run("refresh", r.refusal ?? { ok: true, portfolios: [[t.portfolio, r.portfolios[0]]], markets: r.markets }, r.ixs);
    }],
    [6, async () => {
      const t = R.pick(everyone), p = w.portfolio(t.portfolio);
      if (!p.legs.length) return;
      const e = simulateLiquidate(p, mk(), w.slot);
      run("liquidate", e.ok ? { ok: true, portfolios: [[t.portfolio, e.portfolio]], markets: e.markets } : e, await w.client.liquidate({ portfolio: t.portfolio }));
    }],
    [10, () => {
      // whoever is below maintenance, else anybody
      const all = mk();
      const low = everyone.filter((x) => { const r = simulateRefresh(w.portfolio(x.portfolio), all, w.slot); return r.ok && r.portfolio.totalLockedMm < r.portfolio.totalMm; });
      const loser = low.length && R.chance(0.85) ? R.pick(low) : R.pick(everyone);
      const taker = R.pick(everyone.filter((x) => x !== loser));
      const legs = w.portfolio(loser.portfolio).legs.filter((l) => l.side !== SIDE.FLAT);
      if (!legs.length) return;
      const leg = R.chance(0.7) ? [...legs].sort((a, b) => Number(a.lockedMm * b.cachedMm - b.lockedMm * a.cachedMm))[0] : R.pick(legs);
      const r = refreshed([loser.portfolio, taker.portfolio]);
      if (r.refusal) return;
      run("refresh-both", { ok: true, portfolios: [[loser.portfolio, r.portfolios[0]], [taker.portfolio, r.portfolios[1]]], markets: r.markets }, r.ixs);
      const contracts = R.chance(0.5) ? 1_000n * U : R.big(1n, 10n * U);
      const before = mk(), l = w.portfolio(loser.portfolio), t = w.portfolio(taker.portfolio);
      const e = simulateTakeover({ loser: l, taker: t, markets: before, slot: w.slot, market: leg.market, contracts });
      run("takeover", e.ok ? { ok: true, portfolios: [[loser.portfolio, e.loser], [taker.portfolio, e.taker]], markets: e.markets } : e,
        [takeover(core(), { dex: w.dex.publicKey, loserPortfolio: loser.portfolio, takerPortfolio: taker.portfolio, taker: taker.kp.publicKey, markets: passedMarkets([l, t]).map((x) => x.market), market: leg.market, contracts })], [taker.kp]);
    }],
    [7, async () => {
      const t = R.pick(everyone), p = w.portfolio(t.portfolio), all = mk(), max = withdrawable(p, all, w.slot).amount;
      const token = w.tokenAccount(t.kp.publicKey);
      const over = await w.client.withdraw({ portfolio: t.portfolio, owner: t.kp.publicKey, destToken: token, amount: max + 1n });
      expect(w.send(over, [t.kp]).ok, `seed ${seed}: more than withdrawable went out`).toBe(false);
      if (max === 0n) return;
      const amount = R.chance(0.5) ? max : R.big(1n, max);
      run("withdraw", { ok: true }, await w.client.withdraw({ portfolio: t.portfolio, owner: t.kp.publicKey, destToken: token, amount }), [t.kp]);
      expect(w.tokens(token)).toBe(amount);
    }],
    [5, async () => {
      const t = R.pick(everyone), source = w.tokenAccount(t.kp.publicKey, 500n * U);
      run("deposit", { ok: true }, await w.client.deposit({ portfolio: t.portfolio, depositor: t.kp.publicKey, sourceToken: source, amount: R.big(1n, 500n * U) }), [t.kp]);
    }],
    // prices get old
    [3, () => { w.warp(BigInt(R.pick([1, 30, 81, 201]))); }],
    // the life of a market after its price stopped
    [3, () => {
      const m = R.pick(markets), s = w.market(m.key);
      if (!R.chance(0.25)) return;
      const a = marketActions(s, w.slot);
      if (s.status === STATUS.ACTIVE) run("windDown", a.canStartWindDown ? { ok: true } : { ok: false, code: null }, [startWindDown(core(), { market: m.key })]);
    }],
    [8, () => {
      const t = R.pick(everyone), p = w.portfolio(t.portfolio);
      for (const leg of p.legs) {
        const s = w.market(leg.market);
        if (s.status === STATUS.RESOLVED) {
          const flat = leg.side === SIDE.FLAT;
          const before = w.portfolio(t.portfolio).capital;
          run("claim", flat ? { ok: true } : { ok: false, code: null }, [claimResolved(core(), { market: leg.market, portfolio: t.portfolio, place: leg.index })]);
          if (flat) expect(w.portfolio(t.portfolio).capital - before).toBe(claimable(s, leg.posPnl));
        } else if (s.status === STATUS.WINDDOWN && leg.side !== SIDE.FLAT) {
          const r = refreshed([t.portfolio]);
          if (r.refusal) continue;
          const now = r.portfolios[0].legs.find((x) => x.market.equals(leg.market));
          if (!now) continue;
          const ok = canClearPosition(r.markets.get(leg.market.toBase58())!, now);
          run("clear", ok ? { ok: true } : { ok: false, code: null }, [...r.ixs, clearDeadLeg(core(), { market: leg.market, portfolio: t.portfolio })]);
        }
      }
      for (const m of markets) {
        const s = w.market(m.key);
        if (s.status === STATUS.WINDDOWN && marketActions(s, w.slot).canResolve) run("resolve", { ok: true }, [resolveMarket(core(), { market: m.key })]);
      }
    }],
  ];

  function trade23(t: Trader, m: TestMarket, buy: boolean, qty: bigint, onlyReduce: boolean, name: string) {
    const s = w.market(m.key);
    if (s.status !== STATUS.ACTIVE) return;
    const ctx = w.makerCtx();
    const quoted = attempt(() => ({ q: propAmmQuote(ctx, [{ marketId: m.id, takerBuys: buy, qty, mark: s.markPrice, bandBps: s.imBps - s.mmBps }])[0] }));
    if (!quoted.ok) return;
    const price = quoted.q.price, slip = R.chance(0.05) ? -1n : price / 100n;
    const limit = buy ? price + slip : price - slip;
    if (limit <= 0n) return;
    const r = refreshed([t.portfolio, maker.portfolio]);
    const passed = passedMarkets([w.portfolio(t.portfolio), w.portfolio(maker.portfolio)], [{ market: m.key, marketId: m.id }]);
    const orders: MatcherOrder[] = passed.map((k) => (k.market.equals(m.key) ? { market: k.market, qty, buy, limit, onlyReduce } : { market: k.market, qty: 0n }));
    let e: Expect;
    if (r.refusal) e = r.refusal;
    else {
      const x = simulateTradeWithPropAmm({ taker: r.portfolios[0], maker: r.portfolios[1], ctx, markets: r.markets, slot: w.slot, orders });
      e = x.ok ? { ok: true, portfolios: [[t.portfolio, x.a], [maker.portfolio, x.b]], markets: x.markets } : x;
    }
    run(name, e, [...r.ixs, tradeWithMatcher(core(), {
      dex: w.dex.publicKey, takerPortfolio: t.portfolio, taker: t.kp.publicKey, makerPortfolio: maker.portfolio,
      matcherProgram: w.programs.propAmm, matcherCtx: w.maker!.ctx.publicKey, orders,
    })], [t.kp]);
  }

  const total = ops.reduce((n, [weight]) => n + weight, 0);
  for (let step = 0; step < STEPS; step++) {
    let at = R.int(total);
    const op = ops.find(([weight]) => (at -= weight) < 0)!;
    await op[1]();
  }
  // the money in the vault is all accounted for
  const held = everyone.reduce((s, t) => { const p = w.portfolio(t.portfolio); return s + p.capital + p.totalLockedMm; }, 0n)
    + [...w.allMarkets().values()].reduce((s, m) => s + m.realizedPool + m.insurance + m.buffer + m.rewardAccrued, 0n);
  expect(w.tokens(w.vault) >= held, `seed ${seed}: vault ${w.tokens(w.vault)} holds less than the books ${held}`).toBe(true);
  void plain;
}

describe.skipIf(!haveElfs)("random stories: the math says what the chain does", () => {
  for (let seed = FROM; seed < FROM + SEEDS; seed++) it(`seed ${seed}`, () => story(seed));
  it("reached the interesting cases", () => {
    console.log([...tally.entries()].sort().map(([k, n]) => `${k}: ${n}`).join("\n"));
    for (const k of ["price ok", "open ok", "close ok", "trade11 ok", "refresh ok", "liquidate ok", "takeover ok", "withdraw ok"]) expect(tally.get(k) ?? 0, k).toBeGreaterThan(0);
  });
});
