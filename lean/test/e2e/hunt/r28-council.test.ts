/** rows of the final review (rw-final-sdk-1226-r1), F1 to F5 and its notes */
import { afterEach, describe, expect, it, vi } from "vitest";
import { type PublicKey } from "@solana/web3.js";
import { CompanionClient, LeanClient, companionsFromManifest, deploymentFromManifest, noOlderThan } from "../../../src/index.js";
import { setDials } from "../../../src/companions/risk.js";
import { PRICE, U, buy, failed, idOf, po, seated, setUp, type S } from "./r7-kit.js";
const realSet = setTimeout, realNow = Date.now.bind(Date), X = 25;
/** timers and the clock run 25 times as fast */
const faster = () => { const t0 = realNow(); vi.stubGlobal("setTimeout", (f: () => void, ms = 0) => realSet(f, ms / X)); vi.spyOn(Date, "now").mockImplementation(() => t0 + (realNow() - t0) * X); };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
type Call = (...a: unknown[]) => Promise<unknown>;
const part = (long: boolean, tenths: bigint) => (PRICE * (long ? 1000n + tenths : 1000n - tenths)) / 1000n;

describe("F1: a node that never answers one question", () => {
  for (const [what, always] of [["getMultipleAccountsInfo", false], ["getTransaction", false], ["getSignaturesForAddress", false], ["getMultipleAccountsInfo", true], ["getTransaction", true], ["getSignaturesForAddress", true]] as const) it(`${what}, ${always ? "from then on: send throws within its minute" : "once: send tells the fill"}, and the wallet may order again`, async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node[what].bind(s.conn); let hung = 0, sent = false; faster();
    s.desk.odd = (from, m) => { if (m.t !== "order") return false; if (!sent) { sent = true; const r = s.desk.fill(m); if (what !== "getSignaturesForAddress") s.desk.say(from, { t: "sent", id: idOf(m), sig: r.sig }); } return true; };
    node[what] = (...a) => { if (sent && (always || !hung)) { hung++; return new Promise(() => {}); } return old(...a); };
    const t0 = Date.now(), said = await Promise.race([t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }).catch((e: Error) => e.message), new Promise((ok) => realSet(() => ok("NO ANSWER"), 300_000 / X))]);
    if (always && what !== "getTransaction") expect(said).toMatch(/node does not say what became of the order/); else if (!always) expect(said).toMatchObject({ filled: true }); else expect(said).not.toBe("NO ANSWER");
    expect(hung).toBeGreaterThan(0); expect(Date.now() - t0).toBeLessThan(66_000); node[what] = old; s.desk.odd = null;
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: false, qty: po.ALL, reduceOnly: true, worst: (PRICE * 95n) / 100n })).toMatchObject({ filled: true });
  }, 60_000);
  it("a node that is slow and behind (one look at the seat is asked up to 40 times): send still ends within its minute", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let sent = false; faster();
    s.desk.odd = (_, m) => { if (m.t === "order" && !sent) { sent = true; noOlderThan(s.conn, s.w.slot + 1_000n); } return m.t === "order"; }; node.getMultipleAccountsInfo = async (...a) => { if (sent) await new Promise((ok) => realSet(ok, 15_000 / X)); return old(...a); };
    const t0 = Date.now(); expect(await failed(t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }))).toMatch(/node does not say what became of the order/); expect(Date.now() - t0).toBeLessThan(66_000);
  }, 30_000);
  it("before anything is signed: it throws, and the wallet may order again", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); faster(); node.getMultipleAccountsInfo = () => new Promise(() => {});
    expect(await failed(t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }))).toMatch(/has not answered for 20 seconds/); node.getMultipleAccountsInfo = old;
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
  }, 30_000);
});

