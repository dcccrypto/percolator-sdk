/**
 * The pool closes a winning seat (op 21) and somebody on the other side hands the pool a crumb each time (council rw-closed-1225-r1, N1). Since then the controller keeps what the
 * owner asked for, and lets them ask for all while the pool closes the seat. What this package makes of it: the quickstart, and the count of used numbers in `send`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import { ORDERS_DIR } from "../launch-world.js";
import { PRICE, U, buy, failed, po, seated, setUp, type S } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); });
type T = Awaited<ReturnType<typeof seated>>;
/** the pool has lost much: it may close winners now */
const hurt = (s: S) => { const d = s.w.data(s.x.keys.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(s.x.keys.cfg, s.x.keys.program, d); };
const mark = async (s: S, t: T) => { hurt(s); return s.w.send([po.closeWinner(s.x.keys, { seat: (await t.seat()).address, portfolio: t.account })]); };
const settle = async (s: S, t: T) => s.w.send([...[t.account, s.x.keys.lpPortfolio].filter((p) => s.w.portfolio(p).legs.length).map((p) => po.fresh(s.x.keys, p)), po.settleClose(s.x.keys, { seat: (await t.seat()).address, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]);
/** our seat holds 0.2 contracts, another seat all but a crumb of the other side */
const locked = async () => {
  const s = setUp(), t = await seated(s), k = s.x.keys, other = Keypair.generate(), theirs = Keypair.generate(), crumb = 100n; s.w.fund(other.publicKey);
  s.w.send([...po.newSeatIxs(k, { wallet: other.publicKey, portfolio: theirs.publicKey }), ...await s.w.client.deposit({ portfolio: theirs.publicKey, depositor: other.publicKey, sourceToken: s.w.tokenAccount(other.publicKey, 1000n * U), amount: 1000n * U })], [other, theirs]).must();
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
  expect(await t.servers.send(s.conn, { wallet: other.publicKey, key: other, buys: false, qty: buy.qty - crumb, worst: (PRICE * 97n) / 100n })).toMatchObject({ filled: true });
  s.desk.down.add(0).add(1).add(2); return { s, t, crumb };
};

describe("the quickstart gets out, the servers away and a crumb of the other side in the pool", () => {
  it("the pool has marked the seat first: all of it is asked for, once, and goes at the next price", async () => {
    const { s, t } = await locked(); (await mark(s, t)).must(); expect(await t.seat()).toMatchObject({ forced: true, askQty: 0n });
    expect(await failed(s.go())).toMatch(/the pool itself closes this position now.*run this program again$/);
    expect(await t.seat()).toMatchObject({ forced: true, askQty: po.ALL, askWorst: (s.w.mark(s.x) * 95n) / 100n });
    const asks = () => s.sent.flatMap((x) => x.instructions).filter((x) => x.programId.equals(s.x.keys.program) && x.data[0] === 15).length, sent = asks(); expect(sent).toBe(1); expect(await failed(s.go())).toMatch(/the pool itself closes this position now/); expect(asks()).toBe(sent); // not again
    s.w.tick(s.x, PRICE, 20n); (await settle(s, t)).must(); expect(t.size()).toBe(0n);
    expect(await failed(s.go())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U);
  });
  it("marked again after each step of ours: a few runs, and the money is out", async () => {
    const { s, t } = await locked(); let runs = 0;
    for (; runs < 5 && (await failed(s.go())) !== "it went through"; runs++) { await mark(s, t); s.w.tick(s.x, PRICE, 20n); await settle(s, t); await mark(s, t); }
    expect(runs).toBeLessThan(4); expect(await po.findSeats(s.conn, s.x.keys.program, s.me)).toEqual([]); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U);
  });
});

describe("send: a wish that the pool takes over uses no number", () => {
  const evil = Keypair.generate().publicKey, ask = "Program log: 0xab, 0x1, 0x0, 0x64, 0x1";
  /** [what else is in the transaction that takes the wish over, with another seat's wish?, what the node makes of its log] */
  const cases: [string, boolean, (logs: string[], pool: string) => string[]][] = [
    ["", false, (l) => l], [" with its worst price", false, (l) => l], [" in one transaction with a wish of another seat", true, (l) => l],
    [" in one transaction with a wish of another seat, and the first lines are cut out of the log", true, (l, pool) => ["Log truncated", ...l.slice(l.indexOf(`Program ${pool} success`) + 1)]],
    [" after another program has asked for a close from inside", false, (l, pool) => [`Program ${evil} invoke [1]`, `Program ${pool} invoke [2]`, ask, `Program ${pool} success`, `Program ${evil} success`, ...l]],
  ];
  for (const [name, both, cut] of cases) it(`our order fills, a close is asked, the pool takes it over${name}, and the node's list lacks the fill: not "not filled"`, async () => {
    const s = setUp(), t = await seated(s), k = s.x.keys, other = Keypair.generate(), theirs = Keypair.generate(), seat = (await t.seat()).address; let hidden = "", taken = "", done = false, asked = 0;
    s.w.fund(other.publicKey); s.w.send(po.newSeatIxs(k, { wallet: other.publicKey, portfolio: theirs.publicKey }), [other, theirs]).must();
    const c = s.conn as never as { getSignaturesForAddress: (...a: unknown[]) => Promise<{ signature: string }[]> }, real = c.getSignaturesForAddress.bind(c);
    const d = s.conn as never as { getTransaction: (...a: unknown[]) => Promise<{ meta: { logMessages: string[] } } | null> }, get = d.getTransaction.bind(d);
    d.getTransaction = async (...a) => { const x = await get(...a); return x && a[0] === taken ? { ...x, meta: { ...x.meta, logMessages: cut(x.meta.logMessages, k.program.toBase58()) } } : x; };
    c.getSignaturesForAddress = async (...a) => { const r = await real(...a); return asked++ < 2 ? r.filter((x) => x.signature !== hidden) : r; };
    s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (done) return true; done = true; setTimeout(() => {
      s.w.warp(1n); expect(s.desk.fill(m).ok).toBe(true); hidden = s.desk.landed.at(-1)!.sig; s.w.warp(1n);
      const before = po.parseSeat(k, s.me, seat, { owner: k.program, data: s.w.data(seat) }).seq;
      s.w.send([po.askClose(k, { seat, signer: s.me, qty: po.ALL, worst: name.includes("worst") ? PRICE / 2n : undefined })], [s.wallet]).must(); s.w.warp(1n); hurt(s);
      s.w.send([po.closeWinner(k, { seat, portfolio: t.account }), ...(both ? [po.askClose(k, { seat: po.deriveSeat(k.program, k.cfg, other.publicKey)[0], signer: other.publicKey, qty: po.ALL })] : [])], both ? [other] : []).must(); taken = s.desk.landed.at(-1)!.sig; s.w.warp(1n);
      expect(po.parseSeat(k, s.me, seat, { owner: k.program, data: s.w.data(seat) })).toMatchObject({ forced: true, askQty: po.ALL, seq: before + 1n });
    }, 50); return true; };
    const r = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    expect(t.size()).toBe(buy.qty); expect(asked).toBeGreaterThan(2); expect(r).toMatchObject({ filled: true });
  });
  it("our order fills, the pool closes a seat that nobody asked to close, which its log names too, and the node's list lacks the fill: not \"not filled\"", async () => {
    const s = setUp(), t = await seated(s); let hidden = "", asked = 0, done = false; const c = s.conn as never as { getSignaturesForAddress: (...a: unknown[]) => Promise<{ signature: string }[]> }, real = c.getSignaturesForAddress.bind(c);
    c.getSignaturesForAddress = async (...a) => { const r = await real(...a); return asked++ < 2 ? r.filter((x) => x.signature !== hidden) : r; };
    s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (done) return true; done = true; setTimeout(() => {
      s.w.warp(1n); expect(s.desk.fill(m).ok).toBe(true); hidden = s.desk.landed.at(-1)!.sig; s.w.warp(1n); void mark(s, t).then((r) => { expect(r.must().logs).toMatch(/Program log: 0xab, 0x5, /); s.w.warp(1n); });
    }, 50); return true; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); expect(asked).toBeGreaterThan(2); expect((await t.seat()).forced).toBe(true);
  });
  for (const old of [true, false]) it.skipIf(old && !process.env.LEAN_C30_ELF_DIR)(`control: ${old ? "a mark that uses a number (c30) is counted: the order that it ended is answered" : "a mark of c33 uses none: the order ends only with its last slot"}`, async () => {
    const s = setUp(), t = await seated(s); if (old) put(s, BEFORE); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
    s.desk.odd = (_, m) => { if (m.t !== "order") return false; setTimeout(() => { s.w.warp(1n); void mark(s, t).then(() => s.w.warp(old ? 1n : 200n)); }, 50); return true; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: old ? "number" : "late" });
  });
});

