/** What LeanClient shows and what a refusal says, against the compiled programs. */
import { describe, expect, it } from "vitest";
import type { PublicKey } from "@solana/web3.js";
import { World, haveElfs, U, PRICE } from "../world.js";
import { closeMarket, resolveMarket, startWindDown, explainLeanError, propAmmUpdate } from "../../../src/index.js";

const gone = (w: World, key: PublicKey) => w.send([startWindDown(w.programs.percolator, { market: key }), resolveMarket(w.programs.percolator, { market: key }), closeMarket(w.programs.percolator, { market: key, rentTo: w.admin.publicKey })]);

describe.skipIf(!haveElfs)("A reads", () => {
  it("A1 control: getMarkets with all markets alive", async () => {
    const w = new World(); w.addMarket("SOL"); w.addMarket("NEW", { maxStaleness: 10n });
    expect(Object.keys(await w.client.getMarkets()).sort()).toEqual(["NEW", "SOL"]);
  });
  it("A1 a stranger closes one stale empty market: the other markets still show", async () => {
    const w = new World(); w.addMarket("SOL"); const x = w.addMarket("NEW", { maxStaleness: 10n });
    const client = w.client; w.warp(30n);
    gone(w, x.key).must(); // nobody's signature but the fee payer's
    const ms = await client.getMarkets(); expect(ms.SOL.market.markPrice).toBe(PRICE);
  });

  const setup = async () => {
    const w = new World(), m = w.addMarket("SOL", { maxStaleness: 100_000n }), alice = await w.trader(10_000n * U); await w.addMaker(1_000_000n * U);
    const order = { portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL", side: "long" as const, qty: U };
    const both = async (o = order, client = w.client) => {
      const p = await client.previewTrade(o).then((x) => (x.result.ok ? "ok" : `no ${x.result.code}`), (e) => `throws ${e.message}`);
      const s = await client.openPosition(o).then((ixs) => { const r = w.send(ixs, [alice.kp]); return r.ok ? "ok" : `no ${r.code}`; }, (e) => `throws ${e.message}`);
      return { p, s };
    };
    return { w, m, alice, order, both };
  };
  it("A3 control: preview and chain agree on a plain order", async () => { const { both } = await setup(); expect(await both()).toEqual({ p: "ok", s: "ok" }); });

  // error texts
  const kinds = (w: World) => ({ [w.programs.percolator.toBase58()]: "core" as const, [w.programs.propAmm.toBase58()]: "matcher" as const });
  const line = (w: World, logs: string) => explainLeanError(kinds(w), logs.split("\n")).line;
  it("A7 a price past the limit is told as a price, not as a bad argument", async () => {
    const { w, alice, order } = await setup(), ixs = await w.client.openPosition(order);
    w.send([propAmmUpdate(w.programs.propAmm, { ctx: w.maker!.ctx.publicKey, owner: w.maker!.trader.kp.publicKey, paused: false, halfSpreadBps: 150n, impactBps: 1n, maxFillQty: 1_000n * U })], [w.maker!.trader.kp]).must();
    const r = w.send(ixs, [alice.kp]); expect(r.ok).toBe(false);
    const l = line(w, r.logs); console.log("A7:", l); expect(l).toMatch(/price|limit/i);
  });
  it("A8 the maker has no margin left: the text does not tell the taker that its own margin is short", async () => {
    const w = new World(); w.addMarket("SOL"); const alice = await w.trader(100_000n * U); await w.addMaker(100n * U);
    await expect(w.client.openPosition({ portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL", side: "long", qty: 100n * U })).rejects.toThrow(/: the maker cannot take so much/);
    const r = w.send(await w.unjudged.openPosition({ portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL", side: "long", qty: 100n * U }), [alice.kp]); expect(r.ok).toBe(false);
    const l = line(w, r.logs); console.log("A8:", r.code, l);
    const pre = await w.client.previewTrade({ portfolio: alice.portfolio, symbol: "SOL", side: "long", qty: 100n * U }); console.log("A8 preview:", pre.result.ok ? "ok" : pre.result);
    expect(l).toMatch(/maker/i);
  });

});
