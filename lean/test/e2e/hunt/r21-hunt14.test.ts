/** HUNT14 : strangers, late landings and both controllers; whose price limit holds; a wish on an empty seat. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { PRICE, U, buy, failed, po, seated, setUp, type S } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); });
const CRUMB = 100n;
const hurt = (s: S) => { const d = s.w.data(s.x.keys.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(s.x.keys.cfg, s.x.keys.program, d); };
const world = async (long = true) => {
  const s = setUp(), t = await seated(s), k = s.x.keys, other = Keypair.generate(), theirsKp = Keypair.generate(), theirs = theirsKp.publicKey; s.w.fund(other.publicKey);
  s.w.send([...po.newSeatIxs(k, { wallet: other.publicKey, portfolio: theirs }), ...await s.w.client.deposit({ portfolio: theirs, depositor: other.publicKey, sourceToken: s.w.tokenAccount(other.publicKey, 1000n * U), amount: 1000n * U })], [other, theirsKp]).must();
  const lim = (b: boolean) => (PRICE * (b ? 103n : 97n)) / 100n;
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: long, qty: buy.qty, worst: lim(long) })).toMatchObject({ filled: true });
  expect(await t.servers.send(s.conn, { wallet: other.publicKey, key: other, buys: !long, qty: buy.qty - CRUMB, worst: lim(!long) })).toMatchObject({ filled: true });
  const seat = po.deriveSeat(k.program, k.cfg, s.me)[0], theirSeat = po.deriveSeat(k.program, k.cfg, other.publicKey)[0];
  const at = (me = true) => po.parseSeat(k, me ? s.me : other.publicKey, me ? seat : theirSeat, { owner: k.program, data: s.w.data(me ? seat : theirSeat) });
  const mark = () => { hurt(s); return s.w.send([po.closeWinner(k, { seat, portfolio: t.account })]); };
  const settle = (me = true) => { const p = me ? t.account : theirs; return s.w.send([...[p, k.lpPortfolio].filter((q) => s.w.portfolio(q).legs.length).map((q) => po.fresh(k, q)), po.settleClose(k, { seat: me ? seat : theirSeat, portfolio: p, relayCfg: s.x.relayCfg, price: s.x.source })]); };
  const crumb = (qty = CRUMB) => { if (!at(false).asked) s.w.send([po.askClose(k, { seat: theirSeat, signer: other.publicKey, qty })], [other]); };
  return { s, t, k, other, seat, theirSeat, at, mark, settle, crumb };
};
/** price and quantity of a settled wish in the log */

/** the pool has this much money */
describe("a stranger who never lets go: settle, next crumb and mark in one go, each time as early as the program lets them", () => {
  it("the quickstart gets out in one run, although it never finds the seat free", async () => {
    const v = await world(), { s, t } = v; s.desk.down.add(0).add(1).add(2); v.crumb(); s.w.tick(s.x, PRICE, 12n); v.mark().must(); let n = 0, rounds = 0; // each time in one go, so that nothing of the owner's lands in between
    const clock = setInterval(() => { if (t.size() === 0n) return; if (n++ % 2 === 0) s.w.tick(s.x, PRICE, 2n); v.crumb(); if (v.settle().ok) { rounds++; v.settle(false); if (t.size() > 0n) v.mark(); } }, 100);
    const said = await failed(s.go(null)); clearInterval(clock); expect(said).toBe("it went through"); expect(rounds).toBeGreaterThan(0); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U);
  }, 90_000);
});
describe("the position is closed by an order from another device between the read and the wish, which lands on an empty seat", () => {
  const late = async () => {
    const v = await world(), { s, t } = v, q = [po.askClose(v.k, { seat: v.seat, signer: s.me, qty: po.ALL, worst: (PRICE * 95n) / 100n })];
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: false, qty: po.ALL, reduceOnly: true, worst: PRICE / 2n })).toMatchObject({ filled: true }); expect(t.size()).toBe(0n);
    s.w.send(q, [s.wallet]).must(); expect(v.at()).toMatchObject({ asked: true, forced: false }); return v;
  };
  it("the quickstart waits for it and brings the money in this run; without time to wait it says to come back", async () => {
    const { s } = await late(); expect(await failed(s.go())).toMatch(/run this program again/); const clock = setInterval(() => s.w.tick(s.x, PRICE, 2n), 150);
    const said = await failed(s.go(null)); clearInterval(clock); expect(said).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U); expect(await po.findSeats(s.conn, s.x.keys.program, s.me)).toEqual([]);
  }, 90_000);
  it("a node that fails while it waits is said at once, not after a minute", async () => {
    const { s } = await late(), at = Date.now(); (s.conn as never as { getLatestBlockhash: () => Promise<never> }).getLatestBlockhash = async () => { throw new Error("node down"); };
    expect(await failed(s.go(null))).toMatch(/node down/); expect(Date.now() - at).toBeLessThan(10_000);
  });
});
