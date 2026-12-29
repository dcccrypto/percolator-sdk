/** Rows of the second hunt before the public review (HUNT7: M2, M3, L3, L4, L5): examples/quickstart.mjs run again until the money is out, and findSeats. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { PRICE, U, buy, failed, po, seated, setUp, type S } from "./r7-kit.js";
import { resolveMarket, startWindDown } from "../../../src/index.js";
afterEach(() => { vi.unstubAllGlobals(); });
const windDown = (s: S) => { s.w.warp(s.w.market(s.x.market).maxStaleness + 10n); s.w.send([startWindDown(s.w.programs.percolator, { market: s.x.market })]).must(); };
const settle = (s: S, seat: PublicKey, account: PublicKey) => s.w.send([po.fresh(s.x.keys, account), po.fresh(s.x.keys, s.x.keys.lpPortfolio), po.settleClose(s.x.keys, { seat, portfolio: account, relayCfg: s.x.relayCfg, price: s.x.source })]);

describe("run again until the money is out", () => {
  for (const away of [true, false]) it(`the close was asked on the chain by the quickstart itself, then the market winds down (servers ${away ? "away" : "back"})`, async () => {
    const s = setUp(), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    s.desk.down.add(0).add(1).add(2); expect(await failed(s.go())).toMatch(/asked on the chain/);
    windDown(s); if (!away) s.desk.down.clear();
    const said: string[] = []; for (let i = 0; i < 4; i++) { said.push(await failed(s.go())); s.w.warp(200n); }
    expect(s.w.tokens(s.ata), said.join("\n")).toBeGreaterThan(98n * U);
  });
  it("asked, and settled meanwhile", async () => {
    const s = setUp(), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }); s.desk.down.add(0).add(1).add(2);
    await failed(s.go()); s.w.tick(s.x, PRICE, 20n); settle(s, (await t.seat()).address, t.account).must();
    expect(await failed(s.go())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U);
  });
  it("a verified market: a wish that can no longer be filled (10 s) is asked again", async () => {
    const s = setUp("verified"), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }); s.desk.down.add(0).add(1).add(2);
    await failed(s.go()); const a = await t.seat(), t0 = s.w.time; s.w.warp(100n); s.w.tick(s.x, PRICE); expect(s.w.time - t0).toBeGreaterThan(10n);
    await failed(s.go()); const b = await t.seat();
    expect(b.askSlot).toBeGreaterThan(a.askSlot);
  });
  it("two servers are connected and do not answer: the money comes out, or the close is asked on the chain", async () => {
    const s = setUp(), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    s.desk.odd = (from) => from !== 0;
    const said = await failed(s.go()); expect((await t.seat()).asked).toBe(true);
  });
  it("ended, resolved and made nothing left; the market resolved with money in the seat", async () => {
    const s = setUp(), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }); s.desk.down.add(0).add(1).add(2); windDown(s);
    expect(await failed(s.go())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U);
    const r = setUp(); await seated(r); r.desk.down.add(0).add(1).add(2); windDown(r); const c = r.w.programs.percolator, market = r.x.market; r.w.send([resolveMarket(c, { market })]).must();
    expect(await failed(r.go())).toBe("it went through"); expect(r.w.tokens(r.ata)).toBe(100n * U);
  });
});

describe("every sentence is true", () => {
  it("the first transaction is refused (no SOL for the rent): the money is not said to be in a trading account", async () => {
    const s = setUp(); Object.assign(s.conn, { sendRawTransaction: async () => { throw new Error("Attempt to debit an account but found no record of a prior credit"); } });
    const said = await failed(s.quick());
    expect(s.w.tokens(s.ata)).toBe(100n * U); expect(said).not.toMatch(/Your money is in the trading account/);
  });
  it("a symbol that the manifest does not have is named", async () => {
    const s = setUp(), m = s.manifest as unknown as { markets: Record<string, unknown> }; m.markets = { OTHER: m.markets.COIN };
    const said = await failed(s.quick()); expect(said).toMatch(/COIN/);
  });
});

describe("findSeats", () => {
  it("230 seats, one odd, all found and named once", async () => {
    const s = setUp(), t = await seated(s), address = (await t.seat()).address, program = s.x.keys.program, bytes = s.w.data(address), cfg = s.w.data(s.x.keys.cfg);
    for (let i = 0; i < 229; i++) { const k = Keypair.generate().publicKey, b = Buffer.from(bytes); k.toBuffer().copy(b, 48); s.w.setData(po.deriveSeat(program, k, s.me)[0], program, b); if (i) s.w.setData(k, program, cfg); }
    const skipped: string[] = [], got = await po.findSeats(s.conn, program, s.me, (_, why) => skipped.push(why));
    expect(got).toHaveLength(229); expect(new Set(got.map((g) => g.address.toBase58())).size).toBe(229); expect(skipped).toEqual(["its pool is gone"]);
  });
});
