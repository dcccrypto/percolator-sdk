/** The live trial on devnet (repin-latest-1223, 26 Dec): a close that nobody fills, and what a transaction became when the node has no websocket (unit/lag). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { PRICE, U, buy, failed, seated, setUp } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
/** a position, the price servers away, and no keeper anywhere: only the pushers and the market's crank go on */
const alone = async (kind: "user" | "verified" = "user", long = true) => {
  const s = setUp(kind), t = await seated(s), k = s.x.keys;
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, buys: long, worst: (PRICE * (long ? 103n : 97n)) / 100n })).toMatchObject({ filled: true }); for (const i of [0, 1, 2]) s.desk.down.add(i);
  const seat = (await t.seat()).address;
  return { s, t, k, seat };
};

describe("nobody fills a close that was asked on the chain", () => {
  for (const long of [true, false]) it(`${long ? "a long" : "a short"}: the quickstart fills its own, and all the money is back in one run`, async () => {
    const { s, t } = await alone("user", long), clock = setInterval(() => s.w.tick(s.x, PRICE, 3n), 100); const said = await failed(s.go(20_000)); clearInterval(clock);
    expect(said).toBe("it went through"); expect(s.w.exists(t.account) ? t.size() : 0n).toBe(0n); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U); expect(s.lines.join("\n")).toMatch(/closing it on the chain/);
  }, 40_000);
  /** the wish is asked, and 16 slots later the pushers say `price` */
  for (const long of [true, false]) it(`${long ? "a long" : "a short"}: the price goes 1 % the user's way and nobody cranks: the quickstart does, and pays the gain`, async () => {
    const { s, t } = await alone("user", long), px = (PRICE * (long ? 101n : 99n)) / 100n; s.w.warp(10n); s.w.post(s.x, px); const clock = setInterval(() => { s.w.warp(1n); s.w.post(s.x, px); }, 150);
    const said = await failed(s.go(20_000)); clearInterval(clock); expect(said).toBe("it went through"); expect(s.w.exists(t.account) ? t.size() : 0n).toBe(0n); expect(s.w.tokens(s.ata)).toBeGreaterThan(99_900_000n); // 99.78 without a crank; 1 % of 20 USD is 0.20
  }, 40_000);
  it("a refusal of `settle` does not stop the quickstart", async () => {
    const { s, t } = await alone(), raw = s.conn.sendRawTransaction.bind(s.conn); let no = 0; const clock = setInterval(() => s.w.tick(s.x, PRICE, 3n), 100);
    s.conn.sendRawTransaction = (async (r: Uint8Array) => { if (s.w.exists(t.account) && t.size() > 0n && (await t.seat()).asked && no < 2) { no++; throw new Error("429 Too Many Requests"); } return raw(r); }) as never;
    const said = await failed(s.go(20_000)); clearInterval(clock); expect(no).toBe(2); expect(said).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U);
  }, 40_000);
});
