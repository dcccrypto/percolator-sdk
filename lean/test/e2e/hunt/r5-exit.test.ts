import { describe, expect, it } from "vitest";
import { legacySize, trade, type Market } from "../../../src/index.js";
import { U, PRICE, LaunchWorld, people, order, gate, exit, send, p2p, leg, manifest, node, newcomer, rc, riskExit, riskExitFallback } from "./addon-kit.js";
// @ts-expect-error plain js
import { quickstart as run } from "../../../examples/quickstart.mjs";
const say = (...a: unknown[]) => { if (process.env.SHOW) console.log(...a); };

it("quickstart: the price gets old while the position is open: does it say that it ends the market?", async () => {
  const w = new LaunchWorld(), x = w.verified(), [d] = await people(w, 1), { wallet, ata } = newcomer(w), lines: string[] = [], c = node(w, x, () => PRICE), raw = c.sendRawTransaction.bind(c);
  let n = 0;
  c.sendRawTransaction = (async (b: Uint8Array) => { const s = await raw(b as never); if (++n === 2) { w.send(await order(w, x, d, false, 10n * U), [d.kp]).must(); w.warp(w.market(x.market).maxStaleness + 10n); } return s; }) as never;
  const e = await run(c, manifest(w, x), wallet, "COIN", (s: string) => lines.push(s)).then(() => null, (e: Error) => e);
  say("WIND quickstart lines", lines, "err", e?.message?.slice(0, 200) ?? null, "status", w.market(x.market).status, "wallet", w.tokens(ata));
  expect(w.market(x.market).status === 0 || lines.some((l) => /wind|end/i.test(l))).toBe(true);
});
it("quickstart: a node that is one answer behind after the opening", async () => {
  const w = new LaunchWorld(), x = w.verified(), { wallet, ata } = newcomer(w), lines: string[] = [], c = node(w, x, () => PRICE), raw = c.sendRawTransaction.bind(c), many = c.getMultipleAccountsInfo.bind(c);
  let n = 0, old: Map<string, unknown> | null = null; const seen = new Map<string, unknown>();
  c.getMultipleAccountsInfo = (async (ks: { toBase58(): string }[]) => { if (old) { const o = old; old = null; if (ks.every((k) => o.has(k.toBase58()))) return ks.map((k) => o.get(k.toBase58())); } const r = await many(ks as never); ks.forEach((k, i) => seen.set(k.toBase58(), r[i])); return r; }) as never;
  c.sendRawTransaction = (async (b: Uint8Array) => { const snap = new Map(seen); const s = await raw(b as never); if (++n === 2) old = snap; return s; }) as never;
  const e = await run(c, manifest(w, x), wallet, "COIN", (s: string) => lines.push(s)).then(() => null, (e: Error) => e);
  say("LAG quickstart", lines, "err", e?.message ?? null, "wallet", w.tokens(ata));
  expect(e).toBeNull();
});
it("a holder of eight positions gets out: size and compute as sendIxs sends it", async () => {
  const w = new LaunchWorld(), x = w.verified(), others = Array.from({ length: 7 }, (_, i) => w.addMarket(`M${i}`, { maxStaleness: 100_000n })), [a, b, d] = await people(w, 3, 50_000n * U);
  await w.send(await order(w, x, d, true, 20n * U), [d.kp]).must(); w.tick(x, PRICE);
  const held: typeof x.market[] = []; p2p(w, x.market, a, b, 5n * U); held.push(x.market);
  for (const m of others) { p2p(w, m.key, a, b, U, held); held.push(m.key); }
  for (const [name, o] of [["uncovered", {}]] as const) { const e = await exit(w, x, a, undefined, o); const s = send(w, e.ixs, a); say("EIGHT", name, e.steps.map((s) => s.op), "bytes", legacySize(e.ixs, a.kp.publicKey), "ok", s.ok, s.code, "units", s.units); expect(legacySize(e.ixs, a.kp.publicKey)).toBeLessThanOrEqual(1232); expect(s.units).toBeLessThan(1_000_000n); expect(s.ok).toBe(true); }
  const t = await order(w, x, a, true, 2n * U, rc.NO_LIMIT, { first: [w.crankIx(x)] }); w.warp(1n); w.post(x, PRICE); const r = w.send(t, [a.kp]); say("EIGHT open with crank bytes", legacySize(t, a.kp.publicKey), r.ok, r.code, r.units);
  const e = await exit(w, x, a); const s = send(w, e.ixs, a); say("EIGHT covered", e.steps.map((s) => s.op), legacySize(e.ixs, a.kp.publicKey), s.ok, s.code, s.units);
  // all their prices too old
  w.send([trade(w.programs.percolator, { dex: w.dex.publicKey, buyerPortfolio: a.portfolio, sellerPortfolio: b.portfolio, buyer: a.kp.publicKey, seller: b.kp.publicKey, orders: [{ market: x.market, qty: 3n * U }, ...others.map((m) => ({ market: m.key, qty: 0n }))] })], [a.kp, b.kp]).must();
  w.warp(100_010n); for (let i = 0; i < 3; i++) { w.warp(2n); w.post(x, PRICE); w.crank(x); }
  const e2 = await exit(w, x, a, undefined, { windDownOthers: true }).catch((e: Error) => { say("EIGHT dead others throws", e.message.slice(0, 300)); return null; });
  if (e2) { const n = legacySize(e2.ixs, a.kp.publicKey), s2 = n <= 1232 ? send(w, e2.ixs, a) : null; say("EIGHT dead others", e2.steps.map((s) => s.op), "bytes", n, s2?.ok, s2?.code, s2?.units); }
});
it("a position held against other traders, the pool can take a part: exitWithSplitFallback", async () => {
  const w = new LaunchWorld(), x = w.verified(), [a, b, d] = await people(w, 3);
  w.send(await order(w, x, d, true, 4n * U), [d.kp]).must();
  p2p(w, x.market, a, b, 10n * U);
  const size = () => leg(w, a, x.market)?.rawBasis ?? 0n;
  const out = await riskExitFallback.exitWithSplitFallback({ build: (n) => exit(w, x, a, n), send: async (ixs) => { const r = send(w, ixs, a); return { landed: r.ok, code: r.code }; }, legQty: async () => size(), pause: async () => {} });
  const by = await exit(w, x, a, 4n * U), r = send(w, by.ixs, a);
  say("P2P fallback", out, "but a piece of 4:", r.ok, r.code, "left", size());
  expect(out.remaining).toBeLessThan(10n * U);
});
it("priceGate for a pool that getRiskPool gave without feedProof", async () => {
  const w = new LaunchWorld(), x = w.verified(), [a] = await people(w, 1);
  const e = await gate(w, { ...x, keys: { ...x.keys, feedProof: undefined } }, { takerPortfolio: a.portfolio, buys: true, qty: U }).then(() => null, (e: Error) => e);
  say("NOPROOF", e?.constructor.name, e?.message); expect(e?.message).toMatch(/feedProof: |price accounts/);
});
for (const kind of ["verified", "user"] as const) it(`${kind}: the edge of maxStaleness, a position from Core`, async () => {
  for (const over of [0n, 1n]) {
    const w = new LaunchWorld(), x = kind === "verified" ? w.verified() : w.userMarket(), [a, b, d] = await people(w, 3);
    w.send(await order(w, x, d, true, 20n * U), [d.kp]).must(); p2p(w, x.market, a, b, 5n * U);
    const m: Market = w.market(x.market); w.warp(m.lastOracleSlot + m.maxStaleness + over - w.slot); w.post(x, PRICE);
    const e = await exit(w, x, a), r = send(w, e.ixs, a); say("EDGE", kind, over, e.steps.map((s) => s.op), r.ok, r.code); expect(r.ok).toBe(true);
  }
});
describe("random exits", () => {
  it("covered or not, cut sides: what buildExit says is what happens", async () => {
    let seed = Number(process.env.SEED ?? 5); const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }, int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
    const w = new LaunchWorld(), x = w.verified(), [a, b, d, c] = await people(w, 4, 100_000n * U), n: Record<string, number> = {}, bad: string[] = [];
    w.send(await order(w, x, d, true, 20n * U), [d.kp]).must(); w.send(await order(w, x, a, true, 4_000_003n), [a.kp]).must(); w.tick(x, PRICE); p2p(w, x.market, a, b, 6_000_007n); void c;
    const rec = rc.deriveTakerRec(x.keys.program, x.keys.cfg, a.portfolio)[0], ks = [x.market, x.keys.cfg, rec, a.portfolio, x.keys.lpPortfolio, b.portfolio], keep = ks.map((k) => w.data(k)), own = (k: typeof rec) => (k.equals(x.keys.cfg) || k.equals(rec) ? x.keys.program : x.keys.percolator);
    const costs = new Map<Buffer, bigint>(), end = Date.now() + 8_000; let runs = 0;
    while (Date.now() < end) {
      runs++; const cut = BigInt([1000, 1000, 999, 777, 500, 333, 7, 1][int(0, 7)]), m = w.data(x.market), oi = m.readBigUInt64LE(320), noi = (oi * cut) / 1000n;
      m.writeBigUInt64LE(noi, 320); m.writeBigUInt64LE(noi, 328); w.setData(x.market, x.keys.percolator, m);
      const la = w.portfolio(a.portfolio).legs[0].rawBasis, mag = [0n, 1n, 4_000_003n, la - 1n, la, BigInt(int(1, Number(la)))][int(0, 5)], r = w.data(rec), cfg = w.data(x.keys.cfg);
      cfg.writeBigUInt64LE(cfg.readBigUInt64LE(440) - r.readBigUInt64LE(8) + mag, 440); r.writeBigUInt64LE(mag, 8); w.setData(rec, x.keys.program, r); w.setData(x.keys.cfg, x.keys.program, cfg);
      const worth = riskWorth(w.market(x.market), la), qty = [riskExit.MAXQ, worth, worth - 1n, 1n, BigInt(int(1, Math.max(1, Number(worth))))][int(0, 4)]; if (qty <= 0n) continue;
      const before = w.portfolio(a.portfolio), cash = before.capital + before.totalLockedMm;
      try {
        const e = await exit(w, x, a, qty), s = send(w, e.ixs, a), t = e.steps.find((q) => q.op === "trade") as { free: boolean; qty: bigint } | undefined, pa = w.portfolio(a.portfolio);
        const k = `${e.steps.map((q) => q.op).join("+")} ${t?.free ? "free" : "-"} ${s.code}`; n[k] = (n[k] ?? 0) + 1;
        // what a covered order costs is the funding that is settled with it: the same for every size, cut and record at one state of the market
        if (t?.free && s.ok) { const cost = cash - pa.capital - pa.totalLockedMm, first = costs.get(keep[0]) ?? cost; costs.set(keep[0], first); if (cost !== first) bad.push(`free, cost ${cost}, others ${first}: cut ${cut} mag ${mag} qty ${qty} worth ${worth}`); }
        if (!s.ok && ![107, 108, 1031, 1035].includes(s.code!)) bad.push(`${k} cut ${cut} mag ${mag} qty ${qty} worth ${worth} la ${la}`);
        if (s.ok && t) { const left = riskWorth(w.market(x.market), pa.legs[0]?.rawBasis ?? 0n), ask = qty < worth ? qty : worth, want = worth - ask + e.rest; if (left - want > 1n || want - left > 1n) bad.push(`left ${left} said ${want} cut ${cut} mag ${mag} qty ${qty} worth ${worth}`); }
      } catch (e) { const k = `throws ${(e as Error).message.slice(0, 90)}`; n[k] = (n[k] ?? 0) + 1; }
      ks.forEach((k, i) => w.setData(k, own(k), keep[i])); w.warp(1n); if (runs % 5 === 0) { w.post(x, PRICE); w.crank(x); keep[0] = w.data(x.market); }
    }
    say("RANDOM exits", runs, n, bad.slice(0, 15)); expect(bad).toEqual([]);
  });
});
function riskWorth(m: Market, raw: bigint) { return m.oiLong >= m.rawBasisLong ? raw : (raw * m.oiLong) / m.rawBasisLong; }
