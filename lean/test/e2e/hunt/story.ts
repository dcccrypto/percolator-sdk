/** Random life of a small exchange, for the hunt: people, a maker, prices, funding, liquidations, takeovers, cut sides, wind-downs. */
import type { PublicKey } from "@solana/web3.js";
import { World, U, type Trader, type TestMarket } from "../world.js";
import {
  MktOff, clearDeadLeg, depositBuffer, depositInsurance, fundingCfg, liquidatePortfolio, marketsOf, passedMarkets, refreshPortfolio,
  resolveMarket, startWindDown, takeover, trade, updateOracle, claimResolved, priceBounds, type Market,
} from "../../../src/index.js";

export function rng(seed: number) {
  let a = seed >>> 0;
  const f = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return {
    int: (n: number) => Math.floor(f() * n), chance: (p: number) => f() < p, pick: <T>(l: readonly T[]) => l[Math.floor(f() * l.length)],
    big: (lo: bigint, hi: bigint) => lo + (hi <= lo ? 0n : BigInt(Math.floor(f() * Number(hi - lo + 1n)))),
  };
}
export class Story {
  w = new World(); R: ReturnType<typeof rng>; people: Trader[] = []; ms: TestMarket[] = []; maker!: Trader; whale!: Trader; /** never has a position: its refresh changes nothing in a market */ idle!: Trader; trend: number[] = [];
  constructor(readonly seed: number) { this.R = rng(seed); }
  get core() { return this.w.programs.percolator; }
  async start(o: { winddown?: boolean } = {}) {
    const { w, R } = this, ins = w.admin.publicKey;
    this.ms = [
      w.addMarket("AAA", { maxStaleness: 500n, insuranceAuth: ins }),
      w.addMarket("BBB", { tradeFeeBps: 0n, maxStaleness: o.winddown ? 60n : 500n, insuranceAuth: ins }, 7n * U),
      w.addMarket("CCC", { tradeFeeBps: 30n, imBps: 500n, mmBps: 300n, maxMoveBps: 40n, minMm: 2n * U, fundingCfg: fundingCfg(500n, 100n), maxStaleness: 500n }, 33n * U),
    ];
    for (const x of [80n, 150n, 500n, 3000n]) this.people.push(await w.trader(x * U));
    this.maker = (await w.addMaker((R.chance(0.3) ? 900n : 50_000n) * U, { maxFillQty: 25n * U, halfSpreadBps: BigInt(R.int(40)), impactBps: BigInt(R.int(5)) })).trader;
    this.whale = await w.trader(100_000_000n * U);
    this.idle = await w.trader(100_000_000n * U);
    const v = await w.client.vaultAccounts(), pots = w.tokenAccount(w.admin.publicKey, 1_000_000n * U);
    const pay = (op: typeof depositInsurance, m: TestMarket, amount: bigint) => w.send([op(this.core, { ...v, market: m.key, depositor: w.admin.publicKey, sourceToken: pots, amount })], [w.admin]).must();
    for (const m of this.ms) {
      if (R.chance(0.6)) pay(depositInsurance, m, BigInt(1 + R.int(300)) * U);
      if (R.chance(0.5)) pay(depositBuffer, m, BigInt(1 + R.int(60)) * U);
    }
    this.trend = this.ms.map(() => (R.chance(0.5) ? 1 : -1));
    return this;
  }
  refreshIx(k: PublicKey) {
    const p = this.w.portfolio(k);
    return p.legs.length ? [refreshPortfolio(this.core, { dex: this.w.dex.publicKey, portfolio: k, markets: marketsOf(p).map((x) => x.market) })] : [];
  }
  takeoverIx(l: PublicKey, t: Trader, m: PublicKey, contracts: bigint) {
    const markets = passedMarkets([this.w.portfolio(l), this.w.portfolio(t.portfolio)]).map((x) => x.market);
    return [...this.refreshIx(l), ...this.refreshIx(t.portfolio), takeover(this.core, { dex: this.w.dex.publicKey, loserPortfolio: l, takerPortfolio: t.portfolio, taker: t.kp.publicKey, markets, market: m, contracts })];
  }
  tick(i: number, steps = 1) {
    const { w, R } = this, m = this.ms[i];
    if (R.chance(0.1)) this.trend[i] *= -1;
    for (let k = 0; k < steps; k++) {
      w.warp(BigInt(2 + R.int(4)));
      const x = w.market(m.key);
      if (x.status !== 0) return;
      const up = R.chance(0.9) === (this.trend[i] > 0), d = (x.markPrice * R.big(x.maxMoveBps / 2n, x.maxMoveBps)) / 10_000n, price = up ? x.markPrice + d : x.markPrice > d ? x.markPrice - d : 1n;
      const max = priceBounds(x, price, w.slot).maxFunding, funding = x.fundingCfg ? R.big(0n, max) : 0n;
      w.send([updateOracle(this.core, { market: m.key, oracle: m.oracle.publicKey, price, side: funding && R.chance(0.5) ? 1 : 0, funding })], [m.oracle]);
    }
  }
  /** one random step */
  async step(o: { winddown?: boolean } = {}) {
    const { w, R, people, ms } = this, k = R.int(100), t = R.pick(people), i = R.int(3), m = ms[i], dex = w.dex.publicKey;
    if (k < 30) {
      const side = R.chance(0.5) ? "long" as const : "short" as const, qty = R.chance(0.1) ? BigInt(1 + R.int(99)) : R.chance(0.3) ? R.big(1n, 30n * U) : ((w.portfolio(t.portfolio).capital + 1n) * BigInt(20 + R.int(75)) * U) / (w.market(m.key).markPrice * (i === 2 ? 5n : 10n)) + 1n;
      await w.client.openPosition({ portfolio: t.portfolio, taker: t.kp.publicKey, symbol: m.symbol, side, qty, partial: true }).then((ixs) => w.send(ixs, [t.kp]), () => null);
    } else if (k < 36) {
      await w.client.closePosition({ portfolio: t.portfolio, taker: t.kp.publicKey, symbol: m.symbol, partial: true, qty: R.chance(0.5) ? undefined : R.big(1n, 10n * U) }).then((ixs) => w.send(ixs, [t.kp]), () => null);
    } else if (k < 44) {
      const b = R.pick(people);
      if (b !== t) {
        const ps = passedMarkets([w.portfolio(t.portfolio), w.portfolio(b.portfolio)], [{ market: m.key, marketId: m.id }]), qty = R.big(1n, 12n * U);
        w.send([...this.refreshIx(t.portfolio), ...this.refreshIx(b.portfolio), trade(this.core, {
          dex, buyerPortfolio: t.portfolio, sellerPortfolio: b.portfolio, buyer: t.kp.publicKey, seller: b.kp.publicKey,
          orders: ps.map((x) => ({ market: x.market, qty: x.market.equals(m.key) ? qty : 0n, price: 0n })),
        })], [t.kp, b.kp]);
      }
    } else if (k < 80) this.tick(i, 1 + R.int(30));
    else if (k < 83) { const r = this.refreshIx(t.portfolio); if (r.length) w.send(r); }
    else if (k < 86) {
      const p = w.portfolio(t.portfolio);
      if (p.legs.length) w.send([liquidatePortfolio(this.core, { dex, portfolio: t.portfolio, markets: marketsOf(p).map((x) => x.market) })]);
    } else if (k < 88) {
      const l = w.portfolio(t.portfolio).legs.find((x) => x.side !== 0);
      if (l) w.send(this.takeoverIx(t.portfolio, this.whale, l.market, R.big(1n, 20n * U)), [this.whale.kp]);
    } else if (k < 97) {
      for (const x of [...people, this.maker]) for (const l of w.portfolio(x.portfolio).legs) w.send([...this.refreshIx(x.portfolio), clearDeadLeg(this.core, { market: l.market, portfolio: x.portfolio })]);
    } else if (k < 98) {
      const d = R.big(1n, 60n) * U;
      w.send(await w.client.deposit({ portfolio: t.portfolio, depositor: w.admin.publicKey, sourceToken: w.tokenAccount(w.admin.publicKey, d), amount: d }), [w.admin]);
    } else if (o.winddown) {
      if (w.market(ms[1].key).status === 0 && R.chance(0.8)) { w.warp(70n); w.send([startWindDown(this.core, { market: ms[1].key })]); }
    }
    if (o.winddown && w.market(ms[1].key).status !== 0 && R.chance(0.2)) {
      const key = ms[1].key;
      w.send([resolveMarket(this.core, { market: key })]);
      if (w.market(key).status === 2 && R.chance(0.3)) for (const x of people) {
        const l = w.portfolio(x.portfolio).legs.find((y) => y.market.equals(key));
        if (l) w.send([claimResolved(this.core, { market: key, portfolio: x.portfolio, place: l.index })]);
      }
    }
    for (let j = 0; j < 3; j++) {
      const x = w.market(ms[j].key);
      if (x.status === 0 && w.slot - x.lastOracleSlot > 40n && !(o.winddown && j === 1 && R.chance(0.5))) this.tick(j);
    }
  }
  /** run `f` and put every account back as it was */
  async apart<T>(f: () => T | Promise<T>): Promise<T> {
    const w = this.w, slot = w.slot;
    const keep = [...this.ms.map((m) => m.key), ...[...this.people, this.maker, this.whale, this.idle].map((t) => t.portfolio)].map((k) => [k, w.data(k)] as const);
    try { return await f(); } finally { for (const [k, d] of keep) w.setData(k, this.core, d); if (w.slot !== slot) w.svm.warpToSlot(slot); }
  }
  put(key: PublicKey, m: Partial<Pick<Market, "kLong" | "kShort" | "markPrice" | "lastOracleSlot">>) {
    const d = this.w.data(key);
    for (const [f, v] of Object.entries(m)) d.writeBigUInt64LE(v as bigint, (MktOff as unknown as Record<string, number>)[f]);
    this.w.setData(key, this.core, d);
  }
}
