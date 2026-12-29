/** HUNT16 (a fresh reader of the answers to the hunt in the library): how long `send` stays, a node that stumbles, stands ahead, or keeps no log lines; a token that runs ahead of its market. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, SYSVAR_CLOCK_PUBKEY, TransactionInstruction, type Connection } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { LeanClient, PREM_ZERO, deploymentFromManifest } from "../../../src/index.js";
import { deriveTakerRec } from "../../../src/companions/risk.js";
import { jump } from "./jump.js";
import { PRICE, U, buy, failed, idOf, po, seated, setUp, type S } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
type Multi = Connection["getMultipleAccountsInfo"];
const spam = (s: S, seat: PublicKey, n: number) => { const o = Keypair.generate(); s.w.fund(o.publicKey); for (let i = 0; i < n; i++) { s.w.send([SystemProgram.transfer({ fromPubkey: o.publicKey, toPubkey: seat, lamports: 1 + i })], [o]).must(); if (i % 50 === 0) s.w.warp(1n); } };
/** a node that pages as Agave does: a `before` that it does not know gives an empty list */
const paged = (s: S, knows: (before: string) => boolean = () => true) => { const all = s.conn.getSignaturesForAddress.bind(s.conn); s.conn.getSignaturesForAddress = (async (k: PublicKey, o?: { limit?: number; before?: string }) => { const l = await all(k); if (o?.before && !knows(o.before)) return []; const i = o?.before ? l.findIndex((x) => x.signature === o.before) + 1 : 0; return l.slice(i, i + (o?.limit ?? 1000)); }) as never; };

describe("A: how long send stays", () => {
  it(`900 transfers to the seat, 200 ms for each transaction of the node: answers or throws within 75 s`, async () => {
    const s = setUp(), t = await seated(s), sv = t.servers, seat = (await t.seat()).address; let did = false;
    s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (!did) { did = true; s.w.warp(1n); s.w.send([po.setKey(s.x.keys, { wallet: s.me, place: 0 })], [s.wallet]).must(); spam(s, seat, 900); } return true; };
    paged(s); const real = Date.now; let off = 0; vi.spyOn(Date, "now").mockImplementation(() => real() + off); const one = s.conn.getTransaction.bind(s.conn) as (g: string) => Promise<never>; s.conn.getTransaction = (async (g: string) => { off += 200; return one(g); }) as never;
    const from = Date.now(), r = await sv.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }).catch((e: Error) => e.message), took = Date.now() - from; expect(took).toBeLessThan(75_000);
  }, 60_000);
});

describe("C: findStakes on a node that stumbles", () => {
  it(`429 for the accounts is not 'no stakes'`, async () => {
    const s = setUp("verified"), own = Keypair.generate(), mint = s.w.mint.publicKey, ata = getAssociatedTokenAddressSync(mint, own.publicKey); s.w.fund(own.publicKey); s.w.send([createAssociatedTokenAccountInstruction(s.w.payer.publicKey, ata, own.publicKey, mint), createMintToInstruction(mint, ata, s.w.admin.publicKey, 20n * U)], [s.w.admin]).must();
    const c = new LeanClient(s.conn, deploymentFromManifest(s.manifest)), r = Keypair.generate(), q = await c.previewPoolDeposit({ market: s.x.market, kind: "buffer", amount: 5n * U }); s.w.send(await c.poolDeposit({ ...q, owner: own.publicKey, sourceToken: ata, receipt: r.publicKey }), [own, r]).must();
    const get = () => c.findStakes({ owner: own.publicKey }); expect(await get()).toHaveLength(1);
    s.conn.getMultipleAccountsInfo = (async () => { throw new Error("429 Too Many Requests"); }) as never; const out = await get().catch((e: Error) => e.message); expect(out).toMatch(/429/);
  });
});

describe("D: the token has risen more than 5 % past the market's price", () => {
  for (const up of [104n, 106n, 120n]) it(`servers at ${up} %, a long closes`, async () => {
    const s = setUp(), t = await seated(s); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); s.desk.price = (PRICE * up) / 100n;
    // as `check` of orders-server/rules.ts: the worse one of the market's price and the servers' against `worst`
    s.desk.odd = (_, m, tell) => { if (m.t !== "order") return false; const o = po.parseOrder(Buffer.from(m.order, "base64")), mark = s.w.mark(s.x), base = mark < s.desk.price ? mark : s.desk.price; if (base >= o.worst) return false; tell({ t: "no", id: idOf(m), code: "worst", never: true }); return true; };
    const r = await s.quick().catch((e: Error) => e.message); expect(r).toMatchObject({ amount: expect.any(BigInt) });
  }, 30_000);
});

