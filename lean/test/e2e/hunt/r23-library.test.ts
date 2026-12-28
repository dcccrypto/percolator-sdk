/** What the hunt in the library found (aw3-sdk-1225): how `send` waits for its answer, reads that go back in time, single wrong numbers of a node, a leg that is worth nothing. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram, type Connection } from "@solana/web3.js";
import { createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { LeanClient, MktOff, companions, depositCollateral, deploymentFromManifest } from "../../../src/index.js";
import { parseRiskCfg } from "../../../src/companions/risk.js";
// @ts-expect-error a plain .mjs example without types
import { stake } from "../../../examples/pool.mjs";
import { PRICE, U, buy, failed, idOf, po, seated, setUp, type S } from "./r7-kit.js";
import { World } from "../world.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
type T = Awaited<ReturnType<typeof seated>>; type Multi = Connection["getMultipleAccountsInfo"];
const send = (s: S, t: T) => t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
/** Date.now runs ahead by a minute as soon as `when` holds: `send` gives up then */
const giveUp = (when: () => boolean) => { const real = Date.now; let off = 0; vi.spyOn(Date, "now").mockImplementation(() => real() + off); const i = setInterval(() => { if (when()) { off = 70_000; clearInterval(i); } }, 100); return () => clearInterval(i); };
/** the rest of this `send` does not matter: it gives up at once */
const giveUpNow = async (run: Promise<unknown>) => { const real = Date.now; vi.spyOn(Date, "now").mockImplementation(() => real() + 70_000); await run; };
const clockOf = async (s: S, ahead: () => bigint) => { const real = s.conn.getMultipleAccountsInfo.bind(s.conn) as Multi; s.conn.getMultipleAccountsInfo = (async (keys: PublicKey[], c?: never) => { const out = await real(keys, c), i = keys.findIndex((k) => k.equals(SYSVAR_CLOCK_PUBKEY)); if (i >= 0 && ahead()) { const d = Buffer.from(out[i]!.data); d.writeBigUInt64LE(d.readBigUInt64LE(0) + ahead(), 0); out[i] = { ...out[i]!, data: d }; } return out; }) as Multi; };

