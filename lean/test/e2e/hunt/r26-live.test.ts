/** The live trial on devnet (repin-latest-1223, 26 Dec): a close that nobody fills, and what a transaction became when the node has no websocket (unit/lag). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { legacySize } from "../../../src/index.js";
import { PRICE, U, buy, failed, po, seated, setUp, type S } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
type T = Awaited<ReturnType<typeof seated>>;
/** a position, the price servers away, and no keeper anywhere: only the pushers and the market's crank go on */
const alone = async (kind: "user" | "verified" = "user", long = true) => {
  const s = setUp(kind), t = await seated(s), k = s.x.keys;
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, buys: long, worst: (PRICE * (long ? 103n : 97n)) / 100n })).toMatchObject({ filled: true }); for (const i of [0, 1, 2]) s.desk.down.add(i);
  const seat = (await t.seat()).address, step = (proof = true, worst = (PRICE * (long ? 95n : 105n)) / 100n) => po.closeStep(s.conn, { pool: k, portfolio: t.account, address: seat }, { signer: s.me, worst, ...(proof && { feedProof: k.feedProof }) });
  return { s, t, k, seat, step };
};
const hurt = (s: S) => { const d = s.w.data(s.x.keys.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(s.x.keys.cfg, s.x.keys.program, d); };
const mark = (s: S, t: T, seat: T["account"]) => { hurt(s); s.w.send([po.closeWinner(s.x.keys, { seat, portfolio: t.account })]).must(); };

describe("nobody fills a close that was asked on the chain", () => {
  for (const long of [true, false]) it(`${long ? "a long" : "a short"}: the quickstart fills its own, and all the money is back in one run`, async () => {
    const { s, t } = await alone("user", long), clock = setInterval(() => s.w.tick(s.x, PRICE, 3n), 100); const said = await failed(s.go(20_000)); clearInterval(clock);
    expect(said).toBe("it went through"); expect(s.w.exists(t.account) ? t.size() : 0n).toBe(0n); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U); expect(s.lines.join("\n")).toMatch(/closing it on the chain/);
  }, 40_000);
  it("`settle` comes with the first price 15 slots after the wish, not before, and not when that price is 60 slots old; the program agrees each time", async () => {
    for (const [post, now, there] of [[14n, 14n, false], [15n, 15n, true], [15n, 75n, true], [15n, 76n, false]] as const) {
      const { s, t, seat, step } = await alone(); s.w.send((await step()).ixs, [s.wallet]).must(); const at = (await t.seat()).askSlot, to = (n: bigint) => s.w.warp(at + n - s.w.slot); expect((await step()).settle).toBeUndefined();
      to(post); s.w.post(s.x, PRICE); to(now); const r = await step(); expect(r, `${post} ${now}`).toMatchObject({ open: true, ixs: [] }); expect(!!r.settle).toBe(there); expect((await step(false)).settle).toBeUndefined();
      const ixs = r.settle ?? [po.fresh(s.x.keys, t.account), po.fresh(s.x.keys, s.x.keys.lpPortfolio), po.settleClose(s.x.keys, { seat, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })], did = s.w.send(ixs);
      expect(did.ok ? null : did.code).toBe(there ? null : 1052); expect(t.size()).toBe(there ? 0n : buy.qty); if (there) { expect(legacySize(ixs, Keypair.generate().publicKey)).toBeLessThan(1_232); expect(await step()).toEqual({ open: false, forced: false, ixs: [] }); }
    }
  }, 40_000);
  it("the pool closes the seat too: `settle` goes by the older of the two clocks", async () => {
    const { s, t, seat, step } = await alone(); s.w.send((await step()).ixs, [s.wallet]).must(); s.w.warp(12n); mark(s, t, seat); s.w.warp(4n); s.w.post(s.x, PRICE);
    const r = await step(); expect(r).toMatchObject({ open: true, forced: true, ixs: [] }); s.w.send(r.settle!).must(); expect(t.size()).toBe(0n);
  });
  it("a wish that came after the pool's close: the pool's part goes first", async () => {
    const { s, t, seat, step } = await alone(); mark(s, t, seat); s.w.warp(10n); s.w.send((await step()).ixs, [s.wallet]).must(); expect((await t.seat()).ownSlot - (await t.seat()).askSlot).toBeGreaterThanOrEqual(10n);
    s.w.warp(6n); s.w.post(s.x, PRICE); const r = await step(); s.w.send(r.settle!).must(); expect(t.size()).toBe(0n);
  });
  it("a market on Pyth's prices has none: there each price is an account of its own", async () => {
    const { s, step } = await alone("verified"); s.w.send((await step()).ixs, [s.wallet]).must(); s.w.tick(s.x, PRICE, 30n); expect((await step()).settle).toBeUndefined();
  });
  it("a refusal of `settle` does not stop the quickstart", async () => {
    const { s, t } = await alone(), raw = s.conn.sendRawTransaction.bind(s.conn); let no = 0; const clock = setInterval(() => s.w.tick(s.x, PRICE, 3n), 100);
    s.conn.sendRawTransaction = (async (r: Uint8Array) => { if (s.w.exists(t.account) && t.size() > 0n && (await t.seat()).asked && no < 2) { no++; throw new Error("429 Too Many Requests"); } return raw(r); }) as never;
    const said = await failed(s.go(20_000)); clearInterval(clock); expect(no).toBe(2); expect(said).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U);
  }, 40_000);
});
