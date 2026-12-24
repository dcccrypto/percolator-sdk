/**
 * One story against the real programs: dex, markets, portfolios, pots, price, trade, refresh, partial close, withdraw,
 * takeover, liquidate, fees, wind down, resolve, claim, close. Every money result is compared with the math helpers.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { World, haveElfs, U, PRICE, type Trader, type TestMarket } from "./world.js";
import { samePortfolio, sameMarkets } from "./same.js";
import {
  STATUS, SIDE, claimResolved, claimReward, claimable, clearDeadLeg, closeMarket, depositBuffer,
  depositInsurance, deriveDexVault, IX, liquidationPrice, marketActions, portfolioHealth, refreshPortfolio, resolveMarket,
  simulateLiquidate, simulateRefresh, simulateTakeover, simulateTrade, startWindDown, trade, passedMarkets, marketsOf,
  withdrawBuffer, withdrawInsurance, withdrawable, canClearPosition, explainLeanError,
} from "../../src/index.js";

describe.skipIf(!haveElfs)("lifecycle", () => {
  let w: World, sol: TestMarket, btc: TestMarket, alice: Trader, bob: Trader, carol: Trader, dave: Trader, payout: import("@solana/web3.js").PublicKey;
  const core = () => w.programs.percolator;
  const mk = () => w.allMarkets();

  beforeAll(async () => {
    w = new World();
    // SOL: nobody may trade fee free, the admin can take the pots out again
    sol = w.addMarket("SOL", { insuranceAuth: w.admin.publicKey, bufferAuth: w.admin.publicKey });
    btc = w.addMarket("BTC", { insuranceAuth: w.admin.publicKey }, 50_000n * U);
    alice = await w.trader(10_000n * U);
    bob = await w.trader(10_000n * U);
    carol = await w.trader(100_000n * U);
    dave = await w.trader(100n * U);
    await w.addMaker(1_000_000n * U);
    payout = w.tokenAccount(w.admin.publicKey);
  });

  it("reads the dex and the markets it created", async () => {
    const dex = w.dexState();
    expect(dex.quoteMint.equals(w.mint.publicKey)).toBe(true);
    expect(dex.vault.equals(deriveDexVault(core(), w.dex.publicKey)[0])).toBe(true);
    expect([dex.decimals, dex.nextMarketId]).toEqual([6, 3n]);
    const m = w.market(sol.key), t = w.terms({ insuranceAuth: w.admin.publicKey, bufferAuth: w.admin.publicKey });
    for (const f of ["imBps", "mmBps", "liqFeeBps", "tradeFeeBps", "maxMoveBps", "maxOi", "maxStaleness", "minMm", "fundingCfg", "maxFrontBps"] as const) expect(m[f], f).toBe(t[f]);
    expect([m.markPrice, m.marketId, m.status]).toEqual([PRICE, 1n, STATUS.ACTIVE]);
    expect(m.insuranceAuth?.equals(w.admin.publicKey)).toBe(true);
    expect((await w.client.findPortfolios({ owner: alice.kp.publicKey })).map((r) => r.address.toBase58())).toEqual([alice.portfolio.toBase58()]);
    expect((await w.client.findPortfolios()).length).toBe(5);
    expect(w.portfolio(alice.portfolio).capital).toBe(10_000n * U);
  });

  it("takes insurance and buffer deposits", async () => {
    const source = w.tokenAccount(w.admin.publicKey, 30_000n * U);
    const v = await w.client.vaultAccounts();
    w.send([
      depositInsurance(core(), { ...v, market: sol.key, depositor: w.admin.publicKey, sourceToken: source, amount: 10_000n * U }),
      depositInsurance(core(), { ...v, market: btc.key, depositor: w.admin.publicKey, sourceToken: source, amount: 10_000n * U }),
      depositBuffer(core(), { ...v, market: sol.key, depositor: w.admin.publicKey, sourceToken: source, amount: 1_000n * U }),
    ], [w.admin]).must();
    expect([w.market(sol.key).insurance, w.market(sol.key).buffer]).toEqual([10_000n * U, 1_000n * U]);
  });

  async function open(who: Trader, symbol: string, side: "long" | "short", qty: bigint) {
    const before = await w.client.previewTrade({ portfolio: who.portfolio, symbol, side, qty });
    expect(before.result.ok, JSON.stringify(before.result.ok ? "" : before.result.reason)).toBe(true);
    w.send(await w.client.openPosition({ portfolio: who.portfolio, taker: who.kp.publicKey, symbol, side, qty }), [who.kp]).must();
    if (before.result.ok) {
      samePortfolio(w, who.portfolio, before.result.a, "taker");
      samePortfolio(w, w.maker!.trader.portfolio, before.result.b, "maker");
      sameMarkets(w, before.result.markets);
    }
    return before;
  }

  it("opens positions against the PropAmm exactly as previewed", async () => {
    const p = await open(alice, "SOL", "long", 50n * U);
    expect(p.price > PRICE).toBe(true);
    await open(alice, "BTC", "short", U / 10n);
    await open(bob, "SOL", "short", 20n * U);
    const positions = await w.client.getPositions(alice.portfolio);
    expect(positions.map((x) => [x.symbol, x.side, x.size])).toEqual([["SOL", "long", 50n * U], ["BTC", "short", U / 10n]]);
  });

  function refresh(who: Trader) {
    const sim = simulateRefresh(w.portfolio(who.portfolio), mk(), w.slot + 0n);
    expect(sim.ok).toBe(true);
    const markets = marketsOf(w.portfolio(who.portfolio)).map((x) => x.market);
    w.send([refreshPortfolio(core(), { dex: w.dex.publicKey, portfolio: who.portfolio, markets })]).must();
    if (sim.ok) { samePortfolio(w, who.portfolio, sim.portfolio); sameMarkets(w, sim.markets); }
  }

  it("moves prices and refreshes", async () => {
    w.walkPrice(sol, 104n * U);
    w.walkPrice(btc, 49_000n * U);
    const health = portfolioHealth(w.portfolio(alice.portfolio), mk(), w.slot);
    expect(health.state).toBe("healthy");
    expect(health.legs.map((l) => l.unsettledPnl)).toEqual([200n * U, 100n * U]);
    w.price(sol, 104n * U);
    w.price(btc, 49_000n * U);
    refresh(alice);
    refresh(bob);
    refresh(w.maker!.trader);
    expect(portfolioHealth(w.portfolio(alice.portfolio), mk(), w.slot).equity).toBe(health.equity);
  });

  it("trades two signers (Op 11)", async () => {
    w.price(sol, 104n * U);
    w.price(btc, 49_000n * U);
    refresh(alice);
    refresh(bob);
    const a = w.portfolio(alice.portfolio), b = w.portfolio(bob.portfolio);
    const passed = passedMarkets([a, b]);
    const orders = passed.map((k) => (k.market.equals(sol.key) ? { market: k.market, qty: 10n * U, price: 104n * U } : { market: k.market, qty: 0n }));
    const sim = simulateTrade({ buyer: b, seller: a, markets: mk(), slot: w.slot, orders });
    expect(sim.ok, sim.ok ? "" : sim.reason).toBe(true);
    w.send([trade(core(), { dex: w.dex.publicKey, buyerPortfolio: bob.portfolio, sellerPortfolio: alice.portfolio, buyer: bob.kp.publicKey, seller: alice.kp.publicKey, orders })], [alice.kp, bob.kp]).must();
    if (sim.ok) { samePortfolio(w, bob.portfolio, sim.a); samePortfolio(w, alice.portfolio, sim.b); sameMarkets(w, sim.markets); }
  });

  it("closes part and then all of a position", async () => {
    w.price(sol, 104n * U);
    w.price(btc, 49_000n * U);
    const size = async () => (await w.client.getPositions(alice.portfolio)).find((p) => p.symbol === "SOL")?.size ?? 0n;
    const had = await size();
    w.send(await w.client.closePosition({ portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL", qty: 15n * U }), [alice.kp]).must();
    expect(await size()).toBe(had - 15n * U);
    w.send(await w.client.closePosition({ portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL" }), [alice.kp]).must();
    expect(await size()).toBe(0n);
    await expect(w.client.closePosition({ portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL" })).rejects.toThrow(/no open SOL position/);
  });

  it("withdraws exactly what it says can be withdrawn", async () => {
    w.price(sol, 104n * U);
    w.price(btc, 49_000n * U);
    const token = w.tokenAccount(alice.kp.publicKey);
    const max = withdrawable(w.portfolio(alice.portfolio), mk(), w.slot);
    expect(max.amount > 0n).toBe(true);
    expect(w.send(w.withdrawAnyway(alice, token, max.amount + 1n), [alice.kp]).ok).toBe(false);
    await expect(w.client.withdraw({ portfolio: alice.portfolio, owner: alice.kp.publicKey, destToken: token, amount: max.amount + 1n })).rejects.toThrow(`at most ${max.amount} can be withdrawn now`);
    w.send(await w.client.withdraw({ portfolio: alice.portfolio, owner: alice.kp.publicKey, destToken: token }), [alice.kp]).must();
    expect(w.tokens(token)).toBe(max.amount);
    expect(withdrawable(w.portfolio(alice.portfolio), mk(), w.slot).amount).toBe(0n);
  });

  it("lets another portfolio take over a position below maintenance, at the liquidation price shown", async () => {
    w.price(sol, 104n * U);
    w.price(btc, 49_000n * U);
    await open(dave, "SOL", "long", 9n * U);
    const shown = liquidationPrice(w.portfolio(dave.portfolio), mk(), w.slot, sol.key)!;
    expect(shown < 104n * U && shown > 90n * U).toBe(true);
    w.walkPrice(sol, shown + 1n);
    expect(portfolioHealth(w.portfolio(dave.portfolio), mk(), w.slot).legs[0].takeoverAllowed).toBe(false);
    w.walkPrice(sol, shown);
    const health = portfolioHealth(w.portfolio(dave.portfolio), mk(), w.slot);
    expect([health.state, health.legs[0].takeoverAllowed]).toEqual(["takeover", true]);

    refresh(dave);
    const loser = w.portfolio(dave.portfolio), taker = w.portfolio(carol.portfolio);
    const sim = simulateTakeover({ loser, taker, markets: mk(), slot: w.slot, market: sol.key, contracts: 9n * U });
    expect(sim.ok, sim.ok ? "" : sim.reason).toBe(true);
    w.send(await w.client.takeover({ loser: dave.portfolio, takerPortfolio: carol.portfolio, taker: carol.kp.publicKey, market: sol.key, contracts: 9n * U }), [carol.kp]).must();
    if (sim.ok) {
      expect(sim.contracts > 0n && sim.fee > 0n).toBe(true);
      samePortfolio(w, dave.portfolio, sim.loser, "loser");
      samePortfolio(w, carol.portfolio, sim.taker, "taker");
      sameMarkets(w, sim.markets);
    }
  });

  it("liquidates a broke portfolio and only then", async () => {
    const eve = await w.trader(95n * U);
    w.price(sol, w.market(sol.key).markPrice);
    w.price(btc, 49_000n * U);
    await open(eve, "SOL", "long", 9n * U);
    await expect(w.client.liquidate({ portfolio: eve.portfolio })).rejects.toThrow(/can pay what it owes/);
    const early = w.send(w.liquidateAnyway(eve.portfolio));
    expect([early.ok, early.code]).toEqual([false, 116]);
    expect(explainLeanError({ [core().toBase58()]: "core" }, early.logs.split("\n")).code).toBe(116);
    w.walkPrice(sol, 85n * U);
    const p = w.portfolio(eve.portfolio);
    expect(portfolioHealth(p, mk(), w.slot).state).toBe("broke");
    expect(simulateRefresh(p, mk(), w.slot)).toMatchObject({ ok: false, code: 107 });
    const refused = w.send(await w.client.refresh({ portfolio: eve.portfolio }));
    expect([refused.ok, refused.code]).toEqual([false, 107]);
    const sim = simulateLiquidate(p, mk(), w.slot);
    expect(sim.ok, sim.ok ? "" : sim.reason).toBe(true);
    w.send(await w.client.liquidate({ portfolio: eve.portfolio })).must();
    if (sim.ok) { expect(sim.closed.length).toBe(1); samePortfolio(w, eve.portfolio, sim.portfolio); sameMarkets(w, sim.markets); }
  });

  it("pays the trading fees to the reward recipient", async () => {
    const fees = w.market(sol.key).rewardAccrued;
    expect(fees > 0n).toBe(true);
    const v = await w.client.vaultAccounts();
    w.send([claimReward(core(), { ...v, market: sol.key, auth: w.admin.publicKey, destToken: payout })], [w.admin]).must();
    expect([w.tokens(payout), w.market(sol.key).rewardAccrued]).toEqual([fees, 0n]);
  });

  it("winds down, clears, resolves, claims, pays everybody and closes", async () => {
    const everybody = async () => (await w.client.findPortfolios()).sort((a, b) => a.address.toBase58().localeCompare(b.address.toBase58()));
    // the market may have been wound down by the liquidation; else it goes stale
    w.price(btc, 49_000n * U);
    for (const m of [sol, btc]) {
      if (w.market(m.key).status !== STATUS.ACTIVE) continue;
      w.price(m, w.market(m.key).markPrice);
      expect(marketActions(w.market(m.key), w.slot).canStartWindDown).toBe(false);
      expect(w.send([startWindDown(core(), { market: m.key })]).code).toBeGreaterThan(0);
      w.warp(201n);
      expect(marketActions(w.market(m.key), w.slot).canStartWindDown).toBe(true);
      w.send([startWindDown(core(), { market: m.key })]).must();
    }
    // every position is settled and then cleared, nobody else is needed
    for (const { address, data } of await everybody()) {
      if (!data.legs.length) continue;
      // one that owes more than it has free cannot be refreshed: its broke positions are closed first
      const sim = simulateRefresh(w.portfolio(address), mk(), w.slot);
      const sent = w.send(await w.client.refresh({ portfolio: address }));
      expect([sent.ok, sent.code]).toEqual([sim.ok, sim.ok ? null : sim.code]);
      if (!sim.ok) w.send(await w.client.liquidate({ portfolio: address })).must();
      for (const leg of w.portfolio(address).legs) {
        if (leg.side === SIDE.FLAT) continue;
        expect(canClearPosition(w.market(leg.market), leg)).toBe(true);
        w.send([clearDeadLeg(core(), { market: leg.market, portfolio: address })]).must();
      }
      if (w.portfolio(address).legs.length) w.send(await w.client.refresh({ portfolio: address })).must();
    }
    for (const m of [sol, btc]) {
      expect(marketActions(w.market(m.key), w.slot).canResolve).toBe(true);
      w.send([resolveMarket(core(), { market: m.key })]).must();
      expect(w.market(m.key).status).toBe(STATUS.RESOLVED);
    }
    for (const { address, data } of await everybody()) {
      for (const leg of data.legs) {
        const m = w.market(leg.market), before = w.portfolio(address).capital;
        w.send([claimResolved(core(), { market: leg.market, portfolio: address, place: leg.index })]).must();
        expect(w.portfolio(address).capital - before).toBe(claimable(m, leg.posPnl));
      }
      expect(w.portfolio(address).legs).toEqual([]);
    }
    // everybody takes the money out and closes
    for (const who of [alice, bob, carol, dave, w.maker!.trader]) {
      const token = w.tokenAccount(who.kp.publicKey), has = w.portfolio(who.portfolio).capital;
      if (has > 0n) w.send(await w.client.withdraw({ portfolio: who.portfolio, owner: who.kp.publicKey, destToken: token }), [who.kp]).must();
      expect(w.tokens(token)).toBe(has);
      w.send(await w.client.closePortfolio({ portfolio: who.portfolio, owner: who.kp.publicKey }), [who.kp]).must();
      expect(w.exists(who.portfolio)).toBe(false);
    }
    const v = await w.client.vaultAccounts();
    for (const m of [sol, btc]) {
      const state = () => w.market(m.key);
      if (state().rewardAccrued) w.send([claimReward(core(), { ...v, market: m.key, auth: w.admin.publicKey, destToken: payout })], [w.admin]).must();
      if (state().insurance) w.send([withdrawInsurance(core(), { ...v, market: m.key, auth: w.admin.publicKey, destToken: payout, amount: state().insurance })], [w.admin]).must();
      if (state().buffer) w.send([withdrawBuffer(core(), { ...v, market: m.key, auth: w.admin.publicKey, destToken: payout, amount: state().buffer })], [w.admin]).must();
      expect(marketActions(state(), w.slot).canClose, JSON.stringify(state(), (_, x) => (typeof x === "bigint" ? `${x}` : x))).toBe(true);
      w.send([closeMarket(core(), { market: m.key, rentTo: w.admin.publicKey })], [w.admin]).must();
      expect(w.exists(m.key)).toBe(false);
    }
  });

  it("has used every Core operation", () => {
    expect([...w.coreOps].sort((a, b) => a - b)).toEqual(Object.values(IX).sort((a, b) => a - b));
  });
});
