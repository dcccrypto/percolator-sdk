import { expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { CompanionClient, LeanClient, companionsFromManifest, deploymentFromManifest, companions, describeCompanionError, explainLeanError, startWindDown, resolveMarket, closeMarket } from "../../../src/index.js";
import { post, SKIP, parseFeed as pf, parseSet, aggregate, limitPrice, DEFAULT_PARAMS, setPause, proposeCloseFeed, applyFeed, policyTagOf } from "../../../src/companions/pushfeed.js";
import { U, PRICE, LaunchWorld, people, order, gate, exit, send, p2p, leg, rc } from "./addon-kit.js";
const say = (...a: unknown[]) => { if (process.env.SHOW) console.log(...a); };
it("pushfeed: random posts, aggregate and limitPrice = the program", async () => {
  const w = new LaunchWorld(), x = w.userMarket(), prog = w.addons.pushFeed, set = w.set.publicKey, tag = policyTagOf(Buffer.alloc(32, 7)); let price = PRICE, n = 0, wrote = 0;
  let seed = 3; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const end = Date.now() + 6_000;
  while (Date.now() < end) {
    n++; w.warp(BigInt(1 + Math.floor(rnd() * (rnd() < 0.2 ? 200 : 20))));
    if (rnd() < 0.3) price = BigInt(Math.max(10_000, Math.floor(Number(price) * (0.6 + rnd() * 0.8))));
    const i = Math.floor(rnd() * 3), p = price + BigInt(Math.floor((rnd() - 0.5) * Number(price) * 0.02)), conf = BigInt(Math.floor(Number(p) * rnd() * 0.006)), before = pf(w.data(x.source)), s = parseSet(w.data(set));
    const pub = w.time - BigInt(Math.floor(rnd() * 34)), r = w.send([post(prog, { pusher: w.pushers[i].publicKey, set, keyIdx: i, entries: [{ feed: x.source, price: p, conf, pubTime: pub, policyTag: tag }] })], [w.pushers[i]]).must(), after = pf(w.data(x.source));
    void r; if (after.posts[i].postSlot !== w.slot) { expect(after.price).toBe(before.price); continue; }
    const want = aggregate(s.params, w.slot, w.time, s.keys, after.posts, before.publishSlot);
    if (!want) { expect(after.price).toBe(before.price); expect(after.aggCount).toBe(before.aggCount); continue; }
    wrote++; expect({ price: after.price, conf: after.conf, publishSlot: after.publishSlot }).toEqual(want); expect(after.limPrice).toBe(limitPrice(before.limPrice, want.price, w.slot - before.limSlot));
  }
  say("PUSH runs", n, "aggregates", wrote); void SKIP; void DEFAULT_PARAMS;
});
it("pushfeed: a token worth next to nothing: the limited price follows down to 10 and comes back, as limitPrice says", async () => {
  const w = new LaunchWorld(), x = w.userMarket(), prog = w.addons.pushFeed, set = w.set.publicKey, tag = policyTagOf(Buffer.alloc(32, 7)), seen: bigint[] = [];
  const d = w.data(x.source); d.writeBigUInt64LE(13n, 512); d.writeBigUInt64LE(w.slot, 520); w.setData(x.source, prog, d); expect(pf(d).limPrice).toBe(13n);
  for (let i = 0; i < 24; i++) {
    w.warp(150n); const raw = i < 14 ? 1n : 30n, ixs = [0, 1].map((k) => post(prog, { pusher: w.pushers[k].publicKey, set, keyIdx: k, entries: [{ feed: x.source, price: raw, conf: 0n, pubTime: w.time, policyTag: tag }] }));
    for (const k of [0, 1]) { const b = pf(w.data(x.source)); w.send([ixs[k]], [w.pushers[k]]).must(); const f = pf(w.data(x.source)); if (f.aggCount === b.aggCount) continue; expect(f.price).toBe(raw); expect(f.limPrice).toBe(limitPrice(b.limPrice, raw, w.slot - b.limSlot)); seen.push(f.limPrice); }
  }
  expect(seen.length).toBeGreaterThan(20); expect(seen.reduce((m, v) => (v < m ? v : m))).toBe(10n); expect(seen.at(-1)).toBeGreaterThan(15n);
});
it("user market: feed paused, then closed by its admin; gate, record, an uncovered holder", async () => {
  const w = new LaunchWorld(), x = w.userMarket(), [a, b, d] = await people(w, 3), pfp = w.addons.pushFeed, set = w.set.publicKey, adm = w.feedAdmin;
  w.send(await order(w, x, d, true, 5n * U), [d.kp]).must(); p2p(w, x.market, a, b, 2n * U);
  const find = async () => (await new CompanionClient(w.connection(), w.launchDeployment()).findMarketRecord(x.market))[0];
  w.send([setPause(pfp, { signer: adm.publicKey, feeds: [x.source], on: true })], [adm]).must();
  say("PAUSED gate", (await gate(w, x)).refusal, "row", (await find()).kind, (await find()).user?.feed, "uncovered exit", await exit(w, x, a).then((e) => e.steps, (e: Error) => e.message));
  w.send([proposeCloseFeed(pfp, { feed: x.source, set, admin: adm.publicKey })], [adm]).must(); w.warp(216_001n);
  w.send([applyFeed(pfp, { feed: x.source, set, recipient: adm.publicKey })], [adm]).must();
  say("CLOSED exists", w.exists(x.source), "gate", await gate(w, x).then((g) => g.refusal, (e: Error) => e.message));
  w.fund(x.source, 890_880n);
  const g = await gate(w, x).then((g) => g.refusal, (e: Error) => e.message), row = await find(); say("CLOSED + gift gate", g, "row", row.kind, row.why, row.user?.feed);
  for (const t of [a, d]) { const e = await exit(w, x, t).then((e) => { const r = send(w, e.ixs, t); return [e.steps.map((s) => s.op), r.ok, r.code]; }, (e: Error) => e.message); say("CLOSED exit", e); expect(leg(w, t, x.market)).toBeUndefined(); }
  expect(g).toBe("no-price");
});
it("what a refusal is called; row shape; manifest version", async () => {
  const w = new LaunchWorld(), x = w.userMarket(), [a] = await people(w, 1);
  const r = w.send(await order(w, x, a, true, U, w.mark(x)), [a.kp]); say("LIMIT", r.code, describeCompanionError(r.code!), explainLeanError({ [w.programs.percolator.toBase58()]: "core" } as never, r.logs.split("\n")).line);
  const rows = await new CompanionClient(w.connection(), w.launchDeployment()).findMarketRecord(x.market); say("ROWS array", Array.isArray(rows), (rows as never as { kind?: string }).kind ?? "undefined");
});
it("a holder with a flat place in a market that a stranger closed still trades and leaves elsewhere", async () => {
  const w = new LaunchWorld(), x = w.verified(), y = w.verified(), [a] = await people(w, 1), core = w.programs.percolator;
  w.send(await order(w, y, a, true, U), [a.kp]).must(); w.send(await order(w, x, a, true, 5n * U), [a.kp]).must();
  w.warp(1n); w.post(y, PRICE); w.crank(y); w.post(x, PRICE); w.crank(x);
  const e = await exit(w, y, a); send(w, e.ixs, a).must(); say("FLAT places", w.portfolio(a.portfolio).legs.map((l) => [l.sideName, String(l.marketId)]));
  w.warp(w.market(y.market).maxStaleness + 10n);
  const c = w.send([startWindDown(core, { market: y.market }), resolveMarket(core, { market: y.market }), closeMarket(core, { market: y.market, rentTo: y.creator.publicKey })]); say("CLOSE by a stranger", c.ok, c.code);
  for (let i = 0; i < 3; i++) { w.warp(2n); w.post(x, PRICE); w.crank(x); }
  const q = await exit(w, x, a); send(w, q.ixs, a).must(); expect(leg(w, a, x.market)).toBeUndefined();
});
void Keypair; void PublicKey; void LeanClient; void companionsFromManifest; void deploymentFromManifest; void companions; void rc;
