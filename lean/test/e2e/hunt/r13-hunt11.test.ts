/** What the hunt of 25 Dec 10:45Z found after the council (H11-1 to 4, each red on f68afdd), and what it checked beside that ("control"). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey, Transaction, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import { U, PRICE, buy, po, seated, setUp, type S } from "./r7-kit.js";
import { closeTwo } from "../../../src/companions/orders.js";
import { jump } from "./jump.js";
import { closeMarket, resolveMarket, startWindDown, LegOff, MktOff, PflOff } from "../../../src/index.js";
afterEach(() => { vi.unstubAllGlobals(); });
type Conn = { getSignaturesForAddress: (...a: unknown[]) => Promise<{ signature: string; slot: number; err: null }[]>; getTransaction: (...a: unknown[]) => Promise<unknown> };

describe("send: filled:false of an order that filled", () => {
  it.each([["in a slot after the read of the seat", 1n], ["in the slot of that read, just after it", 0n]] as const)("H11-2 the node's list has a later use of the seat and not yet our fill: %s", async (_name, later) => {
    const s = setUp(), t = await seated(s), c = s.conn as never as Conn, real = c.getSignaturesForAddress.bind(c); let done = false, hidden = "", asked = 0;
    c.getSignaturesForAddress = async (...a) => {
      if (asked++ === 0) { if (later) s.w.warp(later); s.w.send([po.setKey(s.x.keys, { wallet: s.me, place: 1 })], [s.wallet]).must(); s.w.warp(1n); } // another device, after `send` has read the seat, before the list is made
      const r = await real(...a); return asked < 3 ? r.filter((x) => x.signature !== hidden) : r;
    };
    s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (done) return true; done = true; setTimeout(() => { s.w.warp(1n); expect(s.desk.fill(m).ok).toBe(true); hidden = s.desk.landed.at(-1)!.sig; }, 50); return true; };
    const r = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    expect(t.size()).toBe(buy.qty); expect(r).toMatchObject({ filled: true });
  });
  it("H11-3 a stranger's transaction with a cut log counts as a use of the number", async () => {
    const s = setUp(), t = await seated(s), seat = await t.seat(), c = s.conn as never as Conn, list = c.getSignaturesForAddress.bind(c), get = c.getTransaction.bind(c), evil = Keypair.generate().publicKey, pool = s.x.keys.program; let done = false, hidden = "", asked = 0, strange: { slot: number } & object;
    const make = () => {
      const tx = new Transaction({ feePayer: s.w.payer.publicKey, recentBlockhash: s.w.svm.latestBlockhash() }).add(
        new TransactionInstruction({ programId: evil, data: Buffer.alloc(1), keys: [] }),
        new TransactionInstruction({ programId: pool, data: Buffer.from([10]), keys: [] }), // PrepareSeat of a seat of his own: anybody may
        new TransactionInstruction({ programId: evil, data: Buffer.alloc(1), keys: [{ pubkey: seat.address, isSigner: false, isWritable: false }] }));
      tx.sign(s.w.payer);
      // the validator's LogCollector: a line that would reach the limit is left out, a shorter one after it still goes in
      const out: string[] = []; let n = 0, warned = false;
      const log = (l: string) => { if (n + l.length >= 10_000) { if (!warned) { warned = true; out.push("Log truncated"); } } else { n += l.length; out.push(l); } };
      const prefix = `0x${t.account.toBuffer().readBigUInt64LE(0).toString(16)}`, fake = `Program log: 0xac, 0x1, 0x0, 0x0, ${prefix}`, first = `Program ${pool} invoke [1]`, tail = `Program ${evil} success`;
      log(`Program ${evil} invoke [1]`);
      const fill = 10_000 - n - tail.length - first.length - fake.length - 2; for (let left = fill; left > 0; left -= 1000) log("Program log: ".padEnd(Math.min(left, 1000), "x"));
      log(tail); log(first); log(`Program ${pool} success`); log(`Program ${evil} invoke [1]`); log(fake); log(tail);
      expect(out.slice(-3)).toEqual([first, "Log truncated", fake]);
      return { slot: Number(s.w.slot), transaction: { message: VersionedTransaction.deserialize(tx.serialize({ verifySignatures: false })).message }, meta: { err: null, logMessages: out } };
    };
    c.getTransaction = async (...a) => (a[0] === "strange" ? strange : get(...a));
    c.getSignaturesForAddress = async (...a) => { const r = await list(...a); return [...(strange ? [{ signature: "strange", slot: strange.slot, err: null }] : []), ...(asked++ < 2 ? r.filter((x) => x.signature !== hidden) : r)]; };
    s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (done) return true; done = true; setTimeout(() => { s.w.warp(1n); strange = make(); s.w.warp(1n); expect(s.desk.fill(m).ok).toBe(true); hidden = s.desk.landed.at(-1)!.sig; }, 50); return true; };
    const r = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    expect(t.size()).toBe(buy.qty); expect(r).toMatchObject({ filled: true });
  });
});

describe("seatWithdrawable", () => {
  const ref = (s: S, t: Awaited<ReturnType<typeof seated>>) => ({ pool: s.x.keys, portfolio: t.account, address: po.deriveSeat(s.x.keys.program, s.x.keys.cfg, s.me)[0] });
  it("H11-1 the market is closed: everything", async () => {
    const s = setUp(), t = await seated(s), core = s.w.programs.percolator, market = s.x.market;
    s.w.warp(s.w.market(market).maxStaleness + 10n); s.w.send([startWindDown(core, { market }), resolveMarket(core, { market }), closeMarket(core, { market, rentTo: s.x.creator.publicKey })]).must();
    const seat = (await po.findSeats(s.conn, s.x.keys.program, s.me))[0], out = s.w.send(po.seatWithdraw(seat.pool, { wallet: s.me, portfolio: t.account, holds: false, dest: s.ata, mint: s.w.mint.publicKey, vault: s.w.vault, tokenProgram: TOKEN_PROGRAM_ID, amount: 40n * U }), [s.wallet]);
    expect(out.ok).toBe(true); // control: the program pays
    expect(await po.seatWithdrawable(s.conn, seat)).toEqual({ amount: 60n * U, reason: null });
  });
  it("H11-4 another seat's trading account, and another pool's: refused, not answered", async () => {
    const s = setUp(), t = await seated(s), other = Keypair.generate(), p2 = Keypair.generate();
    s.w.fund(other.publicKey); s.w.send([...po.newSeatIxs(s.x.keys, { wallet: other.publicKey, portfolio: p2.publicKey }), ...await s.w.client.deposit({ portfolio: p2.publicKey, depositor: other.publicKey, sourceToken: s.w.tokenAccount(other.publicKey, 7n * U), amount: 7n * U })], [other, p2]).must();
    await expect(po.seatWithdrawable(s.conn, { ...ref(s, t), portfolio: p2.publicKey })).rejects.toThrow("do not belong together");
    const cfg = Keypair.generate().publicKey; s.w.setData(cfg, s.x.keys.program, s.w.data(s.x.keys.cfg)); // the cfg of another pool of the same program
    await expect(po.seatWithdrawable(s.conn, { ...ref(s, t), pool: { ...s.x.keys, cfg } })).rejects.toThrow("do not belong together");
  });
  it("control: a place without a position that is owed a gain: all free money goes out, not one more", async () => {
    const s = setUp(), t = await seated(s), core = s.w.client, m = s.w.market(s.x.market);
    const d = s.w.data(t.account), o = PflOff.headerSize; d[o] = 1; d.writeBigUInt64LE(m.marketId, o + LegOff.marketId); s.x.market.toBuffer().copy(d, o + LegOff.market); d.writeBigUInt64LE(5n * U, o + LegOff.posPnl); s.w.setData(t.account, s.w.programs.percolator, d);
    const e = s.w.data(s.x.market); e.writeBigUInt64LE(5n * U, MktOff.totalPosPnl); e.writeBigUInt64LE(e.readBigUInt64LE(MktOff.activeLegs) + 1n, MktOff.activeLegs); s.w.setData(s.x.market, s.w.programs.percolator, e);
    const p = s.w.portfolio(t.account), { amount } = await po.seatWithdrawable(s.conn, ref(s, t)), va = await core.vaultAccounts();
    expect(p.legs.length).toBe(1);
    const out = (a: bigint) => s.w.send(po.seatWithdraw(s.x.keys, { ...va, wallet: s.me, portfolio: t.account, holds: true, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount: a }), [s.wallet]);
    expect(out(amount + 1n).ok).toBe(false); out(amount).must();
  });
});

describe("texts", () => {
  it("control: closing two seats: without a fee, at most 1 % of the part that is closed", async () => {
    const s = setUp(), t = await seated(s), k = s.x.keys, core = s.w.client, other = Keypair.generate(), theirs = Keypair.generate(), high = 4n * PRICE;
    const pay = async (w: Keypair, portfolio: PublicKey, amount: bigint) => core.deposit({ portfolio, depositor: w.publicKey, sourceToken: s.w.tokenAccount(w.publicKey, amount), amount });
    s.w.fund(other.publicKey); s.w.send(await pay(s.wallet, t.account, 40_000n * U), [s.wallet]).must();
    s.w.send([...po.newSeatIxs(k, { wallet: other.publicKey, portfolio: theirs.publicKey }), ...await pay(other, theirs.publicKey, 40_000n * U)], [other, theirs]).must();
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: 80n * U })).toMatchObject({ filled: true });
    expect(await t.servers.send(s.conn, { wallet: other.publicKey, key: other, buys: false, qty: 80n * U, worst: (PRICE * 97n) / 100n })).toMatchObject({ filled: true });
    jump(s, high); s.w.warp(1n); s.w.post(s.x, (high * 105n) / 100n); // the token is above the market
    const mark = s.w.mark(s.x), eq = async () => (await core.getHealth(theirs.publicKey))!.equity, before = await eq(), had = s.w.portfolio(theirs.publicKey).legs[0].rawBasis;
    s.w.send([closeTwo(k, { relayCfg: s.x.relayCfg, source: s.x.source, long: { seat: (await t.seat()).address, portfolio: t.account }, short: { seat: po.deriveSeat(k.program, k.cfg, other.publicKey)[0], portfolio: theirs.publicKey } })]).must();
    const cut = had - s.w.portfolio(theirs.publicKey).legs[0].rawBasis, worth = (cut * mark) / U, cost = before - await eq();
    expect(cost).toBeLessThanOrEqual(worth / 100n + 1n);
  });
  it("control: thin margin, a price 15 % under the mark: a part is refused with 107, the whole goes through", async () => {
    const s = setUp(), t = await seated(s); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: U })).toMatchObject({ filled: true });
    const at = await t.seat(), { amount } = await po.seatWithdrawable(s.conn, { pool: s.x.keys, portfolio: t.account, address: at.address });
    s.w.send(po.seatWithdraw(s.x.keys, { ...(await s.w.client.vaultAccounts()), wallet: s.me, portfolio: t.account, holds: true, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount }), [s.wallet]).must();
    const mark = (PRICE * 61n) / 100n; jump(s, mark); s.w.warp(1n); s.desk.price = (mark * 85n) / 100n; const close = (qty: bigint) => t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: false, reduceOnly: true, qty, worst: PRICE / 2n });
    const clock = setTimeout(() => s.w.warp(40n), 1_500); // the order's last slot passes
    expect(await close(U / 10n)).toEqual({ filled: false, code: 107 }); clearTimeout(clock); expect(await close(po.ALL)).toMatchObject({ filled: true, qty: U });
  });
});
