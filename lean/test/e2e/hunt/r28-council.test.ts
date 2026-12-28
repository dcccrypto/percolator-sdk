/** rows of the final review (rw-final-sdk-1226-r1), F1 to F5 and its notes */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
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

describe("F3: nobody has cranked for `maxStaleness`, and the pushers go on", () => {
  /** the token stood at `during` and is now at `now` (tenths of a per cent, for the user). `before`: the relay's cfg is one that a relay without the mark's own speed left (`paceSlot` 0): the feed's limited price counts, until the first crank */
  const old = async (long: boolean, during: bigint, now: bigint, flat: "half" | "none" | null = null, before = true) => {
    const s = setUp(), t = await seated(s), k = s.x.keys, post = (p: bigint, n: bigint) => { s.w.warp(n); s.w.post(s.x, part(long, p)); };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, buys: long, worst: part(long, 30n) })).toMatchObject({ filled: true });
    if (flat) { const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const u = await seated({ ...s, wallet, me, ata: s.w.tokenAccount(me, 200n * U) } as S); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, ...buy, buys: !long, qty: flat === "half" ? buy.qty / 2n : buy.qty, worst: part(long, -30n) })).toMatchObject({ filled: true }); }
    const seat = (await t.seat()).address, mark = s.w.mark(s.x), many = Number(s.w.market(k.market).maxStaleness) / 50 + 1; for (let i = 0; i < many; i++) post(during, 50n); post(now, 2n); if (before) { const d = s.w.data(s.x.relayCfg); d.fill(0, 216, 232); d.fill(0, 276, 280); s.w.setData(s.x.relayCfg, s.w.addons.feedRelay, d); }
    const step = (worst = part(long, -150n)) => po.closeStep(s.conn, { pool: k, portfolio: t.account, address: seat }, { signer: s.me, worst, feedProof: k.feedProof });
    const close = async (px: (i: number) => bigint, worst?: bigint) => { const did: string[] = []; for (let i = 0; i < 50; i++) { const q = await step(worst); if (!q.open) break; if (q.ixs.length) { did.push("ask"); s.w.send(q.ixs, [s.wallet]).must(); } if (q.crank) { did.push("crank"); s.w.send(q.crank).must(); } if (q.settle) { did.push("settle"); const x = s.w.send(q.settle).must(), l = x.logs.split("\n").find((z) => z.startsWith("Program log: 0xab, 0x2,")); if (l) did.push(String(BigInt(l.split(", ")[2]))); } post(px(i), 3n); } return { did, size: t.size() }; };
    return { s, t, mark, step, close };
  };
  for (const long of [true, false]) { const who = long ? "a long" : "a short";
    it(`${who}: the token fell and is back: it closes at the market's own price, no crank first`, async () => { const x = await old(long, -100n, 10n); expect(await x.close(() => 10n)).toEqual({ did: ["ask", "settle", String(x.mark)], size: 0n }); }, 60_000);
    it(`${who}: the token is back and 1 % better: a relay of now follows it at once, so the cranks come first, and the user gets it`, async () => {
      const of = async (during: bigint, now: bigint, px: (i: number) => bigint, worst?: bigint) => { const x = await old(long, during, now, null, false), r = await x.close(px, worst); expect(r.size).toBe(0n); const at = BigInt(r.did.pop()!); return { did: r.did, won: ((long ? at - x.mark : x.mark - at) / 10n) * 10n }; /* the program rounds against the user */ };
      expect(await of(-100n, 10n, () => 10n)).toEqual({ did: ["crank", "ask", "crank", "settle"], won: U });
      expect(await of(-60n, -60n, (i) => (i < 2 ? -60n : 10n))).toEqual({ did: ["ask", "crank", "crank", "settle"], won: U }); expect(await of(-60n, -60n, (i) => (i < 12 ? -60n : 10n), part(long, -30n))).toEqual({ did: ["ask", "crank", "settle"], won: (9n * U) / 10n });
    }, 60_000);
    it(`${who}: it is 6 % down: the crank comes when the wish could be filled, and only then`, async () => { const x = await old(long, -60n, -60n); expect(await x.close(() => -60n)).toEqual({ did: ["ask", "crank", "settle", String(part(long, -60n))], size: 0n }); }, 60_000);
    it(`${who}: down when the wish is asked, back before it can be filled: nobody has moved the market's price in between`, async () => { const x = await old(long, -60n, -60n); expect(await x.close((i) => (i < 2 ? -60n : 10n))).toEqual({ did: ["ask", "settle", String(x.mark)], size: 0n }); }, 60_000);
    it(`${who}: past the user's own limit: no crank and no settling, until the price is back`, async () => { const x = await old(long, -60n, -60n), r = await x.close((i) => (i < 12 ? -60n : 10n), part(long, -30n)); expect(r).toEqual({ did: ["ask", "settle", String(x.mark)], size: 0n }); }, 60_000);
    it(`${who}: the token is 6 % up: cranked, it closes above the old price`, async () => { const x = await old(long, 60n, 60n), r = await x.close(() => 60n); expect(r.size).toBe(0n); const at = BigInt(r.did.at(-1)!); expect(long ? at > x.mark : at < x.mark).toBe(true); }, 60_000);
  }
  it("the owner asked for a half, and the pool holds a half: no crank either", async () => {
    const x = await old(true, -100n, 10n, "half"), { s, t } = x, seat = (await t.seat()).address; s.w.send([po.askClose(s.x.keys, { seat, signer: s.me, qty: buy.qty / 2n, worst: part(true, -50n) })], [s.wallet]).must(); s.w.warp(16n); s.w.post(s.x, part(true, 10n));
    const r = await x.step(); expect(r.crank).toBeUndefined(); s.w.send(r.settle!).must(); expect(t.size()).toBe(buy.qty / 2n); expect(s.w.mark(s.x)).toBe(x.mark);
  }, 60_000);
  for (const pools of [false, true]) it(`a price of 150 slots is one, as the relay takes it, of 151 is none${pools ? ", also after a close by the pool whose time is over" : ""}: then it says that the market has none`, async () => {
    const x = await old(true, -100n, 10n), { s, t } = x, seat = (await t.seat()).address, k = s.x.keys; if (pools) { const d = s.w.data(k.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(k.cfg, k.program, d); s.w.send([po.closeWinner(k, { seat, portfolio: t.account })]).must(); s.w.warp(151n); s.w.post(s.x, part(true, 10n)); }
    s.w.warp(150n); expect((await x.step()).ixs.length).toBeGreaterThan(0); s.w.warp(1n); expect(await failed(x.step())).toMatch(/no price for a long time/);
  }, 60_000);
  it("the pool closes the seat and holds half of it: its half needs no crank, though the owner asked for all", async () => {
    const x = await old(true, -100n, 10n, "half"), { s, t } = x, seat = (await t.seat()).address, k = s.x.keys, d = s.w.data(k.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(k.cfg, k.program, d); s.w.send([po.closeWinner(k, { seat, portfolio: t.account })]).must();
    s.w.send((await x.step()).ixs, [s.wallet]).must(); s.w.warp(16n); s.w.post(s.x, part(true, 10n)); const r = await x.step(); expect(r).toMatchObject({ forced: true, ixs: [] }); expect(r.crank).toBeUndefined(); s.w.send(r.settle!).must(); expect(t.size()).toBe(buy.qty / 2n); expect(s.w.mark(s.x)).toBe(x.mark);
  }, 60_000);
  it("the very last slot in which Core still takes another price than the market's: `settle` at once, and it fills; one slot later a crank comes first", async () => {
    for (const late of [0n, 1n]) {
      const s = setUp(), t = await seated(s), k = s.x.keys, post = (n: bigint) => { s.w.warp(n); s.w.post(s.x, part(true, -60n)); }; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); const address = (await t.seat()).address, step = () => po.closeStep(s.conn, { pool: k, portfolio: t.account, address }, { signer: s.me, worst: part(true, -150n), feedProof: k.feedProof });
      const m = s.w.market(k.market), end = m.lastOracleSlot + m.maxStaleness + late; while (end - s.w.slot > 100n) post(50n); s.w.warp(end - s.w.slot - 20n); s.w.send([po.askClose(k, { seat: address, signer: s.me, qty: po.ALL, worst: part(true, -150n) })], [s.wallet]).must(); post(16n); s.w.warp(end - s.w.slot);
      const r = await step(); expect(!!r.settle).toBe(late === 0n); expect(!!r.crank).toBe(late === 1n); if (late) s.w.send(r.crank!).must(); s.w.send((await step()).settle!).must(); expect(t.size()).toBe(0n);
    }
  }, 60_000);
  it("the relay is halted, and the market's price is still young: no crank, but the wish is settled", async () => {
    const s = setUp(), t = await seated(s), k = s.x.keys; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); const address = (await t.seat()).address, step = () => po.closeStep(s.conn, { pool: k, portfolio: t.account, address }, { signer: s.me, worst: part(true, -50n), feedProof: k.feedProof });
    s.w.send((await step()).ixs, [s.wallet]).must(); const relay = s.w.data(s.x.relayCfg); relay[7] = 1; s.w.setData(s.x.relayCfg, s.w.addons.feedRelay, relay); s.w.warp(16n); s.w.post(s.x, part(true, 10n)); s.w.warp(9n); s.w.post(s.x, part(true, 10n)); const r = await step(); expect(r.crank).toBeUndefined();
    relay[7] = 0; s.w.setData(s.x.relayCfg, s.w.addons.feedRelay, relay); expect((await step()).crank).toBeDefined(); relay[7] = 1; s.w.setData(s.x.relayCfg, s.w.addons.feedRelay, relay); s.w.send(r.settle!).must(); expect(t.size()).toBe(0n);
  });
  it("6 % down, and a wish that the user took back: no crank before there is a new one", async () => {
    const x = await old(true, -60n, -60n), { s, t } = x, seat = (await t.seat()).address, k = s.x.keys; s.w.send((await x.step()).ixs, [s.wallet]).must(); const next = (n: bigint) => { s.w.warp(n); s.w.post(s.x, part(true, -60n)); };
    next(60n); expect((await x.step()).crank).toBeDefined(); s.w.send([po.dropClose(k, { seat, signer: s.me })], [s.wallet]).must(); next(2n); const r = await x.step(); expect(r.ixs).toHaveLength(1); expect(r.crank).toBeUndefined();
  }, 60_000);
  // the reader of these fixes: the pool holds less than the wish closes, and Core gives it more only at a young price
  for (const long of [true, false]) for (const flat of ["half", "none"] as const) for (const [during, now] of [[-100n, 10n], [-300n, 5n], [-160n, -160n]] as const) it(`${long ? "a long" : "a short"}, the pool holds ${flat} of it, token ${during} then ${now}: no settling that is refused, no crank too many, and it closes`, async () => {
    const x = await old(long, during, now, flat), r = await x.close(() => now, now < -100n ? part(long, -250n) : undefined); expect(r.size).toBe(0n); const n = (what: string) => r.did.filter((d) => d === what).length;
    // 16 % away the pool's half goes at once, and the rest waits until the cranks have brought the market's price within Core's 10 %
    if (now > 0n) { expect(r.did[0]).toBe("ask"); expect([n("settle"), n("crank")]).toEqual([1, now > 9n ? 2 : 1]); /* 0.9 % each */ } else { expect(n("settle")).toBe(flat === "half" ? 2 : 1); expect(n("crank")).toBeGreaterThan(5); expect(n("crank")).toBeLessThan(40); /* a 1500th a slot */ }
  }, 60_000);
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
  expect(await failed(s.go())).toMatch(/may ask up to 6 % on top/); expect(s.sent).toEqual([]); expect(s.w.tokens(s.ata as PublicKey)).toBe(100n * U);
});

