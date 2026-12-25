/** Council rw-public-1225-r1, F3: `filled: false` is never said of an order that filled. A resting fill uses no "next number", and a fill whose log line cannot be read says nothing about whose it was. */
import { afterEach, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { U, PRICE, buy, po, seated, setUp } from "./r7-kit.js";
import { closeTwo } from "../../../src/companions/orders.js"; // a keeper's: not offered by the package
import { jump } from "./jump.js";
afterEach(() => { vi.unstubAllGlobals(); });
type Tx = { meta: { logMessages: string[] | null } } | null;
type Conn = { getSignaturesForAddress: (...a: unknown[]) => Promise<{ signature: string }[]>; getTransaction: (...a: unknown[]) => Promise<Tx> };

for (const other of ["none", "resting", "resting, and its log is cut"] as const) it(`our fill is not in the node's list yet; another fill of the seat before it: ${other}`, async () => {
  const s = setUp(), t = await seated(s), seat = await t.seat(), c = s.conn as never as Conn, real = c.getSignaturesForAddress.bind(c); let done = false, hidden = "", asked = 0;
  c.getSignaturesForAddress = async (...a) => { const r = await real(...a); return asked++ < 2 ? r.filter((x) => x.signature !== hidden) : r; };
  if (other.endsWith("cut")) { const get = c.getTransaction.bind(c); c.getTransaction = async (...a) => { const r = await get(...a); return r && a[0] !== hidden ? { ...r, meta: { ...r.meta, logMessages: ["Log truncated"] } } : r; }; }
  s.desk.odd = (_, m) => {
    if (m.t !== "order") return false; if (done) return true; done = true;
    setTimeout(() => {
      if (other !== "none") {
        s.w.warp(1n); const slot = s.w.slot, ix = po.signOrderIx(s.wallet, { seat: seat.address, seq: seat.restBase, qty: U / 10n, worst: (PRICE * 103n) / 100n, buys: true, madeSlot: slot, lastSlot: slot + 1000n, resting: true });
        expect(s.desk.fill({ ...m, order: ix.data.subarray(112).toString("base64"), sig: ix.data.subarray(48, 112).toString("base64"), key: s.me.toBase58() }).ok).toBe(true); s.w.warp(1n);
      }
      expect(s.desk.fill(m).ok).toBe(true); hidden = s.desk.landed.at(-1)!.sig;
    }, 50);
    return true;
  };
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true, qty: buy.qty });
  expect(t.size()).toBe(other === "none" ? buy.qty : buy.qty + U / 10n); expect(asked).toBeGreaterThan(2);
});

it("our fill, and the node has cut its log: `send` throws and never says that it did not fill", async () => {
  const s = setUp(), t = await seated(s), c = s.conn as never as Conn, real = c.getTransaction.bind(c);
  c.getTransaction = async (...a) => { const r = await real(...a); return r && { ...r, meta: { ...r.meta, logMessages: (r.meta.logMessages ?? []).filter((l) => !l.startsWith("Program log: 0xaa,")).concat("Log truncated") } }; };
  await expect(t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).rejects.toThrow(/has filled .* read the seat's position/); expect(t.size()).toBe(buy.qty);
});

it("another device changes a key and then fills an order with the number after it: both uses count, so the answer is \"number\"", async () => {
  const s = setUp(), t = await seated(s), seat = await t.seat(); let done = false;
  s.desk.odd = (_, m) => {
    if (m.t !== "order") return false; if (done) return true; done = true;
    setTimeout(() => {
      s.w.warp(1n); s.w.send([po.setKey(s.x.keys, { wallet: s.me, place: 1 })], [s.wallet]).must(); s.w.warp(1n); const slot = s.w.slot;
      const d = po.signOrderIx(s.wallet, { seat: seat.address, seq: seat.seq + 1n, qty: U / 10n, worst: (PRICE * 103n) / 100n, buys: true, madeSlot: slot, lastSlot: slot + 25n }).data;
      expect(s.desk.fill({ ...m, order: d.subarray(112).toString("base64"), sig: d.subarray(48, 112).toString("base64"), key: s.me.toBase58() }).ok).toBe(true); s.w.warp(1n);
    }, 50);
    return true;
  };
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "number" }); expect(t.size()).toBe(U / 10n);
});

it("two seats are closed against each other (op 23, which leaves the number alone) while a close of ours is on its way, and our fill is not in the list yet", async () => {
  const s = setUp(), t = await seated(s), k = s.x.keys, core = s.w.client, c = s.conn as never as Conn, list = c.getSignaturesForAddress.bind(c), other = Keypair.generate(), theirs = Keypair.generate(), high = 4n * PRICE;
  const pay = async (w: Keypair, portfolio: PublicKey, amount: bigint) => core.deposit({ portfolio, depositor: w.publicKey, sourceToken: s.w.tokenAccount(w.publicKey, amount), amount });
  s.w.fund(other.publicKey); s.w.send(await pay(s.wallet, t.account, 40_000n * U), [s.wallet]).must();
  s.w.send([...po.newSeatIxs(k, { wallet: other.publicKey, portfolio: theirs.publicKey }), ...await pay(other, theirs.publicKey, 40_000n * U)], [other, theirs]).must();
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: 80n * U })).toMatchObject({ filled: true });
  expect(await t.servers.send(s.conn, { wallet: other.publicKey, key: other, buys: false, qty: 80n * U, worst: (PRICE * 97n) / 100n })).toMatchObject({ filled: true });
  jump(s, high); s.desk.price = high; // each side is worth 32,000 now, the pool has 50,000
  const seat = await t.seat(), long = { seat: seat.address, portfolio: t.account }, short = { seat: po.deriveSeat(k.program, k.cfg, other.publicKey)[0], portfolio: theirs.publicKey }; let done = false, hidden = "", asked = 0, left = 0n;
  c.getSignaturesForAddress = async (...a) => { const r = await list(...a); return asked++ < 2 ? r.filter((x) => x.signature !== hidden) : r; };
  s.desk.odd = (_, m) => {
    if (m.t !== "order") return false; if (done) return true; done = true;
    setTimeout(() => {
      s.w.warp(1n); s.w.send([closeTwo(k, { relayCfg: s.x.relayCfg, source: s.x.source, long, short })]).must(); left = t.size(); s.w.warp(1n);
      expect(s.desk.fill(m).ok).toBe(true); hidden = s.desk.landed.at(-1)!.sig;
    }, 50);
    return true;
  };
  const r = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: false, reduceOnly: true, qty: po.ALL, worst: (high * 95n) / 100n });
  expect(left).toBeGreaterThan(50n * U); expect(left).toBeLessThan(80n * U); // cut to about half of the pool's money
  expect(r).toMatchObject({ filled: true, qty: left }); expect(t.size()).toBe(0n); expect((await t.seat()).seq).toBe(seat.seq + 1n);
});
