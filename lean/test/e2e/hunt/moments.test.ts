/** Hunt E: nodes that lag, partial closes, a closing market, and small helpers. Each claim has its control beside it. */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { World, haveElfs, U, PRICE } from "../world.js";
import {
  LeanClient, companions, realizeFlatLegs, startWindDown, slotsToText, withdrawCollateral, decodeMatcherOrders, updateOracle, explainLeanError, PflOff, LegOff, SIDE,
} from "../../../src/index.js";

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
  it("E3 no liquidation price for a market that is winding down (its price cannot move any more)", async () => {
    const { w, m, alice, who } = await setup({ maxStaleness: 50n }, { impactBps: 0n });
    w.send(await w.client.openPosition({ ...who, side: "long", qty: 800n * U }), [alice.kp]).must();
    expect(await w.client.getLiquidationPrice(alice.portfolio, "SOL")).not.toBeNull(); // control: active
    w.warp(60n); w.send([startWindDown(w.programs.percolator, { market: m.key })]).must();
    const L = await w.client.getLiquidationPrice(alice.portfolio, "SOL"), moved = w.send([updateOracle(w.programs.percolator, { market: m.key, oracle: m.oracle.publicKey, price: PRICE - U })], [m.oracle]);
    console.log(`E3 status ${w.market(m.key).statusName}, a price update: ${moved.ok ? "lands" : `refused ${moved.code}`}, liquidation price shown: ${L}`);
    expect(moved.ok).toBe(false); expect(L).toBeNull();
  });
  it("E4 wrapCoreWithdraw keeps the amount of the instruction it wraps", async () => {
    const k = () => Keypair.generate().publicKey, core = withdrawCollateral(k(), { dex: k(), mint: k(), vault: k(), portfolio: k(), owner: k(), destToken: k(), amount: 5n * U });
    const h = { rec: k(), holder: k(), holderTok: k(), percolator: core.programId, custodyPda: k() } as any;
    const same = companions.wrapCoreWithdraw(k(), h, [core], 5n * U)[0]; expect(same.data.readBigUInt64LE(1)).toBe(5n * U); // control
    const other = (() => { try { return companions.wrapCoreWithdraw(k(), h, [core], 50n * U)[0].data.readBigUInt64LE(1); } catch { return 5n * U; } })();
    expect(other, "the wrapped instruction pays another amount than the one that was checked").toBe(5n * U);
  });
  it("E5 slotsToText on devnet (0.238 s a slot measured)", () => {
    const slots = 151_260n; // ten hours on devnet
    console.log("E5", slotsToText(slots), "for a wait of 10.0 h");
    expect(slotsToText(slots)).toMatch(/^(9|10)\.\d h$/);
  });
  it("E6 the limit of an order without limitPrice is not looser than the preview the user saw", async () => {
    const { w, m, alice, who } = await setup();
    const seen = await w.client.previewTrade({ portfolio: who.portfolio, symbol: "SOL", side: "long", qty: U });
    w.walkPrice(m, 110n * U); // between the look and the click
    const ixs = await w.client.openPosition({ ...who, side: "long", qty: U }), limit = decodeMatcherOrders(ixs[ixs.length - 1])![0].limit;
    console.log(`E6 shown limit ${seen.limitPrice}, signed limit ${limit}; ${w.send(ixs, [alice.kp]).ok ? "landed" : "refused"}`);
    const bound = await w.client.openPosition({ ...who, side: "long", qty: U, limitPrice: seen.limitPrice }); expect(w.send(bound, [alice.kp]).ok).toBe(false); // control: the shown limit, given, holds
    expect(limit, "signed limit against the shown one").toBeLessThanOrEqual(seen.limitPrice);
  });
  it("E7 a portfolio closed and its flat legs: realizeFlatLegs only for accounts of Core", async () => {
    const { w, alice, who } = await setup();
    w.send(await w.client.openPosition({ ...who, side: "long", qty: U }), [alice.kp]).must();
    const fake = Keypair.generate().publicKey, d = w.data(alice.portfolio); d[PflOff.headerSize + LegOff.side] = SIDE.FLAT;
    w.setData(fake, w.programs.percolator, d); expect(await realizeFlatLegs(w.connection(), fake, { percolator: w.programs.percolator })).toHaveLength(1); // control: Core's own account
    w.setData(fake, Keypair.generate().publicKey, d);
    const got = await msg(realizeFlatLegs(w.connection(), fake, { percolator: w.programs.percolator })) as any; if (typeof got !== "string") expect(w.send(got).ok, "chain").toBe(false);
    expect(typeof got === "string" || got.length === 0, "instructions for an account that is not Core's").toBe(true);
  });
  it("E8 a stranger's deposit of one unit does not keep the owner from closing the account", async () => {
    const w = new World(); w.addMarket("SOL");
    for (const gift of [0n, 1n]) { // 0 = control
      const a = await w.trader(5n * U), thief = Keypair.generate(); w.fund(thief.publicKey);
      w.send(await w.client.withdraw({ portfolio: a.portfolio, owner: a.kp.publicKey, destToken: a.token }), [a.kp]).must();
      if (gift) w.send(await w.client.deposit({ portfolio: a.portfolio, depositor: thief.publicKey, sourceToken: w.tokenAccount(thief.publicKey, gift), amount: gift }), [thief]).must();
      const r = w.send(w.client.closePortfolio({ portfolio: a.portfolio, owner: a.kp.publicKey }), [a.kp]);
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
  });
});