describe("send: a no is final only when it is", () => {
  it("a node whose slot runs ahead: the order lives no longer than from the servers' slot, and is not over before they say so", async () => {
    const s = setUp(), t = await seated(s); let taken: Record<string, string> | null = null, ahead = 200n; s.desk.odd = (_, m) => { if (m.t !== "order") return false; taken ??= m; return true; };
    const at = s.w.slot; await clockOf(s, () => ahead); let done: unknown = null; const run = send(s, t).then((r) => { done = r; return r; });
    await new Promise((ok) => setTimeout(ok, 2_500)); const o = po.parseOrder(Buffer.from(taken!.order, "base64")); expect(o.madeSlot).toBeLessThanOrEqual(at + 1n); expect(done).toBeNull(); // the servers are not there yet
    ahead = 230n; await new Promise((ok) => setTimeout(ok, 1_000)); expect(done).toBeNull(); s.w.warp(30n); await new Promise((ok) => setTimeout(ok, 1_500)); expect(done).toBeNull(); /* over for the servers, but such a node can still show an older seat */ s.w.warp(32n); expect(await run).toEqual({ filled: false, code: "late" }); expect(s.desk.fill(taken!).ok).toBe(false);
  }, 30_000);
  it("a node ahead: the last slot itself is not over", async () => {
    const s = setUp(), t = await seated(s); let taken: Record<string, string> | null = null; s.desk.odd = (_, m) => { if (m.t !== "order") return false; taken ??= m; return true; };
    await clockOf(s, () => 230n); let done: unknown = null; const run = send(s, t).then((r) => { done = r; return r; });
    for (let i = 0; i < 50 && !taken; i++) await new Promise((ok) => setTimeout(ok, 100)); const o = po.parseOrder(Buffer.from(taken!.order, "base64")); s.w.warp(o.lastSlot - s.w.slot); expect(s.w.slot).toBe(o.lastSlot);
    await new Promise((ok) => setTimeout(ok, 1_800)); expect(done).toBeNull(); expect(s.desk.fill(taken!).ok).toBe(true); await giveUpNow(run.catch(() => null));
  }, 30_000);
  for (const [ahead, own] of [[11n, true], [12n, false]] as const) it(`a node ${ahead} slots ahead of all servers: ${own ? "its slot counts, they may be slow" : "the servers' slot counts"}`, async () => {
    const s = setUp(), t = await seated(s), at = s.w.slot; let made = 0n; s.desk.odd = (_, m) => { if (m.t === "order") made ||= po.parseOrder(Buffer.from(m.order, "base64")).madeSlot; return false; };
    await clockOf(s, () => ahead); expect(s.w.slot).toBe(at); const run = send(s, t).catch(() => null); for (let i = 0; i < 50 && !made; i++) await new Promise((ok) => setTimeout(ok, 100)); expect(made - at).toBe(own ? ahead - 1n : 0n); await giveUpNow(run);
  }, 30_000);
  it("all servers stand still while the chain goes on: nobody can know, so it throws", async () => {
    const s = setUp(), t = await seated(s), at = s.w.slot, real = Date.now; let off = 0; vi.spyOn(Date, "now").mockImplementation(() => real() + off);
    s.desk.odd = (_, m, tell) => { if (m.t === "order") { s.w.warp(30n); setTimeout(() => { off = 70_000; }, 2_500); return true; } tell({ t: "ready", pool: m.pool, slot: `${at}`, price: `${PRICE}`, capUsd: "1000000000000", minUsd: "1000000" }); return true; };
    await expect(send(s, t)).rejects.toThrow(/before you send another one/);
  }, 30_000);
  for (const at of [-5n, 0n]) it(`the order fills, the servers are past its last slot, the node is still ${at === 0n ? "in" : "before"} it and does not show the fill: no word until it does`, async () => {
    const s = setUp(), t = await seated(s), multi = s.conn.getMultipleAccountsInfo.bind(s.conn) as Multi; let old: Map<string, unknown> | null = null, taken: Record<string, string> | null = null;
    s.desk.odd = (_, m) => { if (m.t !== "order") return false; taken ??= m; return true; };
    s.conn.getMultipleAccountsInfo = (async (k: PublicKey[], c?: never) => (old ? k.map((x) => old!.get(x.toBase58()) ?? null) : multi(k, c))) as Multi;
    let done: unknown = null; const run = send(s, t).then((r) => { done = r; return r; }); for (let i = 0; i < 50 && !taken; i++) await new Promise((ok) => setTimeout(ok, 100));
    const o = po.parseOrder(Buffer.from(taken!.order, "base64")), keys = [(await t.seat()).address, t.account, s.x.keys.cfg, s.x.market, s.w.dex.publicKey, SYSVAR_CLOCK_PUBKEY], was = await multi(keys), d = Buffer.from(was[5]!.data);
    d.writeBigUInt64LE(o.lastSlot + at, 0); was[5] = { ...was[5]!, data: d }; old = new Map(keys.map((k, i) => [k.toBase58(), was[i]])); expect(s.desk.fill(taken!).ok).toBe(true); s.w.warp(40n);
    await new Promise((ok) => setTimeout(ok, 1_800)); expect(done).toBeNull(); old = null; expect(await run).toMatchObject({ filled: true });
  }, 30_000);
  it("the servers fall silent: then the node's word is enough", async () => {
    const s = setUp(), t = await seated(s); let quiet = false; s.desk.odd = (_, m) => { if (m.t === "order") { quiet = true; s.w.warp(m === null ? 0n : 15n); return true; } return quiet; };
    expect(await send(s, t)).toEqual({ filled: false, code: "late" });
  }, 30_000);
  for (const say of [true, false]) it(`something else uses the number in the very slot in which the seat was read, ${say ? "and all three servers say that they never signed" : "and the servers say nothing: then nobody knows"}`, async () => {
    const s = setUp(), t = await seated(s); let once = false, polls = 0; const list = s.conn.getSignaturesForAddress.bind(s.conn); s.conn.getSignaturesForAddress = (async (...a: Parameters<typeof list>) => { polls++; return list(...a); });
    s.desk.odd = (_, m, tell) => { if (m.t !== "order") return false; if (!once) { once = true; s.w.send([po.setKey(s.x.keys, { wallet: s.me, place: 0 })], [s.wallet]).must(); s.w.warp(say ? 1n : 60n); } if (say) tell({ t: "no", id: idOf(m), code: "number", never: true }); return true; };
    const stop = giveUp(() => polls > 2), got = await send(s, t).catch((e: Error) => e.message); stop(); if (say) { expect(got).toEqual({ filled: false, code: "number" }); expect(polls).toBe(0); } else expect(got).toMatch(/the node does not say what became of the order/);
  }, 30_000);
  it("... but not while the order can still fill: then it waits, and tells the fill", async () => {
    const s = setUp(), t = await seated(s); let m0: Record<string, string> | null = null; const list = s.conn.getSignaturesForAddress.bind(s.conn); let hide = true;
    s.w.send([po.setKey(s.x.keys, { wallet: s.me, place: 2 })], [s.wallet]).must(); // in the slot of the read, before it
    s.conn.getSignaturesForAddress = (async (...a: Parameters<typeof list>) => (await list(...a)).filter((x) => !hide || !s.desk.landed.find((l) => l.sig === x.signature && l.logs.some((y) => y.includes("0xaa,")))));
    s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (!m0) { m0 = m; s.w.warp(1n); expect(s.desk.fill(m).ok).toBe(true); s.w.warp(3n); setTimeout(() => { hide = false; }, 2_500); } return true; };
    expect(await send(s, t)).toMatchObject({ filled: true });
  }, 30_000);
  it("the seat is closed meanwhile, and all three servers say that they never signed", async () => {
    const s = setUp(), t = await seated(s); const real = s.conn.getMultipleAccountsInfo.bind(s.conn) as Multi, seat = (await t.seat()).address; let gone = false;
    s.conn.getMultipleAccountsInfo = (async (k: PublicKey[], c?: never) => (await real(k, c)).map((a, i) => (gone && k[i].equals(seat) ? null : a))) as Multi;
    s.desk.odd = (_, m, tell) => { if (m.t !== "order") return false; gone = true; tell({ t: "no", id: idOf(m), code: "seat", never: true }); return true; }; expect(await send(s, t)).toEqual({ filled: false, code: "seat" });
  }, 30_000);
  for (const [n, ok] of [[105, true], [250, true]] as const) it(`a stranger sends ${n} transfers to the seat after the fill: it is found, and nothing is read twice`, async () => {
    const s = setUp(), t = await seated(s), seat = (await t.seat()).address, other = Keypair.generate(); s.w.fund(other.publicKey); let did = false; const reads = new Map<string, number>();
    s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (!did) { did = true; expect(s.desk.fill(m).ok).toBe(true); for (let i = 0; i < n; i++) { s.w.send([SystemProgram.transfer({ fromPubkey: other.publicKey, toPubkey: seat, lamports: 1 + i })], [other]).must(); if (i % 20 === 0) s.w.warp(1n); } } return true; };
    const all = s.conn.getSignaturesForAddress.bind(s.conn), one = s.conn.getTransaction.bind(s.conn) as (g: string) => Promise<never>; let polls = 0;
    s.conn.getSignaturesForAddress = (async (k: PublicKey, o?: { limit?: number; before?: string }) => { polls++; const l = await all(k), i = o?.before ? l.findIndex((x) => x.signature === o.before) + 1 : 0; return l.slice(i, i + (o?.limit ?? 1000)); }) as never;
    let blind = 1; s.conn.getTransaction = (async (g: string) => { reads.set(g, (reads.get(g) ?? 0) + 1); const x = s.desk.landed.find((l) => l.sig === g)!; if (blind > 0 && x.logs.some((l) => l.includes("0xaa,"))) { blind--; return null; } return one(g); }) as never; // the fill itself is there only at the second look
    const stop = giveUp(() => polls > 12); const r = await send(s, t).catch((e: Error) => e.message); stop(); expect(r).toMatchObject(ok ? { filled: true } : {}); expect([...reads.values()].filter((x) => x > 1).length).toBeLessThanOrEqual(1);
  }, 60_000);
  it("a server that never stops talking does not make it ask the node without a pause", async () => {
    const s = setUp(), t = await seated(s); let reads = 0, i: ReturnType<typeof setInterval> | null = null; const real = s.conn.getMultipleAccountsInfo.bind(s.conn) as Multi; s.conn.getMultipleAccountsInfo = ((...a: Parameters<Multi>) => { reads++; return real(...a); }) as Multi;
    s.desk.odd = (from, m, tell) => { if (m.t !== "order") return false; if (from === 0 && !i) { const o = po.parseOrder(Buffer.from(m.order, "base64")), id = `${o.seat.toBase58()}/${o.seq}`; i = setInterval(() => tell({ t: "done", id }), 5); } return true; };
    setTimeout(() => { s.w.warp(35n); }, 1_500); expect(await send(s, t)).toEqual({ filled: false, code: "late" }); clearInterval(i!); expect(reads).toBeLessThan(12);
  }, 30_000);
  it("the word of a server makes it look at once, not at the next pause", async () => {
    const s = setUp(), t = await seated(s), real = setTimeout; vi.stubGlobal("setTimeout", ((f: () => void, ms?: number) => real(f, ms === 700 ? 12_000 : ms)) as never); // the pause between two looks, made long
    const from = Date.now(); try { expect(await send(s, t)).toMatchObject({ filled: true }); } finally { vi.unstubAllGlobals(); } expect(Date.now() - from).toBeLessThan(9_000);
  }, 30_000);
});

