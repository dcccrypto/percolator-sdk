/** What round 2 of the review of percolator-lean#103 found on FeedRelay c50, as a user of the SDK sees it: a loss that Core cuts away before anybody has looked */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { depositBuffer, liquidatePortfolio } from "../../../src/index.js";
import { PRICE, U, failed, po, seated, setUp, type S } from "./r7-kit.js";
import { haveOrders } from "../launch-world.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const at = (pct: bigint, m = PRICE) => (m * (100n + pct)) / 100n;
const pot = (w: S["w"], k: PublicKey) => { const p = w.portfolio(k); return p.capital + p.totalLockedMm; };
const book = (s: S, loss: bigint, mark = s.w.mark(s.x)) => { const d = s.w.data(s.x.keys.cfg); d.writeBigUInt64LE(loss, 392); d.writeBigUInt64LE(mark, 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(s.x.keys.cfg, s.x.keys.program, d); };
const other = async (s: S, long: boolean, qty: bigint, money = 900n) => {
  const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const ata = s.w.tokenAccount(me, money * U), u = await seated({ ...s, wallet, me, ata } as S); if (money > 100n) s.w.send(await s.w.client.deposit({ portfolio: u.account, depositor: me, sourceToken: ata, amount: (money - 100n) * U }), [wallet]).must(); const worst = (s.w.mark(s.x) * (long ? 104n : 96n)) / 100n;
  s.desk.price = s.w.mark(s.x); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, buys: long, qty, worst })).toMatchObject({ filled: true }); return { ...u, me, wallet, seatAt: (await po.readSeat(s.conn, s.x.keys, me))!.address };
};
const mine = async (long: boolean, qty = U / 10n) => {
  const s = setUp(), t = await seated(s), k = s.x.keys; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: long, qty, worst: at(long ? 3n : -3n) })).toMatchObject({ filled: true }); s.w.tick(s.x, s.w.mark(s.x) + 100n);
  const address = (await t.seat()).address;
  return { s, t, k, address };
};
type Me = Awaited<ReturnType<typeof mine>>;
const buffer = async (s: S, n: bigint) => s.w.send([depositBuffer(s.w.programs.percolator, { ...(await s.w.client.vaultAccounts()), market: s.x.market, depositor: s.w.admin.publicKey, sourceToken: s.w.tokenAccount(s.w.admin.publicKey, n * U), amount: n * U })], [s.w.admin]).must();
/** the price runs until the seat is broke; `out`: then it is closed */
const breaks = async ({ s, k }: Me, u: Awaited<ReturnType<typeof other>>, pct: bigint, out = true) => {
  const w = s.w; for (let i = 0; i < 400 && w.send([po.fresh(k, u.account)]).ok; i++) { w.warp(20n); w.post(s.x, (w.mark(s.x) * (100n + pct)) / 100n); w.crank(s.x); book(s, 0n); } expect(w.send([po.fresh(k, u.account)]).ok).toBe(false); if (!out) return;
  w.warp(2n); w.post(s.x, w.mark(s.x)); w.send([po.closeUnder(k, { relayCfg: s.x.relayCfg, source: s.x.source, seats: [{ seat: u.seatAt, portfolio: u.account }] })]).must(); expect(u.size()).toBe(0n);
};
/** a pool that lost by a rise which nobody has looked at, and then the seat that won by it is ended straight in Core (Op 12), which cuts the pool's position */
const cutInCore = async (long: boolean) => {
  const a = await mine(long), { s, k, t, address } = a, w = s.w; if (!long) await other(s, true, 2n * U); const u = await other(s, true, 15n * U, 1_000n); await buffer(s, 5_000n); await breaks(a, u, -8n, false);
  const look = () => w.send([po.closeWinner(k, { seat: address, portfolio: t.account })]).must(), said = () => { const m = w.market(s.x.market), lp = w.portfolio(k.lpPortfolio), l = lp.legs.find((x) => x.rawBasis > 0n), eff = !l ? 0n : (l.rawBasis * (l.sideName === "long" ? m.oiLong : m.oiShort)) / (l.sideName === "long" ? m.rawBasisLong : m.rawBasisShort);
    return po.lossBook(w.data(k.cfg), { maxMoveBps: m.maxMoveBps, mark: m.markPrice, slot: w.slot, equity: pot(w, k.lpPortfolio), owed: l?.posPnl ?? 0n, position: l?.sideName === "short" ? -eff : eff })!; };
  look(); book(s, 0n, w.mark(s.x) - 10n * U); const before = said().loss; expect(before).toBeGreaterThan(140n * U);
  w.send([liquidatePortfolio(w.programs.percolator, { dex: s.x.keys.dex, portfolio: u.account, markets: [s.x.market] })]).must(); expect(u.size()).toBe(0n); return { a, w, before, said, look, m: w.mark(s.x) };
};
describe.skipIf(!haveOrders)("Core cuts the pool's position, and nobody has looked", () => {
  for (const long of [true, false]) it(`${long ? "a long" : "a short"} beside it: the loss is still in the book, in what the client says and after a look with this seat`, async () => {
    const { a, w, before, said, look } = await cutInCore(long); expect(said().loss).toBeGreaterThan((before * 99n) / 100n); look(); expect(w.data(a.k.cfg).readBigUInt64LE(392)).toBeGreaterThan((before * 99n) / 100n);
  }, 60_000);
  for (const long of [true, false]) it(`${long ? "a long" : "a short"} beside it: the market's price waits both ways until somebody has looked; \`look\` right before the crank, in one transaction, and it goes on`, async () => {
    const { a, w, m } = await cutInCore(long); w.warp(3n); w.post(a.s.x, at(long ? 15n : -15n, m)); w.crank(a.s.x).must(); expect(w.mark(a.s.x)).toBe(m); w.send([po.look(a.k), w.crankIx(a.s.x)]).must(); expect(w.mark(a.s.x)).not.toBe(m);
  }, 60_000);
  for (const long of [true, false]) it(`${long ? "a long" : "a short"} beside it: the quickstart looks before it cranks, and gets out alone, 13 % against it`, async () => {
    const { a, w, m } = await cutInCore(long), { s, t } = a, px = at(long ? -13n : 13n, m); s.desk.down.add(0).add(1).add(2); s.w.tick = (() => w.warp(1n)) as never; w.warp(2n); w.post(s.x, px); const clock = setInterval(() => { w.warp(3n); w.post(s.x, px); }, 60), said = await failed(s.go(30_000)); clearInterval(clock);
    expect(said).toBe("it went through"); expect(w.exists(t.account)).toBe(false);
  }, 60_000);
});