it("a wish of more than 100 slots that can be filled now is settled, not asked anew", async () => {
  const s = setUp(), t = await seated(s), k = s.x.keys; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); const ref = { pool: k, portfolio: t.account, address: (await t.seat()).address }, step = () => po.closeStep(s.conn, ref, { signer: s.me, worst: part(true, -50n), feedProof: k.feedProof });
  s.w.send((await step()).ixs, [s.wallet]).must(); s.w.warp(110n); expect((await step()).ixs).toHaveLength(2); s.w.post(s.x, PRICE); const r = await step(); expect(r.ixs).toEqual([]); s.w.send(r.settle!).must(); expect(t.size()).toBe(0n);
});

for (const long of [true, false]) it(`${long ? "a long" : "a short"}: the pool has just begun to close the seat: its part goes at once, whatever the price is, though the wish beside it may not go so far`, async () => {
  const s = setUp(), t = await seated(s), k = s.x.keys; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, buys: long, worst: part(long, 30n) })).toMatchObject({ filled: true }); const address = (await t.seat()).address, step = () => po.closeStep(s.conn, { pool: k, portfolio: t.account, address }, { signer: s.me, worst: long ? 1n : PRICE * 9n, feedProof: k.feedProof });
  s.w.send((await step()).ixs, [s.wallet]).must(); s.w.warp(20n); const d = s.w.data(k.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(k.cfg, k.program, d); s.w.send([po.closeWinner(k, { seat: address, portfolio: t.account })]).must();
  s.w.warp(2n); s.w.post(s.x, part(long, -120n)); const r = await step(); expect(r).toMatchObject({ forced: true, ixs: [], settle: [{}, {}, {}] }); s.w.send(r.settle!).must(); expect(t.size()).toBe(0n);
});

