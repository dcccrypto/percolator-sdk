/** HUNT15: fills in parts, a pool with little money, a close by the pool that is over, both controllers; `send` with c33's logs. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PRICE, U, buy, failed, po, seated, setUp, type S } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); });
const C30 = process.env.LEAN_C30_ELF_DIR!, CRUMB = 100n, N = Number(process.env.SEEDS ?? 8);
const put = (s: S, dir: string) => { s.w.svm.addProgramFromFile(s.x.keys.program.toBase58() as never, join(dir, "risk_controller.so")); s.w.warp(1n); };
const hurt = (s: S) => { const d = s.w.data(s.x.keys.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(s.x.keys.cfg, s.x.keys.program, d); };
const world = async (kind: "user" | "verified" = "user", long = true, qty = buy.qty) => {
  const s = setUp(kind), t = await seated(s), k = s.x.keys, other = Keypair.generate(), theirsKp = Keypair.generate(), theirs = theirsKp.publicKey; s.w.fund(other.publicKey);
  s.w.send([...po.newSeatIxs(k, { wallet: other.publicKey, portfolio: theirs }), ...await s.w.client.deposit({ portfolio: theirs, depositor: other.publicKey, sourceToken: s.w.tokenAccount(other.publicKey, 1000n * U), amount: 1000n * U })], [other, theirsKp]).must();
  const lim = (b: boolean) => (PRICE * (b ? 103n : 97n)) / 100n;
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: long, qty, worst: lim(long) })).toMatchObject({ filled: true });
  expect(await t.servers.send(s.conn, { wallet: other.publicKey, key: other, buys: !long, qty: qty - CRUMB, worst: lim(!long) })).toMatchObject({ filled: true });
  const seat = po.deriveSeat(k.program, k.cfg, s.me)[0], theirSeat = po.deriveSeat(k.program, k.cfg, other.publicKey)[0];
  const at = () => po.parseSeat(k, s.me, seat, { owner: k.program, data: s.w.data(seat) });
  const mark = () => { hurt(s); return s.w.send([po.closeWinner(k, { seat, portfolio: t.account })]); };
  const settle = (poolPart = false) => s.w.send([...[t.account, k.lpPortfolio].filter((q) => s.w.portfolio(q).legs.length).map((q) => po.fresh(k, q)), po.settleClose(k, { seat, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source, poolPart })]);
  const ref = { pool: k, portfolio: t.account, address: seat }, step = (worst: bigint) => po.closeStep(s.conn, ref, { signer: s.me, worst });
  const pay = async (amount: bigint) => s.w.send(po.seatWithdraw(k, { ...(await s.w.client.vaultAccounts()), wallet: s.me, portfolio: t.account, holds: t.size() > 0n, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount }), [s.wallet]);
  const drop = () => s.w.send([po.dropClose(k, { seat, signer: s.me })], [s.wallet]);
  return { s, t, k, other, seat, theirSeat, at, mark, settle, ref, step, pay, drop };
};
const poor = (v: Awaited<ReturnType<typeof world>>, cap: bigint) => { const { s, k } = v, d = s.w.data(k.lpPortfolio); d.writeBigUInt64LE(cap, 104); s.w.setData(k.lpPortfolio, k.percolator, d); };
/** the program's waits run 20 times faster, and `wait` = 3 s is its minute */
const fast = () => { const real = setTimeout; vi.stubGlobal("setTimeout", (f: () => void, ms = 0) => real(f, ms / 20)); };

