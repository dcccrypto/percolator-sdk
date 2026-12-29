/** Rows of the hunt before the public review (HUNT6: L1, L7, L8). lossBook against CloseWinner with random books; what the seat's owner is told about a wish that a stranger wrote; what the quickstart says about a gain that is still owed. */
import { afterEach, expect, it, vi } from "vitest";
import { PRICE, U, buy, companions, failed, po, seated, setUp } from "./r7-kit.js";
import { startWindDown } from "../../../src/index.js";
import { freshEq } from "../../../src/companions/risk.js";
afterEach(() => { vi.unstubAllGlobals(); });
const rnd = (n: number) => Math.floor(Math.random() * n);

it("control: lossBook = CloseWinner on 120 random books of a user market", async () => {
  const s = setUp(), t = await seated(s), from = s.w.tokenAccount(s.me, 5_000n * U), address = (await t.seat()).address, cfg = s.x.keys.cfg, prog = s.x.keys.program;
  s.w.send(await s.w.client.deposit({ portfolio: t.account, depositor: s.me, sourceToken: from, amount: 5_000n * U }), [s.wallet]).must();
  const count = [0, 0];
  for (const buys of [true, false]) {
    if (!buys) expect((await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: false, qty: po.ALL, reduceOnly: true, worst: 1n })).filled).toBe(true);
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys, qty: 40n * U, worst: buys ? buy.worst : 1n })).toMatchObject({ filled: true });
    s.w.warp(300_000n);
    const seat = s.w.data(address), book = s.w.data(cfg), lp = s.w.portfolio(s.x.keys.lpPortfolio), l = lp.legs[0], m = s.w.market(s.x.market), equity = freshEq(m, lp, s.x.market);
    for (let i = 0; i < 60; i++) {
      const b = Buffer.from(book); b.writeBigUInt64LE((equity / 5n) * BigInt(rnd(2000)) / 1000n, 392); b.writeBigUInt64LE((m.markPrice * BigInt(500 + rnd(1000))) / 1000n, 400); b.writeBigUInt64LE(s.w.slot - BigInt(rnd(2) ? rnd(300_000) : rnd(500)), 408);
      s.w.setData(cfg, prog, b); s.w.setData(address, prog, seat);
      const x = po.lossBook(b, { maxMoveBps: m.maxMoveBps, mark: m.markPrice, slot: s.w.slot, equity, position: l.sideName === "short" ? -l.rawBasis : l.rawBasis })!, r = s.w.send([po.closeWinner(s.x.keys, { seat: address, portfolio: t.account })]).must(), did = s.w.data(address)[6] === 2; expect(r.ok).toBe(true); // with nothing to do it lands and changes nothing
      expect([i, did]).toEqual([i, x.closeWinners]); count[did ? 0 : 1]++; if (!did) expect(s.w.data(address).equals(seat)).toBe(true);
      if (did) expect(s.w.data(cfg).readBigUInt64LE(392)).toBe(x.loss);
    }
    s.w.setData(cfg, prog, book); s.w.setData(address, prog, seat); s.w.tick(s.x, PRICE); s.w.tick(s.x, PRICE);
  }
  expect(Math.min(...count)).toBeGreaterThan(10);
});
it("a wish that a stranger wrote (CloseWinner) is not told as the user's own", async () => {
  const s = setUp(), t = await seated(s), address = (await t.seat()).address, cfg = s.x.keys.cfg;
  expect((await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).filled).toBe(true);
  const b = s.w.data(cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(cfg, s.x.keys.program, b); // the pool has lost a lot
  s.w.send([po.closeWinner(s.x.keys, { seat: address, portfolio: t.account })]).must();
  const r = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }) as { code: string }, said = companions.orderErrorText(r.code);
  expect(said).not.toMatch(/^You asked for a close/);
});
it("the quickstart ends with a gain that is still owed: it says so", async () => {
  const s = setUp(), t = await seated(s);
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: U })).toMatchObject({ filled: true });
  for (let i = 0, p = PRICE; i < 8; i++) { p = (p * 1005n) / 1000n; s.w.tick(s.x, p, 25n); }
  s.w.warp(s.w.market(s.x.market).maxStaleness + 10n); s.w.send([startWindDown(s.w.programs.percolator, { market: s.x.market })]).must();
  s.w.send((await companions.riskExit.buildExit(s.conn, { ...s.x.keys, holderPortfolio: t.account, holderOwner: (await t.seat()).address })).ixs).must();
  const said = await failed(s.quick()), owed = s.w.portfolio(t.account).legs[0]?.posPnl ?? 0n;
  expect(owed).toBeGreaterThan(0n); expect(said).toBe("it went through"); expect(s.lines.at(-1)).toMatch(/^a gain of [\d.]+ USDC is still owed to you: run this program again later/); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U);
});
