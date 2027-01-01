/** HUNT12, controls: the pool's figures for a keeper at random, and a seat of before the upgrade with a position */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { elf } from "../world.js";
import { ORDERS_DIR } from "../launch-world.js";
import { PRICE, U, buy, po, seated, setUp, type S } from "./r7-kit.js";
import { closeTwo, sideOver } from "../../../src/companions/orders.js";
import { jump } from "./jump.js";
import { MktOff, PflOff } from "../../../src/index.js";
afterEach(() => { vi.unstubAllGlobals(); });
const rng = (n: number) => () => ((n = (n * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
const OLD = process.env.LEAN_BEFORE_ELF_DIR ?? "", LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const put = (w: S["w"], id: PublicKey, file: string) => { w.svm.addProgramFromFile(id.toBase58() as never, file); w.warp(1n); expect(w.data(PublicKey.findProgramAddressSync([id.toBuffer()], LOADER)[0]).subarray(45).equals(readFileSync(file))).toBe(true); };

it("lossBook with owed: CloseWinner goes through exactly when it says so, and writes the same loss; sideOver: the same of CloseTwo", async () => {
  const seen: Record<string, number> = {}, bad: string[] = [], n = (k: string) => { seen[k] = (seen[k] ?? 0) + 1; };
  for (let seed = 1; seed <= Number(process.env.SEEDS ?? 12); seed++) {
    const r = rng(seed * 7919), s = setUp(), t = await seated(s), k = s.x.keys, other = Keypair.generate(), theirs = Keypair.generate(), core = s.w.client;
    const money = async (w: Keypair, portfolio: PublicKey) => core.deposit({ portfolio, depositor: w.publicKey, sourceToken: s.w.tokenAccount(w.publicKey, 60_000n * U), amount: 60_000n * U });
    s.w.fund(other.publicKey); s.w.send(await money(s.wallet, t.account), [s.wallet]).must();
    s.w.send([...po.newSeatIxs(k, { wallet: other.publicKey, portfolio: theirs.publicKey }), ...await money(other, theirs.publicKey)], [other, theirs]).must();
    const long = r() < 0.5, a = BigInt(30 + Math.floor(r() * 60)) * U, b = BigInt(20 + Math.floor(r() * 60)) * U;
    const one = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: long, qty: a, worst: long ? buy.worst : (PRICE * 97n) / 100n }), two = await t.servers.send(s.conn, { wallet: other.publicKey, key: other, buys: !long, qty: b, worst: long ? (PRICE * 97n) / 100n : buy.worst });
    if (!one.filled || !two.filled) { n("not opened"); continue; }
    jump(s, (PRICE * BigInt(50 + Math.floor(r() * 350))) / 100n);
    const fresh = () => s.w.send([po.fresh(k, k.lpPortfolio), po.fresh(k, t.account), po.fresh(k, theirs.publicKey)]);
    if (!fresh().ok) { n("broke"); continue; }
    const pd = s.w.data(k.lpPortfolio), have = pd.readBigUInt64LE(PflOff.capital); pd.writeBigUInt64LE((have * BigInt(5 + Math.floor(r() * 95))) / 100n, PflOff.capital); s.w.setData(k.lpPortfolio, s.w.programs.percolator, pd);
    if (r() < 0.3) { const d = s.w.data(s.x.market); for (const at of [MktOff.rawBasisLong, MktOff.rawBasisShort]) d.writeBigUInt64LE((d.readBigUInt64LE(at) * BigInt(101 + Math.floor(r() * 60))) / 100n, at); s.w.setData(s.x.market, s.w.programs.percolator, d); }
    const c = s.w.data(k.cfg); if (r() < 0.6) { c.writeBigUInt64LE(BigInt(Math.floor(r() * 12_000)) * U, 392); c.writeBigUInt64LE((s.w.mark(s.x) * BigInt(90 + Math.floor(r() * 20))) / 100n, 400); c.writeBigUInt64LE(s.w.slot - BigInt(Math.floor(r() * 900)), 408); s.w.setData(k.cfg, k.program, c); }
    if (!fresh().ok) { n("broke"); continue; }
    const m = s.w.market(s.x.market), lp = s.w.portfolio(k.lpPortfolio), l = lp.legs.find((x) => x.side !== 0), cfg = s.w.data(k.cfg);
    const oi = !l ? 0n : l.sideName === "long" ? m.oiLong : m.oiShort, raw = !l ? 1n : l.sideName === "long" ? m.rawBasisLong : m.rawBasisShort, size = !l ? 0n : raw <= oi ? l.rawBasis : (l.rawBasis * oi + raw - 1n) / raw, position = l?.sideName === "short" ? -size : size;
    const x = { maxMoveBps: m.maxMoveBps, slot: s.w.slot, mark: m.markPrice, markPrice: m.markPrice, oiLong: m.oiLong, oiShort: m.oiShort, rawBasisLong: m.rawBasisLong, rawBasisShort: m.rawBasisShort, equity: lp.capital + lp.totalLockedMm, owed: lp.legs.reduce((q, y) => q + y.posPnl, 0n), position };
    const mine = { seat: (await t.seat()).address, portfolio: t.account }, his = { seat: po.deriveSeat(k.program, k.cfg, other.publicKey)[0], portfolio: theirs.publicKey }, L = long ? mine : his, Sh = long ? his : mine;
    const over = sideOver(cfg, x), hold = (p: PublicKey) => s.w.portfolio(p).legs.find((y) => y.side !== 0)?.rawBasis ?? 0n, had = [hold(L.portfolio), hold(Sh.portfolio)];
    const sent = s.w.send([closeTwo(k, { relayCfg: s.x.relayCfg, source: s.x.source, long: L, short: Sh })]), q = { ok: hold(L.portfolio) !== had[0], code: sent.code }; // with nothing to do it lands and changes nothing
    if (sent.ok) { n(q.ok ? "two" : "two: calm"); if (q.ok !== over > 0n) bad.push(`${seed}: sideOver ${over}, closeTwo ${q.code}`); } else n(`two: ${q.code}`);
    if (q.ok) { n(m.rawBasisLong > m.oiLong ? "two, cut side" : "two, whole side"); if (m.rawBasisLong <= m.oiLong) { const cut = had[0] - hold(L.portfolio), want = [over, ...had].reduce((u, v) => (u < v ? u : v)); if (cut !== want) bad.push(`${seed}: cut ${cut}, said ${want}`); } }
    s.w.setData(k.cfg, k.program, cfg); if (q.ok) continue;
    const book = po.lossBook(cfg, x)!, against = position === 0n ? null : position > 0n ? Sh : L; if (!against) { n("pool flat"); continue; }
    const did = s.w.send([po.closeWinner(k, against)]), g = { ok: s.w.data(against.seat)[6] === 2, code: did.code }; n(g.ok ? "winner" : `winner: ${g.code}`); if (x.owed > 0n) n("owed");
    if (did.ok && g.ok !== book.closeWinners) bad.push(`${seed}: closeWinners ${book.closeWinners}, program ${g.code}, owed ${x.owed}`);
    if (g.ok && s.w.data(k.cfg).readBigUInt64LE(392) !== book.loss) bad.push(`${seed}: loss ${book.loss}, program ${s.w.data(k.cfg).readBigUInt64LE(392)}`);
  }
  expect(bad).toEqual([]); expect(Object.keys(seen)).toEqual(expect.arrayContaining(["two", "winner"]));
});
describe("a seat of before the upgrade", () => {
  for (const long of [true, false]) it(`${long ? "long" : "short"}: with its position, that much goes out and not one more`, async () => {
    const s = setUp("user", OLD, (w) => put(w, w.programs.percolator, join(OLD, "percolator.so"))), t = await seated(s);
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: long, qty: U, worst: long ? buy.worst : (PRICE * 97n) / 100n })).toMatchObject({ filled: true });
    put(s.w, s.w.programs.percolator, elf("percolator")); put(s.w, s.w.addons.riskController, join(ORDERS_DIR, "risk_controller.so")); s.w.tick(s.x, PRICE); jump(s, (PRICE * 103n) / 100n);
    const seat = (await po.findSeats(s.conn, s.x.keys.program, s.me))[0], { amount } = await po.seatWithdrawable(s.conn, seat), va = await s.w.client.vaultAccounts();
    const out = (x: bigint) => s.w.send(po.seatWithdraw(seat.pool, { ...va, wallet: s.me, portfolio: t.account, holds: true, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount: x }), [s.wallet]);
    expect(amount).toBeGreaterThan(0n); expect(out(amount + 1n).code).toBe(1025); out(amount).must();
  });
});