describe("A: a pool that can take only a part, and stays so", () => {
  for (const up of [false, true]) it(`the quickstart, price servers ${up ? "up" : "away"}: what is free comes back, or its text says how`, async () => {
    const v = await world(), { s, t } = v; poor(v, 3n * U); if (!up) for (const i of [0, 1, 2]) s.desk.down.add(i);
    fast(); const clock = setInterval(() => { s.w.tick(s.x, PRICE, 3n); if (v.at().asked) v.settle(); }, 50), said: string[] = [];
    for (let i = 0; i < 4; i++) said.push(await failed(s.go(3_000))); clearInterval(clock);
    const back = s.w.tokens(s.ata), left = t.size(); s.w.warp(200n); s.w.tick(s.x, PRICE); if (v.at().asked) v.drop().must();
    const { amount } = await po.seatWithdrawable(s.conn, v.ref); if (amount > 0n) (await v.pay(amount)).must(); s.w.warp(1n);
    expect(left).toBeGreaterThan(0n); expect(back).toBeGreaterThan(90n * U); expect(amount).toBeLessThan(U); for (const x of said) expect(x).toMatch(/^0\.0\d+ contracts are still open: a close of it is asked on the chain.*no money for all of it.*run this program again$/);
  }, 60_000);
});
describe("A2: the time of the quickstart is up while its wish is younger than 20 seconds", () => {
  it("it waits until the wish may be taken back, and what is free comes out", async () => {
    const v = await world(), { s, t } = v; for (const i of [0, 1, 2]) s.desk.down.add(i); fast(); const raw = s.conn.sendRawTransaction.bind(s.conn); let early = 0;
    s.conn.sendRawTransaction = (async (r: Uint8Array) => { const was = v.at().asked; try { return await raw(r); } catch (e) { if (was) { early++; s.w.tick(s.x, PRICE, 60n); } throw e; } }) as never;
    const said = await failed(s.go(700)); expect(early).toBe(1); expect(said).toMatch(/contracts are still open: a close of it is asked on the chain/); expect(t.size()).toBeGreaterThan(0n); expect(s.w.tokens(s.ata)).toBeGreaterThan(50n * U);
    expect(v.at()).toMatchObject({ asked: true, askQty: po.ALL, askWorst: (PRICE * 95n) / 100n }); // and the close is asked again, for a keeper
  }, 30_000);
});
describe("B: the pool's close is over and nobody filled it", () => {
  it("the seat stays shut until `dropClose`, as the README says", async () => {
    const v = await world(), { s, t } = v; v.mark().must(); s.w.warp(po.PUSH_LIFE + 5n); s.w.tick(s.x, PRICE);
    const open = () => t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: U / 20n }); const r = await open(); 
    expect(s.w.send([po.closeSeat(v.k, { wallet: s.me, portfolio: t.account })], [s.wallet]).code).toBe(1042); const d = s.w.data(v.k.cfg); d.writeBigUInt64LE(0n, 392); s.w.setData(v.k.cfg, v.k.program, d); expect(await open()).toEqual({ filled: false, code: "asked" }); // the pool is calm again: still shut
    v.drop().must(); expect(await open()).toMatchObject({ filled: true }); expect(r).toEqual({ filled: false, code: "asked" });
  });
});
describe("C: a wish and its worst price", () => {
  it("one settle at a price past `worst` ends it, nothing is closed, and closeStep asks again", async () => {
    const v = await world(), { s, t } = v; s.w.send([po.askClose(v.k, { seat: v.seat, signer: s.me, qty: po.ALL, worst: (PRICE * 99n) / 100n })], [s.wallet]).must();
    s.w.warp(20n); s.w.post(s.x, (PRICE * 98n) / 100n); v.settle().must(); expect(t.size()).toBe(buy.qty); expect(v.at().asked).toBe(false); expect((await po.closeStep(s.conn, v.ref, { signer: s.me, worst: PRICE / 2n })).ixs).toHaveLength(1);
  });
});
describe("D: controller c30: a wish of the owner that the pool takes over", () => {
  for (const c30 of [true, false]) for (const worst of [undefined, PRICE / 2n]) it(`${c30 ? "c30" : "c33"} worst ${worst}: seatWithdrawable is what the program pays`, async () => {
    const v = await world(), { s } = v; if (c30) put(s, C30); s.w.send([po.askClose(v.k, { seat: v.seat, signer: s.me, qty: po.ALL, worst })], [s.wallet]).must(); s.w.tick(s.x, PRICE, 5n); const m = v.mark();
    const q = await po.seatWithdrawable(s.conn, v.ref), r = await v.pay(q.amount || U); expect(r.ok).toBe(q.amount > 0n);
  });
});
describe("E: README 'while a wish of yours is open, nothing can be withdrawn'", () => {
  it("beside the pool's close it can, and seatWithdrawable says so", async () => {
    const v = await world(), { s } = v; v.mark().must(); s.w.send((await v.step(PRICE / 2n)).ixs, [s.wallet]).must(); s.w.tick(s.x, PRICE, 3n);
    const { amount } = await po.seatWithdrawable(s.conn, v.ref); expect(amount).toBeGreaterThan(50n * U); expect((await v.pay(amount + 1n)).ok).toBe(false); (await v.pay(amount)).must();
    s.w.tick(s.x, PRICE, 20n); v.settle().must(); expect(v.t.size()).toBe(0n);
  });
  it("the pool's part is settled between the read and the send: refused, and the next read has the true reason", async () => {
    const v = await world(), { s } = v; v.mark().must(); s.w.tick(s.x, PRICE, 10n); s.w.send((await v.step(PRICE / 2n)).ixs, [s.wallet]).must(); s.w.tick(s.x, PRICE, 7n);
    const { amount } = await po.seatWithdrawable(s.conn, v.ref); v.settle().must(); expect(v.at()).toMatchObject({ asked: true, forced: false }); expect((await v.pay(amount)).code).toBe(1042); expect((await po.seatWithdrawable(s.conn, v.ref)).reason).toMatch(/you asked/);
  });
});
describe("F: a verified market", () => {
  for (const long of [true, false]) it(`closeStep, ${long ? "long" : "short"}, a pool with little money, a keeper with Pyth's first price: out in the end`, async () => {
    const v = await world("verified", long), { s, t } = v, worst = (PRICE * (long ? 95n : 105n)) / 100n; poor(v, U); let parts = 0, asks = 0, i = 0, last = 0n;
    for (; i < 400; i++) {
      const q = await v.step(worst); if (!q.open) break; if (q.ixs.length) { const r = s.w.send(q.ixs, [s.wallet]); if (r.ok) { asks++; } else expect([1042, 1052]).toContain(r.code); }
      s.w.warp(3n); const a = v.at(); if (a.asked && s.w.time >= a.askTime + 12n && last !== a.askTime) { s.w.post(s.x, PRICE); s.w.crank(s.x); last = a.askTime; } const b = t.size(), r = v.settle(); if (r.ok && t.size() < b) parts++;
      if (i === 200) poor(v, 1000n * U);
    }
    expect(t.size()).toBe(0n); expect(parts).toBeGreaterThan(1);
  });
});
describe("G: the quickstart, random: money of the pool, strangers, servers that come and go, stopped and run again", () => {
  it("it never says that it went through with something left, and is out once the pool has money", async () => {
    fast(); const seen: Record<string, number> = {};
    for (let seed = 1; seed <= N; seed++) {
      let n = seed * 7919; const r = () => ((n = (n * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648), long = seed % 2 === 0;
      const v = await world("user", long), { s, t } = v, c30 = seed % 4 === 3; if (c30) put(s, C30); let src = PRICE, runs = 0, calm = false, said = ""; poor(v, BigInt(Math.floor(r() * 6 * 1e6)));
      const clock = setInterval(() => {
        try {
          if (!calm) { if (r() < 0.04) poor(v, BigInt(Math.floor(r() * 6 * 1e6))); if (r() < 0.05) src = (PRICE * BigInt(93 + Math.floor(r() * 15))) / 100n; if (r() < 0.05) { if (s.desk.down.size) s.desk.down.clear(); else for (const i of [0, 1, 2]) s.desk.down.add(i); } }
          s.w.tick(s.x, src, 3n); s.desk.price = src; if (t.size() > 0n && r() < (calm ? 0 : 0.15)) v.mark(); if (s.w.exists(v.seat) && r() < 0.4 && v.at().asked) v.settle(!calm && r() < 0.2);
        } catch (e) { seen[`clock ${(e as Error).message.slice(0, 80)}`] = 1; }
      }, 50);
      for (; runs < 14; runs++) {
        if (runs === 8) { calm = true; poor(v, 1000n * U); s.desk.down.clear(); }
        said = await failed(s.go(runs % 3 === 1 ? 400 : 3_000)); const gone = !s.w.exists(v.seat) || s.w.data(v.seat).every((b) => b === 0);
        const key = `${c30 ? "c30 " : ""}${said.replace(/account \w+/, "account X").replace(/[\d.]+/g, "#").slice(0, 170)} | size ${t0(t, gone)} asked ${!gone && v.at().asked}`; seen[key] = (seen[key] ?? 0) + 1;
        if (said === "it went through") { expect(gone || t.size() === 0n, `seed ${seed}`).toBe(true); expect(gone || !v.at().asked, `seed ${seed}`).toBe(true); break; }
      }
      clearInterval(clock); expect(said, `seed ${seed} after ${runs}`).toBe("it went through"); expect(s.w.tokens(s.ata), `seed ${seed}`).toBeGreaterThan(94n * U);
    }
    
  }, 500_000);
});
const t0 = (t: { size: () => bigint }, gone: boolean) => (gone ? "gone" : t.size() > 0n ? "open" : "0");
describe("H: send on c33 while others use, take over, settle and drop; logs whole, cut or empty", () => {
  it("never the opposite of what happened", async () => {
    let yes = 0, not = 0, none = 0;
    for (let seed = 1; seed <= 2 * N; seed++) {
      let n = seed * 15_485_863 % 2_147_483_648; const r = () => ((n = (n * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
      const v = await world(), { s, t, k } = v, c = s.conn as never as { getTransaction: (g: string) => Promise<{ meta: { logMessages: string[] } } | null>; getSignaturesForAddress: (...a: unknown[]) => Promise<{ signature: string }[]> };
      const get = c.getTransaction.bind(c), list = c.getSignaturesForAddress.bind(c), start = s.desk.landed.length, spoil = new Map<string, number>(); let hidden = "", hide = Math.floor(r() * 4);
      c.getTransaction = async (g) => { const x = await get(g); if (!x) return x; if (!spoil.has(g)) spoil.set(g, r()); const p = spoil.get(g)!, l = x.meta.logMessages; return { ...x, meta: { ...x.meta, logMessages: p < 0.6 ? l : p < 0.7 ? [] : [...l.slice(0, Math.floor(l.length * (p - 0.7) * 3)), "Log truncated"] } }; };
      c.getSignaturesForAddress = async (...a) => { const l = await list(...a); return hide-- > 0 ? l.filter((x) => x.signature !== hidden) : l; };
      const theirs = po.deriveSeat(k.program, k.cfg, v.other.publicKey)[0];
      const op = () => { const u = r(), who = { seat: v.seat, signer: s.me }; return u < 0.25 ? [po.askClose(k, { ...who, qty: BigInt(1 + Math.floor(r() * 1e5)) })] : u < 0.4 ? [po.setKey(k, { wallet: s.me, place: Math.floor(r() * 4) })] : u < 0.5 ? [po.dropClose(k, who)] : u < 0.8 ? [po.closeWinner(k, { seat: v.seat, portfolio: t.account })] : u < 0.9 ? [po.askClose(k, { seat: theirs, signer: v.other.publicKey, qty: 5n })] : []; };
      const others = () => { for (let i = Math.floor(r() * 4); i > 0; i--) { hurt(s); const ixs = Array.from({ length: 1 + Math.floor(r() * 3) }, op).flat(); if (ixs.length) s.w.send(ixs, [s.wallet, v.other].filter((x) => ixs.some((ix) => ix.keys.some((y) => y.isSigner && y.pubkey.equals(x.publicKey))))); if (r() < 0.3) { s.w.tick(s.x, PRICE, 8n); v.settle(r() < 0.3); } s.w.warp(BigInt(Math.floor(r() * 3))); } };
      let first = true, did = false; s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (!first) return true; first = false; setTimeout(() => { s.w.warp(1n); if (r() < 0.4) others(); if (r() < 0.7) { did = s.desk.fill(m).ok; if (did && r() < 0.6) hidden = s.desk.landed.at(-1)!.sig; } s.w.warp(1n); others(); }, 20); return true; };
      const late = setTimeout(() => { if (r() < 0.7) s.w.warp(60n); }, 2_500);
      const got = await Promise.race([t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: false, reduceOnly: true, qty: 50_000n, worst: PRICE / 2n }).catch(() => null), new Promise<null>((ok) => { setTimeout(() => ok(null), 4_500); })]); clearTimeout(late); void start;
      if (!got) none++; else { expect(got.filled, `seed ${seed}`).toBe(did); if (did) yes++; else not++; }
    }
    expect(yes + not).toBeGreaterThan(N / 2);
  }, 300_000);
});
describe("I: the pool's close is over, and a wish of the owner came later", () => {
  for (const long of [true, false]) for (const ask of [undefined, 20n, 100n, 149n]) it(`${long ? "long" : "short"}, asked ${ask ?? "never"}: seatWithdrawable is what the program pays, before, at and after both ends`, async () => {
    for (const to of [149n, 150n, 151n, ...(ask ? [ask + 150n, ask + 151n] : [])]) {
      const v = await world("user", long), { s } = v, go = (n: bigint) => { s.w.warp(n - s.w.slot); s.w.tick(s.x, PRICE, 0n); }; v.mark().must(); const t0 = v.at().askSlot;
      if (ask) { go(t0 + ask); s.w.send([po.askClose(v.k, { seat: v.seat, signer: s.me, qty: po.ALL, worst: PRICE / (long ? 2n : 1n) * (long ? 1n : 2n) })], [s.wallet]).must(); } if (t0 + to > s.w.slot) go(t0 + to);
      const q = await po.seatWithdrawable(s.conn, v.ref), holds = !!ask && to > 150n && to <= ask + 150n; expect(q.amount > 0n, `${to}: ${q.reason}`).toBe(!holds);
      if (holds) { expect(q.reason).toMatch(/you asked/); expect((await v.pay(1n)).code).toBe(1042); } else { expect((await v.pay(q.amount + 1n)).ok).toBe(false); (await v.pay(q.amount)).must(); }
    }
  });
  for (const age of [1n, 60n, 61n, 99n, 130n, 149n]) it(`the owner asked ${age} slots before the pool does: the seat says so, closeStep waits for the wish or asks anew, seatWithdrawable is what the program pays`, async () => {
    for (const to of [0n, 1n, 150n, 151n]) {
      const v = await world(), { s } = v, go = (n: bigint) => { s.w.warp(n - s.w.slot); s.w.tick(s.x, PRICE, 0n); }; s.w.send((await v.step(PRICE / 2n)).ixs, [s.wallet]).must(); const own = v.at().askSlot; expect(v.at()).toMatchObject({ forced: false, ownSlot: own });
      go(own + age); v.mark().must(); const at = v.at(), late = own - at.ownSlot; expect(at).toMatchObject({ forced: true, askSlot: own + age, askQty: po.ALL }); expect(late).toBe(age > 60n && age % 2n === 1n ? 1n : 0n);
      if (to) go(own + age + to); const step = await v.step(PRICE / 2n), waits = s.w.slot - at.ownSlot <= 100n; expect(step).toMatchObject({ open: true, forced: to <= 150n }); expect(step.ixs.map((x) => x.data[0])).toEqual(waits ? [] : [17, 15]);
      const q = await po.seatWithdrawable(s.conn, v.ref); expect(q.amount, `${to}: ${q.reason}`).toBeGreaterThan(0n); expect((await v.pay(q.amount + 1n)).ok).toBe(false); (await v.pay(q.amount)).must();
      if (!waits) { s.w.send(step.ixs, [s.wallet]).must(); expect(v.at()).toMatchObject({ asked: true, forced: to <= 150n, askQty: po.ALL, ownSlot: s.w.slot }); }
    }
  });
  it("new closes by the pool do not put off the close that its owner asked for", async () => {
    const v = await world(), { s, t } = v; s.w.send((await v.step(PRICE / 2n)).ixs, [s.wallet]).must(); s.w.tick(s.x, PRICE, 10n); v.mark().must(); s.w.tick(s.x, PRICE, 6n); v.settle().must(); expect(t.size()).toBe(0n);
    expect(await v.step(PRICE / 2n)).toMatchObject({ open: false });
  });
  it("a trading key is changed while a price for the wish can be known: the wish stays, closeStep goes on and gets out", async () => {
    const v = await world(), { s, t } = v; s.w.send((await v.step(PRICE / 2n)).ixs, [s.wallet]).must(); s.w.tick(s.x, PRICE, 16n);
    s.w.send([po.setKey(v.k, { wallet: s.me, place: 3, key: undefined, keyEnd: 0n })], [s.wallet]).must(); expect(v.at()).toMatchObject({ asked: true, near: true }); expect(await v.step(PRICE / 2n)).toEqual({ open: true, forced: false, ixs: [] });
    s.w.warp(1n); s.w.post(s.x, (PRICE * 85n) / 100n); s.w.warp(1n); s.w.post(s.x, (PRICE * 85n) / 100n); expect(v.settle().code).toBe(1052); s.w.tick(s.x, PRICE, 101n); s.w.send((await v.step(PRICE / 2n)).ixs, [s.wallet]).must(); expect(v.at()).toMatchObject({ asked: true, near: false });
    s.w.tick(s.x, PRICE, 16n); v.settle().must(); expect(t.size()).toBe(0n); expect(await v.step(PRICE / 2n)).toMatchObject({ open: false });
  });
});