describe("since controller c38 the pool's close waits for nothing and takes a price of up to 150 slots", () => {
  const closing = async (long: boolean, wish: boolean) => {
    const s = setUp(), t = await seated(s), k = s.x.keys; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, buys: long, worst: part(long, 30n) })).toMatchObject({ filled: true }); const address = (await t.seat()).address, step = () => po.closeStep(s.conn, { pool: k, portfolio: t.account, address }, { signer: s.me, worst: part(long, -50n), feedProof: k.feedProof });
    const d = s.w.data(k.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(k.cfg, k.program, d); const op21 = () => s.w.send([po.closeWinner(k, { seat: address, portfolio: t.account })]); op21().must();
    if (wish) s.w.send((await step()).ixs, [s.wallet]).must(); return { s, t, k, address, step, op21 };
  };
  for (const long of [true, false]) it(`${long ? "a long" : "a short"}: its close takes the price of before for all of its 150 slots; in the next one it lands and closes nothing`, async () => {
    const { s, t, address, step } = await closing(long, true); s.w.warp(16n); s.w.post(s.x, PRICE); s.w.warp(60n); const ixs = (await step()).settle!; expect(ixs).toHaveLength(3); s.w.warp(1n); expect((await step()).settle).toBeDefined(); 
    s.w.warp(73n); const last = await step(); expect(last.settle).toBeDefined(); s.w.warp(1n); expect((await step()).settle).toBeUndefined(); s.w.send(last.settle!).must(); expect(t.size()).toBe(buy.qty); expect(address).toBeDefined();
  });
  it("the owner's own wish alone: 60 slots, not 61", async () => {
    const s = setUp(), t = await seated(s), k = s.x.keys; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); const ref = { pool: k, portfolio: t.account, address: (await t.seat()).address }, step = () => po.closeStep(s.conn, ref, { signer: s.me, worst: part(true, -50n), feedProof: k.feedProof });
    s.w.send((await step()).ixs, [s.wallet]).must(); s.w.warp(16n); s.w.post(s.x, PRICE); s.w.warp(60n); const { settle } = await step(); expect(settle).toBeDefined(); s.w.warp(1n); expect((await step()).settle).toBeUndefined(); expect(s.w.send(settle!).code).toBe(1052);
  });
  it("a price of 61 to 150 slots is for the pool's close and for the relay, not for a wish alone", async () => {
    const { s, k, step } = await closing(true, true), mark = () => s.w.mark(s.x), m = mark(); s.w.warp(16n); s.w.post(s.x, part(true, 10n)); s.w.warp(9n); s.w.post(s.x, part(true, 10n)); s.w.warp(60n);
    const shut = await step(); expect(shut).toMatchObject({ settle: [{}, {}, {}] }); expect(shut.crank).toBeUndefined(); const cfg = s.w.data(k.cfg), relay = s.w.data(s.x.relayCfg), market = s.w.data(s.x.market); s.w.crank(s.x).must(); expect(mark()).toBe(m); // the pool is at its stop: the market's price waits
    s.w.setData(s.x.relayCfg, s.w.addons.feedRelay, relay); s.w.setData(s.x.market, s.w.programs.percolator, market); cfg.writeBigUInt64LE(0n, 392); s.w.setData(k.cfg, k.program, cfg); // and now it is not
    expect(await step()).toMatchObject({ crank: [{}, {}], settle: [{}, {}, {}] }); s.w.warp(1n); const r = await step(); s.w.send(r.crank!).must(); expect(mark()).toBeGreaterThan(m); s.w.send((await step()).settle!).must();
  });
  it("a wish can be filled for 150 slots; in the next one it is asked anew", async () => {
    const s = setUp(), t = await seated(s), k = s.x.keys; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); const ref = { pool: k, portfolio: t.account, address: (await t.seat()).address }, step = () => po.closeStep(s.conn, ref, { signer: s.me, worst: part(true, -50n), feedProof: k.feedProof });
    s.w.send((await step()).ixs, [s.wallet]).must(); s.w.warp(150n); s.w.post(s.x, PRICE); const last = await step(); expect(last.ixs).toEqual([]); expect(last.settle).toHaveLength(3); s.w.warp(1n); const r = await step(); expect(r.settle).toBeUndefined(); expect(r.ixs).toHaveLength(2); expect(s.w.send(last.settle!).code).toBe(1052);
  });
  it("op 21 again: nothing to do while the close stands, and a new one after its 150 slots", async () => {
    const { s, t, op21, step } = await closing(true, false), at = (await t.seat()).askSlot; s.w.warp(150n); op21().must(); expect((await t.seat()).askSlot).toBe(at); s.w.warp(1n); expect((await step()).forced).toBe(false); s.w.post(s.x, PRICE); op21().must();
    expect(await t.seat()).toMatchObject({ forced: true, askSlot: s.w.slot }); s.w.send((await step()).ixs, [s.wallet]).must(); s.w.send((await step()).settle!).must(); expect(t.size()).toBe(0n);
  });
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
