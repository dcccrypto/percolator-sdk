/** LeanClient shows and builds on an account only when the programs would take it, and never stands in the way of somebody who leaves. */
import { describe, expect, it } from "vitest";
import { Keypair, type Connection, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { World, haveElfs, U, PRICE, type TestMarket, type Trader } from "./world.js";
import {
  LeanClient, LegOff, MAX_PRICE, MktOff, PflOff, SIDE, STATUS, buildLegacyTx, closeMarket, discoverPortfolios, legacySize, loadMarkets,
  passedMarkets, resolveMarket, setPortfolioMatcher, startWindDown, trade, type LeanMarketRef,
} from "../../src/index.js";
import { SystemInstruction } from "@solana/web3.js";
import { decodeMatcherOrders } from "../orders.js";

const key = () => Keypair.generate().publicKey;
const patched = (w: World, address: PublicKey, f: (d: Buffer) => void) => { const d = w.data(address); f(d); w.setData(address, w.programs.percolator, d); };
/** the client with other words in the manifest about SOL */
const manifest = (w: World, over: Partial<LeanMarketRef>) => { const d = w.deployment(); return new LeanClient(w.connection(), { ...d, markets: { ...d.markets, SOL: { ...d.markets.SOL, ...over } } }); };
/** the user's own transaction: he pays, and nothing helps with its size */
const sendAs = (w: World, who: Trader, ixs: TransactionInstruction[]) => {
  const tx = buildLegacyTx(ixs, { payer: who.kp.publicKey, blockhash: w.svm.latestBlockhash() });
  tx.sign(who.kp);
  return w.sendSigned(tx);
};

async function trading() {
  const w = new World(), sol = w.addMarket("SOL"), alice = await w.trader(10_000n * U), maker = await w.addMaker(1_000_000n * U);
  return { w, sol, alice, maker, order: { portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL", side: "long" as const, qty: U } };
}

describe.skipIf(!haveElfs)("the maker's settings", () => {
  it("a copy of them in a stranger's account gives no price", async () => {
    const { w, maker, order } = await trading(), copy = key();
    w.setData(copy, key(), w.data(maker.ctx.publicKey));
    const client = new LeanClient(w.connection(), { ...w.deployment(), maker: { portfolio: maker.trader.portfolio, ctx: copy } });
    await expect(client.getMakerCtx()).rejects.toThrow(/not an account of this deployment's PropAmm/);
    // and at the address that the maker's portfolio names
    w.setData(maker.ctx.publicKey, key(), w.data(maker.ctx.publicKey));
    for (const f of [() => w.client.getMakerCtx(), () => w.client.previewTrade(order), () => w.client.openPosition(order)]) await expect(f()).rejects.toThrow(/not an account of this deployment's PropAmm/);
  });
  it("settings that the maker's portfolio does not use give none: Core refuses the trade", async () => {
    const { w, alice, maker, order } = await trading(), before = await w.client.openPosition(order);
    w.send([setPortfolioMatcher(w.programs.percolator, { portfolio: maker.trader.portfolio, owner: maker.trader.kp.publicKey, matcherCtx: null })], [maker.trader.kp]).must();
    expect(sendAs(w, alice, before).ok).toBe(false);
    await expect(w.client.previewTrade(order)).rejects.toThrow(/does not take orders through the settings/);
  });
});

describe.skipIf(!haveElfs)("portfolios and markets", () => {
  it("realizeFlat builds nothing for a portfolio that is not of this Core and dex", async () => {
    const { w, sol, alice } = await trading(), fake = key(), core = w.programs.percolator;
    patched(w, alice.portfolio, (d) => {
      const o = PflOff.headerSize; d[o] = 1; d[o + LegOff.side] = SIDE.FLAT; d.writeBigUInt64LE(sol.id, o + LegOff.marketId); sol.key.toBuffer().copy(d, o + LegOff.market); d.writeBigUInt64LE(50n * U, o + LegOff.posPnl);
    });
    expect((await w.client.realizeFlat({ portfolio: alice.portfolio })).length).toBe(1);
    w.setData(fake, key(), w.data(alice.portfolio));
    await expect(w.client.realizeFlat({ portfolio: fake })).rejects.toThrow(/not an account of this deployment/);
    w.setData(fake, core, w.data(alice.portfolio)); patched(w, fake, (d) => key().toBuffer().copy(d, 8));
    await expect(w.client.realizeFlat({ portfolio: fake })).rejects.toThrow(/dex/);
    expect(await w.client.realizeFlat({ portfolio: key() })).toEqual([]);
  });
  it("a market made again at the same address is not shown under the old name", async () => {
    const w = new World(), kp = Keypair.generate(), core = w.programs.percolator, old = w.addMarket("SOL", { maxStaleness: 10n }, PRICE, kp), client = w.client, alice = await w.trader(1_000n * U);
    w.warp(30n);
    w.send([startWindDown(core, { market: old.key }), resolveMarket(core, { market: old.key }), closeMarket(core, { market: old.key, rentTo: w.admin.publicKey })]).must();
    w.addMarket("NEW", {}, PRICE, kp);
    for (const f of [() => client.getMarket("SOL"), () => client.getMarkets(), () => client.getLiquidationPrice(alice.portfolio, "SOL")]) await expect(f()).rejects.toThrow(/closed and made again/);
  });
  it("with an old manifest a position in the new market is seen as market#<id>, and its money can be taken out", async () => {
    const { w, sol, alice, order } = await trading(), old = manifest(w, { marketId: 77n });
    w.send(await w.client.openPosition(order), [alice.kp]).must();
    expect((await w.client.getPositions(alice.portfolio)).map((x) => x.symbol)).toEqual(["SOL"]);
    expect((await old.getPositions(alice.portfolio)).map((x) => x.symbol)).toEqual([`market#${sol.id}`]);
    expect((await old.getHealth(alice.portfolio)).legs.length).toBe(1);
    w.send(await old.withdraw({ portfolio: alice.portfolio, owner: alice.kp.publicKey, destToken: alice.token }), [alice.kp]).must();
  });
  it("a position in a market that winds down or has an old price is still shown, and can be refreshed", async () => {
    const { w, sol, alice, order } = await trading();
    w.send(await w.client.openPosition(order), [alice.kp]).must();
    w.warp(1_000n);
    for (const status of [STATUS.ACTIVE, STATUS.WINDDOWN]) {
      patched(w, sol.key, (d) => { d[MktOff.status] = status; });
      expect((await w.client.getPositions(alice.portfolio)).length, `status ${status}`).toBe(1);
      expect((await w.client.getHealth(alice.portfolio)).legs[0].status).toBe(status);
      w.send(await w.client.refresh({ portfolio: alice.portfolio })).must();
    }
  });
  it("an RPC that answers for fewer markets than asked is an error, not a shorter list", async () => {
    const w = new World(), a = w.addMarket("A"), b = w.addMarket("B"), real = w.connection(), k = { core: w.programs.percolator, dex: w.dex.publicKey };
    const short = { getMultipleAccountsInfo: async (keys: PublicKey[]) => (await real.getMultipleAccountsInfo(keys)).slice(0, 1) } as unknown as Connection;
    const both = [{ market: a.key }, { market: b.key }];
    await expect(loadMarkets(short, k, both)).rejects.toThrow(/answered 1 of 3/);
    expect((await loadMarkets(real, k, [...both, { market: a.key }])).size).toBe(2);
    await expect(loadMarkets(real, { ...k, dex: key() }, both)).rejects.toThrow(/another dex/);
    await expect(loadMarkets(real, k, [{ market: a.key, marketId: b.id }])).rejects.toThrow(/closed and made again/);
  });
  it("a scan does not list what the RPC should have left out", async () => {
    const { w, alice } = await trading(), core = w.programs.percolator, real = w.connection();
    const listing = (over: { owner?: PublicKey }) => ({ getProgramAccounts: async () => [{ pubkey: alice.portfolio, account: { owner: core, data: w.data(alice.portfolio), ...over } }] }) as unknown as Connection;
    expect((await discoverPortfolios(real, core, { owner: alice.kp.publicKey })).map((x) => x.address)).toEqual([alice.portfolio]);
    await expect(discoverPortfolios(listing({ owner: key() }), core)).rejects.toThrow(/not an account of this deployment/);
    await expect(discoverPortfolios(listing({}), core, { owner: key() })).rejects.toThrow(/another owner/);
    await expect(discoverPortfolios(listing({}), core, { dex: key() })).rejects.toThrow(/another dex/);
  });
});

describe.skipIf(!haveElfs)("a trade between portfolios with many markets", () => {
  /** maker with places in the first 8 markets, taker in the last `n`, each against somebody else */
  async function wide(n: number) {
    const w = new World(), ms = Array.from({ length: 8 + n }, (_, i) => w.addMarket(`M${i}`)), maker = (await w.addMaker(1_000_000n * U)).trader, taker = await w.trader(1_000_000n * U);
    const fill = async (who: Trader, list: TestMarket[]) => {
      const other = await w.trader(1_000_000n * U);
      for (const m of list) w.send([trade(w.programs.percolator, {
        dex: w.dex.publicKey, buyerPortfolio: who.portfolio, sellerPortfolio: other.portfolio, buyer: who.kp.publicKey, seller: other.kp.publicKey,
        orders: passedMarkets([w.portfolio(who.portfolio), w.portfolio(other.portfolio)], [{ market: m.key, marketId: m.id }]).map((x) => ({ market: x.market, qty: x.market.equals(m.key) ? U : 0n })),
      })], [who.kp, other.kp]).must();
    };
    await fill(maker, ms.slice(0, 8));
    await fill(taker, ms.slice(8));
    return { w, ms, taker, maker, order: { portfolio: taker.portfolio, taker: taker.kp.publicKey, symbol: "M0", side: "long" as const, qty: U } };
  }
  const bytes = (w: World, ixs: TransactionInstruction[], payer: Keypair, signers: Keypair[]) => {
    const tx = buildLegacyTx(ixs, { payer: payer.publicKey, blockhash: w.svm.latestBlockhash() });
    tx.sign(payer, ...signers);
    return tx.serialize().length;
  };
  it("14 markets: it is built with both refreshes and fits; with somebody else paying, without them it lands", async () => {
    const { w, taker, order } = await wide(6), own = await w.client.openPosition(order);
    expect([own.length, bytes(w, own, taker.kp, [])]).toEqual([3, legacySize(own, taker.kp.publicKey)]);
    const ixs = await w.client.openPosition({ ...order, refresh: false });
    expect(bytes(w, ixs, w.payer, [taker.kp])).toBeLessThanOrEqual(1232);
    w.send(ixs, [taker.kp]).must();
    expect(w.portfolio(taker.portfolio).legs.length).toBe(7);
  });
  it("15 markets with new prices on both sides: built with both refreshes, and it lands", async () => {
    const { w, ms, taker, order } = await wide(7);
    for (const i of [1, 9]) w.price(ms[i], PRICE + PRICE / 200n);
    const ixs = await w.client.openPosition(order);
    expect([ixs.length, bytes(w, ixs, taker.kp, [])]).toEqual([3, legacySize(ixs, taker.kp.publicKey)]);
    sendAs(w, taker, ixs).must();
  });
  it("16 markets, no place free: it can be built, and the program's refusal is the one that the preview gives", async () => {
    const { w, taker, order } = await wide(8);
    await expect(w.client.openPosition(order)).rejects.toThrow(/would refuse this order now: noFreePlace/);
    await expect(w.unjudged.openPosition(order)).rejects.toThrow(/transaction of \d+ bytes, 1232 fit.*refresh\(\) of both/);
    const ixs = await w.unjudged.openPosition({ ...order, refresh: false });
    expect(bytes(w, ixs, taker.kp, [])).toBeLessThanOrEqual(1232);
    expect(sendAs(w, taker, ixs)).toMatchObject({ ok: false, code: null });
    expect((await w.client.previewTrade(order)).result).toMatchObject({ ok: false, code: null, reason: "noFreePlace" });
  });
});

describe.skipIf(!haveElfs)("what the trade is refused for", () => {
  it("a price of a few units: the limit is never worse than what was agreed to", async () => {
    const w = new World(); w.addMarket("MICRO", {}, 50n);
    await w.addMaker(1_000_000n * U, { halfSpreadBps: 0n, impactBps: 0n });
    const alice = await w.trader(1_000n * U), limit = async (side: "long" | "short", maxSlippageBps?: bigint) => (await w.client.previewTrade({ portfolio: alice.portfolio, symbol: "MICRO", side, qty: U, maxSlippageBps })).limitPrice;
    expect([await limit("long"), await limit("short"), await limit("long", 0n), await limit("short", 0n), await limit("short", 10_000n)]).toEqual([50n, 50n, 50n, 50n, 1n]);
  });
  it("the default limit of a buy is not above the highest price there is", async () => {
    const { w, sol, order } = await trading();
    patched(w, sol.key, (d) => { d.writeBigUInt64LE(MAX_PRICE - MAX_PRICE / 200n, MktOff.markPrice); });
    expect(decodeMatcherOrders((await w.client.openPosition({ ...order, qty: 1n })).at(-1)!)![0].limit).toBe(MAX_PRICE);
  });
  it("a taker who is broke: the refresh is what Core refuses, so the preview says 107", async () => {
    const { w, sol, alice, order } = await trading();
    w.send(await w.client.openPosition({ ...order, qty: 500n * U }), [alice.kp]).must();
    w.walkPrice(sol, 80n * U);
    const p = await w.client.previewTrade({ ...order, side: "short", qty: 100n * U });
    expect(p.result).toMatchObject({ ok: false, code: 107 });
    expect(w.send(await w.unjudged.openPosition({ ...order, side: "short", qty: 100n * U }), [alice.kp])).toMatchObject({ ok: false, code: 107 });
  });
});

/** a place of a closed position that still holds a gain, written into the portfolio */
const flatPlace = (w: World, portfolio: PublicKey, m: { key: PublicKey; id: bigint }, gain = 50n * U) => patched(w, portfolio, (d) => {
  const o = PflOff.headerSize; d[o] = 1; d[o + LegOff.side] = SIDE.FLAT; d.writeBigUInt64LE(m.id, o + LegOff.marketId); m.key.toBuffer().copy(d, o + LegOff.market); d.writeBigUInt64LE(gain, o + LegOff.posPnl);
});

describe.skipIf(!haveElfs)("what the client refuses on its own", () => {
  it("a symbol that the manifest does not have is named", async () => {
    const { w } = await trading();
    await expect(w.client.getMarket("NOPE")).rejects.toThrow(/unknown market symbol "NOPE"/);
  });
  it("a portfolio that does not exist is said to be not found", async () => {
    const { w } = await trading();
    await expect(w.client.requirePortfolio(key())).rejects.toThrow(/portfolio .* not found/);
  });
  it("marketsFor refuses a portfolio that was read at another moment than its markets", async () => {
    const { w, alice, order } = await trading();
    w.send(await w.client.openPosition(order), [alice.kp]).must();
    const p = w.portfolio(alice.portfolio);
    await expect(w.client.marketsFor([{ ...p, legs: p.legs.map((l) => ({ ...l, marketId: 99n })) }])).rejects.toThrow(/do not fit together/);
  });
  it("marketsFor does not leave out a market that was asked for by address", async () => {
    const { w } = await trading();
    await expect(w.client.marketsFor([], [key()])).rejects.toThrow(/account not found/);
  });
  it("a closed market is not among the markets", async () => {
    const w = new World(), core = w.programs.percolator; w.addMarket("A"); const b = w.addMarket("B", { maxStaleness: 10n });
    w.warp(30n);
    w.send([startWindDown(core, { market: b.key }), resolveMarket(core, { market: b.key }), closeMarket(core, { market: b.key, rentTo: w.admin.publicKey })]).must();
    expect(Object.keys(await w.client.getMarkets())).toEqual(["A"]);
  });
  it("a place without a position is not shown as one", async () => {
    const { w, sol, alice } = await trading();
    flatPlace(w, alice.portfolio, sol);
    expect(await w.client.getPositions(alice.portfolio)).toEqual([]);
  });
  it("the close size of a position on a cut side is what its own side allows", async () => {
    const { w, sol, alice, order } = await trading();
    w.send(await w.client.openPosition({ ...order, qty: 50n * U }), [alice.kp]).must();
    patched(w, sol.key, (d) => { d.writeBigUInt64LE(25n * U, MktOff.oiLong); });
    expect((await w.client.getPositions(alice.portfolio)).map((x) => [x.size, x.closeSize])).toEqual([[25n * U, 25n * U]]);
  });
  it("a deployment without a PropAmm says so, and one without a maker too", async () => {
    const { w, order } = await trading(), d = w.deployment();
    await expect(new LeanClient(w.connection(), { ...d, programs: { ...d.programs, propAmm: null } }).openPosition(order)).rejects.toThrow(/no PropAmm/);
    const none = new LeanClient(w.connection(), { ...d, maker: null });
    await expect(none.openPosition(order)).rejects.toThrow(/no maker for SOL/);
    await expect(none.getMakerCtx()).rejects.toThrow(/deployment has no maker/);
  });
  it("a slippage outside 0 to 10000 bps", async () => {
    const { w, order } = await trading();
    for (const maxSlippageBps of [-1n, 10_001n]) await expect(w.client.previewTrade({ ...order, maxSlippageBps })).rejects.toThrow(/maxSlippageBps/);
  });
  it("a quantity of 0 or less", async () => {
    const { w, order } = await trading();
    for (const qty of [0n, -1n]) await expect(w.client.openPosition({ ...order, qty })).rejects.toThrow(/qty must be above 0/);
  });
  it("a market whose price is old: no order is built (106)", async () => {
    const { w, order } = await trading();
    w.warp(1_000n);
    await expect(w.client.openPosition(order)).rejects.toMatchObject({ code: 106 });
  });
  it("nothing is free: withdraw says so instead of building a withdrawal of 0", async () => {
    const { w } = await trading(), poor = await w.trader(0n);
    await expect(w.client.withdraw({ portfolio: poor.portfolio, owner: poor.kp.publicKey, destToken: poor.token })).rejects.toThrow(/nothing can be withdrawn: nothing is free/);
  });
  it("a withdrawal is not given the markets of places without a position", async () => {
    const { w, sol, alice } = await trading();
    flatPlace(w, alice.portfolio, sol, 0n);
    expect((await w.client.withdraw({ portfolio: alice.portfolio, owner: alice.kp.publicKey, destToken: alice.token, amount: 1n })).at(-1)!.keys.length).toBe(7);
  });
  it("an account with a place in a market is not closed", async () => {
    const { w, alice, order } = await trading();
    w.send(await w.client.openPosition(order), [alice.kp]).must();
    await expect(w.client.closePortfolio({ portfolio: alice.portfolio, owner: alice.kp.publicKey, destToken: alice.token })).rejects.toThrow(/still has places in 1 market/);
  });
  it("an account with money is not closed without a place for the money", async () => {
    const { w, alice } = await trading();
    await expect(w.client.closePortfolio({ portfolio: alice.portfolio, owner: alice.kp.publicKey })).rejects.toThrow(/name destToken/);
  });
  it("a place without a position is nothing to close", async () => {
    const { w, sol, alice, order } = await trading();
    flatPlace(w, alice.portfolio, sol);
    await expect(w.client.closePosition(order)).rejects.toThrow(/no open SOL position/);
  });
  it("a position that no trade can reduce is said to be too small", async () => {
    const { w, sol, alice, order } = await trading();
    w.send(await w.client.openPosition(order), [alice.kp]).must();
    patched(w, sol.key, (d) => { d.writeBigUInt64LE(0n, MktOff.oiLong); });
    await expect(w.client.closePosition(order)).rejects.toThrow(/too small to trade/);
  });
  it("a claim in a market in which the portfolio has no place", async () => {
    const { w, sol, alice } = await trading();
    await expect(w.client.claimResolved({ portfolio: alice.portfolio, market: sol.key })).rejects.toThrow(/no place in that market/);
  });
  it("realizeFlat builds nothing while every place holds a position", async () => {
    const { w, alice, order } = await trading();
    w.send(await w.client.openPosition(order), [alice.kp]).must();
    expect(await w.client.realizeFlat({ portfolio: alice.portfolio })).toEqual([]);
  });
  it("a takeover is given the markets of both portfolios", async () => {
    const { w, sol, alice } = await trading(), other = w.addMarket("B"), bob = await w.trader(1_000n * U);
    flatPlace(w, alice.portfolio, sol); flatPlace(w, bob.portfolio, other);
    const ix = (await w.client.takeover({ loser: alice.portfolio, takerPortfolio: bob.portfolio, taker: bob.kp.publicKey, market: sol.key, contracts: 1n })).at(-1)!;
    expect(ix.keys.slice(4).map((k) => k.pubkey.toBase58())).toEqual([sol.key, other.key].map(String));
  });
  it("the rent that the caller names is the rent of the new account", async () => {
    const { w, alice } = await trading();
    const [make] = await w.client.createPortfolio({ owner: alice.kp.publicKey, portfolio: key(), rentLamports: 123_456 });
    expect(SystemInstruction.decodeCreateAccount(make).lamports).toBe(123_456);
  });
  it("a preview says whose account is refused: the taker's", async () => {
    const { w, order } = await trading(), small = await w.trader(100n * U);
    const p = await w.client.previewTrade({ ...order, portfolio: small.portfolio, qty: 50n * U });
    expect(p.result).toMatchObject({ ok: false, code: 107, reason: expect.stringMatching(/\(taker\)$/) });
  });
  for (const who of ["taker", "maker"] as const) it(`a preview says whose refresh is refused: the ${who}'s`, async () => {
    const w = new World(), sol = w.addMarket("SOL"), alice = await w.trader((who === "taker" ? 200n : 10_000n) * U), maker = await w.addMaker((who === "maker" ? 200n : 1_000_000n) * U);
    const order = { portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL", side: "long" as const, qty: 15n * U };
    w.send(await w.client.openPosition(order), [alice.kp]).must();
    w.walkPrice(sol, (who === "taker" ? 80n : 120n) * U);
    expect((await w.client.previewTrade(order)).result, maker.ctx.publicKey.toBase58()).toMatchObject({ ok: false, code: 107, reason: expect.stringContaining(`(${who})`) });
  });
  it("a portfolio that was not asked for is not in the snapshot", async () => {
    const { w, alice } = await trading(), s = await w.client.snapshot([alice.portfolio]);
    expect(() => s.portfolio(key())).toThrow(/was not read/);
  });
  it("a place in a market that is not there: the node's answers do not fit together", async () => {
    const { w, alice } = await trading();
    flatPlace(w, alice.portfolio, { key: key(), id: 9n });
    await expect(w.client.getPositions(alice.portfolio)).rejects.toThrow(/do not fit together/);
  });
  it("a node that is behind for two reads is read again, not given up on", async () => {
    const { w, sol, alice, order } = await trading(), before = w.data(sol.key);
    w.send(await w.client.openPosition(order), [alice.kp]).must();
    const real = w.connection(), many = real.getMultipleAccountsInfo.bind(real); let n = 0;
    const lagging = Object.assign(real, { getMultipleAccountsInfo: async (ks: PublicKey[]) => {
      const out = await many(ks); n++;
      return n === 2 || n === 3 ? out.map((a, i) => (a && ks[i].equals(sol.key) ? { ...a, data: before } : a)) : out;
    } });
    expect((await new LeanClient(lagging, w.deployment()).getPositions(alice.portfolio)).length).toBe(1);
  });
  it("more markets than one call of the node takes are all read", async () => {
    const { w, sol } = await trading(), data = w.data(sol.key), copies = Array.from({ length: 150 }, key);
    for (const k of copies) w.setData(k, w.programs.percolator, data);
    expect((await loadMarkets(w.connection(), { core: w.programs.percolator, dex: w.dex.publicKey }, copies.map((market) => ({ market })))).size).toBe(150);
  });
});
