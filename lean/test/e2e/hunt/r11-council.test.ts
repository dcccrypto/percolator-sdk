/** Council rw-public-1225-r1, F3: `filled: false` is never said of an order that filled. A resting fill uses no "next number", and a fill whose log line cannot be read says nothing about whose it was. */
import { afterEach, expect, it, vi } from "vitest";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { U, PRICE, buy, po, seated, setUp } from "./r7-kit.js";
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

it("two seats are closed against each other (op 23, which leaves the number alone) and our fill is not in the list yet: no use of the number", async () => {
  const s = setUp(), t = await seated(s), seat = await t.seat(), c = s.conn as never as Conn, list = c.getSignaturesForAddress.bind(c), get = c.getTransaction.bind(c); let done = false, hidden = "", other = "", asked = 0;
  c.getSignaturesForAddress = async (...a) => { const r = await list(...a); return asked++ < 2 ? r.filter((x) => x.signature !== hidden) : r; };
  // the lines of that program, on a transaction that names the seat and uses no number (a withdrawal)
  const line = `Program log: 0xac, 0x3, 0x${PRICE.toString(16)}, 0x64, 0x${t.account.toBuffer().readBigUInt64LE(0).toString(16)}`, program = s.x.keys.program.toBase58();
  c.getTransaction = async (...a) => { const r = await get(...a); return r && a[0] === other ? { ...r, meta: { ...r.meta, logMessages: [`Program ${program} invoke [1]`, line, `Program ${program} success`] } } : r; };
  s.desk.odd = (_, m) => {
    if (m.t !== "order") return false; if (done) return true; done = true;
    setTimeout(async () => {
      s.w.warp(1n); s.w.send(po.seatWithdraw(s.x.keys, { ...(await s.w.client.vaultAccounts()), wallet: s.me, portfolio: t.account, holds: false, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount: U }), [s.wallet]).must(); other = s.desk.landed.at(-1)!.sig; s.w.warp(1n);
      expect(s.desk.fill(m).ok).toBe(true); hidden = s.desk.landed.at(-1)!.sig;
    }, 50);
    return true;
  };
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); expect(other).not.toBe(""); expect(hidden).not.toBe(other); expect((await t.seat()).seq).toBe(seat.seq + 1n);
});
