/** HUNT19 and HUNT20: `crank` and `settle` of `closeStep` when nobody else works for the user: never against them, and never the end of a wish without a close */
import { afterEach, expect, it, vi } from "vitest";
import { Keypair, Transaction, type PublicKey } from "@solana/web3.js";
import { CompanionClient } from "../../../src/index.js";
import { PRICE, U, buy, failed, po, seated, setUp, type S } from "./r7-kit.js";
import { parseFeed } from "../../../src/companions/pushfeed.js";
import { MktOff } from "../../../src/core2/constants.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
/** `flat`: another user holds the other side, the pool nothing (or half of it; "over": twice as much, so that the pool is on the user's own side) */
const alone = async (long = true, flat: boolean | "half" | "over" = false, before?: (w: S["w"]) => void) => {
  const s = setUp("user", undefined, before), t = await seated(s), k = s.x.keys, order = (buys: boolean) => ({ ...buy, buys, worst: (PRICE * (buys ? 103n : 97n)) / 100n });
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...order(long) })).toMatchObject({ filled: true });
  const other = async (qty: bigint) => { const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const u = await seated({ ...s, wallet, me, ata: s.w.tokenAccount(me, 200n * U) } as S); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, ...order(!long), qty })).toMatchObject({ filled: true }); };
  if (flat) await other(flat === "half" ? buy.qty / 2n : flat === "over" ? buy.qty * 2n : buy.qty);
  const seat = (await t.seat()).address, step = (worst = (PRICE * (long ? 95n : 105n)) / 100n) => po.closeStep(s.conn, { pool: k, portfolio: t.account, address: seat }, { signer: s.me, worst, feedProof: k.feedProof });
  return { s, t, k, seat, step, other };
};
type A = Awaited<ReturnType<typeof alone>>;
const at = (long: boolean, tenths: bigint) => (PRICE * (long ? 1000n + tenths : 1000n - tenths)) / 1000n;
const hurt = (s: S) => { const d = s.w.data(s.x.keys.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(s.x.keys.cfg, s.x.keys.program, d); };
const byPool = (a: A) => { hurt(a.s); a.s.w.send([po.closeWinner(a.k, { seat: a.seat, portfolio: a.t.account })]).must(); };
/** what the quickstart does, a round every 3 slots; the pushers post `px(round)` each time. `use`: it sends the cranks */
const close = async (a: A, px: (i: number) => bigint, use: boolean, rounds = 40, worst?: bigint) => {
  let cranks = 0, settles = 0; for (let i = 0; i < rounds; i++) { a.s.w.warp(3n); a.s.w.post(a.s.x, px(i)); const r = await a.step(worst); if (r.ixs.length) a.s.w.send(r.ixs, [a.s.wallet]).must(); if (use && r.crank) { cranks++; a.s.w.send(r.crank).must(); } if (r.settle) { settles++; a.s.w.send(r.settle).must(); } if (!r.open) break; }
  const p = a.s.w.portfolio(a.t.account); return { cranks, settles, size: a.t.size(), worth: p.capital + p.legs.reduce((n, l) => n + l.posPnl, 0n) };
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
  it(`${side}: a gain of 6 % while no keeper ran: the user's cranks bring a good part of it in the time that the close takes`, async () => {
    const out = []; for (const use of [false, true]) { const a = await alone(long); for (let i = 0; i < 12; i++) { a.s.w.warp(10n); a.s.w.post(a.s.x, at(long, 60n)); } out.push(await close(a, () => at(long, 60n), use)); } expect(out[0].worth).toBeLessThan(99_800_000n); expect(out[1].worth - out[0].worth).toBeGreaterThan(500_000n);
  }, 60_000);
  it(`${side}: the price is 15 % against the user and the pool holds nothing: without cranks nothing would ever close, with them it does`, async () => {
    const any = long ? 1n : PRICE * 9n; expect((await close(await alone(long, true), () => at(long, -150n), false, 40, any)).size).toBe(buy.qty); expect((await close(await alone(long, true), () => at(long, -150n), true, 40, any)).size).toBe(0n);
  }, 60_000);
  it(`${side}: 7 % against the user and nobody cranks: the quickstart closes in one run, for its limit counts from the pushers' price`, async () => {
    const { s, t } = await alone(long), px = at(long, -70n), step = () => { s.w.warp(3n); s.w.post(s.x, px); }; s.conn.sendRawTransaction = (async (raw: Uint8Array) => { s.w.sendSigned(Transaction.from(raw)).must(); return "sig"; }) as never; // the kit cranks after each transaction: here nobody does
    for (let i = 0; i < 40; i++) step(); const clock = setInterval(step, 40), said = await failed(s.go(6_000)); clearInterval(clock); expect(said).toBe("it went through"); expect(s.w.exists(t.account) ? t.size() : 0n).toBe(0n); expect(s.w.mark(s.x)).toBe(PRICE);
  }, 60_000);
  it(`${side}: the price is 11 % on the user's side, the feed's limited one still on the other: the market's follows the price`, async () => {
    const a = await alone(long); for (let i = 0; i < 9; i++) { a.s.w.warp(10n); a.s.w.post(a.s.x, at(long, -60n)); } const r = await close(a, () => at(long, 110n), true); expect(r.size).toBe(0n); expect(r.cranks).toBeGreaterThan(3); expect(r.worth).toBeGreaterThan(100n * U);
  }, 60_000);
  it(`${side}: a dip of 11 % for a minute, and the pool holds the other side: no crank, it closes at any distance`, async () => { expect(await close(await alone(long), (i) => (i < 20 ? at(long, -110n) : PRICE), true, 60)).toMatchObject({ cranks: 0, settles: 1, size: 0n }); }, 60_000);
  it(`${side}: the pool holds half of the other side, 15 % against the user: that half goes at once, the cranks bring the rest`, async () => {
    const a = await alone(long, "half"), any = long ? 1n : PRICE * 9n, r = await close(a, () => at(long, -150n), true, 60, any); expect(r).toMatchObject({ settles: 2, size: 0n }); expect(r.cranks).toBeGreaterThan(3);
  }, 60_000);
  it(`${side}: a market with margins of 20 % and 15 %: there Core trades 5 % from its price, and the pool holds nothing, 7 % against the user`, async () => {
    const a = await alone(long, true, (w) => { const o = w as unknown as { launch: (...x: unknown[]) => unknown }, f = o.launch.bind(w); o.launch = (k, s, i, terms, r) => f(k, s, i, { ...(terms as object), mmBps: 1500n }, r); }); expect(a.s.w.market(a.s.x.market).mmBps).toBe(1500n); expect(a.s.w.market(a.s.x.market).imBps).toBe(2000n);
    const r = await close(a, () => at(long, -70n), true, 60, long ? 1n : PRICE * 9n); expect(r).toMatchObject({ settles: 1, size: 0n });
  }, 60_000);
  it(`${side}: a market with margins of 30 % and 10 %: 15 % against the user closes at once, but not nearer than 10 % beside the pool's own close`, async () => {
    const wide = (w: S["w"]) => { const o = w as unknown as { launch: (...x: unknown[]) => unknown; pool: (...x: unknown[]) => unknown }, f = o.launch.bind(w), g = o.pool.bind(w); o.launch = (k, s, i, terms, r) => f(k, s, i, { ...(terms as object), imBps: 3000n }, r); o.pool = (x, money, d) => g(x, money, { ...(d as object), lev: [200n, 250n, 300n] }); }, any = long ? 1n : PRICE * 9n;
    const a = await alone(long, true, wide); expect(a.s.w.market(a.s.x.market)).toMatchObject({ imBps: 3000n, mmBps: 1000n }); expect(await close(a, () => at(long, -150n), true, 60, any)).toMatchObject({ settles: 1, cranks: 0, size: 0n });
    const c = await alone(long, false, wide); c.s.w.send((await c.step(any)).ixs, [c.s.wallet]).must(); const d = c.s.w.data(c.seat); d[7] = 1; c.s.w.setData(c.seat, c.k.program, d); c.s.w.warp(16n); c.s.w.post(c.s.x, at(long, -150n)); const near = await c.step(any); expect([!!near.crank, !!near.settle]).toEqual([true, false]); // and after it
    const b = await alone(long, false, wide); byPool(b); b.s.w.warp(140n); b.s.w.send((await b.step(any)).ixs, [b.s.wallet]).must(); b.s.w.warp(12n); b.s.w.post(b.s.x, at(long, -150n)); const r = await b.step(any); expect(r.crank).toBeDefined(); expect(r.settle).toBeUndefined();
  }, 60_000);
  it(`${side}: 9 % against the user: no crank`, async () => { const a = await alone(long); a.s.w.warp(9n); a.s.w.post(a.s.x, at(long, -90n)); expect((await a.step()).crank).toBeUndefined(); });
}
it("the pool's close is over, the wish beside it is younger and the price is past its limit: no `settle` that would only end the wish", async () => {
  const a = await alone(), { s, t } = a; byPool(a); const f = (await t.seat()).askSlot; s.w.warp(140n); s.w.send((await a.step()).ixs, [s.wallet]).must(); s.w.warp(f + 156n - s.w.slot); s.w.post(s.x, at(true, -60n)); expect((await a.step()).settle).toBeUndefined(); expect(await t.seat()).toMatchObject({ asked: true, askQty: po.ALL });
});
it("the wish is older than the pool's close and past its limit: the pool's own part goes at once, the wish does not", async () => {
  const a = await alone(), { s, t } = a; s.w.send((await a.step()).ixs, [s.wallet]).must(); s.w.warp(12n); byPool(a); s.w.warp(5n); s.w.post(s.x, at(true, -60n)); s.w.send((await a.step()).settle!).must(); expect(t.size()).toBeLessThan(buy.qty);
});
it("the edge of 10 % with a pool that holds nothing: exactly there it fills, one unit further only a crank is there, for the program would end the wish", async () => {
  for (const more of [0n, 1n]) { const { s, t, k, seat, step } = await alone(true, true); s.w.send((await step(1n)).ixs, [s.wallet]).must(); s.w.warp(16n); const d = s.w.data(s.x.market), m = 100_000_000n; d.writeBigUInt64LE(m, MktOff.markPrice); s.w.setData(s.x.market, s.w.programs.percolator, d); s.w.post(s.x, m - m / 10n - more); const r = await step(1n); expect([!!r.crank, !!r.settle]).toEqual([more === 1n, more === 0n]);
    s.w.send(r.settle ?? [po.fresh(k, t.account), po.settleClose(k, { seat, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]).must(); expect(t.size()).toBe(more ? buy.qty : 0n); expect((await t.seat()).asked).toBe(false); }
});
it("a wish beside or after the pool's own close, 12 % away: whatever the pool holds, it waits, and the crank brings it nearer", async () => {
  const a = await alone(), { s, t, k, seat } = a; s.w.send((await a.step(1n)).ixs, [s.wallet]).must(); s.w.warp(16n); s.w.post(s.x, at(true, -120n)); expect(await a.step(1n)).toMatchObject({ settle: [{}, {}, {}] }); expect((await a.step(1n)).crank).toBeUndefined();
  const d = s.w.data(seat); d[7] = 1; s.w.setData(seat, k.program, d); expect((await t.seat()).near).toBe(true); const r = await a.step(1n); expect(r.settle).toBeUndefined(); expect(r.crank).toBeDefined();
  expect(s.w.send([po.fresh(k, t.account), po.fresh(k, k.lpPortfolio), po.settleClose(k, { seat, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]).code).toBe(1052); });
for (const long of [true, false]) {
  it(`${long ? "a long" : "a short"}, 15 % against the user, while the pool closes the seat: no crank, each one would make the pool's part worse`, async () => {
    const out = []; for (const use of [false, true]) { const a = await alone(long); byPool(a); out.push(await close(a, () => at(long, -150n), use, 40, long ? 1n : PRICE * 9n)); } expect(out[1]).toEqual(out[0]); expect(out[1]).toMatchObject({ cranks: 0, size: 0n }); expect(out[1].worth).toBeGreaterThan(97_700_000n);
  }, 60_000);
  it(`${long ? "a long" : "a short"}: a dip of 15 % past the user's limit, and the pool holds nothing: no crank while the wish could not fill anyway`, async () => {
    const r = await close(await alone(long, true), (i) => (i > 0 && i < 30 ? at(long, -150n) : PRICE), true, 80); expect(r.size).toBe(0n); expect(r.cranks).toBeLessThan(2); expect(r.worth).toBeGreaterThan(99_700_000n);
  }, 60_000);
}
it("the pool's close is over and the wish beside it is 12 % away: it waits for cranks, the program would refuse it", async () => {
  const a = await alone(), { s, t, k, seat } = a; byPool(a); const f = (await t.seat()).askSlot; s.w.warp(140n); s.w.send((await a.step(1n)).ixs, [s.wallet]).must(); s.w.warp(f + 150n - s.w.slot); s.w.post(s.x, at(true, -120n)); const last = await a.step(1n); expect([last.forced, !!last.crank, !!last.settle]).toEqual([true, false, true]); // its last slot
  s.w.warp(6n); s.w.post(s.x, at(true, -120n)); const r = await a.step(1n); expect([!!r.crank, !!r.settle]).toEqual([true, false]);
  expect(s.w.send([po.fresh(k, t.account), po.fresh(k, k.lpPortfolio), po.settleClose(k, { seat, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]).code).toBe(1052); expect(await close(a, () => at(true, -120n), true, 60, 1n)).toMatchObject({ size: 0n });
});
it("7 % against the user, no keeper, the price servers are there: closed by an order", async () => {
  const { s, t } = await alone(), px = at(true, -70n), step = () => { s.w.warp(3n); s.w.post(s.x, px); }; s.desk.down.clear(); s.desk.price = px; s.conn.sendRawTransaction = (async (raw: Uint8Array) => { s.w.sendSigned(Transaction.from(raw)).must(); return "sig"; }) as never;
  for (let i = 0; i < 40; i++) step(); const clock = setInterval(step, 40), said = await failed(s.go(6_000)); clearInterval(clock); expect(said).toBe("it went through"); expect(s.w.exists(t.account) ? t.size() : 0n).toBe(0n); expect(s.lines.join("\n")).toMatch(/closed at 93/);
}, 60_000);
it("the pool closes the seat, then somebody else takes all that it held, 15 % away and past the limit of the wish beside it: no crank before the pool's close has ended, for the wish has its limit", async () => {
  const a = await alone(), { s } = a; byPool(a); const d = s.w.data(a.k.cfg); d.writeBigUInt64LE(0n, 392); s.w.setData(a.k.cfg, a.k.program, d); await a.other(buy.qty); expect(s.w.portfolio(a.k.lpPortfolio).legs.filter((l) => l.rawBasis > 0n).length).toBe(0);
  s.w.send((await a.step()).ixs, [s.wallet]).must(); s.w.warp(3n); s.w.post(s.x, at(true, -150n)); const far = await a.step(); expect(far).toMatchObject({ forced: true, ixs: [] }); expect(far.crank).toBeUndefined();
  s.w.warp(13n); s.w.post(s.x, at(true, -150n)); s.w.send((await a.step()).settle!).must(); expect(await a.t.seat()).toMatchObject({ asked: true, forced: false, near: true, askQty: po.ALL }); expect(a.t.size()).toBe(buy.qty); // the pool's close ends, the wish stays
});
for (const long of [true, false]) it(`${long ? "a long" : "a short"}: the pool is on the user's own side, 15 % against both: that is as good as nothing, the cranks bring the close`, async () => {
  const a = await alone(long, "over"); expect(a.s.w.portfolio(a.k.lpPortfolio).legs.find((l) => l.rawBasis > 0n)?.sideName).toBe(long ? "long" : "short"); expect(await close(a, () => at(long, -150n), true, 60, long ? 1n : PRICE * 9n)).toMatchObject({ settles: 1, size: 0n });
}, 60_000);
/** the limit of the order with which the quickstart closes */
const limitOf = async (s: S) => { let worst = 0n; s.desk.down.clear(); s.desk.odd = (_, m) => { if (m.t === "order") worst ||= po.parseOrder(Buffer.from(m.order, "base64")).worst; return false; }; const said = await failed(s.go(0)); return { worst, said }; };
for (const long of [true, false]) it(`${long ? "a long" : "a short"}, the quickstart: the pushers' price is 7 % better than the market's: the limit counts from the market's, or it could stay out of reach`, async () => {
  const { s } = await alone(long); s.w.warp(3n); s.w.post(s.x, at(long, 70n)); expect((await limitOf(s)).worst).toBe((PRICE * (long ? 95n : 105n)) / 100n);
}, 30_000);
it("the quickstart closes in a market on Pyth's prices, whose account is no feed of ours; and when the pool or the feed cannot be read", async () => {
  for (const how of ["pyth", "pool", "feed"] as const) {
    const s = setUp(how === "pyth" ? "verified" : "user"), t = await seated(s); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
    const s0 = s.w.mark(s.x); if (how === "pool") vi.spyOn(CompanionClient.prototype, "getRiskPool").mockRejectedValue(new Error("fetch failed"));
    if (how === "feed") { const real = s.conn.getAccountInfo.bind(s.conn); let did = 0; s.conn.getAccountInfo = (async (k: PublicKey, c?: never) => { if (k.equals(s.x.source)) { did++; throw new Error("fetch failed"); } return real(k, c); }) as never; expect((await limitOf(s))).toMatchObject({ said: "it went through" }); expect(did).toBe(1); }
    else expect(await limitOf(s), how).toEqual({ worst: (s0 * 95n) / 100n, said: "it went through" }); vi.restoreAllMocks();
  }
}, 60_000);
