/** examples/quickstart.mjs as the README shows it, run again on a seat that is there already: it closes with an order to the price servers and takes the money out, or ends with a sentence that says why and where the money is. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { LeanClient, MktOff } from "../../../src/index.js";
import { haveOrders } from "../launch-world.js";
import { PRICE, U, asks, buy, failed, po, seated, setUp, still } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const at = (long: boolean, tenths: bigint) => (PRICE * (long ? 1000n + tenths : 1000n - tenths)) / 1000n;
/** a seat with 100 USDC and a position that the page has opened */
const world = async (long = true) => {
  const s = setUp(), t = await seated(s); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, buys: long, worst: at(long, 30n) })).toMatchObject({ filled: true }); return { s, t, w: s.w, k: s.x.keys };
};
const sides = [["a long", true], ["a short", false]] as const, WHERE = /\. Your money is in the trading account \w+: run this program again, or go to https:\/\/percolator\.trade\/portfolio$/;

describe.skipIf(!haveOrders)("examples/quickstart.mjs on a seat with a position", () => {
  for (const [who, long] of sides) for (const move of [0n, 40n, -40n, -90n]) it(`${who}, the token ${move / 10n} % for it, the market's price behind: closed with one order, the seat closed, the money back but for the way`, async () => {
    const { s, t, w } = await world(long), px = at(long, move); still(s); w.warp(1n); w.post(s.x, px); s.desk.price = px; expect(await failed(s.quick())).toBe("it went through");
    const lost = move < 0n ? (buy.qty * PRICE * -move) / 1000n / U : 0n; expect(w.exists(t.account)).toBe(false); expect(asks(s)).toBe(0); expect(w.tokens(s.ata)).toBeGreaterThan(99n * U + U / 2n - lost); expect(w.tokens(s.ata)).toBeLessThanOrEqual(100n * U + U);
  });
  for (const [who, long] of sides) it(`${who}: a node that names a market's price far from what the servers say does not set the limit alone`, async () => {
    const { s, w } = await world(long), limits: bigint[] = [], d = w.data(s.x.market); s.desk.odd = (from, m) => { if (m.t === "order" && from === 0) limits.push(po.parseOrder(Buffer.from(m.order, "base64")).worst); return false; };
    void d; const real = s.conn.getMultipleAccountsInfo.bind(s.conn), one = s.conn.getAccountInfo.bind(s.conn), lie = (a: { data: Buffer } | null, k: { equals: (x: unknown) => boolean }) => { if (!a || !k.equals(s.x.market)) return a; const data = Buffer.from(a.data); data.writeBigUInt64LE(long ? PRICE / 2n : PRICE * 2n, MktOff.markPrice); return { ...a, data }; };
    Object.assign(s.conn, { getMultipleAccountsInfo: async (keys: never[], ...z: never[]) => (await real(keys, ...z)).map((a, i) => lie(a as never, keys[i])), getAccountInfo: async (k: never, ...z: never[]) => lie(await one(k, ...z) as never, k) });
    await failed(s.quick()); expect(limits.length).toBeGreaterThan(0); for (const l of limits) if (long) expect(l).toBeGreaterThanOrEqual((PRICE * 76n) / 100n - 1n); else expect(l).toBeLessThanOrEqual((PRICE * 126n) / 100n + 1n);
  });
  it("the servers are away, or have no price: nothing is sent and nothing changes, it says so and where the money is; when they are back, the next run brings it", async () => {
    const { s, t, w } = await world(), n = s.sent.length; s.desk.down.add(0).add(1).add(2); expect(await failed(s.quick())).toMatch(/^the price servers are away\./); s.desk.down.clear();
    s.desk.odd = (_, m, say) => { if (m.t !== "order") return false; const o = po.parseOrder(Buffer.from(m.order, "base64")); say({ t: "no", id: `${o.seat.toBase58()}/${o.seq}`, code: "price", why: "", never: true }); return true; };
    const said = await failed(s.quick()); expect(said).toMatch(/^not closed: /); expect(said).toMatch(WHERE); expect(s.sent.length).toBe(n); expect(t.size()).toBe(buy.qty); s.desk.odd = null; expect(await failed(s.quick())).toBe("it went through"); expect(w.exists(t.account)).toBe(false);
  });
  it("a close with the wallet is open on the chain: the servers refuse, it says so, and leaves that close alone; once somebody has filled it, the next run brings the money", async () => {
    const { s, t, w, k } = await world(), seat = (await t.seat()).address, x = s.x; w.send([po.askClose(k, { seat, signer: s.me, qty: po.ALL, worst: 1n })], [s.wallet]).must(); const said = await failed(s.quick()); expect(said).toMatch(/^not closed: A close of this position is on its way/); expect(said).toMatch(WHERE);
    expect((await t.seat()).asked).toBe(true); w.warp(16n); w.post(x, PRICE); w.send([po.fresh(k, t.account), po.fresh(k, k.lpPortfolio), po.settleClose(k, { seat, portfolio: t.account, relayCfg: x.relayCfg, price: x.source })]).must(); expect(await failed(s.quick())).toBe("it went through"); expect(w.exists(t.account)).toBe(false);
  });
  it("the position is cut to nothing, or the market is ending: no order, it says so, names the page and where the money is", async () => {
    const cut = await world(), a = cut.w.data(cut.k.market); for (const o of [MktOff.oiLong, MktOff.oiShort]) a.writeBigUInt64LE(0n, o); cut.w.setData(cut.k.market, cut.k.percolator, a);
    const ends = await world(), b = ends.w.data(ends.k.market); b.writeUInt8(1, MktOff.status); ends.w.setData(ends.k.market, ends.k.percolator, b);
    for (const [{ s }, says] of [[cut, /^the closing of a broke account has cut this position to nothing, so no order closes it\. Your money is in the trading account/], [ends, /^COIN is ending, so no order closes it\. Your money is in the trading account/]] as const) {
      let orders = 0; const n = s.sent.length; s.desk.odd = (_, m) => { if (m.t === "order") orders++; return false; }; const said = await failed(s.quick()); expect(said).toMatch(says); expect(said).toMatch(WHERE); expect([orders, s.sent.length]).toEqual([0, n]);
    }
  });
  it("an order from before fills after the look at the positions: it does not say that all went through, and the next run closes it", async () => {
    const s = setUp(), t = await seated(s), real = LeanClient.prototype.getPositions; let did = false;
    vi.spyOn(LeanClient.prototype, "getPositions").mockImplementation(async function (this: LeanClient, ...a) { const seen = await real.apply(this, a); if (!did) { did = true; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); s.w.tick(s.x, (PRICE * 1005n) / 1000n, 60n); } return seen; }); // and Core has not looked at the account since
    const said = await failed(s.quick()); expect(did).toBe(true); expect(said).toMatch(/^a position is open\. /); expect(s.w.tokens(s.ata)).toBeGreaterThan(50n * U); expect(said).toMatch(WHERE); expect(t.size()).toBe(buy.qty); expect(await failed(s.quick())).toBe("it went through"); expect(s.w.exists(t.account)).toBe(false);
  });
});
