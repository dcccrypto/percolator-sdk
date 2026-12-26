/** HUNT19: `crank` and `settle` of `closeStep` when nobody else works for the user: never against them, and never the end of a wish without a close */
import { afterEach, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { PRICE, U, buy, po, seated, setUp, type S } from "./r7-kit.js";
import { parseFeed } from "../../../src/companions/pushfeed.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
/** `flat`: another user holds the other side, the pool nothing */
const alone = async (long = true, flat = false) => {
  const s = setUp("user"), t = await seated(s), k = s.x.keys, order = (buys: boolean) => ({ ...buy, buys, worst: (PRICE * (buys ? 103n : 97n)) / 100n });
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...order(long) })).toMatchObject({ filled: true });
  if (flat) { const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const u = await seated({ ...s, wallet, me, ata: s.w.tokenAccount(me, 200n * U) } as S); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, ...order(!long) })).toMatchObject({ filled: true }); }
  const seat = (await t.seat()).address, step = (worst = (PRICE * (long ? 95n : 105n)) / 100n) => po.closeStep(s.conn, { pool: k, portfolio: t.account, address: seat }, { signer: s.me, worst, feedProof: k.feedProof });
  return { s, t, k, seat, step };
};
type A = Awaited<ReturnType<typeof alone>>;
const at = (long: boolean, tenths: bigint) => (PRICE * (long ? 1000n + tenths : 1000n - tenths)) / 1000n;
const hurt = (s: S) => { const d = s.w.data(s.x.keys.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(s.x.keys.cfg, s.x.keys.program, d); };
const byPool = (a: A) => { hurt(a.s); a.s.w.send([po.closeWinner(a.k, { seat: a.seat, portfolio: a.t.account })]).must(); };
/** what the quickstart does, a round every 3 slots; the pushers post `px(round)` each time. `use`: it sends the cranks */
const close = async (a: A, px: (i: number) => bigint, use: boolean, rounds = 40, worst?: bigint) => {
  let cranks = 0; for (let i = 0; i < rounds; i++) { a.s.w.warp(3n); a.s.w.post(a.s.x, px(i)); const r = await a.step(worst); if (r.ixs.length) a.s.w.send(r.ixs, [a.s.wallet]).must(); if (use && r.crank) { cranks++; a.s.w.send(r.crank).must(); } if (r.settle) a.s.w.send(r.settle).must(); if (!r.open) break; }
  const p = a.s.w.portfolio(a.t.account); return { cranks, size: a.t.size(), worth: p.capital + p.legs.reduce((n, l) => n + l.posPnl, 0n) };
};
for (const long of [true, false]) {
  const side = long ? "a long" : "a short";
  it(`${side}: the price dips for some seconds after the wish: the user's own cranks do not make it worse`, async () => {
    const [no, yes] = [await close(await alone(long), (i) => (i < 4 ? at(long, -60n) : PRICE), false), await close(await alone(long), (i) => (i < 4 ? at(long, -60n) : PRICE), true)]; expect(yes).toEqual({ ...no, cranks: yes.cranks }); expect(yes.size).toBe(0n);
  }, 60_000);
  it(`${side}: the pushers' price is on the user's side again, the one that the market follows is not yet: no crank, it would go the other way`, async () => {
    const out = []; for (const use of [false, true]) { const a = await alone(long); for (let i = 0; i < 9; i++) { a.s.w.warp(10n); a.s.w.post(a.s.x, at(long, -60n)); } const { limPrice } = parseFeed(a.s.w.data(a.s.x.source)); expect(long ? limPrice < PRICE : limPrice > PRICE).toBe(true); out.push(await close(a, () => at(long, 5n), use)); }
    expect(out[1].worth).toBeGreaterThanOrEqual(out[0].worth); expect(out[1].size).toBe(0n);
  }, 60_000);
  it(`${side}: the price has gone up to its best and comes back while the followed one is still there: no crank either`, async () => {
    const a = await alone(long); for (let i = 0; i < 9; i++) { a.s.w.warp(10n); a.s.w.post(a.s.x, at(long, 60n)); } a.s.w.warp(1n); a.s.w.post(a.s.x, at(long, -5n)); const { limPrice } = parseFeed(a.s.w.data(a.s.x.source)); expect(long ? limPrice > PRICE : limPrice < PRICE).toBe(true); expect((await a.step()).crank).toBeUndefined();
  });
  it(`${side}: a gain of 6 % while no keeper ran: the user's cranks bring more than half of it in the time that the close takes`, async () => {
    const out = []; for (const use of [false, true]) { const a = await alone(long); for (let i = 0; i < 12; i++) { a.s.w.warp(10n); a.s.w.post(a.s.x, at(long, 60n)); } out.push(await close(a, () => at(long, 60n), use)); } expect(out[0].worth).toBeLessThan(99_800_000n); expect(out[1].worth - out[0].worth).toBeGreaterThan(600_000n);
  }, 60_000);
  it(`${side}: the price is 15 % against the user and the pool holds nothing: without cranks nothing would ever close, with them it does`, async () => {
    const any = long ? 1n : PRICE * 9n; expect((await close(await alone(long, true), () => at(long, -150n), false, 40, any)).size).toBe(buy.qty); expect((await close(await alone(long, true), () => at(long, -150n), true, 40, any)).size).toBe(0n);
  }, 60_000);
  it(`${side}: 9 % against the user: no crank`, async () => { const a = await alone(long); a.s.w.warp(9n); a.s.w.post(a.s.x, at(long, -90n)); expect((await a.step()).crank).toBeUndefined(); });
}
it("the pool's close is over, the wish beside it is younger and the price is past its limit: no `settle` that would only end the wish", async () => {
  const a = await alone(), { s, t } = a; byPool(a); const f = (await t.seat()).askSlot; s.w.warp(140n); s.w.send((await a.step()).ixs, [s.wallet]).must(); s.w.warp(f + 156n - s.w.slot); s.w.post(s.x, at(true, -60n)); expect((await a.step()).settle).toBeUndefined(); expect(await t.seat()).toMatchObject({ asked: true, askQty: po.ALL });
});
it("the wish is older than the pool's close: past its limit no `settle` until the time of the pool's own part has come, then it goes", async () => {
  const a = await alone(), { s, t } = a; s.w.send((await a.step()).ixs, [s.wallet]).must(); s.w.warp(12n); byPool(a); s.w.warp(5n); s.w.post(s.x, at(true, -60n)); expect((await a.step()).settle).toBeUndefined();
  s.w.warp(10n); s.w.post(s.x, at(true, -60n)); s.w.send((await a.step()).settle!).must(); expect(t.size()).toBeLessThan(buy.qty);
});
