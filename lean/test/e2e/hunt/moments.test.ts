/** Nodes that lag, partial closes, a closing market and small helpers. Each claim has its control beside it. */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { World, haveElfs, U, PRICE } from "../world.js";
import {
  LeanClient, startWindDown, explainLeanError,
} from "../../../src/index.js";
import { decodeMatcherOrders } from "../../orders.js";

/** `Connection` whose answers for `keys` are those of the moment `freeze` was called; a real node may be behind another one */
function lagging(w: World, keys: PublicKey[]) {
  const c = w.connection(), old = new Map(keys.map((k) => [k.toBase58(), w.data(k)]));
  const fix = (k: PublicKey, i: any) => (i && old.has(k.toBase58()) ? { ...i, data: old.get(k.toBase58()) } : i);
  return { ...c, getAccountInfo: async (k: PublicKey, o: any) => fix(k, await c.getAccountInfo(k, o)), getMultipleAccountsInfo: async (ks: PublicKey[], o: any) => (await c.getMultipleAccountsInfo(ks, o)).map((i, n) => fix(ks[n], i)) } as unknown as Connection;
}
async function setup(over = {}, makerOver = {}) {
  const w = new World(), m = w.addMarket("SOL", { maxStaleness: 100_000n, ...over }), alice = await w.trader(10_000n * U);
  await w.addMaker(1_000_000n * U, makerOver);
  return { w, m, alice, who: { portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL" } };
}
const msg = (p: Promise<unknown>) => p.then((x) => x, (e: Error) => `throws: ${e.message}`);

describe.skipIf(!haveElfs)("E", () => {
  it("E1 close all on a position larger than the maker's fill size: the caller is told that a part stays", async () => {
    const { w, alice, who } = await setup({}, { maxFillQty: 10n * U });
    for (let i = 0; i < 3; i++) w.send(await w.client.openPosition({ ...who, side: "long", qty: 10n * U }), [alice.kp]).must();
    const got = await w.client.closePosition(who).then((ixs) => ixs, (e: Error) => e);
    if (got instanceof Error) return; // told
    w.send(got, [alice.kp]).must();
    const left = w.portfolio(alice.portfolio).legs.find((l) => l.side !== 0)?.rawBasis ?? 0n;
    console.log(`E1 asked for ${decodeMatcherOrders(got[got.length - 1])![0].qty}, closed ${30n * U - left}, left ${left}`);
    expect(left).toBe(0n);
  });
  it("E2 markets from a node that has not seen the trade yet: the position is not shown as nothing", async () => {
    const { w, m, alice, who } = await setup();
    const behind = lagging(w, [m.key]);
    w.send(await w.client.openPosition({ ...who, side: "long", qty: 10n * U }), [alice.kp]).must();
    const good = (await w.client.getPositions(alice.portfolio))[0];
    expect([good.size, good.closeSize]).toEqual([10n * U, 10n * U]); // control
    const c = new LeanClient(behind, w.deployment()), x = await msg(c.getPositions(alice.portfolio)) as any, h = await msg(c.getHealth(alice.portfolio)) as any, cl = await msg(c.closePosition(who));
    console.log("E2 positions:", typeof x === "string" ? x : `size ${x[0].size}, closable ${x[0].closeSize}`, "| health:", typeof h === "string" ? h : `${h.state}, size ${h.legs[0].size}, mm ${h.maintenanceMargin}`, "| close:", typeof cl === "string" ? cl : "built");
    expect(typeof x === "string" || x[0].size === 10n * U, "size").toBe(true);
    expect(String(cl)).not.toMatch(/too small to trade/);
  });
  it("E6 an order made from the preview holds the limit that the user saw", async () => {
    const { w, m, alice, who } = await setup();
    const seen = await w.client.previewTrade({ portfolio: who.portfolio, symbol: "SOL", side: "long", qty: U });
    w.walkPrice(m, 110n * U); // between the look and the click
    await expect(w.client.openPosition({ ...seen, taker: alice.kp.publicKey })).rejects.toThrow(/would refuse this order now: limitPrice/);
    const ixs = await w.unjudged.openPosition({ ...seen, taker: alice.kp.publicKey });
    expect(decodeMatcherOrders(ixs[ixs.length - 1])![0].limit).toBe(seen.limitPrice);
    expect(w.send(ixs, [alice.kp]).ok, "above the limit").toBe(false);
  });
  it("E8 a stranger's deposit of one unit does not keep the owner from closing the account", async () => {
    const w = new World(); w.addMarket("SOL");
    for (const gift of [0n, 1n]) { // 0 = control
      const a = await w.trader(5n * U), thief = Keypair.generate(); w.fund(thief.publicKey);
      w.send(await w.client.withdraw({ portfolio: a.portfolio, owner: a.kp.publicKey, destToken: a.token }), [a.kp]).must();
      if (gift) w.send(await w.client.deposit({ portfolio: a.portfolio, depositor: thief.publicKey, sourceToken: w.tokenAccount(thief.publicKey, gift), amount: gift }), [thief]).must();
      const r = w.send(await w.client.closePortfolio({ portfolio: a.portfolio, owner: a.kp.publicKey, destToken: a.token }), [a.kp]);
      if (gift) console.log(`E8 ${r.ok ? "closed" : explainLeanError({ [w.programs.percolator.toBase58()]: "core" }, r.logs.split("\n")).line}`);
      expect(r.ok, gift ? "after a stranger's one unit" : "control").toBe(true);
    }
  });
  it("E9 amounts outside u64 are refused, not wrapped", async () => {
    const { w, alice } = await setup();
    for (const amount of [-1n, 1n << 64n]) await expect(w.client.deposit({ portfolio: alice.portfolio, depositor: alice.kp.publicKey, sourceToken: alice.token, amount })).rejects.toThrow();
    for (const amount of [-1n, 1n << 64n]) await expect(w.client.withdraw({ portfolio: alice.portfolio, owner: alice.kp.publicKey, destToken: alice.token, amount })).rejects.toThrow();
  });
  it("E10 a close refused because ANOTHER market's price is old: the text names that, not the market that was asked for", async () => {
    const w = new World(); w.addMarket("SOL", { maxStaleness: 100_000n }); const b = w.addMarket("OLD", { maxStaleness: 50n }); await w.addMaker(1_000_000n * U);
    const a = await w.trader(10_000n * U), who = { portfolio: a.portfolio, taker: a.kp.publicKey, symbol: "SOL" };
    for (const symbol of ["SOL", "OLD"]) w.send(await w.client.openPosition({ ...who, symbol, side: "long", qty: U }), [a.kp]).must();
    expect(w.svm && (await w.client.previewTrade({ portfolio: a.portfolio, symbol: "SOL", side: "short", qty: U })).result.ok).toBe(true); // control
    w.warp(60n); w.price(w.markets[0], PRICE);
    const pre = await w.client.previewTrade({ portfolio: a.portfolio, symbol: "SOL", side: "short", qty: U }), r = w.send(await w.client.closePosition(who), [a.kp]);
    const text = explainLeanError({ [w.programs.percolator.toBase58()]: "core" }, r.logs.split("\n")).line;
    console.log(`E10 SOL has a new price; close SOL: ${r.ok ? "landed" : `refused ${r.code}`}: "${text}"; preview ${pre.result.ok ? "ok" : `${pre.result.code}, market ${pre.result.market?.toBase58() ?? "not said"}`}`);
    // the way out: anybody may wind the dead market down
    const out = w.send([startWindDown(w.programs.percolator, { market: b.key }), ...(await w.client.closePosition(who))], [a.kp]); console.log(`E10 after StartWindDown of the dead market: ${out.ok ? "closed" : out.code}`);
    expect(r.ok || (!pre.result.ok && !!pre.result.market?.equals(b.key))).toBe(true);
    // two of them: the one with the lower number is named, and after it is gone the other
    const w2 = new World(); w2.addMarket("SOL", { maxStaleness: 100_000n }); const olds = [w2.addMarket("X", { maxStaleness: 50n }), w2.addMarket("Y", { maxStaleness: 50n })]; await w2.addMaker(1_000_000n * U);
    const c = await w2.trader(10_000n * U), at = { portfolio: c.portfolio, taker: c.kp.publicKey, side: "long" as const, qty: U };
    for (const symbol of ["SOL", "Y", "X"]) w2.send(await w2.client.openPosition({ ...at, symbol }), [c.kp]).must();
    w2.warp(60n); w2.price(w2.markets[0], PRICE);
    for (const m of olds) {
      const { result } = await w2.client.previewTrade({ ...at, symbol: "SOL", side: "short" });
      expect(!result.ok && result.market?.toBase58()).toBe(m.key.toBase58()); w2.send([startWindDown(w2.programs.percolator, { market: m.key })]).must();
    }
  });
});
