/** What round 2 of the review found: a close that nothing moved and nobody explained, and `send` with a node that is wrong or slow. The rows are the reviewers' own cases. */
import { createPrivateKey, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { PflOff, noOlderThan } from "../../../src/index.js";
import { haveOrders } from "../launch-world.js";
import { U, buy, po, seated, setUp, type S } from "./r7-kit.js";
const realSet = setTimeout, realNow = Date.now.bind(Date), X = 25;
const faster = () => { const t0 = realNow(); vi.stubGlobal("setTimeout", (f: () => void, ms = 0) => realSet(f, ms / X)); vi.spyOn(Date, "now").mockImplementation(() => t0 + (realNow() - t0) * X); };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
type Call = (...a: unknown[]) => Promise<unknown>;
const other = async (s: S, long: boolean, qty: bigint, money: bigint) => {
  const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const ata = s.w.tokenAccount(me, money * U), u = await seated({ ...s, wallet, me, ata } as S); s.w.send(await s.w.client.deposit({ portfolio: u.account, depositor: me, sourceToken: ata, amount: (money - 100n) * U }), [wallet]).must();
  s.desk.price = s.w.mark(s.x); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, buys: long, qty, worst: long ? s.w.mark(s.x) * 2n : 1n })).toMatchObject({ filled: true }); return u;
};
/** the user has won 1.6 times their stake at 5x, and the seat that lost it was never refreshed: Core owes the gain. The token is `gap` thousandths worse than the market's price */
const owed = async (gap: bigint, rich = 3_000n) => {
  const s = setUp(), { w, x } = s, k = x.keys, d = w.data(k.cfg); d.writeBigUInt64LE(500n, 360); d.writeBigUInt64LE(500n, 272); w.setData(k.cfg, k.program, d); const t = await seated(s), loser = await other(s, false, 4n * U, rich);
  s.desk.price = w.mark(x); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: true, qty: (U * 46n) / 10n, worst: w.mark(x) * 2n })).toMatchObject({ filled: true });
  const goal = (w.mark(x) * 26n) / 10n; for (let i = 0; i < 420 && w.mark(x) < goal; i++) { w.warp(25n); w.post(x, (w.mark(x) * 103n) / 100n); w.send([po.look(k), w.crankIx(x)]).must(); }
  const px = (w.mark(x) * (1000n - gap)) / 1000n, seat = { pool: k, portfolio: t.account, address: (await t.seat()).address }, step = (worst = 1n) => po.closeStep(s.conn, seat, { signer: s.me, worst, feedProof: k.feedProof });
  /** what the README's program does, every 3 slots; nobody else sends anything but the pushers' prices */
  const alone = async (rounds: number, worst?: bigint) => { const did: string[] = []; for (let n = 1; n <= rounds; n++) { w.warp(3n); w.post(x, px); const q = await step(worst); if (!q.open) return { did, rounds: n }; if (q.ixs.length) w.send(q.ixs, [s.wallet]).must(); for (const [name, ixs] of [["crank", q.crank], ["settle", q.settle]] as const) if (ixs) { const r = w.send(ixs); did.push(`${name}${r.ok ? "" : ` ${r.code}`}`); } } return { did, rounds: 0 }; };
  return { s, t, k, seat, loser, px, alone, step };
};
describe.skipIf(!haveOrders)("a gain that Core still owes, and the way from the market's price to the token's is more than the settled money", () => {
  it.each([90n, 120n])("%s/1000: `crank` refreshes the seat that lost it, `why` says so, and the user gets out alone with the gain", async (gap) => {
    const { s, t, k, loser, px, step, alone } = await owed(gap), m = s.w.mark(s.x); s.w.warp(3n); s.w.post(s.x, px); const q = await step(); expect(q.crank).toEqual([po.fresh(k, loser.account)]); expect(q.why).toBe("Core owes this seat a gain until the seats that lost it are refreshed: `crank` does that");
    const { did, rounds } = await alone(60); expect(rounds).toBeGreaterThan(0); expect(t.size()).toBe(0n); expect(did.slice(0, 2)).toEqual(["crank", "settle"]); if (gap <= 100n) expect([did.length, s.w.mark(s.x)]).toEqual([2, m]); /* further than Core trades: the market's price has to follow first */ expect(s.w.portfolio(t.account).capital).toBeGreaterThan(600n * U);
  }, 60_000);
  it("the node lists no accounts: `why` says so, and `crank` shortens the way instead", async () => {
    const { s, t, px, step, alone } = await owed(90n), m = s.w.mark(s.x); s.conn.getProgramAccounts = (async () => { throw new Error("410 Gone"); }) as never; s.w.warp(3n); s.w.post(s.x, px); const q = await step(); expect(q.why).toMatch(/Core owes this seat a gain.*this node did not show them: ask another node, or wait for a keeper \(410 Gone\)/); expect(q.crank).toHaveLength(2);
    const { did, rounds } = await alone(60); expect(rounds).toBeGreaterThan(0); expect(t.size()).toBe(0n); expect(did.at(-1)).toBe("settle"); expect(s.w.mark(s.x)).toBeLessThan(m);
  }, 60_000);
  it("the seat that lost it is broke, and Core refreshes it no more: `why` says so", async () => {
    const { s, k, loser, px, step, alone, t } = await owed(90n, 500n); expect(s.w.send([po.fresh(k, loser.account)]).ok).toBe(false); s.w.warp(3n); s.w.post(s.x, px); expect((await step()).why).toMatch(/nobody whom a Refresh would make pay: the seat that lost it is broke \(`closeUnder` closes it\)/);
    expect((await alone(60)).rounds).toBeGreaterThan(0); expect(t.size()).toBe(0n);
  }, 60_000);
  it("of many seats those that owe most come first, six at once, and one that owes nothing is left out", async () => {
    const { s, k, loser, px, step } = await owed(90n); const small: Awaited<ReturnType<typeof other>>[] = []; for (let i = 0; i < 7; i++) small.push(await other(s, i > 5, U / 100n, 900n)); const goal = (s.w.mark(s.x) * 103n) / 100n; for (let i = 0; i < 30 && s.w.mark(s.x) < goal; i++) { s.w.warp(25n); s.w.post(s.x, (s.w.mark(s.x) * 103n) / 100n); s.w.send([po.look(k), s.w.crankIx(s.x)]).must(); }
    s.w.warp(3n); s.w.post(s.x, (px * 100n) / 103n); const q = await step(), who = q.crank!.map((ix) => ix.keys.find((x) => [loser, ...small].some((u) => u.account.equals(x.pubkey)))!.pubkey.toBase58()); expect(who).toHaveLength(6); expect(who[0]).toBe(loser.account.toBase58()); expect(who).not.toContain(small[6].account.toBase58()); expect(s.w.send(q.crank!).ok).toBe(true);
  }, 60_000);
  it("a part of it: refused with 108 as well, and then closed", async () => {
    const { s, t, k, seat, px, alone } = await owed(60n), all = t.size(); s.w.send([po.askClose(k, { seat: seat.address, signer: s.me, qty: 2n * U, worst: 1n })], [s.wallet]).must();
    s.w.warp(16n); s.w.post(s.x, px); const refused = s.w.send([po.fresh(k, t.account), po.fresh(k, k.lpPortfolio), po.settleClose(k, { seat: seat.address, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]); expect(refused.code).toBe(108);
    const { did, rounds } = await alone(90); expect(did).toContain("crank"); expect(rounds).toBeGreaterThan(0); expect(all).toBeGreaterThan(2n * U); expect(t.size()).toBe(0n);
  }, 60_000);
  it("no crank against the user when the settled money is enough, when the gain is settled, or when the price is past their `worst`", async () => {
    expect((await (await owed(40n)).alone(30)).did).toEqual(["settle"]);
    const b = await owed(90n); b.s.w.send([po.fresh(b.k, b.loser.account)]).must(); expect((await b.alone(30)).did).toEqual(["settle"]);
    const c = await owed(90n), said = await c.alone(20, (c.px * 102n) / 100n); expect(said).toEqual({ did: [], rounds: 0 });
  }, 90_000);
});
/** the pool's book says that it has lost all it has, or nothing */
const stop = ({ w, x }: S, on = true) => { const d = w.data(x.keys.cfg); d.writeBigUInt64LE(on ? 40_000n * U : 0n, 392); d.writeBigUInt64LE(w.mark(x), 400); d.writeBigUInt64LE(w.slot, 408); w.setData(x.keys.cfg, x.keys.program, d); };
describe.skipIf(!haveOrders)("the same, at its edges", () => {
  it("the pool's own close, which takes only what the pool holds: refused with 108 at 50/1000 already, for the rest has to keep its margin", async () => {
    const { s, t, k, seat, px, step, alone } = await owed(50n), all = t.size(); stop(s); s.w.send([po.closeWinner(k, { seat: seat.address, portfolio: t.account })]).must(); stop(s, false); s.w.warp(3n); s.w.post(s.x, px);
    expect(s.w.send([po.fresh(k, t.account), po.fresh(k, k.lpPortfolio), po.settleClose(k, { seat: seat.address, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]).code).toBe(108); expect(t.size()).toBe(all);
    expect((await step()).crank).toBeDefined(); expect((await alone(90)).rounds).toBeGreaterThan(0); expect(t.size()).toBe(0n);
  }, 60_000);
  it("a little before the program refuses, `crank` is there already: 78/1000 still closes, 80 does not", async () => {
    for (const [gap, ok] of [[78n, true], [80n, false]] as const) { const { s, t, k, seat, px, step } = await owed(gap); s.w.send([po.askClose(k, { seat: seat.address, signer: s.me, qty: po.ALL, worst: 1n })], [s.wallet]).must(); s.w.warp(16n); s.w.post(s.x, px); const q = await step(); expect(q.crank).toBeDefined(); expect(s.w.send(q.settle!).ok).toBe(ok); expect(t.size() === 0n).toBe(ok); }
  }, 60_000);
  it("the token is better than the market's price and the pool is at its stop: a part waits for nothing, and nobody is closed for it", async () => {
    const { s, k, seat, px, step } = await owed(-20n); s.w.send([po.askClose(k, { seat: seat.address, signer: s.me, qty: U, worst: 1n })], [s.wallet]).must(); stop(s); s.w.warp(16n); s.w.post(s.x, px); const q = await step(); expect(q.settle).toBeDefined(); expect(q).not.toHaveProperty("crank"); expect(q).not.toHaveProperty("why");
  }, 60_000);
  it("little money and no gain that is owed: no crank, it would only bring the position nearer to its end", async () => {
    const s = setUp(), { w, x } = s, k = x.keys, t = await seated(s); await other(s, false, 4n * U, 900n); s.desk.price = w.mark(x); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: true, qty: U, worst: w.mark(x) * 2n })).toMatchObject({ filled: true }); w.tick(x, w.mark(x));
    const d = w.data(t.account); d.writeBigUInt64LE(0n, PflOff.capital); w.setData(t.account, k.percolator, d); w.warp(3n); w.post(x, (w.mark(x) * 905n) / 1000n);
    expect(await po.closeStep(s.conn, { pool: k, portfolio: t.account, address: (await t.seat()).address }, { signer: s.me, worst: 1n, feedProof: k.feedProof })).not.toHaveProperty("crank");
  }, 60_000);
  it("a node that refuses lists, 60 rounds: every answer says why, also the one that asks the wish anew", async () => {
    const s = setUp(), { w, x } = s, k = x.keys, t = await seated(s); s.desk.price = w.mark(x); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: true, qty: U / 10n, worst: w.mark(x) * 2n })).toMatchObject({ filled: true }); w.tick(x, w.mark(x)); await other(s, false, 10n * U, 900n);
    const px = (w.mark(x) * 85n) / 100n, seat = { pool: k, portfolio: t.account, address: (await t.seat()).address }; stop(s); s.conn.getProgramAccounts = (async () => { throw new Error("410 Gone"); }) as never; let anew = 0;
    for (let i = 0; i < 60; i++) { w.warp(3n); w.post(x, px); const q = await po.closeStep(s.conn, seat, { signer: s.me, worst: 1n, feedProof: k.feedProof }); expect(q.why).toBe("the market's price waits until its pool has closed other seats, and this node did not show them: ask another node, or wait for a keeper (410 Gone)"); expect(q).not.toHaveProperty("crank"); if (q.ixs.length) { anew++; w.send(q.ixs, [s.wallet]).must(); } } expect(anew).toBeGreaterThan(1);
  }, 60_000);
});
describe.skipIf(!haveOrders)("`send` with a node that is wrong or slow", () => {
  for (const ms of [400, 450, 500, 700]) for (const [servers, first] of [["silent", false], ["one lies, one objects, one is silent", false], ["silent", true]] as const) it(`a node whose slot is always 60 ahead, ${ms} ms a slot, servers: ${servers}${first ? ", and the node is ahead before the order is made as well" : ""}: never "late" before the order is dead`, async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let m0: Record<string, string> | null = null, at = 0, s0 = 0n; faster();
    const sync = () => { if (!m0) return; const want = s0 + BigInt(Math.floor((Date.now() - at) / ms)); if (want > s.w.slot) s.w.warp(want - s.w.slot); };
    s.desk.odd = (from, m, tell) => { if (m.t === "order") { if (!m0) { m0 = m; at = Date.now(); s0 = s.w.slot; } return true; } if (!m0) return false; if (servers === "silent" || from === 2) return true; sync(); if (from === 0) { tell({ t: "ready", pool: m.pool, slot: `${s.w.slot + 100n}`, price: "1", capUsd: "1", minUsd: "1" }); return true; } return false; };
    node.getMultipleAccountsInfo = async (...a) => { sync(); const r = await old(...a) as { data: Buffer }[]; if (m0 || first) { const d = Buffer.from(r.at(-1)!.data); d.writeBigUInt64LE(s.w.slot + 60n, 0); r[r.length - 1] = { ...r.at(-1)!, data: d }; } return r; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" }); const took = Date.now() - at; expect(took).toBeLessThan(26_000); sync();
    s.w.post(s.x, s.w.mark(s.x)); expect(s.desk.fill(m0!).ok).toBe(false); expect(t.size()).toBe(0n);
  }, 30_000);
  it("the node and one server say a slot that is 60 ahead, one server is right, one never answers: `send` says `late` only when the right one agrees, and it never fills after that", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let m0: Record<string, string> | null = null, at = 0, s0 = 0n; faster();
    const sync = () => { if (!m0) return; const want = s0 + BigInt(Math.floor((Date.now() - at) / 400)); if (want > s.w.slot) s.w.warp(want - s.w.slot); };
    s.desk.odd = (from, m, tell) => { if (from === 2) return true; if (m.t === "order") { if (!m0) { m0 = m; at = Date.now(); s0 = s.w.slot; } return true; } sync(); if (from === 0) { tell({ t: "ready", pool: m.pool, slot: `${s.w.slot + 60n}`, price: `${s.w.mark(s.x)}`, capUsd: "1", minUsd: "1" }); return true; } return false; };
    node.getMultipleAccountsInfo = async (...a) => { sync(); const r = await old(...a) as { data: Buffer }[], d = Buffer.from(r.at(-1)!.data); d.writeBigUInt64LE(s.w.slot + 60n, 0); r[r.length - 1] = { ...r.at(-1)!, data: d }; return r; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" }); expect(Date.now() - at).toBeGreaterThan(30_000); sync(); for (let i = 0; i < 12; i++) { s.w.warp(5n); s.w.post(s.x, s.w.mark(s.x)); expect(s.desk.fill(m0!).ok).toBe(false); } expect(t.size()).toBe(0n);
  }, 30_000);
  it("a slow chain, 1 s a slot, one server lies, and the node is wrong for two looks after 20 s: that is not enough for `late`", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let m0: Record<string, string> | null = null, at = 0, s0 = 0n, wrong = 0; faster();
    const sync = () => { if (!m0) return; const want = s0 + BigInt(Math.floor((Date.now() - at) / 1_000)); if (want > s.w.slot) s.w.warp(want - s.w.slot); };
    s.desk.odd = (from, m, tell) => { if (m.t === "order") { if (!m0) { m0 = m; at = Date.now(); s0 = s.w.slot; } return true; } if (!m0) return false; sync(); if (from === 0) { tell({ t: "ready", pool: m.pool, slot: `${s.w.slot + 100n}`, price: "1", capUsd: "1", minUsd: "1" }); return true; } return from === 2; };
    node.getMultipleAccountsInfo = async (...a) => { sync(); const r = await old(...a) as { data: Buffer }[]; if (m0 && Date.now() - at > 20_000 && wrong < 2) { wrong++; const d = Buffer.from(r.at(-1)!.data); d.writeBigUInt64LE(s.w.slot + 60n, 0); r[r.length - 1] = { ...r.at(-1)!, data: d }; } return r; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" }); expect(wrong).toBe(2); expect(Date.now() - at).toBeGreaterThan(24_000); sync(); s.w.post(s.x, s.w.mark(s.x)); expect(s.desk.fill(m0!).ok).toBe(false); expect(t.size()).toBe(0n);
  }, 30_000);
  it("one clock: a node that takes 14 s and then a key that never signs, together half a minute", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let n = 0; faster(); node.getMultipleAccountsInfo = async (...a) => { if (!n++) await new Promise((ok) => realSet(ok, 14_000 / X)); return old(...a); };
    const t0 = Date.now(); await expect(t.servers.send(s.conn, { wallet: s.me, key: { publicKey: s.me, sign: () => new Promise(() => {}) }, ...buy })).rejects.toThrow("the key has not signed in half a minute: nothing was sent"); expect(Date.now() - t0).toBeLessThan(33_000);
  }, 30_000);
  it("one server that stands at slot 0 for ever, one down, the node is right: nobody fills the order, and `send` throws within its minute; it does not guess", async () => {
    const s = setUp(), t = await seated(s); s.w.warp(500n); s.w.tick(s.x, s.w.mark(s.x)); let at = 0, s0 = 0n; faster(); const node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); node.getMultipleAccountsInfo = async (...a) => { if (at) { const want = s0 + BigInt(Math.floor((Date.now() - at) / 400)); if (want > s.w.slot) s.w.warp(want - s.w.slot); } return old(...a); };
    s.desk.odd = (from, m, tell) => { if (from === 2) return true; if (m.t === "order") { at = Date.now(); s0 = s.w.slot; return true; } if (from === 0) { tell({ t: "ready", pool: m.pool, slot: "0", price: `${s.w.mark(s.x)}`, capUsd: "1", minUsd: "1" }); return true; } return false; };
    const t0 = Date.now(); await expect(t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).rejects.toThrow("the node does not say what became of the order"); expect(Date.now() - t0).toBeLessThan(64_000);
  }, 30_000);
  it("three servers gave the slot, then one goes silent and one falls back to slot 0: the node and the good one are enough for `late`, after 20 s and well before the minute", async () => {
    const s = setUp(), t = await seated(s); s.w.warp(500n); s.w.tick(s.x, s.w.mark(s.x)); let at = 0, s0 = 0n; faster(); const node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); node.getMultipleAccountsInfo = async (...a) => { if (at) { const want = s0 + BigInt(Math.floor((Date.now() - at) / 400)); if (want > s.w.slot) s.w.warp(want - s.w.slot); } return old(...a); };
    s.desk.odd = (from, m, tell) => { if (m.t === "order") { at ||= Date.now(); s0 ||= s.w.slot; return true; } if (!at) return false; if (from === 0) { tell({ t: "ready", pool: m.pool, slot: "0", price: `${s.w.mark(s.x)}`, capUsd: "1", minUsd: "1" }); return true; } return from === 2; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" }); const took = Date.now() - at; expect(took).toBeGreaterThan(20_000); expect(took).toBeLessThan(45_000);
  }, 30_000);
  it("a node that takes half a minute for the first answer: a key that signs at once still has its time", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let n = 0; faster(); noOlderThan(s.conn, s.w.slot + 1n);
    node.getMultipleAccountsInfo = async (...a) => { if (n++ < 2) await new Promise((ok) => realSet(ok, 14_500 / X)); if (n === 2) s.w.tick(s.x, s.w.mark(s.x)); return old(...a); };
    const secret = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(s.wallet.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" }), key = { publicKey: s.me, sign: async (b: Uint8Array) => { await new Promise((ok) => realSet(ok, 1_500 / X)); return new Uint8Array(sign(null, b, secret)); } };
    expect(await t.servers.send(s.conn, { wallet: s.me, key, ...buy })).toMatchObject({ filled: true });
  }, 30_000);
  it("a node that is behind and takes 15 s for each answer, before anything is signed: half a minute, `nothing was sent`, and the wallet is free again", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let slow = true; faster(); noOlderThan(s.conn, s.w.slot + 1_000n);
    node.getMultipleAccountsInfo = async (...a) => { if (slow) await new Promise((ok) => realSet(ok, 15_000 / X)); return old(...a); };
    const t0 = Date.now(); await expect(t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).rejects.toThrow("nothing was sent"); expect(Date.now() - t0).toBeLessThan(33_000);
    slow = false; s.w.warp(1_001n); s.w.tick(s.x, s.w.mark(s.x)); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
  }, 30_000);
});
