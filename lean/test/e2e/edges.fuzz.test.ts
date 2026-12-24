/**
 * Random accounts, and what a client shows about them held against Core itself: the most that can be withdrawn (and not one more), the
 * liquidation price (and not one before it), which positions can be cleared, and the figures after a refresh. Every probe is undone.
 * FUZZ_SEEDS changes the size.
 */
import { describe, expect, it } from "vitest";
import { Keypair, SystemProgram, type PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createInitializeMint2Instruction } from "@solana/spl-token";
import { World, haveElfs, U, PRICE, type TestMarket } from "./world.js";
import {
  MktOff, SIDE, STATUS, U64_MAX, canClearPosition, clearDeadLeg, createDexIxs, createMarketIxs, fundingCfg, liquidationPrice, marketActions, marketsOf, moveCounters, parseDex, passedMarkets,
  portfolioHealth, refreshPortfolio, simulateTrade, startWindDown, takeover, trade, updateOracle, withdrawable,
} from "../../src/index.js";

function rng(seed: number) {
  let a = seed >>> 0;
  const f = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { int: (n: number) => Math.floor(f() * n), chance: (p: number) => f() < p };
}

const SEEDS = Number(process.env.FUZZ_SEEDS ?? 5);
const seen = { withdrawn: 0, liquidated: 0, cleared: 0 }, wrong: string[] = [];

async function story(seed: number, steps: number) {
  const R = rng(seed * 7919), w = new World(), core = w.programs.percolator, dex = w.dex.publicKey;
  const [m1, m2] = [w.addMarket("A", { maxStaleness: 40n }, BigInt(10 + R.int(500)) * U), w.addMarket("B", { maxStaleness: 40n, imBps: 2000n, mmBps: 1000n }, BigInt(1 + R.int(100)) * U)];
  const alice = await w.trader(BigInt(500 + R.int(2000)) * U), bob = await w.trader(10_000n * U), carol = await w.trader(1_000_000n * U);
  const refresh = (k: PublicKey) => refreshPortfolio(core, { dex, portfolio: k, markets: marketsOf(w.portfolio(k)).map((x) => x.market) });
  const accounts: [PublicKey, PublicKey][] = [[m1.key, core], [m2.key, core], [alice.portfolio, core], [carol.portfolio, core], [w.vault, TOKEN_PROGRAM_ID], [alice.token, TOKEN_PROGRAM_ID]];
  const undone = async (f: () => void | Promise<void>) => {
    const before = accounts.map(([k]) => w.data(k));
    await f();
    accounts.forEach(([k, owner], i) => w.setData(k, owner, before[i]));
  };
  /** the first refusal of a refresh of alice and a takeover of her place in `m` by carol, with the market at `price` */
  const actAt = (m: TestMarket, price: bigint) => {
    const d = w.data(m.key), k = moveCounters(w.market(m.key), price, false, 0n);
    for (const [at, v] of [[MktOff.markPrice, price], [MktOff.kLong, k.kLong], [MktOff.kShort, k.kShort], [MktOff.lastOracleSlot, w.slot]] as const) d.writeBigUInt64LE(v, at);
    w.setData(m.key, core, d);
    const first = w.send([refresh(alice.portfolio)]);
    if (!first.ok) return first.code;
    const markets = passedMarkets([w.portfolio(alice.portfolio), w.portfolio(carol.portfolio)]).map((x) => x.market);
    if (!markets.some((x) => x.equals(m.key))) return 116;
    return w.send([takeover(core, { dex, loserPortfolio: alice.portfolio, takerPortfolio: carol.portfolio, taker: carol.kp.publicKey, markets, market: m.key, contracts: U64_MAX })], [carol.kp]).code;
  };

  for (let step = 0; step < steps; step++) {
    const at = `seed ${seed} step ${step}`, m = R.chance(0.5) ? m1 : m2;
    if (w.market(m.key).status === STATUS.ACTIVE && R.chance(0.5)) {
      const [buyer, seller] = R.chance(0.5) ? [alice, bob] : [bob, alice], ps = [w.portfolio(alice.portfolio), w.portfolio(bob.portfolio)], qty = BigInt(1 + R.int(5_000_000));
      w.send([
        ...[alice, bob].filter((x) => w.portfolio(x.portfolio).legs.length).map((x) => refresh(x.portfolio)),
        trade(core, {
          dex, buyerPortfolio: buyer.portfolio, sellerPortfolio: seller.portfolio, buyer: buyer.kp.publicKey, seller: seller.kp.publicKey,
          orders: passedMarkets(ps, [{ market: m.key, marketId: m.id }]).map((x) => ({ market: x.market, qty: x.market.equals(m.key) ? qty : 0n })),
        }),
      ], [alice.kp, bob.kp]);
    } else {
      w.warp(R.chance(0.1) ? 50n : 2n);
      for (const x of [m1, m2]) if (R.chance(0.7)) {
        const { markPrice } = w.market(x.key), move = (markPrice * 50n) / 10_000n;
        w.send([updateOracle(core, { market: x.key, oracle: x.oracle.publicKey, price: R.chance(0.5) ? markPrice + move : markPrice - move })], [x.oracle]);
      }
      if (step > steps / 2) w.send([startWindDown(core, { market: m.key })]); // refused while the price is young
      if (R.chance(0.3) && w.portfolio(alice.portfolio).legs.length) w.send([refresh(alice.portfolio)]);
    }

    const p = w.portfolio(alice.portfolio), markets = w.allMarkets();
    if (R.chance(0.3)) {
      const { amount } = withdrawable(p, markets, w.slot);
      const take = async (x: bigint) => w.send(await w.client.withdraw({ portfolio: alice.portfolio, owner: alice.kp.publicKey, destToken: alice.token, amount: x }), [alice.kp]).ok;
      await undone(async () => { expect(await take(amount + 1n), `${at}: more than ${amount} came out`).toBe(false); });
      if (amount > 0n) await undone(async () => { expect(await take(amount), `${at}: ${amount} did not come out`).toBe(true); seen.withdrawn++; });
    }
    if (p.legs.length && R.chance(0.3)) await undone(() => {
      const h = portfolioHealth(p, markets, w.slot);
      expect(w.send([refresh(alice.portfolio)]).ok, at).toBe(!h.broke);
      if (h.broke) return;
      const q = w.portfolio(alice.portfolio);
      expect([q.capital, q.totalLockedMm], at).toEqual([h.free, h.locked]);
      // kept to the end, so that one fault here does not hide the probes below
      const unpaid = h.legs.reduce((s, l) => s + l.unpaid, 0n), booked = q.legs.reduce((s, l) => s + l.posPnl, 0n);
      if (unpaid !== booked || h.free + h.locked + unpaid !== h.equity) wrong.push(`${at}: unpaid ${unpaid}, after a refresh ${booked}; equity ${h.equity}`);
    });
    for (const l of p.legs) {
      const x = l.market.equals(m1.key) ? m1 : m2, st = markets.get(l.market.toBase58())!;
      await undone(() => {
        const can = canClearPosition(st, l);
        expect(w.send([clearDeadLeg(core, { market: l.market, portfolio: alice.portfolio })]).ok, `${at}: clear`).toBe(can);
        if (can) seen.cleared++;
      });
      if (l.side === SIDE.FLAT || st.status !== STATUS.ACTIVE || !R.chance(0.3)) continue;
      const lp = liquidationPrice(p, markets, w.slot, l.market);
      if (lp === null) continue;
      await undone(() => { expect([null, 107], `${at}: at ${lp}`).toContain(actAt(x, lp)); seen.liquidated++; });
      if (lp !== st.markPrice) await undone(() => { expect(actAt(x, l.side === SIDE.LONG ? lp + 1n : lp - 1n), `${at}: one before ${lp}`).toBe(116); });
    }
  }
}

