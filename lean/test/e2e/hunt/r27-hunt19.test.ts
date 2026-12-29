/** HUNT19 and HUNT20: the quickstart when nobody else works for the user */
import { afterEach, expect, it, vi } from "vitest";
import { Keypair, Transaction, type PublicKey } from "@solana/web3.js";
import { CompanionClient } from "../../../src/index.js";
import { PRICE, U, buy, failed, po, seated, setUp, type S } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
/** `flat`: another user holds the other side, the pool nothing (or half of it; "over": twice as much, so that the pool is on the user's own side) */
const alone = async (long = true, flat: boolean | "half" | "over" = false, before?: (w: S["w"]) => void) => {
  const s = setUp("user", undefined, before), t = await seated(s), k = s.x.keys, order = (buys: boolean) => ({ ...buy, buys, worst: (PRICE * (buys ? 103n : 97n)) / 100n });
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...order(long) })).toMatchObject({ filled: true });
  const other = async (qty: bigint) => { const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const u = await seated({ ...s, wallet, me, ata: s.w.tokenAccount(me, 200n * U) } as S); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, ...order(!long), qty })).toMatchObject({ filled: true }); };
  if (flat) await other(flat === "half" ? buy.qty / 2n : flat === "over" ? buy.qty * 2n : buy.qty);
  const seat = (await t.seat()).address;
  return { s, t, k, seat, other };
};
const at = (long: boolean, tenths: bigint) => (PRICE * (long ? 1000n + tenths : 1000n - tenths)) / 1000n;
/** the limit of the order with which the quickstart closes */
const limitOf = async (s: S, run = () => s.quick()) => { let worst = 0n; s.desk.down.clear(); s.desk.odd = (_, m) => { if (m.t === "order") worst ||= po.parseOrder(Buffer.from(m.order, "base64")).worst; return false; }; const said = await failed(run()); return { worst, said }; };
for (const long of [true, false]) it(`${long ? "a long" : "a short"}, the quickstart: the pushers' price is 7 % better than the market's: the limit counts from the market's, or it could stay out of reach`, async () => {
  const { s } = await alone(long); s.w.warp(3n); s.w.post(s.x, at(long, 70n)); expect((await limitOf(s)).worst).toBe((PRICE * (long ? 95n : 105n)) / 100n);
}, 30_000);
it("the plain calls close in a market on Pyth's prices, whose account is no feed of ours; and when the pool or the feed cannot be read", async () => {
  for (const how of ["pyth", "pool", "feed"] as const) {
    const s = setUp(how === "pyth" ? "verified" : "user"), t = await seated(s); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
    const s0 = s.w.mark(s.x); if (how === "pool") vi.spyOn(CompanionClient.prototype, "getRiskPool").mockRejectedValue(new Error("fetch failed"));
    if (how === "feed") { const real = s.conn.getAccountInfo.bind(s.conn); let did = 0; s.conn.getAccountInfo = (async (k: PublicKey, c?: never) => { if (k.equals(s.x.source)) { did++; throw new Error("fetch failed"); } return real(k, c); }) as never; expect((await limitOf(s, () => s.go()))).toMatchObject({ said: "it went through" }); expect(did).toBe(1); }
    else expect(await limitOf(s, how === "pyth" ? undefined : () => s.go()), how).toEqual({ worst: (s0 * 95n) / 100n, said: "it went through" }); vi.restoreAllMocks();
  }
}, 60_000);
for (const long of [true, false]) it(`${long ? "a long" : "a short"}: 7 % against the user and nobody cranks: the quickstart closes in one run, for its limit counts from the pushers' price`, async () => {
  const { s, t } = await alone(long), px = at(long, -70n), step = () => { s.w.warp(3n); s.w.post(s.x, px); }; s.conn.sendRawTransaction = (async (raw: Uint8Array) => { s.w.sendSigned(Transaction.from(raw)).must(); return "sig"; }) as never; // the kit cranks after each transaction: here nobody does
  for (let i = 0; i < 40; i++) step(); const clock = setInterval(step, 40), said = await failed(s.quick()); clearInterval(clock); expect(said).toBe("it went through"); expect(s.w.exists(t.account) ? t.size() : 0n).toBe(0n); expect(s.w.mark(s.x)).toBe(PRICE);
}, 60_000);
it("7 % against the user, no keeper, the price servers are there: closed by an order", async () => {
  const { s, t } = await alone(), px = at(true, -70n), step = () => { s.w.warp(3n); s.w.post(s.x, px); }; s.desk.down.clear(); s.desk.price = px; s.conn.sendRawTransaction = (async (raw: Uint8Array) => { s.w.sendSigned(Transaction.from(raw)).must(); return "sig"; }) as never;
  for (let i = 0; i < 40; i++) step(); const clock = setInterval(step, 40), said = await failed(s.quick()); clearInterval(clock); expect(said).toBe("it went through"); expect(s.w.exists(t.account) ? t.size() : 0n).toBe(0n); expect(s.lines.join("\n")).toMatch(/closed at 93/);
}, 60_000);
