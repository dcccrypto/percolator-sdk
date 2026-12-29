/** `leaveWithoutServers` on the real programs: the council's cases of round 9 (prices every 1 to 60 s, late ones; a token whose price is better than the market's while nobody cranks), stopped in the middle, and what it says when it cannot. */
import { appendFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type TransactionInstruction } from "@solana/web3.js";
import { MktOff, PflOff, companions, sendIxs } from "../../../src/index.js";
import { haveOrders } from "../launch-world.js";
import { PRICE, U, buy, kinds, other, sides, stale, world } from "./r40-kit.js";
import { still } from "./r7-kit.js";
import { jump } from "./jump.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const { poolOrders: po, feedRelay } = companions, realSet = setTimeout;
type W = Awaited<ReturnType<typeof world>>; type Args = Partial<Parameters<typeof po.leaveWithoutServers>[1]>;
const pct = (long: boolean, x: bigint) => (PRICE * (long ? 1000n - x : 1000n + x)) / 1000n;
class Stopped extends Error {}
/** The chain's clock is the only one, and nobody works but the pushers: they agree every `every` s on `px`. Every pause of the call lets that time pass. `kill`: after so many pauses the program is gone */
const clock = (a: W, o: { every: (i: number) => number; px: () => bigint; kill?: number; onPause?: (n: number) => void }) => {
  still(a.s); const { w, x } = a, s0 = w.slot, t0 = Date.now(), at = () => Number(w.slot - s0) * 400; let next = o.every(0) * 1000, i = 1, n = 0;
  const pass = (ms: number) => { const to = at() + ms; while (next <= to) { const d = BigInt(Math.round((next - at()) / 400)); if (d > 0n) w.warp(d); w.post(x, o.px()); next += o.every(i++) * 1000; } const d = BigInt(Math.round((to - at()) / 400)); if (d > 0n) w.warp(d); };
  vi.spyOn(Date, "now").mockImplementation(() => t0 + at());
  vi.stubGlobal("setTimeout", (f: () => void, ms = 0) => { if (ms !== 2_000) return realSet(f, ms); if (o.kill === ++n) throw new Stopped(); pass(ms); o.onPause?.(n); return realSet(f, 0); });
  return { pass, s: () => at() / 1000, revive: (kill?: number) => { n = 0; o.kill = kill; } };
};
const leave = async (a: W, o: Args = {}) => { const lines: string[] = [], r = await po.leaveWithoutServers(a.conn, { wallet: a.s.wallet, pool: a.pool, log: (l) => lines.push(l), ...o }); return { ...r, lines }; };
/** the steps of README before this call, with `worst` 1 % from the token's price */
async function steps(a: W, long: boolean, px: () => bigint, pass: (ms: number) => void, rounds: number) {
  const { conn, pool, addons, client } = a, me = a.s.me, { seat } = a.mine, { relayCfg, feed } = pool.feedProof!, send = (...i: TransactionInstruction[]) => sendIxs(conn, a.s.wallet, i).then(() => true, () => false);
  const ask = () => send(po.askClose(pool, { ...a.mine, qty: po.ALL, worst: (px() * (long ? 99n : 101n)) / 100n })); await ask(); let no = 0;
  for (let i = 0; i < rounds; i++) {
    pass(2_000); const held = []; for (const p of [a.t.account, pool.lpPortfolio]) if ((await client.getPositions(p)).length) held.push(po.fresh(pool, p));
    no = (await send(...held, po.settleClose(pool, { seat, portfolio: a.t.account, relayCfg, price: feed }))) ? 0 : no + 1; if (!a.t.size()) return true;
    if (!(await po.readSeat(conn, pool, me))!.asked || (await send(po.dropClose(pool, a.mine)))) await ask();
    if (no >= 8) await send(po.look(pool), feedRelay.crank(addons.programs.feedRelay!, { cfg: relayCfg, market: pool.market, source: feed, relayPda: a.w.market(a.x.market).oracleAuth, percolator: pool.percolator, pool }));
  }
  return false;
}
describe.skipIf(!haveOrders)("leaveWithoutServers", () => {
  for (const [who, long] of sides) for (const off of [5n, 30n, 120n]) it(`${who}, the token ${Number(off) / 10} % better than the market and nobody cranks: out at nearly the token's price${off > 10n ? "; the steps of before stay in" : ""}`, async () => {
    const px = pct(!long, off), a = await world("user", long), c = clock(a, { every: () => 5, px: () => px }), before = a.w.mark(a.x); c.pass(5_000); const r = await leave(a);
    expect(r, r.lines.join("\n")).toMatchObject({ out: true, asked: false }); const mark = a.w.mark(a.x); if (off > 10n) expect(long ? mark > before : mark < before).toBe(true); else expect(r.lines.filter((l) => /nearer/.test(l))).toEqual([]);
    const steps1 = r.lines.filter((l) => /nearer/.test(l)).length, asked = r.lines.findIndex((l) => /asked to close/.test(l)); expect(steps1).toBeLessThanOrEqual(c.s() / 5 + 1); if (off > 100n) expect(asked).toBeGreaterThan(4); expect((long ? px - mark : mark - px) * 100n).toBeLessThanOrEqual(mark);
    vi.restoreAllMocks(); vi.unstubAllGlobals(); const b = await world("user", long), d = clock(b, { every: () => 5, px: () => px }); const out = await steps(b, long, () => px, d.pass, 40); expect(out).toBe(off < 10n);
  }, 60_000);
  for (const [who, long] of sides) for (const off of [5n, 30n, 90n, 120n, 300n]) it(`${who}, the token ${Number(off) / 10} % worse than the market`, async () => {
    const px = pct(long, off), a = await world("user", long), c = clock(a, { every: () => 5, px: () => px }), r = await leave(a); expect(r, r.lines.join("\n")).toMatchObject({ out: true, asked: false });
  }, 60_000);

  for (const [who, long] of sides) for (const [way, off] of [["worse", pct(long, 30n)], ["better", pct(!long, 30n)]] as const) it(`${who}, the token 3 % ${way}, stopped at every fourth pause again and again: it gets out`, async () => {
    const a = await world("user", long), c = clock(a, { every: () => 5, px: () => off }); let n = 0, r: Awaited<ReturnType<typeof leave>> | null = null;
    for (; n < 40 && !r; n++) { c.revive(4); r = await leave(a).catch((e) => { if (e instanceof Stopped) return null; throw e; }); } expect(n).toBeGreaterThan(1); expect(r).toMatchObject({ out: true, asked: false }); expect(a.t.size()).toBe(0n);
  }, 60_000);
  it("a Pyth market: it says so and sends nothing", async () => {
    for (const [, long] of sides) { const a = await world("verified", long), n = a.s.sent.length; await expect(leave(a)).rejects.toThrow(/not for Pyth markets yet/); expect(a.s.sent.length).toBe(n); expect((await a.t.seat()).asked).toBe(false); }
  });
  for (const [who, long] of sides) it(`${who}: the pushers are silent: it says that after its time, takes the wish back, and a call after they are back gets out`, async () => {
    const a = await world("user", long); let on = false; const c = clock(a, { every: () => (on ? 5 : 1e9), px: () => PRICE }), r = await leave(a, { ms: 60_000 }); expect(r).toMatchObject({ out: false, open: buy.qty, asked: false, why: expect.stringMatching(/pushers have said no new price for \d+ slots/) }); expect(c.s()).toBeLessThan(75); expect((await a.t.seat()).asked).toBe(false); expect(r.lines.filter((l) => /not now/.test(l))).toEqual([]);
    vi.restoreAllMocks(); vi.unstubAllGlobals(); const d = clock(a, { every: () => 1e9, px: () => PRICE }); expect(await leave(a, { ms: 30_000 })).toMatchObject({ out: false, asked: false }); expect(d.s()).toBeLessThan(40);
    vi.restoreAllMocks(); vi.unstubAllGlobals(); on = true; clock(a, { every: () => 5, px: () => PRICE }); expect(await leave(a)).toMatchObject({ out: true });
  }, 60_000);
  for (const [who, long] of sides) for (const off of [3n, 300n]) it(`${who}, a market without a price for more than maxStaleness, the token ${Number(off) / 10} % worse: out, and the market goes on`, async () => {
    const a = await world("user", long); stale(a); clock(a, { every: () => 5, px: () => pct(long, off) }); const r = await leave(a); expect(r, r.lines.join("\n")).toMatchObject({ out: true, asked: false }); expect(a.w.market(a.x.market).statusName).toBe("Active");
  }, 60_000);
  for (const [who, long] of sides) it(`${who}, with a limit that the price does not reach: nothing is closed or asked, the market is not moved against it, the reason is the limit; a wish of before without a limit is taken back as soon as the program lets it`, async () => {
    for (const before of [null, undefined, long ? 1n : PRICE * 9n]) {
      const a = await world("user", long), mark = a.w.mark(a.x); if (before !== null) a.ask({ worst: before }).must(); const c = clock(a, { every: () => 5, px: () => pct(long, 30n), onPause: () => { if (c.s() > 30) void a.settle(); } }); c.pass(5_000); const r = await leave(a, { worst: pct(long, 20n), ms: 60_000 });
      expect(r, r.lines.join("\n")).toMatchObject({ out: false, open: buy.qty, asked: false, why: expect.stringMatching(/past your limit/) }); expect(a.t.size()).toBe(buy.qty); expect(a.w.mark(a.x)).toBe(mark); expect(r.lines).toEqual(before === null ? [] : ["the wish is taken back"]);
    }
    const b = await world("user", long), worst = pct(long, 40n); clock(b, { every: () => 5, px: () => pct(long, 30n) }).pass(5_000); const r = await leave(b, { worst }); expect(r).toMatchObject({ out: true }); expect(r.lines.join("\n")).toContain(`asked to close 0.2 contracts at ${Number(worst) / 1e6} or better`);
  }, 60_000);
  for (const [who, long] of sides) for (const off of [0n, 150n, 300n]) it(`${who}, the pool holds nothing or half of the other side, the token ${Number(off) / 10} % worse: out`, async () => {
    for (const half of [false, true]) { const a = await world("user", long, !half); if (half) await other(a.s, !long, buy.qty / 2n); clock(a, { every: () => 5, px: () => pct(long, off) }); const r = await leave(a); expect(r, r.lines.join("\n")).toMatchObject({ out: true, asked: false }); }
  }, 60_000);
  for (const [who, long] of sides) it(`${who}, the price runs away from the seat by 1 % every 5 s and then stands: out`, async () => {
    const a = await world("user", long); let n = 0; clock(a, { every: () => 5, px: () => pct(long, 10n * BigInt(Math.min(n++, 30))) }); const r = await leave(a); expect(r, r.lines.join("\n")).toMatchObject({ out: true });
  }, 60_000);
  for (const [who, long] of sides) it(`${who}: the pool has no money (108): it says why, and gets out when there is some`, async () => {
    const a = await world("user", long, true), lp = a.pool.lpPortfolio, d = a.w.data(lp), was = Buffer.from(d); d.writeBigUInt64LE(0n, PflOff.capital); a.w.setData(lp, a.pool.percolator, d); clock(a, { every: () => 5, px: () => PRICE });
    const r = await leave(a, { ms: 60_000 }); expect(r, r.lines.join("\n")).toMatchObject({ out: false, open: buy.qty, asked: false, code: 108 }); expect(r.why).toBeTruthy(); a.w.setData(lp, a.pool.percolator, was); expect(await leave(a)).toMatchObject({ out: true });
  }, 60_000);
  for (const [who, long] of sides) it(`${who} that has lost more than it has at the pushers' price: it says so, the market is not moved against it, and it is out when the price is back`, async () => {
    const a = await world("user", long), d = a.w.data(a.t.account); d.writeBigUInt64LE(0n, PflOff.capital); a.w.setData(a.t.account, a.pool.percolator, d); let off = 600n; const before = a.w.mark(a.x); clock(a, { every: () => 5, px: () => pct(long, off) });
    const r = await leave(a, { ms: 60_000 }); expect(r, r.lines.join("\n")).toMatchObject({ out: false, open: buy.qty, asked: false, why: expect.stringMatching(/lost more than it has/) }); expect(a.w.mark(a.x)).toBe(before); off = 0n; expect(await leave(a)).toMatchObject({ out: true });
  }, 60_000);
  for (const [who, long] of sides) it(`${who}, a market that is ending: out at its last price, and a wish of before is taken back; broke there: it says so soon`, async () => {
    const a = await world("user", long); a.ask().must(); stale(a); a.w.send(a.client.startWindDown({ market: a.x.market })).must(); clock(a, { every: () => 5, px: () => PRICE }); const r = await leave(a); expect(r, r.lines.join("\n")).toMatchObject({ out: true, asked: false }); vi.restoreAllMocks(); vi.unstubAllGlobals();
    const b = await world("user", long, false, (U * 9n) / 10n); (await b.take((await po.seatWithdrawable(b.conn, await b.found())).amount)).must(); b.ask().must(); jump(b.s, long ? PRICE / 2n : PRICE * 2n); stale(b); b.w.send(b.client.startWindDown({ market: b.x.market })).must(); const c = clock(b, { every: () => 5, px: () => PRICE });
    expect(await leave(b)).toMatchObject({ out: false, asked: false, code: 107, why: expect.stringMatching(/market is ending/) }); expect(c.s()).toBeLessThan(20);
  }, 60_000);
  for (const [who, long] of sides) it(`${who}, worth no contract: cleared away, and the market goes on`, async () => {
    const a = await world("user", long), d = a.w.data(a.x.market); for (const k of [MktOff.oiLong, MktOff.oiShort]) d.writeBigUInt64LE(0n, k); a.w.setData(a.x.market, a.pool.percolator, d); clock(a, { every: () => 5, px: () => PRICE }); expect(await leave(a)).toMatchObject({ out: true }); expect(a.w.market(a.x.market).statusName).toBe("Active");
  });
  for (const [who, long] of sides) for (const rest of ["now", "over"] as const) it(`${who}: the pool is closing the seat itself (${rest}): out`, async () => {
    const a = await world("user", long), k = a.pool, d = a.w.data(k.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(a.w.mark(a.x), 400); d.writeBigUInt64LE(a.w.slot, 408); a.w.setData(k.cfg, k.program, d);
    a.w.send([po.closeWinner(k, { seat: a.mine.seat, portfolio: a.t.account })]).must(); expect((await a.t.seat()).forced).toBe(true); clock(a, { every: () => 5, px: () => pct(!long, 30n) }).pass(rest === "now" ? 0 : 61_000);
    if (rest === "now") { const b = await world("user", long), d = b.w.data(b.pool.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(b.w.mark(b.x), 400); d.writeBigUInt64LE(b.w.slot, 408); b.w.setData(b.pool.cfg, b.pool.program, d); b.w.send([po.closeWinner(b.pool, { seat: b.mine.seat, portfolio: b.t.account })]).must(); clock(b, { every: () => 5, px: () => PRICE }); expect(await leave(b, { worst: pct(!long, 200n) })).toMatchObject({ out: true }); vi.restoreAllMocks(); vi.unstubAllGlobals(); clock(a, { every: () => 5, px: () => pct(!long, 30n) }); }
    if (rest === "now") { const none = await leave(a, { ms: 0 }); expect(none).toMatchObject({ out: false, open: buy.qty, asked: false }); }
    const r = await leave(a, { worst: long ? PRICE / 2n : PRICE * 2n }); expect(r, r.lines.join("\n")).toMatchObject({ out: true, asked: false }); expect(a.t.size()).toBe(0n);
  }, 60_000);
  it("no position, but a wish: it is taken back. No seat, no feedProof, a wrong argument: it throws and sends nothing", async () => {
    const a = await world("user", true); a.ask().must(); const s = a.w.data(a.mine.seat); a.w.warp(60n); a.drop().must(); a.w.post(a.x, PRICE); a.w.crank(a.x).must(); expect(await a.order({ buys: false, qty: po.ALL, reduceOnly: true })).toMatchObject({ filled: true }); a.w.setData(a.mine.seat, a.pool.program, s);
    clock(a, { every: () => 5, px: () => PRICE }); expect((await a.t.seat()).asked).toBe(true); expect(await leave(a, { ms: 0 })).toMatchObject({ out: true, asked: false }); expect((await a.t.seat()).asked).toBe(false); const n = a.s.sent.length;
    vi.restoreAllMocks(); vi.unstubAllGlobals(); const t = clock(a, { every: () => 5, px: () => PRICE }); await expect(leave(a, { wallet: Keypair.generate() })).rejects.toThrow("this wallet has no seat in this pool"); await expect(leave(a, { pool: (await a.found()).pool })).rejects.toThrow(/no feedProof/); for (const o of [{ ms: -1 }, { ms: NaN }, { gapBps: 10_000n }, { gapBps: -1n }, { worst: 0n }]) await expect(leave(a, o)).rejects.toThrow(RangeError);
    expect(t.s()).toBeLessThan(1); const y = a.w.userMarket(), theirs = { relayCfg: y.relayCfg, feed: y.source }, mine = a.pool.feedProof!; for (const feedProof of [theirs, { ...theirs, relayCfg: mine.relayCfg }, { ...theirs, feed: mine.feed }]) await expect(leave(a, { pool: { ...a.pool, feedProof } })).rejects.toThrow(/does not price this market/); expect(a.s.sent.length).toBe(n);
  });
  it("a node that fails at every second question, or whose answer to a sent transaction is lost: out all the same. One that is away to the end: it throws and says to call again", async () => {
    const a = await world("user", true), node = a.conn as never as Record<string, (...x: unknown[]) => Promise<unknown>>, read = node.getMultipleAccountsInfo.bind(a.conn), sent = node.sendRawTransaction.bind(a.conn); let n = 0, m = 0, away = false; clock(a, { every: () => 5, px: () => PRICE });
    node.getMultipleAccountsInfo = async (...x) => { if (away || (++n > 2 && n % 2)) throw new Error("fetch failed"); return read(...x); }; node.sendRawTransaction = async (...x) => { const r = await sent(...x); if (++m % 2) throw new Error("fetch failed"); return r; };
    const r = await leave(a); expect(r, r.lines.join("\n")).toMatchObject({ out: true, asked: false });
    const b = await world("user", true), nb = b.conn as never as typeof node, rb = nb.getMultipleAccountsInfo.bind(b.conn); clock(b, { every: () => 5, px: () => PRICE, onPause: () => { away = true; } }); away = false; nb.getMultipleAccountsInfo = async (...x) => { if (away) throw new Error("fetch failed"); return rb(...x); }; await expect(leave(b, { ms: 10_000 })).rejects.toThrow(/fetch failed.*call this again/);
  }, 60_000);
  for (const [who, long] of sides) it(`${who}, the token 30 % better: the market's price would take longer than half of the time to get there, so it closes on the way`, async () => {
    const a = await world("user", long), c = clock(a, { every: () => 5, px: () => pct(!long, 300n) }), r = await leave(a, { ms: 120_000 }); expect(r, r.lines.join("\n")).toMatchObject({ out: true, asked: false }); expect(c.s()).toBeGreaterThan(60); expect(c.s()).toBeLessThan(100);
  });
  it("the first transaction fails and the pushers are silent: the reason is the silence. A node that takes nothing after the wish: it ends all the same, and says that the wish still stands", async () => {
    for (const all of [false, true]) {
      const a = await world("user", true), node = a.conn as never as Record<string, (...x: unknown[]) => Promise<unknown>>, sent = node.sendRawTransaction.bind(a.conn); let n = 0; node.sendRawTransaction = async (...x) => { if (all ? n++ > 0 : n++ === 0) throw new Error("no room"); return sent(...x); };
      const c = clock(a, { every: () => 1e9, px: () => PRICE }), r = await leave(a, { ms: 60_000 }); expect(r, r.lines.join("\n")).toMatchObject({ out: false, asked: all, why: expect.stringMatching(all ? /no room/ : /no new price/) }); expect(c.s()).toBeLessThan(110);
    }
  });
  it("no price for long, and none comes: no wish is written, for nothing could fill it. Without time (`ms: 0`): a wish that stands is filled or taken back, and the market is not moved", async () => {
    const a = await world("user", true); stale(a); clock(a, { every: () => 1e9, px: () => PRICE }); const r = await leave(a, { ms: 60_000 }); expect(r).toMatchObject({ out: false, asked: false, why: expect.stringMatching(/nobody has priced this market for long/) }); expect(r.lines.filter((l) => /asked to close/.test(l))).toEqual([]); vi.restoreAllMocks(); vi.unstubAllGlobals();
    const b = await world("user", true), mark = b.w.mark(b.x); b.ask().must(); clock(b, { every: () => 5, px: () => pct(false, 30n) }).pass(5_000); expect(await leave(b, { ms: 0 })).toMatchObject({ out: true, asked: false }); expect(b.w.mark(b.x)).toBe(mark);
  });
  for (const [who, long] of sides) it(`${who}, somebody has cut the pool's position past the controller, so the market's price waits for a look: the call looks, and it moves`, async () => {
    const a = await world("user", long), d = a.w.data(a.pool.cfg), v = d.readBigUInt64LE(416), low = (1n << 62n) - 1n; expect(v & low).toBeGreaterThan(0n); d.writeBigUInt64LE((v & ~low) | ((v & low) * 2n), 416); a.w.setData(a.pool.cfg, a.pool.program, d); const before = a.w.mark(a.x); clock(a, { every: () => 5, px: () => pct(!long, 30n) });
    expect(await leave(a)).toMatchObject({ out: true }); expect(long ? a.w.mark(a.x) - before : before - a.w.mark(a.x)).toBeGreaterThan(PRICE / 100n);
  });
  // the reader's cases: somebody who had not seen the work, on the head before
  for (const [who, long] of sides) it(`${who}, a wish of before that takes any price, a limit now, and the price runs past the limit while the fill is on its way: the call does not fill that wish, it takes it back; its own wish holds the limit by itself`, async () => {
    for (const before of [true, false]) {
      const a = await world("user", long), node = a.conn as never as Record<string, (...x: unknown[]) => Promise<unknown>>, was = node.getLatestBlockhash.bind(a.conn); let px = PRICE, done = false; if (before) a.ask({ worst: undefined }).must(); clock(a, { every: () => 5, px: () => px });
      node.getLatestBlockhash = async (...x) => { const seat = await a.t.seat(); if (!done && seat.asked && companions.pushFeed.parseFeed(a.w.data(a.x.source)).publishSlot >= seat.askSlot + 15n) { done = true; px = pct(long, 60n); for (let i = 0; i < 2; i++) { a.w.warp(20n); a.w.post(a.x, px); } } return was(...x); };
      const r = await leave(a, { worst: pct(long, 10n), ms: 60_000 }); expect(done).toBe(true); expect(r, r.lines.join("\n")).toMatchObject({ out: false, open: buy.qty, asked: false, why: expect.stringMatching(/past your limit/) }); expect(a.t.size()).toBe(buy.qty); vi.restoreAllMocks(); vi.unstubAllGlobals();
    }
  });
  for (const [who, long] of sides) it(`${who}, a market that is ending and no time (\`ms: 0\`), or one that begins to end when the time is over: it is left all the same`, async () => {
    const a = await world("user", long); stale(a); a.w.send(a.client.startWindDown({ market: a.x.market })).must(); clock(a, { every: () => 1e9, px: () => PRICE }); expect(await leave(a, { ms: 0 })).toMatchObject({ out: true, asked: false }); vi.restoreAllMocks(); vi.unstubAllGlobals();
    const b = await world("user", long); let done = false; const c = clock(b, { every: (i) => (i ? 1e9 : 5), px: () => pct(long, 30n), onPause: () => { if (!done && c.s() >= 2_010) { done = true; b.w.send(b.client.startWindDown({ market: b.x.market })).must(); } } }); b.w.post(b.x, pct(long, 200n)); expect(await leave(b, { ms: 2_010_000, worst: pct(long, 10n) })).toMatchObject({ out: true }); expect(done).toBe(true);
  }, 60_000);
  for (const [who, long] of sides) it(`${who}, no price for more than maxStaleness and the pushers come back past the limit: the market is not moved, and buildExit still leaves at the last price; without any price the reason names buildExit`, async () => {
    const a = await world("user", long), mark = a.w.mark(a.x); stale(a); clock(a, { every: () => 5, px: () => pct(long, 90n) }).pass(5_000); expect(await leave(a, { worst: pct(long, 20n), ms: 30_000 })).toMatchObject({ out: false, asked: false, why: expect.stringMatching(/past your limit/) }); expect(a.w.mark(a.x)).toBe(mark);
    const e = await a.exit(); expect(e.steps.map((x) => x.op)).toContain("windDown"); a.w.send(e.ixs).must(); expect(a.t.size()).toBe(0n); vi.restoreAllMocks(); vi.unstubAllGlobals();
    const b = await world("user", long); stale(b); clock(b, { every: () => 1e9, px: () => PRICE }); expect((await leave(b, { ms: 30_000 })).why).toMatch(/riskExit\.buildExit leaves at the last one, and ends the market for everybody/);
  });
  it("the node refuses the first questions (429): it asks again; a node that never answers: it throws soon", async () => {
    for (const [bad, out] of [[4, true], [99, false]] as const) { const a = await world("user", true), node = a.conn as never as Record<string, (...x: unknown[]) => Promise<unknown>>, read = node.getMultipleAccountsInfo.bind(a.conn); let n = 0; const c = clock(a, { every: () => 5, px: () => PRICE }); node.getMultipleAccountsInfo = async (...x) => { if (++n <= bad) throw new Error("429"); return read(...x); }; if (out) expect(await leave(a)).toMatchObject({ out }); else { await expect(leave(a)).rejects.toThrow("429"); expect(c.s()).toBeLessThan(15); } vi.restoreAllMocks(); vi.unstubAllGlobals(); }
  });
  for (const [who, long] of sides) it(`${who}, gapBps 0 and a price that gets worse each time: the reason is the limit of the wish. A seat that cannot pay the way: no wish is written`, async () => {
    const a = await world("user", long); let n = 0n; clock(a, { every: () => 5, px: () => pct(long, n++) }); expect(await leave(a, { gapBps: 0n, ms: 60_000 })).toMatchObject({ out: false, asked: false, why: expect.stringMatching(/larger gapBps/) }); vi.restoreAllMocks(); vi.unstubAllGlobals();
    const b = await world("user", long, true), d = b.w.data(b.t.account); d.writeBigUInt64LE(0n, PflOff.capital); b.w.setData(b.t.account, b.pool.percolator, d); clock(b, { every: () => 5, px: () => pct(long, 150n) }).pass(5_000); const r = await leave(b, { ms: 60_000 }); expect(r).toMatchObject({ out: false, why: expect.stringMatching(/lost more than it has/) }); expect(r.lines).toEqual([]);
  });
  for (const [who, long] of sides) it(`${who}: the pool closes half of the seat, a wish of before takes any price, a limit now, and the price runs past it on the way: the pool's half goes, the other one stays, and no wish is left`, async () => {
    const a = await world("user", long), k = a.pool; await other(a.s, !long, buy.qty / 2n); a.ask({ worst: undefined }).must(); const d = a.w.data(k.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(a.w.mark(a.x), 400); d.writeBigUInt64LE(a.w.slot, 408); a.w.setData(k.cfg, k.program, d); a.w.send([po.closeWinner(k, { seat: a.mine.seat, portfolio: a.t.account })]).must(); expect(await a.t.seat()).toMatchObject({ forced: true, askQty: po.ALL });
    let px = PRICE, done = false; const c = clock(a, { every: () => 5, px: () => px }), node = a.conn as never as Record<string, (...x: unknown[]) => Promise<unknown>>, was = node.getLatestBlockhash.bind(a.conn); c.pass(10_000); node.getLatestBlockhash = async (...x) => { if (!done) { done = true; px = pct(long, 60n); for (let i = 0; i < 2; i++) { a.w.warp(20n); a.w.post(a.x, px); } } return was(...x); };
    const r = await leave(a, { worst: pct(long, 10n), ms: 90_000 }); expect(r, r.lines.join("\n")).toMatchObject({ out: false, open: buy.qty / 2n, asked: false, why: expect.stringMatching(/past your limit/) }); expect(a.t.size()).toBe(buy.qty / 2n);
  });
  it("a wallet that cannot pay the fee: it says what the node said", async () => {
    const a = await world("user", true); clock(a, { every: () => 5, px: () => PRICE }); (a.conn as never as Record<string, unknown>).sendRawTransaction = async () => { throw new Error("Attempt to debit an account but found no record of a prior credit."); };
    expect(await leave(a, { ms: 10_000 })).toMatchObject({ out: false, open: buy.qty, asked: false, code: null, why: expect.stringMatching(/debit an account/) });
  });
  for (const [who, long] of sides) it(`${who}, the token 12 % better, but the pool is at its stop and the market's price waits: it does not wait with it for long, and is out at the market's; and what is free then goes to the wallet`, async () => {
    const a = await world("user", long), k = a.pool, d = a.w.data(k.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(a.w.mark(a.x), 400); d.writeBigUInt64LE(a.w.slot, 408); a.w.setData(k.cfg, k.program, d); const c = clock(a, { every: () => 5, px: () => pct(!long, 120n) }), before = a.w.mark(a.x); c.pass(5_000); const r = await leave(a);
    expect(r, r.lines.join("\n")).toMatchObject({ out: true, asked: false }); expect(a.w.mark(a.x)).toBe(before); expect(c.s()).toBeLessThan(60); const { amount } = await po.seatWithdrawable(a.conn, await a.found()); expect(amount).toBeGreaterThan(90n * U); (await a.take(amount)).must();
  });
  for (const [who, long] of sides) it(`${who}: a keeper cranks, fills and takes part in it all the while, and the call runs twice at once: both say out`, async () => {
    const a = await world("user", long); clock(a, { every: () => 5, px: () => pct(!long, 30n), onPause: (n) => { if (n % 3 === 0) { a.w.crank(a.x); void a.settle(); } } }); const both = await Promise.all([leave(a), leave(a)]); for (const r of both) expect(r, r.lines.join("\n")).toMatchObject({ out: true, asked: false }); expect(a.t.size()).toBe(0n);
  });
  for (const [who, long] of sides) it(`${who}: the program is stopped at any pause, for 1, 30 or 90 s, and started again: out each time, no wish left, and nothing opened`, async () => {
    for (let kill = 1; kill < 40; kill++) for (const gone of kill % 3 ? [30_000] : [1_000, 90_000]) {
      const a = await world("user", long), c = clock(a, { every: () => 5, px: () => pct(!long, 30n), kill }); let stopped = false; const r = await leave(a).catch((e) => { if (!(e instanceof Stopped)) throw e; stopped = true; return null; });
      if (!stopped) { expect(kill).toBeGreaterThan(5); expect(r).toMatchObject({ out: true }); return; }
      c.revive(); c.pass(gone); const again = await leave(a); expect(again, `${kill} ${gone} ${again.lines.join("\n")}`).toMatchObject({ out: true, asked: false }); expect(a.t.size()).toBe(0n); vi.restoreAllMocks(); vi.unstubAllGlobals();
    }
  }, 120_000);
  for (const [who, long] of sides) for (const every of [1, 2, 5, 13, 24, 30, 45, 60]) for (const late of [false, true]) it(`${who}, a price every ${every} s${late ? ", every third three times as late" : ""}: out, and no wish is left`, async () => {
    const a = await world("user", long), c = clock(a, { every: (i) => (late && i % 3 === 2 ? 3 * every : every), px: () => PRICE }), r = await leave(a, { ms: 900_000 });
    expect(r, r.lines.join("\n")).toMatchObject({ out: true, open: 0n, asked: false, why: null }); expect(a.t.size()).toBe(0n);
  }, 60_000);
  it("by chance: walks of the price, its rhythm, a keeper, the pool's part and stops, all drawn from a number: out each time", async () => {
    const from = Number(process.env.LEAVE_SEED ?? 1), many = Number(process.env.LEAVE_RUNS ?? 12);
    for (let seed = from; seed < from + many; seed++) {
      let z = seed * 7919 + 13; const rnd = () => (z = (z * 48271) % 2147483647) / 2147483647, long = rnd() < 0.5, a = await world("user", long, rnd() < 0.3); if (rnd() < 0.3) await other(a.s, !long, buy.qty / 2n);
      const beat = [1, 3, 8, 20, 45][Math.floor(rnd() * 5)], wild = [0, 10, 40][Math.floor(rnd() * 3)], keeper = rnd() < 0.3; let px = PRICE, stops = 0, r: Awaited<ReturnType<typeof leave>> | null = null; const walk = () => (px = (px * BigInt(Math.round(1000 + (rnd() - 0.5) * wild))) / 1000n, px = px < (PRICE * 8n) / 10n ? (PRICE * 8n) / 10n : px > (PRICE * 12n) / 10n ? (PRICE * 12n) / 10n : px);
      const c = clock(a, { every: () => beat * (0.5 + rnd()), px: walk, onPause: () => { if (keeper && rnd() < 0.5) { a.w.crank(a.x); void a.settle(); } } }); if (rnd() < 0.3) a.ask({ worst: rnd() < 0.5 ? PRICE : undefined });
      while (!r && stops < 9) { const kill = rnd() < 0.4 ? 1 + Math.floor(rnd() * 12) : undefined; c.revive(kill); r = await leave(a, { ms: 1_200_000 }).catch((e) => { if (!(e instanceof Stopped)) throw e; stops++; c.pass(rnd() * 90_000); return null; }); }
      expect(r, `seed ${seed} ${JSON.stringify({ long, beat, wild, keeper, stops })} ${r?.lines.join("\n")}`).toMatchObject({ out: true, asked: false }); if (process.env.LEAVE_OUT) appendFileSync(process.env.LEAVE_OUT, `${seed} ${JSON.stringify({ long, beat, wild, keeper, stops, s: c.s(), sent: r!.lines.length })}\n`); vi.restoreAllMocks(); vi.unstubAllGlobals();
    }
  }, 600_000);
});