describe("F2: slots from the node that are too high, while the servers cannot be heard", () => {
  /** the servers keep the order; `wrong`: so many reads say a slot that is 60 ahead */
  const wait = async (s: S, wrong: number, talk: (m: Record<string, string>, from: number, say: (m: Record<string, unknown>) => void) => boolean) => {
    const t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let m0: Record<string, string> | null = null, n = 0; faster();
    s.desk.odd = (from, m, say) => { if (m.t === "order") { m0 ??= m; return true; } return m0 ? talk(m, from, say) : false; };
    node.getMultipleAccountsInfo = async (...a) => { const r = await old(...a) as { data: Buffer }[]; if (m0 && n < wrong) { n++; const d = Buffer.from(r.at(-1)!.data); d.writeBigUInt64LE(s.w.slot + 60n, 0); r[r.length - 1] = { ...r.at(-1)!, data: d }; } return r; };
    const p = t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }).catch((e: Error) => e.message), first = await Promise.race([p, new Promise((ok) => realSet(() => ok("waiting"), 20_000 / X))]);
    return { p, first, seen: () => n, fill: () => s.desk.fill(m0!), t };
  };
  const busy = (_: unknown, from: number, say: (m: Record<string, unknown>) => void) => { say({ t: "no", id: "", code: "busy", why: "too many messages", by: from }); return true; };
  for (const [name, talk] of [["answer `busy`", busy], ["are silent", () => true]] as const) for (const wrong of [1, 2]) it(`${wrong} of them, the servers ${name}: no "late" while the order can fill, then it tells the fill`, async () => {
    const x = await wait(setUp(), wrong, talk); expect(x.first).toBe("waiting"); expect(x.seen()).toBe(wrong); expect(x.fill().ok).toBe(true); expect(await x.p).toMatchObject({ filled: true });
  }, 30_000);
  it("one server confirms it and one says no: that is not two either; two that say no are believed, however often the node says it", async () => {
    const s = setUp(), over = (_: unknown, from: number, say: (m: Record<string, unknown>) => void, m = _ as Record<string, string>) => { if (from === 2) return true; if (from === 0) say({ t: "ready", pool: m.pool, slot: `${s.w.slot + 100n}`, price: "1", capUsd: "1", minUsd: "1" }); return from === 0; };
    const x = await wait(s, 1, over); expect(x.first).toBe("waiting"); expect(x.fill().ok).toBe(true); expect(await x.p).toMatchObject({ filled: true });
    vi.unstubAllGlobals(); vi.restoreAllMocks(); const y = await wait(setUp(), 1_000, () => false); expect(y.first).toBe("waiting"); expect(y.seen()).toBeGreaterThan(5); expect(y.fill().ok).toBe(true); expect(await y.p).toMatchObject({ filled: true });
  }, 60_000);
  it("wrong slots with right ones in between do not add up", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let m0: Record<string, string> | null = null, n = 0; faster();
    s.desk.odd = (_, m) => { if (m.t === "order") m0 ??= m; return !!m0; };
    node.getMultipleAccountsInfo = async (...a) => { const r = await old(...a) as { data: Buffer }[]; if (m0 && n++ % 2 === 0) { const d = Buffer.from(r.at(-1)!.data); d.writeBigUInt64LE(s.w.slot + 60n, 0); r[r.length - 1] = { ...r.at(-1)!, data: d }; } return r; };
    const p = t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }).catch((e: Error) => e.message); expect(await Promise.race([p, new Promise((ok) => realSet(() => ok("waiting"), 40_000 / X))])).toBe("waiting"); expect(n).toBeGreaterThan(6);
    expect(s.desk.fill(m0!).ok).toBe(true); node.getMultipleAccountsInfo = old; expect(await p).toMatchObject({ filled: true });
  }, 30_000);
  for (const heard of [3, 2]) it(`the order's time is over and ${heard} servers say so: they are asked once, and one more look at the seat is enough`, async () => {
    const s = setUp(), t = await seated(s); let asked = 0, sent = false; s.desk.odd = (from, m) => { if (m.t === "order") { if (!sent) { sent = true; s.w.warp(40n); } return true; } if (sent && from === 0) asked++; return sent && from >= heard; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" }); expect(asked).toBe(1);
  }, 30_000);
  it("the node wrong all the time, the servers silent twice, then heard, then silent twice again: their word starts the count anew", async () => {
    let round = -1; const x = await wait(setUp(), 1_000, (_, from) => { if (from === 0) round++; return round % 3 !== 2; }); expect(x.first).toBe("waiting"); expect(round).toBeGreaterThanOrEqual(4); expect(x.fill().ok).toBe(true); expect(await x.p).toMatchObject({ filled: true });
  }, 30_000);
  it("the order's time is really over and nobody can be heard: \"late\", after several looks", async () => {
    const s = setUp(), x = await wait(s, 0, () => true); expect(x.first).toBe("waiting"); s.w.warp(40n); const t0 = Date.now(); expect(await x.p).toEqual({ filled: false, code: "late" }); expect(Date.now() - t0).toBeLessThan(20_000);
  }, 30_000);
});


