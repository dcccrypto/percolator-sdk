/** HUNT14 (the first fresh reader of `closeStep`): strangers, late landings and both controllers; whose price limit holds; a wish on an empty seat. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { PRICE, U, buy, failed, po, seated, setUp, type S } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); });
type T = Awaited<ReturnType<typeof seated>>; const CRUMB = 100n, C30 = process.env.LEAN_C30_ELF_DIR!;
const hurt = (s: S) => { const d = s.w.data(s.x.keys.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(s.x.keys.cfg, s.x.keys.program, d); };
const put = (s: S, dir: string) => { s.w.svm.addProgramFromFile(s.x.keys.program.toBase58() as never, join(dir, "risk_controller.so")); s.w.warp(1n); };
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
  const step = (worst: bigint) => po.closeStep(s.conn, { pool: k, portfolio: t.account, address: seat }, { signer: s.me, worst });
  return { s, t, k, other, seat, theirSeat, at, mark, settle, crumb, step };
};
/** price and quantity of a settled wish in the log */
const fillOf = (r: { ok: boolean; logs: string }) => { const l = r.ok && r.logs.split("\n").find((x) => x.startsWith("Program log: 0xab, 0x2,")); if (!l) return null; const p = l.split(", "); return { px: BigInt(p[2]), qty: BigInt(p[3]) }; };
const codeOf = (r: { logs: string }) => { const m = /custom program error: 0x([0-9a-f]+)/.exec(r.logs) ?? /"?Custom"?[ :(]+(\d+)/i.exec(r.logs); return m ? (r.logs.includes("0x" + m[1]) ? parseInt(m[1], 16) : Number(m[1])) : -1; };

describe("random strangers, prices, waits; what is sent lands up to 4 slots after the read", () => {
  for (const dir of ["", C30]) it(`controller ${dir ? "c30" : "c33"}`, async () => {
    const tally = { fills: 0, forcedFills: 0, refused: 0, asks: 0, wide: 0, calmMost: 0, early: 0, left: 0 };
    for (let seed = 1; seed <= Number(process.env.SEEDS ?? 6); seed++) {
      let n = seed * 104_729; const r = () => ((n = (n * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
      const long = seed % 2 === 0, v = await world(long), { s, t } = v; if (dir) put(s, dir); let src = PRICE, limit = 0n;
      const settle = () => { const b = v.at(), m = s.w.mark(s.x), f = fillOf(v.settle()); if (!f) return; tally.fills++; if (b.forced) tally.forcedFills++;
        const bad = long ? m - f.px : f.px - m; expect(b.forced ? bad * 1000n <= m * 101n : long ? f.px >= limit : f.px <= limit, `seed ${seed}: ${JSON.stringify({ forced: b.forced, px: String(f.px), m: String(m), limit: String(limit) })}`).toBe(true); };
      const act = () => { const u = r(); if (u < 0.35) v.mark(); else if (u < 0.6) settle(); else if (u < 0.75) v.crumb(r() < 0.1 ? po.ALL : BigInt(1 + Math.floor(r() * 5000))); else if (u < 0.9) v.settle(false); else src = (PRICE * BigInt(86 + Math.floor(r() * 29))) / 100n; };
      const go = async (late: () => void) => {
        const m = s.w.mark(s.x), worst = (m * (long ? 95n : 105n)) / 100n; const q = await v.step(worst); expect(q.open).toBe(t.size() > 0n); late();
        if (!q.ixs.length) return q.open; const res = s.w.send(q.ixs, [s.wallet]);
        if (!res.ok) { tally.refused++; expect([1042, 1052], `seed ${seed} ${res.logs.slice(-300)}`).toContain(codeOf(res)); } else { tally.asks++; const a = v.at(); limit = worst; expect(a.askWorst, `seed ${seed}: a wish without its limit`).toBe(worst); if (a.forced) tally.wide++; if (t.size() === 0n) tally.left++; }
        return q.open; };
      for (let i = 0; i < 40 && t.size() > 0n; i++) {
        await go(() => { for (let j = Math.floor(r() * 5); j > 0; j--) { act(); s.w.warp(1n); } });
        for (let j = Math.floor(r() * 3); j >= 0; j--) { act(); s.w.tick(s.x, src, r() < 0.05 ? 155n : BigInt(1 + Math.floor(r() * 9))); }
      }
      if (t.size() === 0n) tally.early++;
      let c = 0; for (; c < 200 && (await go(() => {})); c++) { s.w.tick(s.x, s.w.mark(s.x), 3n); settle(); } // calm: a keeper and a user, one look every 3 slots
      expect(t.size(), `seed ${seed}`).toBe(0n); tally.calmMost = Math.max(tally.calmMost, c);
    }
    expect(tally.fills).toBeGreaterThan(5); expect(tally.asks).toBeGreaterThan(3);
  }, 400_000);
});
/** the pool has this much money */
const poor = (v: Awaited<ReturnType<typeof world>>, cap: bigint) => { const { s, k } = v, d = s.w.data(k.lpPortfolio); expect(d.readBigUInt64LE(104)).toBe(s.w.portfolio(k.lpPortfolio).capital); d.writeBigUInt64LE(cap, 104); s.w.setData(k.lpPortfolio, k.percolator, d); };
describe("the pool closes the seat first, and the token's price is 9 % lower for a moment", () => {
  it("only the pool's part goes at that; all that closeStep asks for keeps `worst`, also when the pool takes the seat over once more", async () => {
    const v = await world(), { s, t } = v, worst = (PRICE * 99n) / 100n; v.mark().must(); const q = await v.step(worst); expect(q).toMatchObject({ open: true, forced: true, ixs: [{}] }); s.w.send(q.ixs, [s.wallet]).must();
    s.w.tick(s.x, PRICE, 20n); s.w.warp(1n); s.w.post(s.x, (PRICE * 91n) / 100n); expect(fillOf(v.settle())).toEqual({ px: (PRICE * 91n) / 100n, qty: CRUMB }); expect(t.size()).toBe(buy.qty - CRUMB);
    expect(v.at()).toMatchObject({ asked: true, forced: false, askWorst: worst }); v.crumb(); s.w.tick(s.x, PRICE, 20n); v.settle(false); v.mark().must(); expect(v.at()).toMatchObject({ forced: true, askWorst: worst });
    s.w.tick(s.x, PRICE, 16n); // since c34 a price for it is made 15 slots after the mark
    expect(fillOf(v.settle())!.px).toBeGreaterThanOrEqual(worst); expect(t.size()).toBe(0n);
  });
  it("the wish lands after that close is over: it keeps its limit there too", async () => {
    const v = await world(), { s } = v, worst = (PRICE * 95n) / 100n; v.mark().must(); s.w.warp(14n); const q = await v.step(worst); expect(q.forced).toBe(true); s.w.tick(s.x, PRICE, 6n); v.settle().must(); s.w.send(q.ixs, [s.wallet]).must(); expect(v.at()).toMatchObject({ asked: true, forced: false, askWorst: worst });
  });
  it("the wish has its own time beside the pool's close: young it is left alone, then asked anew, also after the owner took it back", async () => {
    const v = await world(), { s } = v, worst = PRICE / 2n, kinds = async () => { const q = await v.step(worst); expect(q.open).toBe(true); return [q.forced, ...q.ixs.map((x) => x.data[0])]; }, go = async () => { s.w.send((await v.step(worst)).ixs, [s.wallet]).must(); };
    const to = (n: bigint) => { s.w.warp(n - s.w.slot); s.w.tick(s.x, PRICE, 0n); }; v.mark().must(); const t0 = v.at().askSlot; to(t0 + 20n); await go(); expect(v.at()).toMatchObject({ forced: true, askQty: po.ALL, askWorst: worst, askSlot: t0, ownSlot: t0 + 20n });
    to(t0 + 120n); expect(await kinds()).toEqual([true]); to(t0 + 121n); expect(await kinds()).toEqual([true, 17, 15]); await go(); expect(v.at()).toMatchObject({ forced: true, askSlot: t0, ownSlot: t0 + 121n });
    to(t0 + 150n); expect(await kinds()).toEqual([true]); to(t0 + 151n); expect(await kinds()).toEqual([false]); to(t0 + 222n); expect(await kinds()).toEqual([false, 17, 15]); await go(); expect(v.at()).toMatchObject({ forced: false, askQty: po.ALL, ownSlot: t0 + 222n });
    const w = await world(); w.mark().must(); w.s.w.send((await w.step(worst)).ixs, [w.s.wallet]).must(); w.s.w.warp(60n); w.s.w.tick(w.s.x, PRICE); w.s.w.send([po.dropClose(w.k, { seat: w.seat, signer: w.s.me })], [w.s.wallet]).must();
    expect(w.at()).toMatchObject({ forced: true, askQty: 0n }); expect((await w.step(worst)).ixs).toHaveLength(1); w.s.w.warp(po.PUSH_LIFE); w.s.w.tick(w.s.x, PRICE); const q = await w.step(worst); expect(q).toMatchObject({ forced: false, ixs: [{}] }); w.s.w.send(q.ixs, [w.s.wallet]).must();   });
});
describe("the pool has money for a part of the position only", () => {
  for (const taken of [false, true]) it(`${taken ? "the pool closes the seat" : "a free seat"}: a fill closes that part, the rest stays asked within \`worst\` and goes when the pool has more`, async () => {
    const v = await world(), { s, t } = v, worst = (PRICE * 95n) / 100n; poor(v, 3n * U); if (taken) v.mark().must(); s.w.send((await v.step(worst)).ixs, [s.wallet]).must();
    s.w.tick(s.x, PRICE, 20n); v.settle().must(); const left = t.size(); expect(left).toBeGreaterThan(0n); expect(left).toBeLessThan(buy.qty / 2n);
    expect(v.at()).toMatchObject({ asked: true, forced: false, askWorst: worst }); expect(await v.step(worst)).toEqual({ open: true, forced: false, ixs: [] });
    poor(v, 1000n * U); s.w.warp(1n); s.w.post(s.x, PRICE / 2n); v.settle(); expect(t.size()).toBe(left); // half the price: not at that
    for (let i = 0; i < 60 && (await v.step(worst)).open; i++) { const { ixs } = await v.step(worst); if (ixs.length) s.w.send(ixs, [s.wallet]).must(); s.w.tick(s.x, PRICE, 5n); v.settle(); } expect(t.size()).toBe(0n);
  });
  it("`poolPart`: a keeper settles only what the pool closes itself; the owner's wish stays", async () => {
    const v = await world(), { s, t, k } = v; v.mark().must(); s.w.send((await v.step(PRICE / 2n)).ixs, [s.wallet]).must(); s.w.tick(s.x, PRICE, 20n);
    s.w.send([po.fresh(k, t.account), po.fresh(k, k.lpPortfolio), po.settleClose(k, { seat: v.seat, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source, poolPart: true })]).must(); expect(t.size()).toBe(buy.qty - CRUMB); expect(v.at()).toMatchObject({ asked: true, forced: false, askWorst: PRICE / 2n });
  });
});
describe("a stranger who never lets go: settle, next crumb and mark in one go, each time as early as the program lets them", () => {
  it("controller c33: out in the first round (c30 lets them keep it up)", async () => {
    const v = await world(), { s, t } = v; v.mark(); s.w.send((await v.step((PRICE * 95n) / 100n)).ixs, [s.wallet]).must(); v.crumb(); s.w.tick(s.x, PRICE, 16n); v.settle(); expect(t.size()).toBe(0n);
  });
  it("the quickstart gets out in one run, although it never finds the seat free", async () => {
    const v = await world(), { s, t } = v; s.desk.down.add(0).add(1).add(2); v.crumb(); s.w.tick(s.x, PRICE, 12n); v.mark().must(); let n = 0, rounds = 0; // each time in one go, so that nothing of the owner's lands in between
    const clock = setInterval(() => { if (t.size() === 0n) return; if (n++ % 2 === 0) s.w.tick(s.x, PRICE, 2n); v.crumb(); if (v.settle().ok) { rounds++; v.settle(false); if (t.size() > 0n) v.mark(); } }, 100);
    const said = await failed(s.go(null)); clearInterval(clock); expect(said).toBe("it went through"); expect(rounds).toBeGreaterThan(0); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U);
  }, 90_000);
});
describe("the position is closed by an order from another device between the read and the wish, which lands on an empty seat", () => {
  const late = async () => {
    const v = await world(), { s, t } = v, q = await v.step((PRICE * 95n) / 100n);
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: false, qty: po.ALL, reduceOnly: true, worst: PRICE / 2n })).toMatchObject({ filled: true }); expect(t.size()).toBe(0n);
    s.w.send(q.ixs, [s.wallet]).must(); expect(v.at()).toMatchObject({ asked: true, forced: false }); return v;
  };
  for (const forced of [false, true]) it(`closeStep stays \`open\` until ${forced ? "a wish that the pool holds" : "the wish"} is off the seat, and says so just when the program lets it go`, async () => {
    const v = await late(), { s, t, seat } = v; let sent = 0, open = true; const drop = () => s.w.send([po.dropClose(s.x.keys, { seat, signer: s.me })], [s.wallet]);
    if (forced) { const d = s.w.data(seat); d[6] = 2; d.fill(0, 112, 128); s.w.setData(seat, s.x.keys.program, d); }
    for (let i = 0; i < 400 && open; i++) {
      const n = await v.step(PRICE / 2n); open = n.open; if (open && !n.ixs.length) expect(n.forced).toBe(forced);
      if (n.ixs.length) { sent++; s.w.send(n.ixs, [s.wallet]).must(); } else if (open) { expect(codeOf(drop())).toBe(1052); s.w.tick(s.x, PRICE, 1n); }
    }
    expect({ open, sent, asked: v.at().asked }).toEqual({ open: false, sent: 1, asked: false }); expect((await po.seatWithdrawable(s.conn, { pool: s.x.keys, portfolio: t.account, address: seat })).amount).toBeGreaterThan(90n * U);
  });
  it("the quickstart waits for it and brings the money in this run; without time to wait it says to come back", async () => {
    const { s } = await late(); expect(await failed(s.go())).toMatch(/run this program again/); const clock = setInterval(() => s.w.tick(s.x, PRICE, 2n), 150);
    const said = await failed(s.go(null)); clearInterval(clock); expect(said).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U); expect(await po.findSeats(s.conn, s.x.keys.program, s.me)).toEqual([]);
  }, 90_000);
  it("a node that fails while it waits is said at once, not after a minute", async () => {
    const { s } = await late(), at = Date.now(); (s.conn as never as { getLatestBlockhash: () => Promise<never> }).getLatestBlockhash = async () => { throw new Error("node down"); };
    expect(await failed(s.go(null))).toMatch(/node down/); expect(Date.now() - at).toBeLessThan(10_000);
  });
});
