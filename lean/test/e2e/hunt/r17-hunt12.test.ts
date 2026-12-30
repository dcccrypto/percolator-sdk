/** HUNT12 (a fresh reader of the lines changed since HUNT11): the quickstart in a market that ends, or that nobody prices any more; words of seatWithdrawable; `send` with other uses of the number. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PRICE, U, buy, companions, failed, po, seated, setUp, type S } from "./r7-kit.js";
import { jump } from "./jump.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { elf } from "../world.js";
import { ORDERS_DIR } from "../launch-world.js";
const OLD = process.env.LEAN_BEFORE_ELF_DIR ?? "", LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const put = (w: S["w"], id: PublicKey, file: string) => { w.svm.addProgramFromFile(id.toBase58() as never, file); w.warp(1n); expect(w.data(PublicKey.findProgramAddressSync([id.toBuffer()], LOADER)[0]).subarray(45).equals(readFileSync(file))).toBe(true); };
import { MktOff, clearDeadLeg, refreshPortfolio, resolveMarket, startWindDown } from "../../../src/index.js";
afterEach(() => { vi.unstubAllGlobals(); });
type T = Awaited<ReturnType<typeof seated>>;
const ref = async (s: S, t: T) => ({ pool: s.x.keys, portfolio: t.account, address: (await t.seat()).address });
const pay = async (s: S, t: T, amount: bigint, holds = true) => s.w.send(po.seatWithdraw(s.x.keys, { ...(await s.w.client.vaultAccounts()), wallet: s.me, portfolio: t.account, holds, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount }), [s.wallet]);
const forced = async (s: S, t: T) => { const d = s.w.data(s.x.keys.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(s.x.keys.cfg, s.x.keys.program, d); s.w.send([po.closeWinner(s.x.keys, { seat: (await t.seat()).address, portfolio: t.account })]).must(); };

describe("quickstart: is there always a way out", () => {
  it("a winner, the market winds down and is resolved before the gain is paid: the next runs bring the gain", async () => {
    const s = setUp(), t = await seated(s), core = s.w.programs.percolator, market = s.x.market, lp = s.x.keys.lpPortfolio;
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: U })).toMatchObject({ filled: true });
    jump(s, (PRICE * 105n) / 100n);
    s.w.warp(s.w.market(market).maxStaleness + 10n); s.w.send([startWindDown(core, { market })]).must();
    expect(await failed(s.go())).toBe("it went through"); expect(s.lines.at(-1)).toMatch(/still owed to you/); const one = s.w.tokens(s.ata);
    // anybody: the pool leaves too, the market is resolved
    s.w.send([refreshPortfolio(core, { dex: s.w.dex.publicKey, portfolio: lp, markets: [market] }), clearDeadLeg(core, { market, portfolio: lp })]).must();
    s.w.send([resolveMarket(core, { market })]).must();
    expect(await failed(s.go())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(one + 4n * U);
    expect(await po.findSeats(s.conn, s.x.keys.program, s.me)).toEqual([]);
  });
  for (const [down, before] of [[true, false], [false, false], [true, true]]) it(`no price comes any more (${down ? "servers away" : "servers up, without a price"}${before ? ", a seat in the old dex after the upgrade" : ""}): some run gets the money out, or its text names the way`, async () => {
    const s = before ? setUp("user", OLD, (w) => put(w, w.programs.percolator, join(OLD, "percolator.so"))) : setUp(), t = await seated(s), said: string[] = []; await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    if (before) { put(s.w, s.w.programs.percolator, elf("percolator")); put(s.w, s.w.addons.riskController, join(ORDERS_DIR, "risk_controller.so")); s.w.tick(s.x, PRICE); }
    // from here on nobody posts or cranks
    s.conn.sendRawTransaction = (async (raw: Uint8Array) => { const { Transaction } = await import("@solana/web3.js"); s.w.sendSigned(Transaction.from(raw)).must(); return "sig"; }) as never;
    if (down) s.desk.down.add(0).add(1).add(2);
    else s.desk.odd = (_, m, say) => { if (m.t !== "order") return false; const o = po.parseOrder(Buffer.from(m.order, "base64")); say({ t: "no", id: `${o.seat.toBase58()}/${o.seq}`, code: "price", why: "", never: true }); return true; };
    s.w.warp(s.w.market(s.x.market).maxStaleness + 10n);
    for (let i = 0; i < 4; i++) { said.push(await failed(s.go())); s.w.warp(5_000n); }
    expect(said.every((x) => /still open: This market has had no price for a long time.*startWindDown.*ends the market for everybody/.test(x))).toBe(true); expect((await t.seat()).asked).toBe(false);
    s.w.send([startWindDown(s.w.programs.percolator, { market: s.x.market })]).must(); // the way that the text names works
    expect(await failed(s.go())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U);
  });
  it("no seat, and the market is ending: no money goes in", async () => {
    const s = setUp(); s.w.warp(s.w.market(s.x.market).maxStaleness + 10n); s.w.send([startWindDown(s.w.programs.percolator, { market: s.x.market })]).must();
    s.desk.odd = (_, m, say) => { if (m.t !== "order") return false; const o = po.parseOrder(Buffer.from(m.order, "base64")); say({ t: "no", id: `${o.seat.toBase58()}/${o.seq}`, code: "price", why: "", never: true }); return true; };
    expect(await failed(s.quick())).toMatch(/is ending and takes no new positions/); expect(s.sent.length).toBe(0);
  });
  it("cut down to nothing while a close is asked", async () => {
    for (const f of [false, true]) {
      const s = setUp(), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
      if (f) await forced(s, t); else s.w.send([po.askClose(s.x.keys, { seat: (await t.seat()).address, signer: s.me, qty: po.ALL })], [s.wallet]).must();
      const d = s.w.data(s.x.market); for (const at of [MktOff.oiLong, MktOff.oiShort]) d.writeBigUInt64LE(0n, at); s.w.setData(s.x.market, s.w.programs.percolator, d); s.w.tick(s.x, PRICE);
      await failed(s.go()); s.w.warp(200n); s.w.tick(s.x, PRICE); expect(await failed(s.go())).toBe("it went through");
    }
  });
});

describe("seatWithdrawable", () => {
  for (const old of [true, false]) it.skipIf(old && !process.env.LEAN_C30_ELF_DIR)(`the pool closes the seat, controller ${old ? "c30: the reason names something that the program lets the owner do" : "c33: what is free goes out meanwhile"}`, async () => {
    const s = setUp(), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }); if (old) { s.w.svm.addProgramFromFile(s.x.keys.program.toBase58() as never, `${process.env.LEAN_C30_ELF_DIR}/risk_controller.so`); s.w.warp(1n); } await forced(s, t); s.w.warp(60n); s.w.tick(s.x, PRICE);
    const drop = () => s.w.send([po.dropClose(s.x.keys, { seat, signer: s.me })], [s.wallet]), seat = (await t.seat()).address, say = async () => po.seatWithdrawable(s.conn, await ref(s, t));
    if (old) expect(await say()).toEqual({ amount: 0n, reason: expect.stringMatching(/the pool closes this position.*reduce-only/) });
    else { const { amount, reason } = await say(); expect(reason).toBe(null); s.w.send(po.seatWithdraw(s.x.keys, { ...(await s.w.client.vaultAccounts()), wallet: s.me, portfolio: t.account, holds: true, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount }), [s.wallet]).must(); expect(amount).toBeGreaterThan(50n * U); }
    expect(drop().code).toBe(1052); s.w.warp(po.PUSH_LIFE); drop().must(); expect((await say()).reason ?? "").not.toMatch(/close/);
    s.w.send([po.askClose(s.x.keys, { seat, signer: s.me, qty: po.ALL })], [s.wallet]).must(); expect((await say()).reason).toMatch(/you asked for a close.*ASK_LIFE/); expect(drop().code).toBe(1052);
  });
  it("a price that moves between read and send, with a position: how much too much", async () => {
    const s = setUp(), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: U });
    const { amount } = await po.seatWithdrawable(s.conn, await ref(s, t)); jump(s, (PRICE * 999n) / 1000n);
    const r = await pay(s, t, amount), next = await po.seatWithdrawable(s.conn, await ref(s, t)); expect(r.code).toBe(1025); expect(next.amount).toBeLessThan(amount); (await pay(s, t, next.amount)).must();
  });
  it("control: winding down and resolved, a winner's seat without and with the position", async () => {
    const s = setUp(), t = await seated(s), core = s.w.programs.percolator, market = s.x.market; await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: U }); jump(s, (PRICE * 103n) / 100n);
    s.w.warp(s.w.market(market).maxStaleness + 10n); s.w.send([startWindDown(core, { market })]).must();
    const check = async () => { const { amount } = await po.seatWithdrawable(s.conn, await ref(s, t)); expect((await pay(s, t, amount + 1n)).ok).toBe(false); (await pay(s, t, amount / 2n)).must(); s.w.warp(1n); };
    await check(); s.w.send((await companions.riskExit.buildExit(s.conn, { ...s.x.keys, holderPortfolio: t.account, holderOwner: (await t.seat()).address })).ixs).must(); await check();
    const lp = s.x.keys.lpPortfolio; s.w.send([refreshPortfolio(core, { dex: s.w.dex.publicKey, portfolio: lp, markets: [market] }), clearDeadLeg(core, { market, portfolio: lp }), resolveMarket(core, { market })]).must(); await check();
  });
});
describe("send", () => {
  it("control: other uses of the number, lists with holes: never the opposite of what happened", async () => {
    let filled = 0, not = 0, threw = 0;
    for (let seed = 1; seed <= Number(process.env.SEEDS ?? 3); seed++) {
      let n = seed * 7919; const r = () => ((n = (n * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
      const s = setUp(), t = await seated(s), c = s.conn as never as { getSignaturesForAddress: (...a: unknown[]) => Promise<{ signature: string }[]>; getTransaction: (...a: unknown[]) => Promise<unknown> };
      const list = c.getSignaturesForAddress.bind(c), get = c.getTransaction.bind(c), use = () => { for (let i = Math.floor(r() * 3); i > 0; i--) { s.w.send([po.setKey(s.x.keys, { wallet: s.me, place: Math.floor(r() * 4) })], [s.wallet]); s.w.warp(BigInt(Math.floor(r() * 2))); } };
      let holes = 3, before = true; const spoil = () => r() < 0.6;
      c.getSignaturesForAddress = async (...a) => { const all = await list(...a); if (holes > 0 && r() < 0.4) use(); return holes-- > 0 ? all.filter(() => !spoil()) : all; };
      c.getTransaction = async (...a) => (holes > 0 && spoil() ? null : get(...a));
      s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (!before) return true; before = false; s.w.warp(1n); if (r() < 0.5) use(); setTimeout(() => { if (r() < 0.3) use(); if (r() < 0.8) s.desk.fill(m); use(); s.w.warp(BigInt(Math.floor(r() * 2))); }, 20); return true; };
      const end = setTimeout(() => s.w.warp(60n), 3_500), got = await Promise.race([t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }).catch(() => null).then((x) => x), new Promise<null>((ok) => { setTimeout(() => ok(null), 9_000); })]); clearTimeout(end);
      if (!got) { threw++; continue; }
      expect(got.filled, `seed ${seed}`).toBe(t.size() > 0n); if (got.filled) filled++; else not++;
    }
    expect(filled + not).toBeGreaterThan(0); expect(threw).toBeLessThan(3);
  });
});