describe("D: the token has fallen more than 5 % below the market's price", () => {
  for (const down of [96n, 94n, 85n]) it(`servers at ${down} %, a short closes`, async () => {
    const s = setUp(), t = await seated(s); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, buys: false, worst: PRICE / 2n })).toMatchObject({ filled: true }); s.desk.price = (PRICE * down) / 100n;
    s.desk.odd = (_, m, tell) => { if (m.t !== "order") return false; const o = po.parseOrder(Buffer.from(m.order, "base64")), mark = s.w.mark(s.x), base = mark > s.desk.price ? mark : s.desk.price; if (base <= o.worst) return false; tell({ t: "no", id: idOf(m), code: "worst", never: true }); return true; };
    const r = await s.quick().catch((e: Error) => e.message); expect(r).toMatchObject({ amount: expect.any(BigInt) }); expect(s.lines.join("\n")).toMatch(/open: short/); expect(s.lines.join("\n")).toMatch(/closed at/);
  }, 30_000);
});

describe("E: after 'number' the next read", () => {
  it(`is not older than what used the number`, async () => {
    const s = setUp(), t = await seated(s), sv = t.servers, c = new LeanClient(s.conn, deploymentFromManifest(s.manifest)), multi = s.conn.getMultipleAccountsInfo.bind(s.conn) as Multi; let did = false, lag = 0; const keys = [t.account, s.x.market, (await t.seat()).address, SYSVAR_CLOCK_PUBKEY], before = await multi(keys), was = new Map(keys.map((k, i) => [k.toBase58(), before[i]]));
    // another device of the same wallet buys first; its number is ours
    const second = await po.OrderServers.connect(s.desk.urls, s.x.keys, s.desk.make);
    let mine = false; s.desk.odd = (_, m, tell) => { if (m.t !== "order") return false; if (!mine) { if (!did) { did = true; s.w.warp(2n); expect(s.desk.fill(m).ok).toBe(true); s.w.warp(2n); } return true; } tell({ t: "no", id: idOf(m), code: "number", never: true }); return true; };
    const other = second.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, worst: buy.worst + 1n });
    // our device read the seat before that fill
    expect(await other).toMatchObject({ filled: true }); mine = true;
    let n = 0; s.conn.getMultipleAccountsInfo = (async (k: PublicKey[], x?: never) => { if (n++ === 0 || lag-- > 0) return k.map((y) => was.get(y.toBase58()) ?? null); return multi(k, x); }) as Multi;
    const conn2 = Object.assign(Object.create(Object.getPrototypeOf(s.conn)) as Connection, s.conn); // the other device has its own connection, so ours has no floor yet
    const r = await sv.send(conn2, { wallet: s.me, key: s.wallet, ...buy }); lag = 1; const p = await new LeanClient(conn2, c.deployment).getPositions(t.account).catch((e: Error) => e.message); expect(r).toMatchObject({ filled: false, code: "number" }); expect(p).toHaveLength(1);
  }, 30_000);
});

describe("F: a node ahead, a slow chain, all servers up", () => {
  for (const waits of [25_000, 5_000]) it(`${waits} ms after the order`, async () => {
    const s = setUp(), t = await seated(s); let taken: Record<string, string> | null = null, ahead = 0n; s.desk.odd = (_, m) => { if (m.t !== "order") return false; taken ??= m; ahead = 40n; return true; };
    const real = s.conn.getMultipleAccountsInfo.bind(s.conn) as Multi; s.conn.getMultipleAccountsInfo = (async (k: PublicKey[], c?: never) => { const out = await real(k, c), i = k.findIndex((x) => x.equals(SYSVAR_CLOCK_PUBKEY)); if (i >= 0 && ahead) { const d = Buffer.from(out[i]!.data); d.writeBigUInt64LE(d.readBigUInt64LE(0) + ahead, 0); out[i] = { ...out[i]!, data: d }; } return out; }) as Multi;
    const now = Date.now; let off = 0; vi.spyOn(Date, "now").mockImplementation(() => now() + off); let done: unknown = null; const run = t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }).then((r) => { done = r; return r; }, (e: Error) => { done = e.message; return e.message; });
    await new Promise((ok) => setTimeout(ok, 1_500)); off = waits; await new Promise((ok) => setTimeout(ok, 1_600)); const said = done; const f = s.desk.fill(taken!); expect(f.ok).toBe(true); off = 70_000; await run; expect(said).toBeNull();
  }, 30_000);
});

