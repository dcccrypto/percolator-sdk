/** HUNT23: the way out while the market's price waits for its pool (`waiting`, `endWait`, `closeStep`), against the programs of percolator-lean#103. The pool's book is written by hand */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { MktOff, STATUS, depositBuffer } from "../../../src/index.js";
import { PRICE, U, po, seated, setUp, type S } from "./r7-kit.js";
import { parseFeed, policyTagOf, post } from "../../../src/companions/pushfeed.js";
import { paceRoom, parseRelayCfg } from "../../../src/companions/feedrelay.js";
import { haveOrders } from "../launch-world.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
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
describe.skipIf(!haveOrders)("the way out while the market's price waits", () => {
  it("a cut side, the pool at its stop by units, not by contracts: the cranks go on", async () => {
    const { a, w, v, mark, lp, eff, worth } = await cleared(); book(a.s, worth / 5n - (eff * 20n + (lp.rawBasis - eff) * 10n), mark + 20n * U);
    const r = await alone(a, at(-15n, mark), 60); expect(r.done, runs(r.ops)).toBe(true); expect(w.mark(a.s.x)).toBeLessThan(mark); expect(v.size()).toBeGreaterThan(0n);
  }, 100_000);
  it("the other way: at its stop by contracts, not by units: the winner is closed", async () => {
    const { a, v, mark, lp, eff, worth } = await cleared(); book(a.s, worth / 5n + (eff * 20n + (lp.rawBasis - eff) * 10n), mark - 20n * U);
    const r = await alone(a, at(-15n, mark), 60); expect(r.done, runs(r.ops)).toBe(true); expect(r.ops).toContain("op21x1"); expect(v.size()).toBeLessThan(U / 10n); // all but what the pool did not hold
  }, 100_000);
  it("only a broke winner is left, and nobody has cranked for `maxStaleness`: the crank comes first", async () => {
    const a = await mine(true), { s } = a, w = s.w, u = await other(s, false, 3n * U, 200n); await buffer(s, 5_000n); await breaks(a, u, 8n, false);
    w.warp(w.market(s.x.market).maxStaleness + 5n); stop(s); const r = await alone(a, PRICE, 60); expect(r.done, runs(r.ops)).toBe(true); expect(r.ops[0]).toBe("crank"); expect(r.ops).toContain("op22x1");
  }, 100_000);
  it("more winners than can be marked before the first marks run out: closed in between", async () => {
    const a = await mine(true), { s } = a, us = []; for (let i = 0; i < 36; i++) us.push(await other(s, false, U / 10n, 100n)); stop(s);
    const r = await alone(a, at(-15n), 45, 30n); expect(r.done, runs(r.ops)).toBe(true);
  }, 200_000);
  it("the oldest mark goes first, and from half of its time on nobody else is marked before", async () => {
    const a = await mine(true), { s, k } = a, w = s.w, us: Awaited<ReturnType<typeof other>>[] = []; for (let i = 0; i < 8; i++) us.push(await other(s, false, U / 10n, 100n)); stop(s); w.warp(3n);
    const look = async () => { const ixs = (await po.endWait(s.conn, k, k.feedProof!))!, op = ixs.at(-1)!.data[0]; return { ixs, op, seats: ixs.filter((x) => x.data[0] === op && x.programId.equals(k.program)).map((x) => us.find((u) => x.keys.some((y) => y.pubkey.equals(u.seatAt)))!) }; };
    const first = await look(); expect([first.op, first.seats.length]).toEqual([21, 6]); const back = first.seats.slice(0, 5).reverse(), t0 = w.slot; for (const u of back) { w.send([po.closeWinner(k, { seat: u.seatAt, portfolio: u.account })]).must(); w.warp(5n); }
    w.warp(t0 + po.PUSH_LIFE / 2n - w.slot); w.post(s.x, PRICE); expect((await look()).op).toBe(21); w.warp(1n); w.tick(s.x, PRICE); // a crank: every account needs a Refresh of now
    const next = await look(); expect(next.op).toBe(16); expect(next.ixs.map((x) => (x.programId.equals(k.program) ? x.data[0] : x.keys[1].pubkey.toBase58()))).toEqual([k.lpPortfolio.toBase58(), ...back.slice(0, 3).flatMap((u) => [u.account.toBase58(), 16])]); // a Refresh of the pool, and of each seat before its close
    expect(next.seats.map((u) => u.me.toBase58())).toEqual(back.slice(0, 3).map((u) => u.me.toBase58())); w.send(next.ixs).must(); for (const u of us) expect(u.size() === 0n).toBe(back.slice(0, 3).includes(u));
    expect((await look()).op).toBe(21); w.warp(po.PUSH_LIFE); w.post(s.x, PRICE); const last = await look(); expect([last.op, last.seats.length]).toEqual([21, 5]); // the marks of the other two have run out
  }, 60_000);
  it("nine winners that are broke at the market's price: seven at once, then two", async () => {
    const a = await mine(true), { s, k } = a, w = s.w, us: Awaited<ReturnType<typeof other>>[] = []; for (let i = 0; i < 9; i++) us.push(await other(s, false, U, 100n)); await buffer(s, 5_000n); await breaks(a, us[8], 8n, false); w.warp(2n); w.post(s.x, w.mark(s.x));
    for (const left of [9, 2, 0]) { expect(us.filter((u) => u.size() > 0n)).toHaveLength(left); const ixs = await po.endWait(s.conn, k, k.feedProof!); if (left) { expect(ixs!.map((x) => x.data[0])).toEqual([22]); w.send(ixs!).must(); } else expect(ixs).toBeNull(); }
  }, 60_000);
  it("a feed that does not say when its price was made, and a relay without a speed of its own (both of before)", async () => {
    const a = await mine(true), { s } = a, w = s.w; await other(s, true, 5n * U); w.warp(3n); w.post(s.x, at(5n)); const set = (key: PublicKey, owner: PublicKey, o: number, v: bigint) => { const d = w.data(key); d.writeBigUInt64LE(v, o); w.setData(key, owner, d); }, crank = async () => (await a.step()).crank?.length;
    expect(await crank()).toBe(2); set(s.x.source, w.addons.pushFeed, 536, 0n); expect(await crank()).toBe(2);
    set(s.x.source, w.addons.pushFeed, 512, PRICE / 2n); expect(await crank()).toBe(2); set(s.x.relayCfg, w.addons.feedRelay, 216, 0n); expect(await crank()).toBeUndefined(); // it would go to the limited price, against the user
    set(s.x.source, w.addons.pushFeed, 512, at(5n)); stop(s); expect(await crank()).toBe(2); set(s.x.relayCfg, w.addons.feedRelay, 216, w.slot); expect(await crank()).toBeUndefined(); // the relay of before does not wait
  }, 30_000);
  it("nobody else is marked when somebody has just cranked, when the relay is halted, or for a wish whose own limit is past", async () => {
    const a = await mine(true), { s } = a, w = s.w, px = at(-15n), crank = async (worst?: bigint) => (await a.step(worst)).crank?.map((x) => (x.programId.equals(w.addons.feedRelay) ? "crank" : x.keys.length === 3 ? "look" : x.data[0])); await other(s, false, 5n * U);
    w.tick(s.x, px, 3n); w.warp(1n); w.post(s.x, px); expect(await crank()).toBeUndefined(); w.warp(3n); expect(await crank()).toEqual(["look", "crank"]);
    stop(s); expect(await crank()).toEqual([21]); const cfg = w.data(s.x.relayCfg), halt = Buffer.from(cfg); halt[7] = 1; w.setData(s.x.relayCfg, w.addons.feedRelay, halt); expect(await crank()).toBeUndefined(); w.setData(s.x.relayCfg, w.addons.feedRelay, cfg);
    w.send((await a.step(at(-5n))).ixs, [s.wallet]).must(); w.warp(3n); w.post(s.x, px); expect(await a.t.seat()).toMatchObject({ asked: true, askWorst: at(-5n) }); expect(await crank(1n)).toBeUndefined();
  }, 30_000);
  it("a crank only after a new agreement of the pushers, for it moves nothing before; in a market without a price it comes all the same", async () => {
    const a = await mine(true), { s } = a, w = s.w, crank = async () => (await a.step()).crank?.length, go = () => { const m = w.mark(s.x); w.crank(s.x).must(); return w.mark(s.x) > m; };
    w.warp(3n); w.post(s.x, at(5n)); expect([await crank(), go()]).toEqual([2, true]); w.warp(4n); expect([await crank(), go()]).toEqual([undefined, false]); w.post(s.x, at(5n)); w.warp(4n); expect([await crank(), go()]).toEqual([2, true]); w.post(s.x, at(5n)); w.warp(4n); expect([await crank(), go()]).toEqual([2, true]); // agreed in the slot of that crank: the slots after it count
    const old = w.market(s.x.market).maxStaleness + 5n; w.warp(old); w.post(s.x, at(5n)); paidUp(s); expect([await crank(), go()]).toEqual([2, false]);
  }, 30_000);
  for (const asked of [false, true]) it(`an old market, and one price that the pushers are not sure of, ${asked ? "with an old wish" : "without a wish"}: closeStep goes on, and the next one is cranked`, async () => {
    const a = await mine(true), { s } = a, w = s.w, conf = (n: bigint) => { const d = w.data(s.x.source); d.writeBigUInt64LE(n, 16); w.setData(s.x.source, w.addons.pushFeed, d); };
    w.warp(w.market(s.x.market).maxStaleness - (asked ? 20n : -5n)); w.post(s.x, at(1n)); if (asked) { w.send((await a.step()).ixs, [s.wallet]).must(); w.warp(101n); w.post(s.x, at(1n)); }
    conf(PRICE / 40n); const no = await a.step(); expect(no.open).toBe(true); expect([no.crank, no.settle]).toEqual([undefined, undefined]); conf(0n); w.send((await a.step()).crank!).must();
  }, 30_000);
  for (const seed of [1, 2, 3]) it(`random, seed ${seed}: 2 to 6 other seats, the price 8 to 30 % away, pushers who post one by one and are off at times, the pool mostly at its stop: the user gets out, nothing offered is refused, no crank stands still`, async () => {
    let z = seed * 7919; const rnd = () => (z = (Math.imul(z, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff, int = (l: number, h: number) => l + Math.floor(rnd() * (h - l + 1));
    for (let trial = 0; trial < 5; trial++) {
      const long = rnd() < 0.5, a = await mine(long), { s } = a, w = s.w, p = w as unknown as { pushers: Keypair[]; set: Keypair; policy: Parameters<typeof policyTagOf>[0] }, isCrank = (ixs?: { programId: PublicKey }[]) => !!ixs?.at(-1)!.programId.equals(w.addons.feedRelay); await buffer(s, 5_000n);
      for (let i = int(2, 6); i > 0; i--) { const q = int(3, 12); await other(s, i > 1 ? !long : rnd() < 0.3 ? long : !long, BigInt(q) * U, BigInt(Math.floor(q * 100 * (0.6 + rnd() * 0.3)) + 100)); }
      if (rnd() < 0.8) stop(s); let px = at(BigInt(int(8, 30) * (rnd() < 0.8 === long ? -1 : 1)), w.mark(s.x)), done = false; const did: string[] = [];
      const one = (i: number, price: bigint) => w.send([post(w.addons.pushFeed, { pusher: p.pushers[i].publicKey, set: p.set.publicKey, keyIdx: i, entries: [{ feed: s.x.source, price, conf: 0n, pubTime: w.time, policyTag: policyTagOf(p.policy) }] })], [p.pushers[i]]);
      for (let n = 0; n < 400 && !done; n++) {
        w.warp(BigInt(int(1, 5))); if (rnd() < 0.03) px = (px * BigInt(int(93, 107))) / 100n; if (rnd() < 0.45) one(int(0, p.pushers.length - 1), rnd() < 0.15 ? (px * BigInt(rnd() < 0.5 ? 90 : 110)) / 100n : px); if (rnd() < 0.05) w.crank(s.x);
        const r = await a.step().catch((e: Error) => { if (/nothing is left/.test(e.message)) return null; throw e; }); if (!r) { done = true; break; } if (r.ixs.length) w.send(r.ixs, [s.wallet]).must();
        for (const ixs of [r.crank, r.settle]) if (ixs) { const m = w.market(s.x.market), old = w.slot - m.lastOracleSlot > m.maxStaleness, was = w.mark(s.x), x = w.send(ixs); did.push(isCrank(ixs) ? "crank" : `op${ixs.at(-1)!.data[0]}`); expect(x.ok, `${did.at(-1)} ${x.code}`).toBe(true); if (isCrank(ixs) && !old) expect(w.mark(s.x)).not.toBe(was); }
        done = !r.open;
      }
      expect(done, `trial ${trial}: ${runs(did).slice(-300)}`).toBe(true);
    }
  }, 118_000);
  it("nothing to wait for: a pool that holds nothing, and a market that is ending", async () => {
    const a = await mine(true, U), { s, k } = a, w = s.w, wait = () => po.endWait(s.conn, k, k.feedProof!); const u = await other(s, false, U); expect(w.portfolio(k.lpPortfolio).legs.filter((l) => l.rawBasis > 0n)).toEqual([]); expect(await wait()).toBeNull();
    const v = await other(s, false, U / 10n); expect((await wait())!.map((x) => x.data[0])).toEqual([21, 21]); expect(v.size() + u.size()).toBeGreaterThan(U);
    const d = w.data(s.x.market); d[MktOff.status] = STATUS.WINDDOWN; w.setData(s.x.market, w.programs.percolator, d); expect(await wait()).toBeNull();
  }, 30_000);
  it("winners with units and no contract: nobody marks them, the real one is closed", async () => {
    const a = await mine(true), { s } = a, w = s.w, l = await other(s, true, 15n * U, 1_000n); await buffer(s, 5_000n); const real = await other(s, false, 40n * U, 9_000n), specks = []; for (let i = 0; i < 4; i++) specks.push(await other(s, false, 1n, 100n));
    await breaks(a, l, -8n); const m = w.market(s.x.market); expect(m.oiShort).toBeLessThan(m.rawBasisShort); stop(s);
    const r = await alone(a, at(-15n, w.mark(s.x)), 60); expect(r.done, runs(r.ops)).toBe(true); expect(real.size()).toBeLessThan(40n * U); for (const x of specks) expect(await x.seat()).toMatchObject({ asked: false, forced: false, askSlot: 0n });
  }, 110_000);
  it("the pool's close is on the seat and the pool holds nothing for it any more, past the user's worst: nobody is marked, no crank", async () => {
    const a = await mine(true), { s, t, address } = a, w = s.w, v = await other(s, false, 5n * U); stop(s); const px = at(-15n), worst = at(-5n);
    w.warp(3n); w.post(s.x, px); w.send((await a.step(worst)).ixs, [s.wallet]).must();
    const d = w.data(address); d[6] = 2; d[7] = 0; w.setData(address, s.x.keys.program, d); // as the program leaves it
    w.warp(3n); w.post(s.x, px); const r = await alone(a, px, 12, 3n, worst); expect(r.ops.filter((x) => !x.startsWith("op16"))).toEqual([]); expect(t.size()).toBeGreaterThan(0n); expect(await v.seat()).toMatchObject({ asked: false, forced: false });
  }, 100_000);
  it("the pushers are not sure of their price (2 %): 2 % is taken, one atom more is not", async () => {
    const a = await mine(true), { s } = a, w = s.w; w.warp(3n); w.post(s.x, PRICE); w.send((await a.step()).ixs, [s.wallet]).must(); w.warp(16n); w.post(s.x, PRICE);
    const conf = (n: bigint) => { const d = w.data(s.x.source); d.writeBigUInt64LE(n, 16); w.setData(s.x.source, w.addons.pushFeed, d); }, most = 2n * U; { const d = w.data(s.x.source); d.writeBigUInt64LE(100n * U, 8); w.setData(s.x.source, w.addons.pushFeed, d); }
    conf(most + 1n); const no = await a.step(); expect([no.crank, no.settle]).toEqual([undefined, undefined]); expect(w.send([w.crankIx(s.x)]).ok).toBe(false);
    conf(most); const yes = await a.step(); expect(yes.settle).toHaveLength(3); w.send([w.crankIx(s.x)]).must();
  });
  for (const long of [true, false]) for (const crumb of [0n, 100n, 3n]) it(`${long ? "a long" : "a short"}, ${crumb ? `a pool that holds ${crumb} atoms, ` : ""}250 random books, up to 90 % of the contracts cut: closeStep offers a crank when it moves the market's price, and only then`, async () => {
    let z = 77; const rnd = () => (z = (Math.imul(z, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff, pick = <T,>(...x: T[]) => x[Math.floor(rnd() * x.length)];
    const a = await mine(long), { s, k } = a, w = s.w; await other(s, !long, crumb ? U / 10n + crumb : 40n * U, 9_000n); for (let i = 0; i < 6; i++) w.tick(s.x, at(long ? -3n : 3n), 40n);
    const m0 = w.mark(s.x), own = async (p: PublicKey) => (await s.conn.getAccountInfo(p))!.owner, keep = await Promise.all([s.x.market, k.lpPortfolio, k.cfg, s.x.relayCfg].map(async (p) => ({ p, o: await own(p), d: Buffer.from(w.data(p)) }))), n = { wrong: 0, waits: 0, refused: 0, cut: 0, bare: 0 };
    for (let i = 0; i < 250; i++) {
      w.svm.expireBlockhash(); w.warp(BigInt(pick(3, 60, 400))); const up = pick(true, false);
      for (const x of keep) { const d = Buffer.from(x.d); if (x.p.equals(s.x.market)) { const cut = BigInt(pick(1000, 1000, 700, 400, 100)); const [mine, theirs] = long ? [MktOff.oiLong, MktOff.oiShort] : [MktOff.oiShort, MktOff.oiLong]; d.writeBigUInt64LE((d.readBigUInt64LE(mine) * cut) / 1000n, mine); if (pick(true, false)) d.writeBigUInt64LE(1n, theirs); /* Core keeps both equal; it shows which one is asked */ d.writeBigUInt64LE(w.slot - 5n, MktOff.lastOracleSlot); }
        if (x.p.equals(k.cfg)) { d.writeBigUInt64LE(BigInt(Math.floor(rnd() * 14_000)) * U, 392); d.writeBigUInt64LE((m0 * BigInt(pick(20, 60, 100, 140, 250))) / 100n, 400); d.writeBigUInt64LE(w.slot - BigInt(pick(0, 1, 2)), 408); } w.setData(x.p, x.o, d); }
      w.post(s.x, (m0 * (up ? 120n : 80n)) / 100n); if (pick(true, false, false)) paidUp(s); const said = (await a.step()).crank?.at(-1)!.programId.equals(w.addons.feedRelay) ?? false;
      const mk = w.market(s.x.market), leg = w.portfolio(k.lpPortfolio).legs.find((l) => l.rawBasis > 0n)!, up2 = leg.sideName === "long", held = po.contractsOf(leg.rawBasis, up2 ? mk.oiLong : mk.oiShort, up2 ? mk.rawBasisLong : mk.rawBasisShort);
      const cut = po.needsLook(w.data(k.cfg), { maxMoveBps: mk.maxMoveBps, mark: m0, slot: w.slot, equity: 0n, position: up2 ? held : -held }), bare = i % 3 === 0; if (cut) n.cut++; if (cut && bare && said) n.bare++;
      if (!w.send([...(bare ? [] : [po.look(k)]), w.crankIx(s.x)]).ok) { n.refused++; continue; } const waits = w.mark(s.x) === m0; if (waits) n.waits++; if ((said && !(bare && cut)) === waits) n.wrong++; // without a look the price stands still after a cut, whatever else is so
    }
    expect(n).toMatchObject({ wrong: 0, refused: 0 }); expect(n.waits).toBeGreaterThan(25); expect(n.cut).toBeGreaterThan(50); expect(n.cut).toBeLessThan(200); expect(n.bare).toBeGreaterThan(5); expect(n.waits).toBeLessThan(225);
  }, 110_000);
  for (const long of [true, false]) for (const crumb of [100n, 1n]) it(`${long ? "a long" : "a short"}, the pool at its stop with ${crumb} atoms, under a 200th of its money: the market's price waits all the same, and the user gets out`, async () => {
    const a = await mine(long), { s, k } = a, w = s.w, v = await other(s, !long, U / 10n + crumb), held = () => w.portfolio(k.lpPortfolio).legs.filter((l) => l.rawBasis > 0n).map((l) => l.rawBasis); expect(held()).toEqual([crumb]); stop(s);
    const m = w.mark(s.x), px = at(long ? -15n : 15n); w.warp(3n); w.post(s.x, px); w.crank(s.x).must(); expect(w.mark(s.x)).toBe(m); w.warp(3n); w.post(s.x, px); expect((await a.step()).crank!.map((x) => x.data[0])).toEqual([21]);
    const r = await alone(a, px, 60); expect(r.done, runs(r.ops)).toBe(true); expect(r.ops.filter((x) => / /.test(x))).toEqual([]); expect(r.ops).toContain("crank"); expect(w.mark(s.x)).not.toBe(m); expect(v.size()).toBeLessThanOrEqual(U / 10n);
  }, 60_000);
  for (const long of [true, false]) it(`${long ? "a long" : "a short"}, somebody cranks in every slot of the wait: nothing of the pace is used up, and after it the crank that closeStep offers moves the price as \`paceRoom\` says`, async () => {
    const a = await mine(long), { s, k } = a, w = s.w, m = w.mark(s.x), px = at(long ? -15n : 15n), cfg = () => parseRelayCfg(w.data(s.x.relayCfg)), pace = () => { const { paceSlot, paceLeft, paceAgg } = cfg(); return { paceSlot, paceLeft, paceAgg }; }, room = () => paceRoom(cfg(), w.mark(s.x), parseFeed(w.data(s.x.source)), w.slot);
    await other(s, !long, U / 10n + 1n); stop(s); const was = pace(); for (let i = 0; i < 40; i++) { w.warp(1n); if (i % 5 === 0) w.post(s.x, px); w.crank(s.x).must(); } expect(w.mark(s.x)).toBe(m); expect(pace()).toEqual(was);
    expect((await a.step()).crank!.map((x) => x.data[0])).toEqual([21]); book(s, 0n); w.warp(3n); expect(room()).toBe((was.paceLeft + m * 25n) / 1500n); // the wait is over, no new price since
    const crank = (await a.step()).crank!; expect(crank.at(-1)!.programId.equals(w.addons.feedRelay)).toBe(true); w.send(crank).must(); const gone = w.mark(s.x) - m, step = (m * 90n) / 10_000n; expect(gone < 0n ? -gone : gone).toBe(step);
    const rest = room(), m2 = w.mark(s.x); expect(rest).toBeGreaterThan(step / 2n); /* one slot after a crank the relay takes half a step */ w.warp(3n); w.crank(s.x).must(); const more = w.mark(s.x) - m2; expect(more < 0n ? -more : more).toBe(rest); expect(room()).toBe(0n);
  }, 60_000);
  for (const long of [true, false]) it(`${long ? "a long" : "a short"}, somebody cranks first in the slot in which the winner is closed: closeStep offers a crank all the same, and it moves the price in that slot`, async () => {
    const a = await mine(long), { s } = a, w = s.w, m = w.mark(s.x), px = at(long ? -15n : 15n); await other(s, !long, U / 10n + 1n); stop(s);
    w.warp(3n); w.post(s.x, px); const mark = (await a.step()).crank!; expect(mark.map((x) => x.data[0])).toEqual([21]); w.send(mark).must(); w.warp(40n); w.post(s.x, px); w.crank(s.x).must(); expect(w.mark(s.x)).toBe(m);
    const close = (await a.step()).crank!; expect(close.at(-1)!.data[0]).toBe(16); w.send(close).must(); const crank = (await a.step()).crank; expect(crank?.at(-1)!.programId.equals(w.addons.feedRelay)).toBe(true); w.send(crank!).must(); expect(w.mark(s.x) < m).toBe(long); expect(w.mark(s.x)).not.toBe(m);
  }, 60_000);
  it("a wait longer than Core lets a price be old, with cranks and nobody who closes: the market never counts as old, closeStep names the close, and the user gets out", async () => {
    const a = await mine(true), { s } = a, w = s.w, m = w.mark(s.x), px = at(-15n), most = w.market(s.x.market).maxStaleness; await other(s, false, U / 10n + 1n); let oldest = 0n;
    for (let n = 0n; n < most + 1_000n; n += 50n) { if (n % 500n === 0n) stop(s); w.warp(50n); w.post(s.x, px); w.crank(s.x).must(); const age = w.slot - w.market(s.x.market).lastOracleSlot; if (age > oldest) oldest = age; if (n % 1_000n === 0n) expect((await a.step()).crank!.map((x) => x.data[0])).toEqual([21]); }
    expect(w.mark(s.x)).toBe(m); expect(oldest).toBeGreaterThan(most / 2n); expect(oldest).toBeLessThan(most); const r = await alone(a, px, 60); expect(r.done, runs(r.ops)).toBe(true); expect(r.ops).toContain("crank");
  }, 100_000);
});
