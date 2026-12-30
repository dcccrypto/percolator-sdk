/** `leaveWithoutServers`: round 10's findings F1 to F5 on the real programs (red on 1dd0fba2). A market's price that has moved against a seat which stays in, a close past the limit that ends its own wish, slow prices far away, whose money is missing, a node that is behind. */
import { appendFileSync } from "node:fs";
import { createMintToInstruction } from "@solana/spl-token";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PflOff, companions } from "../../../src/index.js";
import { haveOrders } from "../launch-world.js";
import { PRICE, U, buy, other, sides, stale, world } from "./r40-kit.js";
import { jump } from "./jump.js";
import { clock, leave, pct, type W } from "./leave-kit.js";
const reset = () => { vi.unstubAllGlobals(); vi.restoreAllMocks(); }; afterEach(reset);
const po = companions.poolOrders;
/** the pool's own money, by bytes */
const poolMoney = (a: W, left: bigint) => { const lp = a.pool.lpPortfolio, d = a.w.data(lp), was = d.readBigUInt64LE(PflOff.capital); d.writeBigUInt64LE(left, PflOff.capital); a.w.setData(lp, a.pool.percolator, d); return () => { const e = a.w.data(lp); e.writeBigUInt64LE(was, PflOff.capital); a.w.setData(lp, a.pool.percolator, e); }; };
/** out; or nothing has moved, and the exit at the last price is still there and takes all of it */
const outOrUntouched = async (a: W, r: Awaited<ReturnType<typeof leave>>, mark: bigint, what: string) => {
  reset(); const told = `${what}\n${r.why}\n${r.lines.join("\n")}`; if (r.out) { expect(a.t.size(), told).toBe(0n); return "out"; }
  expect(r.asked, told).toBe(false); expect(a.w.mark(a.x), told).toBe(mark); const e = await a.exit(); expect(e.steps.map((x) => x.op), told).toContain("windDown"); return a.w.send(e.ixs);
};
describe.skipIf(!haveOrders)("leaveWithoutServers, round 10", () => {
  for (const [who, long] of sides) for (const kind of ["the pushers fall silent again", "the price passes the limit"]) it(`F1 ${who}, no price for more than maxStaleness, then a worse one, and ${kind}: out, or the exit at the last price is still there`, async () => {
    for (const none of [false, true]) {
      const silent = kind.startsWith("the pushers"), a = await world("user", long, none); stale(a); let n = 0; const mark = a.w.mark(a.x), c = clock(a, { every: (i) => (silent && i >= 2 ? 1e9 : 5), px: () => pct(long, silent ? 90n : n++ < 2 ? 20n : 50n) }); c.pass(5_000);
      const r = await leave(a, silent ? { ms: 60_000 } : { ms: 60_000, worst: pct(long, 30n) }), left = await outOrUntouched(a, r, mark, `${who} ${kind} ${none}`); if (left !== "out") { left.must(); expect(a.t.size()).toBe(0n); }
    }
  }, 60_000);
  for (const [who, long] of sides) for (const money of [0n, 5n, 25n]) it(`F1 ${who}, no price for more than maxStaleness, the pool holds nothing of the seat's other side and has ${money} USDC: out, or the exit at the last price is still there`, async () => {
    for (const off of [0n, 60n, 120n, -30n]) {
      const a = await world("user", long, false, U); await other(a.s, !long, U, 300n); a.w.send([po.fresh(a.pool, a.t.account)]).must(); poolMoney(a, money * U); const mark = a.w.mark(a.x); stale(a); clock(a, { every: () => 5, px: () => (off < 0n ? pct(!long, -off) : pct(long, off)) }).pass(3_000);
      const r = await leave(a, { ms: 60_000 }); if (!r.out) expect(r.why).toMatch(off < 100n ? /pool has not the money.*endMarket: true/ : /too far from the last one.*endMarket: true/); await outOrUntouched(a, r, mark, `${who} ${money} ${off}`);
    }
  }, 60_000);
  for (const [who, long] of sides) for (const half of [false, true]) it(`F1 ${who}, a market with prices, the pool holds ${half ? "half" : "nothing"} of the other side and has no money: out, or the market's price is not moved against the seat, and the reason is the pool`, async () => {
    for (const off of [30n, 80n, 150n, 300n]) {
      const a = await world("user", long, !half); if (half) await other(a.s, !long, buy.qty / 2n); poolMoney(a, 0n); const mark = a.w.mark(a.x); clock(a, { every: () => 5, px: () => pct(long, off) }); const r = await leave(a);
      if (!r.out) { expect(a.w.mark(a.x), r.lines.join("\n")).toBe(mark); expect(r).toMatchObject({ asked: false, why: expect.stringMatching(/has not the money for this close now/) }); } else expect(half).toBe(true); reset();
    }
  }, 60_000);
  for (const [who, long] of sides) it(`F1 ${who}, a market with prices, the pool holds nothing, the token 15 % worse and a limit 12 % away: the market's price is not moved towards a close that the limit forbids`, async () => {
    const a = await world("user", long, true), mark = a.w.mark(a.x); clock(a, { every: () => 5, px: () => pct(long, 150n) }); expect(await leave(a, { ms: 60_000, worst: pct(long, 120n) })).toMatchObject({ out: false, asked: false, why: expect.stringMatching(/past your limit/) }); expect(a.w.mark(a.x)).toBe(mark);
  });
  for (const [who, long] of sides) it(`F1 ${who}, no price for more than maxStaleness, and the new one jumps past the limit of the wish itself, then silence: the exit at the last price is still there`, async () => {
    for (const silentFrom of [4, 5, 6, 1e9]) { const a = await world("user", long); stale(a); let n = 0; const mark = a.w.mark(a.x); clock(a, { every: (i) => (i >= silentFrom ? 1e9 : 5), px: () => pct(long, n++ < 2 ? 5n : 95n) }).pass(5_000); const r = await leave(a, { ms: 60_000 }); if (silentFrom > 100) expect(r).toMatchObject({ out: true }); const left = await outOrUntouched(a, r, mark, `${silentFrom}`); if (left !== "out") left.must(); }
  }, 60_000);
  for (const [who, long] of sides) for (const by of ["a wish of before", "a close by the pool"]) it(`F1 ${who}, no price for more than maxStaleness, the pool holds half and has no money, and ${by} stands: the market's price is not moved for a part`, async () => {
    const a = await world("user", long), k = a.pool; await other(a.s, !long, buy.qty / 2n); poolMoney(a, 0n); stale(a); const mark = a.w.mark(a.x);
    if (by === "a wish of before") a.ask().must(); else { const d = a.w.data(k.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(mark, 400); d.writeBigUInt64LE(a.w.slot, 408); a.w.setData(k.cfg, k.program, d); a.w.send([po.closeWinner(k, { seat: a.mine.seat, portfolio: a.t.account })]).must(); expect((await a.t.seat()).forced).toBe(true); }
    clock(a, { every: () => 5, px: () => pct(long, 30n) }).pass(5_000); const r = await leave(a, { ms: 60_000 }), told = `${r.why}\n${r.lines.join("\n")}`; if (!r.out) expect(a.w.mark(a.x), told).toBe(mark); else expect(a.t.size(), told).toBe(0n);
  });
  for (const [who, long] of sides) it(`endMarket, ${who}: left at the last price when nobody prices the market or the new price is worse; with a price that is no worse, a last price past the limit, or a market that is not old, it does not end the market`, async () => {
    for (const [off, worst, old, ends, out] of [[null, undefined, true, true, true], [90n, undefined, true, true, true], [90n, pct(long, 20n), true, true, true], [0n, undefined, true, false, true], [-30n, undefined, true, false, true], [90n, undefined, false, false, true], [null, pct(!long, 20n), true, false, false]] as const) {
      const a = await world("user", long), mark = a.w.mark(a.x); if (old) stale(a); const c = clock(a, { every: () => (off === null ? 1e9 : 5), px: () => (off === null ? PRICE : off < 0n ? pct(!long, -off) : pct(long, off)) }); if (off !== null) c.pass(5_000);
      const r = await leave(a, { endMarket: true, worst, ms: 60_000 }), told = `${off} ${worst} ${old}: ${r.why}\n${r.lines.join("\n")}`; expect(r, told).toMatchObject({ out, asked: false }); expect(a.w.market(a.x.market).statusName !== "Active", told).toBe(ends); if (!old) expect(r.lines.filter((l) => /left at the last price/.test(l)), told).toEqual([]); if (ends) { expect(a.w.mark(a.x)).toBe(mark); expect(c.s()).toBeLessThan(15); } reset();
    }
  }, 60_000);
  for (const [who, long] of sides) it(`endMarket, ${who} that is broke at the last price: refused once, the market goes on, and the call says why and ends; in a market that is ending already it is the ordinary exit`, async () => {
    const a = await world("user", long, false, (U * 9n) / 10n); (await a.take((await po.seatWithdrawable(a.conn, await a.found())).amount)).must(); jump(a.s, long ? PRICE / 2n : PRICE * 2n); stale(a); const c = clock(a, { every: () => 1e9, px: () => PRICE });
    const r = await leave(a, { endMarket: true, ms: 30_000 }), told = `${r.why}\n${r.lines.join("\n")}`; expect(r, told).toMatchObject({ out: false, asked: false, code: 107 }); expect(r.lines.filter((l) => /left at the last price/.test(l)), told).toHaveLength(1); expect(a.w.market(a.x.market).statusName).toBe("Active"); expect(c.s()).toBeLessThan(75); reset();
    const b = await world("user", long); stale(b); b.w.send(b.client.startWindDown({ market: b.x.market })).must(); clock(b, { every: () => 1e9, px: () => PRICE }); const e = await leave(b, { endMarket: true, ms: 30_000 }); expect(e).toMatchObject({ out: true }); expect(e.lines).toEqual(["left at the market's last price", "out"]);
  }, 60_000);
  for (const [who, long] of sides) for (const every of [5, 13, 30, 45]) it(`F2 ${who}, a limit 4 % away and a price 3 and 6 % away by turns, every ${every} s: out at the good one, never past the limit, and the market's price is not moved`, async () => {
    const a = await world("user", long), mark = a.w.mark(a.x), worst = pct(long, 40n); let n = 0; const c = clock(a, { every: () => every, px: () => pct(long, n++ % 2 ? 30n : 60n) }), r = await leave(a, { worst }); expect(r, r.lines.join("\n")).toMatchObject({ out: true, asked: false }); expect(c.s()).toBeLessThan(200);
    expect(a.w.mark(a.x)).toBe(mark); expect(r.lines.filter((l) => /sent the fill, at about/.test(l)).every((l) => l.includes(` ${Number(pct(long, 30n)) / 1e6}`)), r.lines.join("\n")).toBe(true);
  }, 60_000);
  /** the program's own pace: a crank every 2 s, a fill whenever one is let, a new wish when the old one is over */
  const plain = async (a: W, c: ReturnType<typeof clock>) => { let askAt = -1e9; while (c.s() < 600 && a.t.size()) { c.pass(2_000); a.w.crank(a.x); await a.settle(); if (c.s() - askAt > 21) { a.drop(); a.ask(); askAt = c.s(); } } expect(a.t.size()).toBe(0n); return c.s(); };
  for (const [who, long] of sides) for (const [every, off] of [[20, 150n], [20, 300n], [45, 150n], [60, 150n]] as const) it(`F3 ${who}, the pool holds nothing, the token ${Number(off) / 10} % worse, a price every ${every} s: out as soon as the plain calls of the program with a crank every 2 s, or a price later`, async () => {
    for (const lag of [0, 6_000, 14_000]) {
      const a = await world("user", long, true), c = clock(a, { every: () => every, px: () => pct(long, off) }); c.pass(lag); const r = await leave(a, { ms: 900_000 }); expect(r, `${lag} ${r.why}\n${r.lines.join("\n")}`).toMatchObject({ out: true, asked: false }); const mine = c.s(); expect(r.lines.filter((l) => /sent the fill/.test(l)).length, r.lines.join("\n")).toBeLessThanOrEqual(2); reset();
      const b = await world("user", long, true), d = clock(b, { every: () => every, px: () => pct(long, off) }); d.pass(lag); const least = await plain(b, d); expect(mine, `${lag}: ${mine} s against ${least} s`).toBeLessThanOrEqual(least + every + 8); reset();
    }
  }, 60_000);
  for (const [who, long] of sides) it(`F4 ${who}, the pool has no money: the reason says that it is not the seat's, also with 900 USDC more in the seat; when the pool has money again: out`, async () => {
    const a = await world("user", long, true, U), back = poolMoney(a, 0n); for (const more of [false, true]) {
      if (more) { a.w.send([createMintToInstruction(a.w.mint.publicKey, a.s.ata, a.w.admin.publicKey, 1_000n * U)], [a.w.admin]).must(); a.w.send(await a.client.deposit({ portfolio: a.t.account, depositor: a.s.me, sourceToken: a.s.ata, amount: 900n * U }), [a.s.wallet]).must(); }
      clock(a, { every: () => 5, px: () => PRICE }); expect(await leave(a, { ms: 60_000 })).toMatchObject({ out: false, why: expect.stringMatching(/the pool, or a trader who owes this seat its gain.*More money in the seat does not help/) }); reset();
    }
    back(); clock(a, { every: () => 5, px: () => PRICE }); expect(await leave(a)).toMatchObject({ out: true });
  }, 60_000);
  for (const [who, long] of sides) it(`F5 ${who}, a new connection to a node that is behind the opening: it does not say out; when the node catches up it closes, and when it stands still it throws`, async () => {
    for (const forever of [false, true]) {
      const a = await world("user"), node = a.conn as never as Record<string, (...x: unknown[]) => Promise<unknown>>, was = node.getMultipleAccountsInfo.bind(a.conn), old = new Map<string, unknown>(), key = (x: unknown[]) => JSON.stringify(x[0]); let mode = "keep";
      const late = Object.create(a.conn) as typeof node; late.getMultipleAccountsInfo = async (...x) => { if (mode === "old" && old.has(key(x))) return old.get(key(x)); const r = await was(...x); if (mode === "keep") old.set(key(x), r); return r; };
      const b = { ...a, conn: late as never } as W; clock(b, { every: () => 5, px: () => PRICE }); await leave(b, { ms: 0 }); reset(); expect(await a.order({ buys: long })).toMatchObject({ filled: true }); mode = "old"; clock(b, { every: () => 5, px: () => PRICE, onPause: (n) => { if (!forever && n === 3) mode = "new"; } });
      if (forever) await expect(leave(b, { ms: 0 })).rejects.toThrow(/stands still at slot/); else expect(await leave(b)).toMatchObject({ out: true }); expect(a.t.size()).toBe(forever ? buy.qty : 0n); reset();
    }
  }, 60_000);
  it("by chance: old markets, limits, poor pools, pushers that fall silent, prices that jump: a seat that stays in has not lost the exit at the last price, no fill is past the limit, and no wish is left", async () => {
    const from = Number(process.env.LEAVE_SEED ?? 40), many = Number(process.env.LEAVE_RUNS ?? 30), count: Record<string, number> = {};
    for (let seed = from; seed < from + many; seed++) {
      let z = seed * 7919 + 13; const rnd = () => (z = (z * 48271) % 2147483647) / 2147483647; for (let i = 0; i < 5; i++) rnd(); const long = rnd() < 0.5, one = <T>(...x: T[]) => x[Math.floor(rnd() * x.length)];
      const holds = one("all", "half", "none"), a = await world("user", long, holds === "none"); if (holds === "half") await other(a.s, !long, buy.qty / 2n); const money = one(null, null, 0n, 2n, 5n); if (money !== null) poolMoney(a, money * U);
      const old = rnd() < 0.6, limit = one(null, 10n, 40n), beat = one(2, 5, 13, 45), hush = one(1e9, 1e9, 2, 6, 15), wild = one(0, 5, 30, 120), drift = one(0, 0, 2, -2); let at = one(0, 0, 20, 60, 90, 130, 300, -30, -100); const worst = limit === null ? undefined : pct(long, limit);
      if (old) stale(a); const mark = a.w.mark(a.x), px = () => { at += drift + Math.round((rnd() - 0.5) * wild); at = Math.max(-400, Math.min(400, at)); return at >= 0 ? pct(long, BigInt(at)) : pct(!long, BigInt(-at)); };
      const c = clock(a, { every: (i) => (i >= hush ? 1e9 : beat * (0.5 + rnd())), px }); if (rnd() < 0.5) c.pass(1_000 * rnd() * beat); const equity = async () => (await a.client.getHealth(a.t.account)).equity, before = await equity(), r = await leave(a, { worst, ms: one(20_000, 60_000, 300_000) }), now = a.w.mark(a.x);
      const told = `seed ${seed} ${JSON.stringify({ long, holds, money: money === null ? null : Number(money), old, limit: limit === null ? null : Number(limit), beat, hush, wild, drift })} mark ${mark} -> ${now}\n${r.why}\n${r.lines.join("\n")}`; expect(r.asked, told).toBe(false); expect(a.t.size() === 0n, told).toBe(r.out);
      if (r.out && worst !== undefined) expect(before - (await equity()), told).toBeLessThanOrEqual((buy.qty * (long ? mark - worst : worst - mark)) / U + 10n);
      if (!r.out) { expect(r.why, told).toBeTruthy(); if (worst !== undefined) expect(long ? now >= (mark < worst ? mark : worst) - mark / 100n : now <= (mark > worst ? mark : worst) + mark / 100n, told).toBe(true); const against = long ? now < mark : now > mark; if (old) expect(against, told).toBe(false); }
      const k = `${old ? "old" : "live"} ${r.out ? "out" : "in"}`; count[k] = (count[k] ?? 0) + 1; reset();
    }
    if (process.env.LEAVE_OUT) appendFileSync(process.env.LEAVE_OUT, `${from}+${many} ${JSON.stringify(count)}\n`); expect(Object.keys(count).length).toBe(4);
  }, 600_000);
});
