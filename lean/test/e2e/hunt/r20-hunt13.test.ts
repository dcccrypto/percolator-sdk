/** HUNT13 (a fresh reader of the first version for controller c31): the way out without the price servers while a stranger has the pool close the seat; `closeStep`; `send` with other uses of the number on both controllers. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { ORDERS_DIR } from "../launch-world.js";
import { MktOff, startWindDown } from "../../../src/index.js";
import { PRICE, U, buy, failed, po, seated, setUp, type S } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); });
type T = Awaited<ReturnType<typeof seated>>;
const hurt = (s: S) => { const d = s.w.data(s.x.keys.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(s.x.keys.cfg, s.x.keys.program, d); };
const mark = async (s: S, t: T) => { hurt(s); return s.w.send([po.closeWinner(s.x.keys, { seat: (await t.seat()).address, portfolio: t.account })]); };
const settleOf = (s: S, seat: Parameters<typeof po.settleClose>[1]["seat"], portfolio: typeof seat) => s.w.send([...[portfolio, s.x.keys.lpPortfolio].filter((p) => s.w.portfolio(p).legs.length).map((p) => po.fresh(s.x.keys, p)), po.settleClose(s.x.keys, { seat, portfolio, relayCfg: s.x.relayCfg, price: s.x.source })]);
const settle = async (s: S, t: T) => settleOf(s, (await t.seat()).address, t.account);
const CRUMB = 100n;
const put = (s: S, dir: string) => { s.w.svm.addProgramFromFile(s.x.keys.program.toBase58() as never, join(dir, "risk_controller.so")); s.w.warp(1n); };
const locked = async () => {
  const s = setUp(), t = await seated(s), k = s.x.keys, other = Keypair.generate(), theirs = Keypair.generate(); s.w.fund(other.publicKey);
  s.w.send([...po.newSeatIxs(k, { wallet: other.publicKey, portfolio: theirs.publicKey }), ...await s.w.client.deposit({ portfolio: theirs.publicKey, depositor: other.publicKey, sourceToken: s.w.tokenAccount(other.publicKey, 1000n * U), amount: 1000n * U })], [other, theirs]).must();
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
  expect(await t.servers.send(s.conn, { wallet: other.publicKey, key: other, buys: false, qty: buy.qty - CRUMB, worst: (PRICE * 97n) / 100n })).toMatchObject({ filled: true });
  s.desk.down.add(0).add(1).add(2); return { s, t, other, theirs: theirs.publicKey, theirSeat: po.deriveSeat(k.program, k.cfg, other.publicKey)[0] };
};
/** a chain of 0.4 s a slot, a price every slot, and what `each` does ten times a second */
const running = (s: S, each: () => Promise<void> | void) => { let n = 0, on = true; const loop = (async () => { while (on) { if (n++ % 4 === 0) s.w.tick(s.x, PRICE, 1n); await each(); await new Promise((ok) => { setTimeout(ok, 100); }); } })(); return () => { on = false; return loop; }; };
describe("the quickstart without the price servers, as a user runs it", () => {
  it("a stranger takes every wish over at once, has the pool's part settled as early as the program lets them, and hands the pool the next crumb: one run gets the money out", async () => {
    const { s, t, other, theirs, theirSeat } = await locked(), k = s.x.keys, read = (seat: typeof theirSeat, who: typeof s.me) => po.parseSeat(k, who, seat, { owner: k.program, data: s.w.data(seat) }), mineAt = (await t.seat()).address; let marks = 0;
    const stop = running(s, async () => {
      if (!s.w.exists(mineAt) || t.size() === 0n) return;
      if (read(theirSeat, other.publicKey).asked) settleOf(s, theirSeat, theirs); else s.w.send([po.askClose(k, { seat: theirSeat, signer: other.publicKey, qty: CRUMB })], [other]);
      const mine = read(mineAt, s.me); if (mine.forced) await settle(s, t); else if (mine.asked && (await mark(s, t)).ok) marks++;
    });
    const said = await failed(s.go(null)); await stop();
    expect(said).toBe("it went through"); expect(marks).toBeGreaterThan(0); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U); expect(await po.findSeats(s.conn, k.program, s.me)).toEqual([]);
  }, 90_000);
  it("nobody disturbs: a keeper fills the wish, the same run brings the money", async () => {
    const { s, t } = await locked(), stop = running(s, async () => { if (t.size() > 0n) await settle(s, t); }), at = Date.now();
    const said = await failed(s.go(null)); await stop(); expect(said).toBe("it went through"); expect(Date.now() - at).toBeLessThan(20_000); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U);
  }, 90_000);
  it("what is sent is refused because another device has just asked (1042): it looks again", async () => {
    const { s, t } = await locked(), c = s.conn as never as { getLatestBlockhash: (...a: unknown[]) => Promise<unknown> }, real = c.getLatestBlockhash.bind(c); let once = true;
    c.getLatestBlockhash = async (...a) => { if (once) { once = false; s.w.send([po.askClose(s.x.keys, { seat: (await t.seat()).address, signer: s.me, qty: po.ALL, worst: PRICE / 2n })], [s.wallet]).must(); } return real(...a); }; // between the read and the wish
    const stop = running(s, async () => { if (t.size() > 0n) await settle(s, t); }), said = await failed(s.go(null)); await stop(); expect(once).toBe(false); expect(said).toBe("it went through");
  }, 90_000);
});
describe("closeStep: what it says to send", () => {
  const worst = (PRICE * 95n) / 100n, step = async (s: S, t: T) => { const q = await t.seat(), r = await po.closeStep(s.conn, { pool: s.x.keys, portfolio: t.account, address: q.address }, { signer: s.me, worst }); return { ...r, ixs: r.ixs.map((x) => (x.data[0] === 15 ? ["ask", x.data.readBigUInt64LE(8) === po.ALL, x.data.readBigUInt64LE(16)] : x.data[0])) }; };
  it("a free seat, a wish of the owner, a close by the pool: young, later, too old; no position", async () => {
    const { s, t } = await locked(), send = async () => { const q = await t.seat(), r = await po.closeStep(s.conn, { pool: s.x.keys, portfolio: t.account, address: q.address }, { signer: s.me, worst }); if (r.ixs.length) s.w.send(r.ixs, [s.wallet]).must(); };
    expect(await step(s, t)).toEqual({ open: true, forced: false, ixs: [["ask", true, worst]] }); await send();
    expect(await step(s, t)).toEqual({ open: true, forced: false, ixs: [] });
    s.w.warp(101n); s.w.tick(s.x, PRICE); expect(await step(s, t)).toEqual({ open: true, forced: false, ixs: [17, ["ask", true, worst]] }); s.w.send([po.dropClose(s.x.keys, { seat: (await t.seat()).address, signer: s.me })], [s.wallet]).must();
    (await mark(s, t)).must(); expect(await step(s, t)).toEqual({ open: true, forced: true, ixs: [["ask", true, worst]] });
    s.w.warp(150n - (s.w.slot - (await t.seat()).askSlot)); s.w.tick(s.x, PRICE, 0n); expect(await step(s, t)).toEqual({ open: true, forced: true, ixs: [["ask", true, worst]] }); // at any time: it keeps its limit wherever it lands
    s.w.warp(1n); expect(await step(s, t)).toEqual({ open: true, forced: false, ixs: [["ask", true, worst]] }); await send(); s.w.warp(60n); s.w.tick(s.x, PRICE); s.w.send([po.dropClose(s.x.keys, { seat: (await t.seat()).address, signer: s.me })], [s.wallet]).must();
    (await mark(s, t)).must(); await send(); expect(await t.seat()).toMatchObject({ forced: true, askQty: po.ALL, askWorst: worst }); expect((await step(s, t)).ixs).toEqual([]);
    s.w.tick(s.x, PRICE, 20n); (await settle(s, t)).must(); expect(await step(s, t)).toEqual({ open: false, forced: false, ixs: [] });
  });
  it("the owner has asked for a part: that is left alone, then the step asks for all", async () => {
    const { s, t } = await locked(); s.w.send([po.askClose(s.x.keys, { seat: (await t.seat()).address, signer: s.me, qty: 5n })], [s.wallet]).must();
    expect(await step(s, t)).toEqual({ open: true, forced: false, ixs: [] }); s.w.warp(101n); s.w.tick(s.x, PRICE); expect((await step(s, t)).ixs).toEqual([17, ["ask", true, worst]]);
  });
  it("no price, nothing left of the position, a market that ends: it throws and names the way", async () => {
    const { s, t } = await locked(); const m = s.w.market(s.x.market); s.w.warp(m.maxStaleness - (s.w.slot - m.lastOracleSlot)); expect((await step(s, t)).ixs).toHaveLength(1); s.w.warp(1n); await expect(step(s, t)).rejects.toThrow(/no price for a long time.*startWindDown.*for everybody/);
    s.w.send([startWindDown(s.w.programs.percolator, { market: s.x.market })]).must(); await expect(step(s, t)).rejects.toThrow(/is ending: riskExit.buildExit/);
    const l = await locked(), d = l.s.w.data(l.s.x.market); for (const at of [MktOff.oiLong, MktOff.oiShort]) d.writeBigUInt64LE(0n, at); l.s.w.setData(l.s.x.market, l.s.w.programs.percolator, d); await expect(step(l.s, l.t)).rejects.toThrow(/nothing is left/);
  });
});
describe("the pool's close can be settled at any moment", () => {
  for (const race of [true, false]) it(race ? "between a read of the quickstart and what it sends: never worse than the 10 % of the text" : "control: no race, the same price move", async () => {
    const l = await locked(), { s, t, other, theirSeat, theirs } = l; (await mark(s, t)).must(); s.w.tick(s.x, PRICE, 20n);
    const c = s.conn as never as { getLatestBlockhash: (...a: unknown[]) => Promise<unknown> }, real = c.getLatestBlockhash.bind(c); let once = race; // a keeper settles while the quickstart waited for the servers
    c.getLatestBlockhash = async (...a) => { if (once) { once = false; (await settle(s, t)).must(); } return real(...a); };
    expect(await failed(s.go())).toMatch(/the pool itself closes this position now|a close of it is asked on the chain/); expect(await t.seat()).toMatchObject({ askQty: po.ALL, askWorst: (s.w.mark(s.x) * 95n) / 100n });
    // the other side goes into the pool, and the token's price is 25 % lower for a moment while the mark is where it was
    s.w.send([po.askClose(s.x.keys, { seat: theirSeat, signer: other.publicKey, qty: po.ALL })], [other]).must(); s.w.tick(s.x, PRICE, 20n); settleOf(s, theirSeat, theirs).must();
    s.w.warp(1n); s.w.post(s.x, (PRICE * 75n) / 100n); const m = s.w.mark(s.x), r = await settle(s, t); const line = r.logs.split("\n").find((x: string) => x.startsWith("Program log: 0xab, 0x2,"));
    const px = line ? BigInt(line.split(", ")[2]) : 0n;
    expect(px === 0n || px * 1000n >= m * 899n, `filled at ${px}, mark ${m}`).toBe(true);
  });
});
describe("in the 3 s in which the quickstart waits for servers that do not answer", () => {
  it("a keeper settles the pool's close: no wish without a limit is left on a seat that nobody closes", async () => {
    const { s, t } = await locked(); s.desk.down.clear(); s.desk.odd = (_, m) => m.t === "hello"; (await mark(s, t)).must(); s.w.tick(s.x, PRICE, 20n);
    const run = failed(s.go()); await new Promise((ok) => { setTimeout(ok, 1_500); }); (await settle(s, t)).must(); s.w.warp(1n);
    let seen = await t.seat(); for (let i = 0; i < 40 && !seen.asked; i++) { await new Promise((ok) => { setTimeout(ok, 100); }); seen = await t.seat(); }
    await run; expect(seen).toMatchObject({ asked: true, forced: false, askQty: po.ALL }); expect(seen.askWorst).toBeGreaterThan(0n);
  });
});
describe.skipIf(!process.env.LEAN_C30_ELF_DIR)("send, random uses of the number by ops 12, 15, 21 (fresh and taken over), alone and bundled with another seat's, logs whole, cut or gone", () => {
  for (const dir of ["", process.env.LEAN_C30_ELF_DIR!]) it(`never the opposite of what happened, controller ${dir ? "c30" : "c33"}`, async () => {
    let not = 0, open = 0, held = 0, taken = 0;
    for (let seed = 1; seed <= Number(process.env.SEEDS ?? 6); seed++) {
      let n = seed * 7919; const r = () => ((n = (n * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
      const { s, t, other, theirSeat } = await locked(); if (dir) put(s, dir); s.desk.down.clear(); const seat = (await t.seat()).address, base = t.size(), k = s.x.keys, fills = seed % 2 === 0, cuts = new Map<string, number>(); let hidden = "", busy = true;
      const servers = await po.OrderServers.connect(s.desk.urls, k, s.desk.make);
      const c = s.conn as never as { getSignaturesForAddress: (...a: unknown[]) => Promise<{ signature: string }[]>; getTransaction: (...a: unknown[]) => Promise<{ meta: { logMessages: string[] } } | null> }, list = c.getSignaturesForAddress.bind(c), get = c.getTransaction.bind(c);
      c.getSignaturesForAddress = async (...a) => (await list(...a)).filter((x) => x.signature !== hidden);
      c.getTransaction = async (...a) => { const x = await get(...a), q = String(a[0]); if (!x) return x; if (!cuts.has(q)) cuts.set(q, r()); const u = cuts.get(q)!, l = x.meta.logMessages, i = Math.floor(u * 10 * l.length) % l.length;
        return u < 0.6 ? x : { ...x, meta: { ...x.meta, logMessages: u < 0.7 ? [] : u < 0.85 ? ["Log truncated", ...l.slice(i)] : [...l.slice(0, i), "Log truncated", ...l.slice(i + 2)] } }; };
      s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (!busy) return true; busy = false; setTimeout(() => {
        s.w.warp(1n); if (fills) { expect(s.desk.fill(m).ok).toBe(true); hidden = s.desk.landed.at(-1)!.sig; s.w.warp(1n); }
        for (let i = 0; i < 6; i++) {
          hurt(s); const own = () => { const u = r(); return u < 0.3 ? po.askClose(k, { seat, signer: s.me, qty: r() < 0.6 ? po.ALL : 5n, worst: r() < 0.3 ? PRICE / 2n : undefined }) : u < 0.8 ? po.closeWinner(k, { seat, portfolio: t.account }) : u < 0.9 ? po.setKey(k, { wallet: s.me, place: 1 }) : po.dropClose(k, { seat, signer: s.me }); };
          const theirs = () => (r() < 0.7 ? po.askClose(k, { seat: theirSeat, signer: other.publicKey, qty: 5n }) : po.dropClose(k, { seat: theirSeat, signer: other.publicKey })), ixs = Array.from({ length: 1 + Math.floor(r() * 3) }, () => (r() < 0.65 ? own() : theirs())), who = [s.wallet, other].filter((w) => ixs.some((x) => x.keys.some((q) => q.isSigner && q.pubkey.equals(w.publicKey))));
          const seq = () => po.parseSeat(k, s.me, seat, { owner: k.program, data: s.w.data(seat) }).seq, was = seq(), ok = s.w.send(ixs, who).ok; if (ok && ixs.some((x) => x.data[0] === 21) && seq() === was) taken++; s.w.warp(r() < 0.2 ? 160n : BigInt(1 + Math.floor(r() * 3)));
        }
      }, 20); return true; };
      const got = await Promise.race([servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: U / 50n }).catch(() => null), new Promise<null>((ok) => { setTimeout(() => ok(null), 3_500); })]);
      const did = t.size() > base; if (fills && did) held++; if (!got) open++; else { expect(got.filled, `seed ${seed}`).toBe(did); if (!got.filled) not++; }
    }
    expect(not + open).toBeGreaterThan(0); expect(held).toBeGreaterThan(1); if (dir) expect(taken).toBe(0);
  });
});
describe("words", () => {
  it.skipIf(!process.env.LEAN_C30_ELF_DIR)("controller c30, the pool closes the seat, servers away: nothing is sent that it refuses", async () => {
    const l = await locked(), { s, t } = l; put(s, process.env.LEAN_C30_ELF_DIR!); (await mark(s, t)).must(); const n = s.sent.length, said = await failed(s.go()); expect(s.sent.length).toBe(n);
    expect(said).toMatch(/the pool itself closes this position now/);
  });
  it("README: more than 10 % between the token's price and the market's: the pool's part goes, the rest stays open, the wish for it too", async () => {
    const { s, t } = await locked(), seat = (await t.seat()).address; (await mark(s, t)).must(); s.w.send([po.askClose(s.x.keys, { seat, signer: s.me, qty: po.ALL, worst: PRICE / 2n })], [s.wallet]).must();
    s.w.tick(s.x, PRICE, 20n); s.w.warp(1n); s.w.post(s.x, (PRICE * 85n) / 100n); (await settle(s, t)).must(); expect(t.size()).toBe(buy.qty - CRUMB); expect(await t.seat()).toMatchObject({ asked: true, forced: false, askWorst: PRICE / 2n });
    expect(await po.closeStep(s.conn, { pool: s.x.keys, portfolio: t.account, address: seat }, { signer: s.me, worst: PRICE / 2n })).toEqual({ open: true, forced: false, ixs: [] });
  });
  it("all of it is already asked for: the reason of seatWithdrawable names only what the program takes", async () => {
    const { s, t } = await locked(), seat = (await t.seat()).address; (await mark(s, t)).must(); const ask = () => s.w.send([po.askClose(s.x.keys, { seat, signer: s.me, qty: po.ALL })], [s.wallet]); ask().must(); s.w.warp(1n);
    const { reason } = await po.seatWithdrawable(s.conn, { pool: s.x.keys, portfolio: t.account, address: seat }), r = ask(); expect(r.ok || !/ask for all/.test(reason!)).toBe(true);
  });
});