describe.skipIf(!haveElfs)("what is shown is what Core does, on random accounts", () => {
  it("withdrawable, liquidation price, clearing, health", async () => {
    for (let seed = 1; seed <= SEEDS; seed++) await story(seed, 40);
    for (const [what, n] of Object.entries(seen)) expect(n, what).toBeGreaterThan(0);
    expect(wrong.slice(0, 3), `${wrong.length} states`).toEqual([]);
  });

  it("coins of 0 to 18 decimals", () => {
    for (const decimals of [0, 2, 6, 9, 18]) {
      const w = new World(), mint = Keypair.generate(), dex = Keypair.generate();
      w.send([
        SystemProgram.createAccount({ fromPubkey: w.payer.publicKey, newAccountPubkey: mint.publicKey, lamports: 1_461_600, space: 82, programId: TOKEN_PROGRAM_ID }),
        createInitializeMint2Instruction(mint.publicKey, decimals, w.admin.publicKey, null),
        ...createDexIxs(w.programs.percolator, { dex: dex.publicKey, payer: w.payer.publicKey, mint: mint.publicKey }),
      ], [mint, dex]).must();
      expect(parseDex(w.data(dex.publicKey)).decimals).toBe(decimals);
    }
  });

  it("the premium moves with a fee and no funding, and stays with funding and no fee", async () => {
    const w = new World(), a = await w.trader(10_000n * U), b = await w.trader(10_000n * U);
    for (const [symbol, terms] of [["FEE", { tradeFeeBps: 20n, fundingCfg: 0n }], ["FUND", { tradeFeeBps: 0n, fundingCfg: fundingCfg(100n, 50n) }]] as const) {
      const m = w.addMarket(symbol, terms), ps = [w.portfolio(a.portfolio), w.portfolio(b.portfolio)];
      const orders = passedMarkets(ps, [{ market: m.key, marketId: m.id }]).map((x) => (x.market.equals(m.key) ? { market: x.market, qty: 10n * U, price: PRICE + 100_000n } : { market: x.market, qty: 0n }));
      const sim = simulateTrade({ buyer: ps[0], seller: ps[1], markets: w.allMarkets(), slot: w.slot, orders });
      w.send([trade(w.programs.percolator, { dex: w.dex.publicKey, buyerPortfolio: a.portfolio, sellerPortfolio: b.portfolio, buyer: a.kp.publicKey, seller: b.kp.publicKey, orders })], [a.kp, b.kp]).must();
      expect(sim.ok && sim.markets.get(m.key.toBase58())!.premiumEwma, symbol).toBe(w.market(m.key).premiumEwma);
    }
  });

  it("a market that never had a price can wind down when Core says so", () => {
    const w = new World(), m = Keypair.generate();
    w.send(createMarketIxs(w.programs.percolator, { dex: w.dex.publicKey, payer: w.payer.publicKey, market: m.publicKey, mint: w.mint.publicKey, oracleAuth: w.admin.publicKey, terms: w.terms({ maxStaleness: 20n }) }), [m]).must();
    for (const slots of [10n, 20n]) {
      w.warp(slots);
      const can = marketActions(w.market(m.publicKey), w.slot).canStartWindDown;
      expect(w.send([startWindDown(w.programs.percolator, { market: m.publicKey })]).ok).toBe(can);
      expect(can).toBe(slots === 20n);
    }
  });
});
