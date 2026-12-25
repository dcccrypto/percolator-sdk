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
  const step = (worst: bigint, forcedAll = true) => po.closeStep(s.conn, { pool: k, portfolio: t.account, address: seat }, { signer: s.me, worst, forcedAll });
  return { s, t, k, other, seat, theirSeat, at, mark, settle, crumb, step };
};
/** price and quantity of a settled wish in the log */
const fillOf = (r: { ok: boolean; logs: string }) => { const l = r.ok && r.logs.split("\n").find((x) => x.startsWith("Program log: 0xab, 0x2,")); if (!l) return null; const p = l.split(", "); return { px: BigInt(p[2]), qty: BigInt(p[3]) }; };
const codeOf = (r: { logs: string }) => { const m = /custom program error: 0x([0-9a-f]+)/.exec(r.logs) ?? /"?Custom"?[ :(]+(\d+)/i.exec(r.logs); return m ? (r.logs.includes("0x" + m[1]) ? parseInt(m[1], 16) : Number(m[1])) : -1; };

describe("random strangers, prices, waits; what is sent lands up to 4 slots after the read", () => {
  for (const dir of ["", C30]) it(`controller ${dir ? "c30" : "c32"}`, async () => {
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
        if (!res.ok) { tally.refused++; expect([1042, 1052], `seed ${seed} ${res.logs.slice(-300)}`).toContain(codeOf(res)); } else { tally.asks++; const a = v.at(); if (!a.forced) { limit = worst; expect(a.askWorst, `seed ${seed}: a wish without a limit on a free seat`).toBe(worst); } else tally.wide++; if (t.size() === 0n) tally.left++; }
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
describe("the pool closes the seat first, and the token's price is 9 % lower for a moment: `forcedAll` says whether all may go at that", () => {
  const worst = (PRICE * 99n) / 100n, first = async (forcedAll: boolean) => {
    const v = await world(), { s } = v; v.mark().must(); const q = await v.step(worst, forcedAll); expect(q).toMatchObject({ open: true, forced: true }); if (q.ixs.length) s.w.send(q.ixs, [s.wallet]).must();
    s.w.tick(s.x, PRICE, 20n); s.w.warp(1n); s.w.post(s.x, (PRICE * 91n) / 100n); return { ...v, f: fillOf(v.settle())! };
  };
  it("yes: all of it, 9 % under the market's price", async () => { const { f, t } = await first(true); expect(f.px).toBe((PRICE * 91n) / 100n); expect(t.size()).toBe(0n); });
  it("no: only the pool's part, and all the rest within `worst`, also when a stranger has the pool take the seat over once more", async () => {
    const v = await first(false), { s, t, f } = v, all = t.size(); expect(f).toEqual({ px: (PRICE * 91n) / 100n, qty: CRUMB }); expect(all).toBe(buy.qty - CRUMB); v.crumb(); s.w.tick(s.x, PRICE, 20n); v.settle(false);
    s.w.send((await v.step(worst, false)).ixs, [s.wallet]).must(); v.mark().must(); expect(v.at()).toMatchObject({ forced: true, askWorst: worst }); s.w.tick(s.x, PRICE, 20n);
    expect(fillOf(v.settle())!.px).toBeGreaterThanOrEqual(worst); expect(t.size()).toBe(0n);
  });
});
describe("a stranger who never lets go: settle, next crumb and mark in one go, each time as early as the program lets them", () => {
  it("controller c32: out in the first round (c30 lets them keep it up; that is why c32 was made)", async () => {
    const v = await world(), { s, t } = v; v.mark(); s.w.send((await v.step((PRICE * 95n) / 100n)).ixs, [s.wallet]).must(); v.crumb(); s.w.tick(s.x, PRICE, 16n); v.settle(); expect(t.size()).toBe(0n);
  });
  it("the quickstart gets out in one run, although it never finds the seat free (without `forcedAll` it would not)", async () => {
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
    if (forced) { const d = s.w.data(seat); d[6] = 2; s.w.setData(seat, s.x.keys.program, d); }
    for (let i = 0; i < 400 && open; i++) {
      const n = await v.step(PRICE / 2n); open = n.open; if (open) expect(n.forced).toBe(forced);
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