describe("F4: the words of the quickstart after a jump of 40 % for the user", () => {
  for (const long of [true, false]) it(long ? "a long" : "a short", async () => {
    const s = setUp(), t = await seated(s); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, buys: long, worst: part(long, 40n) })).toMatchObject({ filled: true });
    const p = part(long, 400n), limit = (((p * (long ? 80n : 120n)) / 100n) * (long ? 95n : 105n)) / 100n; s.desk.price = p; s.w.warp(2n); s.w.post(s.x, p); s.desk.odd = (_, m) => m.t === "order";
    const run = setInterval(() => s.w.warp(4n), 150), said = await failed(s.go(0)); clearInterval(run);
    const line = s.lines.find((l) => l.startsWith("closing it on the chain at"))!, [, at, from] = /^closing it on the chain at ([\d.]+) or better, 5 % from ([\d.]+);/.exec(line)!;
    expect(Number(at) * 1e6).toBeCloseTo(Number(limit), -1); expect(Number(at) / Number(from)).toBeCloseTo(long ? 0.95 : 1.05, 4); expect(said).toContain(`asked on the chain at ${at} or better`); expect(said).toMatch(/while the market's price has not come to that/);
  }, 60_000);
});

it("F5: a pool that may ask more than 5 %: nothing is sent, and nothing leaves the wallet", async () => {
  const s = setUp(), m = s.manifest as never, core = new LeanClient(s.conn, deploymentFromManifest(m)), a = (await new CompanionClient(s.conn, companionsFromManifest(m)).getRiskPool(s.x.market, core.coreKeys))!, c = a.riskCfg;
  s.w.send([setDials(a.program, { cfg: a.cfg, riskAuth: s.x.creator.publicKey, market: a.market, lambdaBps: c.lambdaBps, kinkBps: c.kinkBps, utilMaxBps: 500n, thr: c.thr as [bigint, bigint, bigint], lev: c.lev as [bigint, bigint, bigint] })], [s.x.creator]).must();
  expect(await failed(s.quick())).toMatch(/may ask up to 6 % on top/); expect(s.sent).toEqual([]); expect(s.w.tokens(s.ata as PublicKey)).toBe(100n * U);
});

it("a key without its last slot, or the other way round, is refused before anything is sent: `openSeat`, `setKey` and `newSeatIxs`", () => {
  const s = setUp(), key = s.me, k = s.x.keys;
  for (const odd of [{ key }, { key, keyEnd: 0n }, { keyEnd: 5n }]) for (const make of [() => po.setKey(k, { wallet: s.me, place: 1, ...odd }), () => po.openSeat(k, { wallet: s.me, portfolio: key, ...odd }), () => po.newSeatIxs(k, { wallet: s.me, portfolio: key, ...odd })]) expect(make).toThrow(/belong together/);
  expect(po.setKey(k, { wallet: s.me, place: 1 }).data).toHaveLength(48); expect(po.setKey(k, { wallet: s.me, place: 1, key, keyEnd: 9n }).data.readBigUInt64LE(8)).toBe(9n);
});

describe("the fresh reader of the first answer to F1 and F2 (HUNT22)", () => {
  it("one slot too high at the end of the order's life, all servers honest, and it fills while they are asked: not \"late\"", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let m0: Record<string, string> | null = null, wrong = 0, filled = false; faster();
    s.desk.odd = (_, m) => { if (m.t === "order") { m0 ??= m; return true; } if (m0 && wrong && !filled) { filled = true; expect(s.desk.fill(m0).ok).toBe(true); s.w.warp(1n); } return false; }; // the fill in the order's last slot, the answers one slot later
    node.getMultipleAccountsInfo = async (...a) => { const r = await old(...a) as { data: Buffer }[]; if (m0 && !wrong) { wrong++; s.w.warp(po.parseOrder(Buffer.from(m0.order, "base64")).lastSlot - s.w.slot); const d = Buffer.from(r.at(-1)!.data); d.writeBigUInt64LE(s.w.slot + 1n, 0); r[r.length - 1] = { ...r.at(-1)!, data: d }; } return r; };
    const said = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }); expect(filled).toBe(true); expect(t.size()).toBeGreaterThan(0n); expect(said).toMatchObject({ filled: true });
  }, 30_000);
  it("a key that never signs: after half a minute it throws, nothing was sent, and the wallet may order again", async () => {
    const s = setUp(), t = await seated(s); let orders = 0; s.desk.odd = (_, m) => { if (m.t === "order") orders++; return false; }; faster(); const t0 = Date.now();
    expect(await failed(t.servers.send(s.conn, { wallet: s.me, key: { publicKey: s.me, sign: () => new Promise(() => {}) }, ...buy }))).toMatch(/the key has not signed in half a minute: nothing was sent/); expect(Date.now() - t0).toBeGreaterThan(28_000); expect(orders).toBe(0);
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
  }, 30_000);
  it("a node that needs 12 s for each read is slow, not silent: it tells the fill", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); faster(); node.getMultipleAccountsInfo = async (...a) => { await new Promise((ok) => realSet(ok, 12_000 / X)); return old(...a); };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
  }, 30_000);
});