/** the controller that ran on devnet before (c30). It wrote 2^63 - 1 as the quantity of a close by the pool, which now reads as something that the owner asked for */
const BEFORE = process.env.LEAN_C30_ELF_DIR ?? "", LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const put = (s: S, dir: string) => { const file = join(dir, "risk_controller.so"), id = s.x.keys.program; s.w.svm.addProgramFromFile(id.toBase58() as never, file); s.w.warp(1n); expect(s.w.data(PublicKey.findProgramAddressSync([id.toBuffer()], LOADER)[0]).subarray(45).equals(readFileSync(file))).toBe(true); };
describe.skipIf(BEFORE === "")("the controller is replaced in place while the pool closes a seat", () => {
  for (const servers of [true, false]) it(`the quickstart gets out, the price servers ${servers ? "up" : "away"}`, async () => {
    const { s, t } = await locked(); put(s, BEFORE); (await mark(s, t)).must(); expect(await t.seat()).toMatchObject({ forced: true, askQty: (1n << 63n) - 1n }); put(s, ORDERS_DIR);
    if (servers) { s.desk.down.clear(); s.w.tick(s.x, PRICE); } else { expect(await failed(s.go())).toMatch(/the pool itself closes this position now/); expect((1n << 63n) - 1n - (await t.seat()).askQty).toBeLessThanOrEqual(100n); /* the crumb went at once */ s.w.tick(s.x, PRICE, 20n); (await settle(s, t)).must(); expect(t.size()).toBe(0n); }
    expect(await failed(s.go())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U); expect(await po.findSeats(s.conn, s.x.keys.program, s.me)).toEqual([]);
  });
});
