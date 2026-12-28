/** The live trial on devnet (repin-latest-1223, 26 Dec): a close that nobody fills, and what a transaction became when the node has no websocket (unit/lag). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type TransactionInstruction } from "@solana/web3.js";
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
    const { s, step } = await alone("verified"); s.w.send((await step()).ixs, [s.wallet]).must(); s.w.tick(s.x, PRICE, 30n); expect((await step()).settle).toBeUndefined(); s.w.warp(9n); expect((await step()).crank).toBeUndefined();
  });
  /** the wish is asked, and 16 slots later the pushers say `price` */
  const wished = async (price = PRICE, long = true, before = 0n) => { const a = await alone("user", long); if (before) { a.s.w.warp(before); a.s.w.post(a.s.x, PRICE); } a.s.w.send((await a.step()).ixs, [a.s.wallet]).must(); a.s.w.warp(16n); a.s.w.post(a.s.x, price); return a; };
  it("the pool's close is over and a wish of the owner is still young: no `settle` before its own time", async () => {
    const { s, t, seat, step } = await alone(); mark(s, t, seat); const at = (await t.seat()).askSlot; s.w.warp(at + 145n - s.w.slot); s.w.send((await step()).ixs, [s.wallet]).must(); expect(await t.seat()).toMatchObject({ askSlot: at, ownSlot: at + 145n });
    s.w.warp(6n); s.w.post(s.x, PRICE); expect((await step()).settle).toBeUndefined(); s.w.warp(9n); s.w.post(s.x, PRICE); s.w.send((await step()).settle!).must(); expect(t.size()).toBe(0n);
  });
  for (const long of [true, false]) it(`${long ? "a long" : "a short"}, a feed that says 0: neither \`settle\` nor \`crank\``, async () => {
    const px = (PRICE * (long ? 101n : 99n)) / 100n, { s, step } = await wished(px, long); s.w.warp(3n); s.w.post(s.x, px); const d = s.w.data(s.x.source); expect(await step()).toMatchObject({ crank: [{}, {}], settle: [{}, {}, {}] }); d.writeBigUInt64LE(0n, 8); s.w.setData(s.x.source, s.w.addons.pushFeed, d); expect(await step()).toEqual({ open: true, forced: false, ixs: [] });
  });
  it("a position that nobody has touched for long: `settle` makes both accounts new first", async () => {
    const { s, t, step } = await wished(PRICE, true, 4_000n); s.w.crank(s.x).must(); s.w.send((await step()).settle!).must(); expect(t.size()).toBe(0n);
  });
  it("the pool itself holds nothing: `settle` leaves its account alone", async () => {
    const s = setUp(), t = await seated(s), wallet = Keypair.generate(), me = wallet.publicKey, o = { ...s, wallet, me, ata: s.w.tokenAccount(me, 200n * U) } as S; s.w.fund(me); const u = await seated(o);
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, ...buy, buys: false, worst: (PRICE * 97n) / 100n })).toMatchObject({ filled: true });
    expect(s.w.portfolio(s.x.keys.lpPortfolio).legs.filter((l) => l.side !== 0).length).toBe(0); const step = async () => po.closeStep(s.conn, { pool: s.x.keys, portfolio: t.account, address: (await t.seat()).address }, { signer: s.me, worst: (PRICE * 95n) / 100n, feedProof: s.x.keys.feedProof });
    s.w.send((await step()).ixs, [s.wallet]).must(); s.w.warp(16n); s.w.post(s.x, PRICE); const { settle } = await step(); expect(settle!.length).toBe(2); s.w.send(settle!).must(); expect(t.size()).toBe(0n);
  });
  for (const long of [true, false]) it(`${long ? "a long" : "a short"}: the price goes 1 % the user's way and nobody cranks: the quickstart does, and pays the gain`, async () => {
    const { s, t } = await alone("user", long), px = (PRICE * (long ? 101n : 99n)) / 100n; s.w.warp(10n); s.w.post(s.x, px); const clock = setInterval(() => { s.w.warp(1n); s.w.post(s.x, px); }, 150);
    const said = await failed(s.go(20_000)); clearInterval(clock); expect(said).toBe("it went through"); expect(s.w.exists(t.account) ? t.size() : 0n).toBe(0n); expect(s.w.tokens(s.ata)).toBeGreaterThan(99_900_000n); // 99.78 without a crank; 1 % of 20 USD is 0.20
  }, 40_000);
  it("`crank` comes only when nobody has cranked for 2 slots, with a price of the pushers that is not old; the program takes it each time", async () => {
    const { s, step } = await alone(), px = (PRICE * 104n) / 100n; do s.w.tick(s.x, px, 1n); while (s.w.market(s.x.market).lastOracleSlot !== s.w.slot); // the first one after a jump of the price is held
    for (const [slots, post, there] of [[2n, true, false], [1n, true, true], [60n, false, true], [90n, false, true], [1n, false, false]] as const) { s.w.warp(slots); if (post) s.w.post(s.x, px); expect(!!(await step()).crank, `${slots}`).toBe(there); }
    s.w.post(s.x, px); const before = s.w.mark(s.x); s.w.send((await step()).crank!).must(); expect(s.w.mark(s.x)).toBeGreaterThan(before); expect((await step()).crank).toBeUndefined();
    s.w.warp(9n); s.w.post(s.x, s.w.mark(s.x)); expect((await step()).crank).toBeUndefined(); // nothing to move
  });
  it("no crank for longer than the market allows: `crank` repairs it, and only without one it says that the market is dead", async () => {
    const { s, t, step } = await alone(); s.w.warp(4_600n); const dead = /no price for a long time/; const none = await failed(step()); expect(none).toMatch(dead); expect(none).not.toMatch(/feedProof/); s.w.post(s.x, PRICE); const bare = await failed(step(false)); expect(bare).toMatch(dead); expect(bare).toMatch(/With `feedProof`/); const relay = s.w.data(s.x.relayCfg), halted = Buffer.from(relay); halted[7] = 1;
    s.w.setData(s.x.relayCfg, s.w.addons.feedRelay, halted); expect(await failed(step())).toMatch(dead); s.w.setData(s.x.relayCfg, s.w.addons.feedRelay, relay); const r = await step(); expect(r).toMatchObject({ open: true, ixs: [], crank: [{}, {}] }); s.w.send(r.crank!).must();
    s.w.send((await step()).ixs, [s.wallet]).must(); s.w.warp(16n); s.w.post(s.x, PRICE); s.w.send((await step()).settle!).must(); expect(t.size()).toBe(0n);
  });
  for (const long of [true, false]) it(`${long ? "a long" : "a short"}: the price is past the user's own limit: no \`settle\`, for it would only end the wish; it comes with the price`, async () => {
    const px = (PRICE * (long ? 94n : 106n)) / 100n, { s, t, step } = await wished(px, long), ixs: TransactionInstruction[] | undefined = (await step()).settle; expect(ixs).toBeUndefined(); s.w.warp(3n); s.w.post(s.x, PRICE); s.w.send((await step()).settle!).must(); expect(t.size()).toBe(0n);
  });
  it("the pushers' price is back and the market's own is still past the limit: the worse one counts, so no `settle` yet", async () => {
    const { s, t, step } = await alone(); for (let i = 0; i < 9; i++) s.w.tick(s.x, (PRICE * 94n) / 100n, 14n); expect(s.w.mark(s.x)).toBeLessThan((PRICE * 95n) / 100n);
    s.w.send((await step()).ixs, [s.wallet]).must(); s.w.warp(16n); s.w.post(s.x, PRICE); const now = await step(); expect(now).toMatchObject({ open: true, forced: false, ixs: [], crank: [{}, {}] }); expect(now.settle).toBeUndefined();
    for (let i = 0; i < 9 && !(await step()).settle; i++) { s.w.warp(7n); s.w.post(s.x, PRICE); const { crank } = await step(); if (crank) s.w.send(crank).must(); } s.w.send((await step()).settle!).must(); expect(t.size()).toBe(0n);
  });
  it("the pool closes the seat, and the wish has no limit or one that is past: the pool's part goes all the same", async () => {
    const { s, t, seat, step } = await alone(); s.w.send((await step()).ixs, [s.wallet]).must(); mark(s, t, seat); s.w.warp(16n); s.w.post(s.x, (PRICE * 94n) / 100n); s.w.send((await step()).settle!).must(); expect(t.size()).toBeLessThan(buy.qty);
  });
  it("a refusal of `settle` does not stop the quickstart", async () => {
    const { s, t } = await alone(), raw = s.conn.sendRawTransaction.bind(s.conn); let no = 0; const clock = setInterval(() => s.w.tick(s.x, PRICE, 3n), 100);
    s.conn.sendRawTransaction = (async (r: Uint8Array) => { if (s.w.exists(t.account) && t.size() > 0n && (await t.seat()).asked && no < 2) { no++; throw new Error("429 Too Many Requests"); } return raw(r); }) as never;
    const said = await failed(s.go(20_000)); clearInterval(clock); expect(no).toBe(2); expect(said).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U);
  }, 40_000);
});