/** the node of the user is two: after the keeper's fill, the call with this number is answered by the one that is behind */
const behind = async (call: number) => {
  const s = setUp(), t = await seated(s); expect(await send(s, t)).toMatchObject({ filled: true }); const seat = (await t.seat()).address; for (const i of [0, 1, 2]) s.desk.down.add(i);
  const multi = s.conn.getMultipleAccountsInfo.bind(s.conn) as Multi, said = s.conn.getSignatureStatuses.bind(s.conn) as (...a: unknown[]) => Promise<unknown>, keys = [seat, t.account, s.x.keys.cfg, s.x.market, s.w.dex.publicKey, SYSVAR_CLOCK_PUBKEY, s.x.keys.lpPortfolio, s.x.relayCfg, s.x.source]; let old: Map<string, unknown> | null = null, calls = 0;
  s.conn.getSignatureStatuses = (async (...q: unknown[]) => { const sig = await said(...q); if (!old && (await po.readSeat(s.conn, s.x.keys, s.me))?.asked) { s.w.warp(2n); const a = await multi(keys); old = new Map(keys.map((k, i) => [k.toBase58(), a[i]])); s.w.warp(po.PUSH_DELAY + 2n); s.w.post(s.x, PRICE);
    s.w.send([po.fresh(s.x.keys, t.account), po.fresh(s.x.keys, s.x.keys.lpPortfolio), po.settleClose(s.x.keys, { seat, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]).must(); calls = 0; } return sig; }) as never;
  s.conn.getMultipleAccountsInfo = (async (k: PublicKey[], c?: never) => { if (old && ++calls === call) return k.map((x) => old!.get(x.toBase58()) ?? null); return multi(k, c); }) as Multi;
  const r = await s.go(5_000).catch((e: Error) => e); return { r, left: s.w.exists(t.account) ? s.w.portfolio(t.account).capital : 0n };
};
describe("a node that is two", () => {
  it("whichever read after a keeper's fill comes from the one that is behind: the money comes back", async () => {
    for (let call = 1; call <= 8; call++) { const { r, left } = await behind(call); expect(r, `call ${call}: ${r instanceof Error ? r.message : ""}`).not.toBeInstanceOf(Error); expect((r as { amount: bigint }).amount, `call ${call}`).toBeGreaterThan(99n * U); expect(left).toBe(0n); }
  }, 120_000);
});

describe("single wrong numbers of a node", () => {
  for (const [lie, want] of [[1_000_000n, (PRICE * 80n) / 100n], [PRICE * 3n, PRICE /* the pushers' */]] as const) it(`the quickstart sells: the node says ${lie}, the servers ${PRICE}; the limit is not far worse than theirs`, async () => {
    const s = setUp(), t = await seated(s); expect(await send(s, t)).toMatchObject({ filled: true }); let worst = 0n; s.desk.odd = (_, m) => { if (m.t === "order") worst ||= po.parseOrder(Buffer.from(m.order, "base64")).worst; return false; };
    const real = s.conn.getMultipleAccountsInfo.bind(s.conn) as Multi; s.conn.getMultipleAccountsInfo = (async (k: PublicKey[], c?: never) => { const out = await real(k, c), i = k.findIndex((x) => x.equals(s.x.market)); if (i >= 0 && k.length === 2) { const d = Buffer.from(out[i]!.data); d.writeBigUInt64LE(lie, MktOff.markPrice); out[i] = { ...out[i]!, data: d }; } return out; }) as Multi;
    await s.go(0).catch(() => {}); expect(worst).toBe((want * 95n) / 100n);
  });
  it("the quickstart sells: one server of two that says far too much, or has no price, does not stop the close", async () => {
    for (const said of [PRICE * 9n, 0n, 1n]) {
      const s = setUp(), t = await seated(s); expect(await send(s, t)).toMatchObject({ filled: true }); s.desk.down.add(2); let worst = 0n;
      s.desk.odd = (from, m, tell) => { if (m.t === "order") { worst ||= po.parseOrder(Buffer.from(m.order, "base64")).worst; return false; } if (from !== 0) return false; tell({ t: "ready", pool: m.pool, slot: `${s.w.slot}`, price: `${said}`, capUsd: "1000000000000", minUsd: "1000000" }); return true; };
      expect((await s.go(0)).amount, `${said}`).toBeGreaterThan(99n * U); expect(worst).toBe((PRICE * 95n) / 100n);
    }
  }, 60_000);
  it("the quickstart: somebody pays money in after the last look at it: it says that some is left, and the next run brings it", async () => {
    const s = setUp(), t = await seated(s), raw = s.conn.sendRawTransaction.bind(s.conn); let gave = false; const w = s.w;
    s.conn.sendRawTransaction = (async (r: Uint8Array) => { const sig = await raw(r); if (!gave && w.exists(t.account) && w.portfolio(t.account).capital === 0n) { gave = true; w.send([depositCollateral(w.programs.percolator, { dex: w.dex.publicKey, mint: w.mint.publicKey, vault: w.vault, portfolio: t.account, depositor: w.admin.publicKey, sourceToken: w.tokenAccount(w.admin.publicKey, 3n * U), amount: 3n * U })], [w.admin]).must(); } return sig; }) as never;
    const r = await s.go(0).catch((e: Error) => e.message); expect(gave).toBe(true); expect(r).toMatch(/3 USDC are still in it/); expect(await s.go(0).then((x) => x.amount)).toBeGreaterThan(0n);
  }, 60_000);
  it("the quickstart buys: one server of three, or one of two, does not move the limit against the user", async () => {
    for (const [prices, down, want] of [[[PRICE * 9n, PRICE, PRICE], [], PRICE], [[1n, PRICE, PRICE], [], PRICE], [[1n, PRICE, PRICE], [2], PRICE], [[PRICE * 9n, PRICE, PRICE], [2], PRICE], [[(PRICE * 9n) / 10n, (PRICE * 9n) / 10n, PRICE], [], (PRICE * 9n) / 10n]] as const) {
      const s = setUp(); for (const i of down) s.desk.down.add(i); let worst = 0n; 
      s.desk.odd = (from, m, tell) => { if (m.t === "order") { worst ||= po.parseOrder(Buffer.from(m.order, "base64")).worst; tell({ t: "no", id: idOf(m), code: "seat", never: true }); s.w.warp(14n); return true; } tell({ t: "ready", pool: m.pool, slot: `${s.w.slot}`, price: `${prices[from]}`, capUsd: "1000000000000", minUsd: "1000000" }); return true; };
      await failed(s.go(0)); const cfg = parseRiskCfg(s.w.data(s.x.keys.cfg)); expect(worst).toBe((want * 10_100n * (10_000n + cfg.spreadBps + cfg.utilMaxBps)) / 100_000_000n + 1n);
    }
  }, 60_000);
  it("rent: more than twice the known price, or less than nothing, is refused", async () => {
    const w = new World(), c = w.client, conn = c as unknown as { conn: Connection }, own = Keypair.generate().publicKey, say = (n: number) => { conn.conn.getMinimumBalanceForRentExemption = async () => n; return failed(c.createPortfolio({ owner: own, portfolio: Keypair.generate().publicKey })); };
    const { rentExempt } = await import("../../../src/core2/create.js"), { PORTFOLIO_SIZE } = await import("../../../src/core2/constants.js"), known = rentExempt(PORTFOLIO_SIZE);
    for (const n of [50_000_000_000, 2 * known + 1, -1, NaN]) expect(await say(n)).toMatch(/costs .* lamports, and \d+ is the known price: ask another node/); for (const n of [0, known, 2 * known]) expect(await say(n)).toBe("it went through");
  });
  it("an account that holds less than nothing is not read", async () => {
    const s = setUp(), real = s.conn.getMultipleAccountsInfo.bind(s.conn) as Multi, c = new LeanClient(s.conn, deploymentFromManifest(s.manifest)); s.conn.getMultipleAccountsInfo = (async (k: PublicKey[], x?: never) => (await real(k, x)).map((a) => a && { ...a, lamports: -10 })) as Multi; expect(await failed(c.getMarket("COIN"))).toMatch(/holds -10 lamports: ask another node/);
  });
});

describe("a leg that is worth nothing", () => {
  it("closeStep names the way out, also when other contracts are left in the market (oi above 0), and that way works", async () => {
    const s = setUp(), t = await seated(s); expect(await send(s, t)).toMatchObject({ filled: true }); const seat = (await t.seat()).address, ref = { pool: s.x.keys, portfolio: t.account, address: seat }, step = () => po.closeStep(s.conn, ref, { signer: s.me, worst: PRICE / 2n });
    const leg = s.w.portfolio(t.account).legs[0], cut = (oi: bigint) => { const d = s.w.data(s.x.market); d.writeBigUInt64LE(oi, MktOff.oiLong); d.writeBigUInt64LE(leg.rawBasis * 200n, MktOff.rawBasisLong); s.w.setData(s.x.market, s.w.programs.percolator, d); };
    cut(200n); expect((await step()).ixs).toHaveLength(1); cut(199n); const [p] = await s.w.client.getPositions(t.account); expect(p).toMatchObject({ size: 1n, closeSize: 0n }); expect(await failed(step())).toMatch(/nothing is left of this position: riskExit.buildExit clears it away/);
    const exit = await companions.riskExit.buildExit(s.conn, { ...s.x.keys, holderPortfolio: t.account, holderOwner: seat }); expect(exit.steps.some((x) => x.op === "clear")).toBe(true);
  });
  it("the quickstart: the last contracts go while it takes the money out, and a gain is still owed: it says so, and does not break", async () => {
    const s = setUp(), t = await seated(s); expect(await send(s, t)).toMatchObject({ filled: true }); for (const i of [0, 1, 2]) s.desk.down.add(i); const hash = s.conn.getLatestBlockhash.bind(s.conn), raw = s.conn.sendRawTransaction.bind(s.conn); let n = 0;
    s.conn.getLatestBlockhash = (async (c?: never) => { if (n === 1) { s.w.warp(60n); s.w.post(s.x, PRICE); s.w.crank(s.x).must(); } return hash(c); }) as never;
    s.conn.sendRawTransaction = (async (r: Uint8Array) => { const sig = await raw(r); if (++n === 3) { const p = s.w.data(t.account); p[137] = 0; p.fill(0, 184, 192); p.writeBigUInt64LE(2n * U, 200); p.fill(0, 208, 232); p.fill(0, 112, 136); s.w.setData(t.account, s.w.programs.percolator, p); const m = s.w.data(s.x.market); m.writeBigUInt64LE(2n * U, MktOff.totalPosPnl); s.w.setData(s.x.market, s.w.programs.percolator, m); } return sig; }) as never;
    expect(await failed(s.go(0))).not.toMatch(/undefined/); expect(s.lines.join("\n")).toMatch(/a gain of 2 USDC is still owed to you/);
  });
});

describe("the pool behind a market", () => {
  const holder = async (s: S) => { const own = Keypair.generate(), mint = s.w.mint.publicKey, ata = getAssociatedTokenAddressSync(mint, own.publicKey); s.w.fund(own.publicKey); s.w.send([createAssociatedTokenAccountInstruction(s.w.payer.publicKey, ata, own.publicKey, mint), createMintToInstruction(mint, ata, s.w.admin.publicKey, 20n * U)], [s.w.admin]).must(); return { own, ata, client: new LeanClient(s.conn, deploymentFromManifest(s.manifest)) }; };
  for (const from of [1, 3]) it(`one receipt whose pool cannot be read ${from === 1 ? "" : "the second time "}does not hide the others, and \`skipped\` names it`, async () => {
    const s = setUp("verified"), { own, ata, client } = await holder(s), two = s.w.verified(); for (const market of [s.x.market, two.market]) { const r = Keypair.generate(), q = await client.previewPoolDeposit({ market, kind: "buffer", amount: 5n * U }); s.w.send(await client.poolDeposit({ ...q, owner: own.publicKey, sourceToken: ata, receipt: r.publicKey }), [own, r]).must(); }
    const all = await client.findStakes({ owner: own.publicKey }); expect(all).toHaveLength(2); const real = s.conn.getMultipleAccountsInfo.bind(s.conn) as Multi; s.conn.getMultipleAccountsInfo = (async (k: PublicKey[], c?: never) => (await real(k, c)).map((a, i) => (k[i].equals(all[1].pool.address) && k.length >= from ? null : a))) as Multi;
    const not: [string, string][] = [], some = await client.findStakes({ owner: own.publicKey }, (r, why) => { not.push([r.toBase58(), why]); }); expect(some.map((x) => x.address.toBase58())).toEqual([all[0].address.toBase58()]); expect(not).toEqual([[all[1].address.toBase58(), expect.stringMatching(/account not found/)]]); expect(await client.findStakes({ owner: own.publicKey })).toHaveLength(1);
  });
  it("the example on a node that has just begun: no samples of its slot time, and it still ends with the receipt", async () => {
    const s = setUp("verified"), { own, client } = await holder(s), said: string[] = []; s.conn.getRecentPerformanceSamples = async () => []; const receipt = await (stake as (...a: unknown[]) => Promise<PublicKey>)(s.conn, client, own, "COIN", (x: string) => said.push(x)); expect(s.w.exists(receipt)).toBe(true); expect(said.at(-1)).toMatch(/^worth 4\.99\d* USDC, to be taken in \d+/);
  });
});
