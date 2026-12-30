/** The program after the audit of 25 Dec: the line at which a pool closes a seat (CloseUnder), and a close that the pool asked for (CloseWinner), in the reads and in the quickstart. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PRICE, U, asks, buy, failed, po, seated, setUp, still, type S } from "./r7-kit.js";
import { jump } from "./jump.js";
import { LeanClient, deploymentFromManifest } from "../../../src/index.js";
import { closeUnder } from "../../../src/companions/orders.js"; // a keeper's: not offered by the package
afterEach(() => { vi.unstubAllGlobals(); });
type T = Awaited<ReturnType<typeof seated>>;
describe("the price at which a pool closes a seat", () => {
  for (const kind of ["user", "verified"] as const) for (const long of [true, false]) it(`${kind} market, ${long ? "long" : "short"}: closeLine names it, CloseUnder closes at it and leaves the seat alone one before`, async () => {
    const s = setUp(kind), t = await seated(s), client = new LeanClient(s.conn, deploymentFromManifest(s.manifest)), seat = { seat: (await t.seat()).address, portfolio: t.account };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: long, qty: U, worst: long ? buy.worst : (PRICE * 97n) / 100n })).toMatchObject({ filled: true });
    const { amount } = await po.seatWithdrawable(s.conn, { ...seat, pool: s.x.keys, address: seat.seat }); // down to the margin at the pool's leverage
    s.w.send([po.fresh(s.x.keys, t.account), ...po.seatWithdraw(s.x.keys, { ...(await client.vaultAccounts()), wallet: s.me, portfolio: t.account, holds: true, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount })], [s.wallet]).must();
    const line = (await client.getLiquidationPrice(t.account, "COIN", po.closeLine))!, core = (await client.getLiquidationPrice(t.account, "COIN"))!, step = long ? 1n : -1n;
    if (kind === "user") expect((line - core) * step).toBeGreaterThan(PRICE / 100n); else expect((line - core) * step).toBeGreaterThanOrEqual(0n);
    const act = () => s.w.send([closeUnder(s.x.keys, { relayCfg: s.x.relayCfg, source: s.x.source, seats: [seat] })]).must();
    jump(s, line + step); act(); expect(t.size()).toBe(U);
    jump(s, line); act(); expect(t.size()).toBe(0n);
  });
});
describe("a close that the pool asked for", () => {
  const forced = async (/** slots since the last price of the pushers */ old = 0n): Promise<{ s: S; t: T; settle: () => void }> => {
    const s = setUp(), t = await seated(s), address = (await t.seat()).address, cfg = s.x.keys.cfg;
    expect((await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).filled).toBe(true); if (old) { still(s); s.w.warp(old); }
    const b = s.w.data(cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(cfg, s.x.keys.program, b); // the pool has lost a lot
    s.w.send([po.closeWinner(s.x.keys, { seat: address, portfolio: t.account })]).must();
    return { s, t, settle: () => s.w.send([po.fresh(s.x.keys, t.account), po.fresh(s.x.keys, s.x.keys.lpPortfolio), po.settleClose(s.x.keys, { seat: address, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]).must() };
  };
  it("the seat says so, and its owner cannot take it back for PUSH_LIFE slots", async () => {
    const { s, t } = await forced(), seat = await t.seat(), drop = () => s.w.send([po.dropClose(s.x.keys, { seat: seat.address, signer: s.me })], [s.wallet]);
    expect(seat).toMatchObject({ asked: true, forced: true }); s.w.warp(po.PUSH_LIFE); expect(drop().code).toBe(po.OERR.notYet); s.w.warp(1n); drop().must();
    expect(await t.seat()).toMatchObject({ asked: false, forced: false });
  });
  it("an order of the owner closes it before, and the seat is free; an opening is refused before it is signed", async () => {
    const { s, t } = await forced(), n = s.desk.got.length;
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "asked" }); expect(s.desk.got.slice(n).filter((g) => g.m.t === "order")).toEqual([]);
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: false, qty: po.ALL, reduceOnly: true, worst: 1n })).toMatchObject({ filled: true });
    expect(t.size()).toBe(0n); expect(await t.seat()).toMatchObject({ asked: false, forced: false });
  });
  it("the quickstart closes it with an order", async () => {
    const { s } = await forced(); expect(await failed(s.quick())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U);
  });
  it("without the servers it goes in one run too: the program takes the pool's close at once, at a price from before it", async () => {
    const { s } = await forced(); s.desk.down.add(0).add(1).add(2); expect(await failed(s.go())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U);
  });
  it("without the servers and without a price of the last 150 slots the test tool asks for all of it, says so, and takes out what is free; when it is filled, the next run takes the money out", async () => {
    const { s, t, settle } = await forced(200n); s.desk.down.add(0).add(1).add(2);
    expect(await failed(s.go())).toMatch(/^.*contracts are still open: the pool itself closes this position now.*Your money is in the trading account/); expect(asks(s)).toBe(1); expect(s.w.tokens(s.ata)).toBeGreaterThan(50n * U); expect(await t.seat()).toMatchObject({ forced: true, askQty: po.ALL });
    delete (s.w as { tick?: unknown }).tick; s.w.tick(s.x, PRICE, 20n); settle(); expect(t.size()).toBe(0n);
    expect(await failed(s.go())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U);
  });
  it("nobody fills it and the servers are away: after a minute the test tool takes it back and asks itself", async () => {
    const { s, t, settle } = await forced(); s.desk.down.add(0).add(1).add(2); s.w.tick(s.x, PRICE, po.PUSH_LIFE + 5n);
    expect(await failed(s.go())).toMatch(/contracts are still open: a close of it is asked on the chain/); expect(await t.seat()).toMatchObject({ asked: true, forced: false }); s.w.tick(s.x, PRICE, 20n); settle();
    expect(await failed(s.go())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U);
  });
});