describe("H: the first answer for a transaction has no log lines, the second has", () => {
  it(`the seat was closed for its margin`, async () => {
    const s = setUp(), t = await seated(s), sv = t.servers, core = s.w.client, k = s.x.keys, address = (await t.seat()).address;
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: U })).toMatchObject({ filled: true }); const { amount } = await po.seatWithdrawable(s.conn, { pool: k, portfolio: t.account, address });
    s.w.send(po.seatWithdraw(k, { ...(await core.vaultAccounts()), wallet: s.me, portfolio: t.account, holds: true, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount }), [s.wallet]).must();
    for (let i = 1n; i < 300n; i++) { if ((await core.getHealth(t.account))!.state !== "healthy") break; jump(s, (PRICE * (400n - i)) / 400n); }
    const under = new TransactionInstruction({ programId: k.program, data: Buffer.from([22]), keys: ([[k.cfg, 1], [k.percolator, 0], [k.dex, 0], [s.x.market, 1], [k.lpPortfolio, 1], [k.rcPda, 0], [s.x.relayCfg, 0], [s.x.source, 0], [t.account, 1], [address, 1], [deriveTakerRec(k.program, k.cfg, t.account)[0], 1]] as [PublicKey, number][]).map(([pubkey, x]) => ({ pubkey, isWritable: x === 1, isSigner: false })) });
    s.desk.odd = (from, m) => { if (m.t !== "order") return false; if (from === 0) { s.w.warp(1n); s.w.send([under], []).must(); } return true; };
    const one = s.conn.getTransaction.bind(s.conn) as (g: string) => Promise<{ meta: { logMessages: string[] } } | null>, seen = new Set<string>(); s.conn.getTransaction = (async (g: string) => { const x = await one(g); if (!x || seen.has(g)) return x; seen.add(g); return { ...x, meta: { ...x.meta, logMessages: null } }; }) as never;
    const now = Date.now; let off = 0, polls = 0; vi.spyOn(Date, "now").mockImplementation(() => now() + off); const l = s.conn.getSignaturesForAddress; s.conn.getSignaturesForAddress = (async (...a: Parameters<typeof l>) => { if (++polls > 5) off = 70_000; return l.apply(s.conn, a); }) as never;
    const r = await sv.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }).catch((e: Error) => e.message); expect(r).toEqual({ filled: false, code: "number" });
  }, 40_000);
});

describe("J: one server is down, another says slot 0", () => {
  it(`nobody fills; only one server and the node say that it is over: after its minute send says so, it does not say late`, async () => {
    const s = setUp(); s.desk.down.add(2); const t = await seated(s), sv = t.servers, seq = (await t.seat()).seq; let at = 0;
    s.desk.odd = (from, m, tell) => { if (m.t === "order") { at ||= Date.now(); return true; } if (from !== 0) return false; tell({ t: "ready", pool: m.pool, slot: "0", price: `${PRICE}`, capUsd: "1000000000000", minUsd: "1000000" }); return true; };
    const i = setInterval(() => s.w.warp(1n), 400), r = await sv.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }).catch((e: Error) => e.message); clearInterval(i); const took = Date.now() - at; expect(r).toMatch(/read the seat's position before you send another one/); expect(took).toBeLessThan(62_000); expect((await t.seat()).seq).toBe(seq);
  }, 70_000);
});

describe("K: a keeper fills the wish while the tool (../alone.mjs), at its time limit, says what it has paid out", () => {
  it("what it says then is true, and the next run brings the money", async () => {
    const s = setUp(), t = await seated(s); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); const seat = (await t.seat()).address; for (const i of [0, 1, 2]) s.desk.down.add(i);
    const push = s.lines.push.bind(s.lines); let did = false; s.lines.push = (x: string) => { if (/USDC back/.test(x) && !did) { did = true; s.w.warp(po.PUSH_DELAY + 2n); s.w.post(s.x, PRICE); s.w.send([po.fresh(s.x.keys, t.account), po.fresh(s.x.keys, s.x.keys.lpPortfolio), po.settleClose(s.x.keys, { seat, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]).must(); } return push(x); };
    const e = await failed(s.go(0)); const again = await s.go(0); expect(again.amount).toBeGreaterThan(99n * U); expect(e).not.toMatch(/you asked for a close: wait/);
  }, 40_000);
});

describe("outside-20: funding after the last trade", () => {
  it("a market made with the default terms stops charging it, one small trade does not set it for ever", async () => {
    const s = setUp("verified"), t = await seated(s), at = () => s.w.market(s.x.market);
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
    const first = at().premiumEwma - PREM_ZERO; expect(first).toBeGreaterThan(0n);
    for (let i = 0; i < 8; i++) { s.w.warp(500n); s.w.tick(s.x, PRICE); }
    expect(at().premiumEwma - PREM_ZERO).toBeLessThan(first / 2n);
    for (let i = 0; i < 32; i++) { s.w.warp(500n); s.w.tick(s.x, PRICE); }
    const was = at().kLong; expect(at().premiumEwma).toBe(PREM_ZERO);
    for (let i = 0; i < 4; i++) { s.w.warp(500n); s.w.tick(s.x, PRICE); }
    expect(at().kLong).toBe(was);
  });
});
