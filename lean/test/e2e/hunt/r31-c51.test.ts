/** What round 2 of the review of percolator-lean#103 found on FeedRelay c50, as a user of the SDK sees it: a loss that Core cuts away before anybody has looked, and a unit without a contract that holds the price */
import { afterEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import { MktOff, depositBuffer, liquidatePortfolio } from "../../../src/index.js";
import { PRICE, U, po, seated, setUp, type S } from "./r7-kit.js";
import { parseFeed, policyTagOf, post } from "../../../src/companions/pushfeed.js";
import { paceRoom, parseRelayCfg } from "../../../src/companions/feedrelay.js";
import { haveOrders } from "../launch-world.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const C30 = process.env.LEAN_C30_ELF_DIR;
const at = (pct: bigint, m = PRICE) => (m * (100n + pct)) / 100n;
const pot = (w: S["w"], k: PublicKey) => { const p = w.portfolio(k); return p.capital + p.totalLockedMm; };
const book = (s: S, loss: bigint, mark = s.w.mark(s.x)) => { const d = s.w.data(s.x.keys.cfg); d.writeBigUInt64LE(loss, 392); d.writeBigUInt64LE(mark, 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(s.x.keys.cfg, s.x.keys.program, d); };
/** the feed's last agreement has paid already, 30 slots ago, and nothing is left of it */
const paidUp = (s: S) => { const d = s.w.data(s.x.relayCfg); d.writeBigUInt64LE(s.w.slot - 30n, 216); d.writeBigUInt64LE(0n, 224); d.writeUInt32LE(Number(s.w.data(s.x.source).readBigUInt64LE(112)), 276); s.w.setData(s.x.relayCfg, s.w.addons.feedRelay, d); };
const stop = (s: S) => book(s, 40_000n * U);
const other = async (s: S, long: boolean, qty: bigint, money = 900n) => {
  const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const ata = s.w.tokenAccount(me, money * U), u = await seated({ ...s, wallet, me, ata } as S); if (money > 100n) s.w.send(await s.w.client.deposit({ portfolio: u.account, depositor: me, sourceToken: ata, amount: (money - 100n) * U }), [wallet]).must(); const worst = (s.w.mark(s.x) * (long ? 104n : 96n)) / 100n;
  s.desk.price = s.w.mark(s.x); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, buys: long, qty, worst })).toMatchObject({ filled: true }); return { ...u, me, wallet, seatAt: (await po.readSeat(s.conn, s.x.keys, me))!.address };
};
const mine = async (long: boolean, qty = U / 10n) => {
  const s = setUp(), t = await seated(s), k = s.x.keys; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: long, qty, worst: at(long ? 3n : -3n) })).toMatchObject({ filled: true }); s.w.tick(s.x, s.w.mark(s.x) + 100n);
  const address = (await t.seat()).address, step = (worst = long ? 1n : 9n * PRICE) => po.closeStep(s.conn, { pool: k, portfolio: t.account, address }, { signer: s.me, worst, feedProof: k.feedProof });
  return { s, t, k, step, address };
};
type Me = Awaited<ReturnType<typeof mine>>;
const alone = async ({ s, step }: Me, px: bigint, rounds: number, every = 3n, worst?: bigint) => {
  const ops: string[] = []; for (let i = 0; i < rounds; i++) { s.w.warp(every); s.w.post(s.x, px); const r = await step(worst).catch((e: Error) => { if (/nothing is left/.test(e.message)) return null; throw e; }); if (!r) return { done: true, ops }; if (r.ixs.length) s.w.send(r.ixs, [s.wallet]).must();
    for (const ixs of [r.crank, r.settle]) if (ixs) { const last = ixs.at(-1)!, sent = s.w.send(ixs); ops.push(`${last.programId.equals(s.w.addons.feedRelay) ? "crank" : `op${last.data[0]}x${ixs.filter((x) => x.data[0] === last.data[0] && x.programId.equals(last.programId)).length}`}${sent.ok ? "" : ` ${sent.code}`}`); } if (!r.open) return { done: true, ops }; } return { done: false, ops };
};
const runs = (ops: string[]) => { const o: string[] = []; let n = 0; ops.forEach((x, i) => { n++; if (x !== ops[i + 1]) { o.push(`${x}*${n}`); n = 0; } }); return o.join(" "); };
const buffer = async (s: S, n: bigint) => s.w.send([depositBuffer(s.w.programs.percolator, { ...(await s.w.client.vaultAccounts()), market: s.x.market, depositor: s.w.admin.publicKey, sourceToken: s.w.tokenAccount(s.w.admin.publicKey, n * U), amount: n * U })], [s.w.admin]).must();
/** a broke seat (short 3) is cleared with the buffer's money: from then on the pool holds more units than contracts */
const cleared = async () => {
  const a = await mine(true), { s, k } = a, w = s.w, u = await other(s, false, 3n * U, 200n), v = await other(s, false, 2n * U); await buffer(s, 5_000n); await breaks(a, u, 8n);
  const m = w.market(s.x.market), lp = w.portfolio(k.lpPortfolio).legs[0], eff = (lp.rawBasis * m.oiLong) / m.rawBasisLong; expect(eff).toBeLessThan(lp.rawBasis);
  w.send([po.fresh(k, k.lpPortfolio)]).must(); return { a, w, v, mark: w.mark(s.x), lp, eff, worth: pot(w, k.lpPortfolio) + w.portfolio(k.lpPortfolio).legs[0].posPnl };
};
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
  for (const long of [true, false]) it(`${long ? "a long" : "a short"} beside it gets out alone, and the first crank that is offered moves the price`, async () => {
    const { a, w, m } = await cutInCore(long), px = at(long ? 15n : -15n, m); w.warp(3n); w.post(a.s.x, px); const crank = (await a.step()).crank!; expect(crank.at(-1)!.programId.equals(w.addons.feedRelay)).toBe(true); w.send(crank).must(); expect(w.mark(a.s.x)).not.toBe(m);
    const r = await alone(a, px, 60); expect(r.done, runs(r.ops)).toBe(true); expect(r.ops.filter((x) => / /.test(x))).toEqual([]);
  }, 60_000);
});
describe.skipIf(!haveOrders)("a side that Core has cut, and the pool at its stop with units that are worth no contract", () => {
  for (const long of [true, false]) for (const units of [1n, 3n]) it(`${long ? "a long" : "a short"}, ${units} units: the price goes on, and the user gets out`, async () => {
    const a = await mine(long), { s } = a, w = s.w; await other(s, !long, U / 10n + units); const d = w.data(s.x.market); for (const o of [MktOff.oiLong, MktOff.oiShort]) d.writeBigUInt64LE(d.readBigUInt64LE(o) / 10n, o); w.setData(s.x.market, w.programs.percolator, d); stop(s);
    const m = w.mark(s.x), px = at(long ? -15n : 15n); w.warp(3n); w.post(s.x, px); expect(await po.endWait(s.conn, a.k, a.k.feedProof!)).toBeNull(); const crank = (await a.step()).crank!; expect(crank.at(-1)!.programId.equals(w.addons.feedRelay)).toBe(true); w.send(crank).must(); expect(w.mark(s.x)).not.toBe(m);
    const r = await alone(a, px, 60); expect(r.done, runs(r.ops)).toBe(true);
  }, 60_000);
  for (const long of [true, false]) it(`${long ? "a long" : "a short"}, only the winners' side is cut: the pool's one unit is a contract, and endWait closes the winner`, async () => {
    const a = await mine(long), { s, k } = a, w = s.w; await other(s, !long, U / 10n + 1n); const d = w.data(s.x.market), raw = long ? MktOff.rawBasisShort : MktOff.rawBasisLong; d.writeBigUInt64LE(d.readBigUInt64LE(raw) * 10n, raw); w.setData(s.x.market, w.programs.percolator, d);
    expect((await po.endWait(s.conn, k, k.feedProof!))!.map((x) => x.data[0])).toEqual([21]);
  }, 60_000);
});
describe.skipIf(!haveOrders || !C30)("a controller from before", () => {
  it("knows no look with three accounts and refuses it: closeStep sends the crank alone, and it lands", async () => {
    const a = await mine(true), { s, k } = a, w = s.w, now = await a.step(); w.svm.addProgramFromFile(w.addons.riskController.toBase58() as never, join(C30!, "risk_controller.so")); const cfg = w.data(k.cfg); expect(cfg.readBigUInt64LE(416)).toBeGreaterThan(0n); cfg.writeBigUInt64LE(0n, 416); w.setData(k.cfg, k.program, cfg);
    w.warp(3n); w.post(s.x, at(5n)); expect(now.open).toBe(true); expect(w.send([po.look(k)]).ok).toBe(false); const crank = (await a.step()).crank!, m = w.mark(s.x); expect(crank).toHaveLength(1); w.send(crank).must(); expect(w.mark(s.x)).toBeGreaterThan(m);
  }, 60_000);
});
