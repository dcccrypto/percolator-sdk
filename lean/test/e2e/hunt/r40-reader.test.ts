/** Rows by a reader who had not seen the work, for README's sentences, on both kinds of market. Each title says what the programs do. `LEAN_ROWS_RED=1` leaves out or changes the step that a closing row rests on: then it has to fail. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAccount } from "@solana/spl-token";
import { PRICE, U, buy, companions, kinds, other, po, sides, stale, world } from "./r40-kit.js";
import { failed, setUp, still } from "./r7-kit.js";
import { jump } from "./jump.js";
import { ORDERS_DIR, haveOrders, type Launched } from "../launch-world.js";
import { CompanionClient, LeanClient, MktOff, companionsFromManifest, deploymentFromManifest, sendIxs, signersOf } from "../../../src/index.js";
afterEach(() => { vi.unstubAllGlobals(); });
const RED = process.env.LEAN_ROWS_RED === "1", { orderErrorText, feedRelay } = companions;
type W = Awaited<ReturnType<typeof world>>;
const fast = async <T>(a: W, p: () => Promise<T>) => { const c = setInterval(() => a.w.warp(4n), 200); try { return await p(); } finally { clearInterval(c); } };
const off = (long: boolean, tenths: bigint) => (PRICE * (long ? 1000n - tenths : 1000n + tenths)) / 1000n;
/** the wish is settled until one fill lands */
const landing = async (a: W, px = PRICE) => { for (let i = 0; i < 12; i++) { a.post(px); if ((await a.settle()).ok) return true; } return false; };
const free = async (a: W, account = a.t.account, address = a.mine.seat, wallet = a.s.wallet) => { const { amount } = await po.seatWithdrawable(a.conn, { pool: a.pool, portfolio: account, address }); a.w.send(po.seatWithdraw(a.pool, { ...(await a.client.vaultAccounts()), wallet: wallet.publicKey, portfolio: account, holds: true, dest: a.w.tokenAccount(wallet.publicKey), tokenProgram: TOKEN_PROGRAM_ID, amount }), [wallet]).must(); };

describe.skipIf(!haveOrders).each(kinds)("README, %s market, the reader's rows", (kind) => {
  const user = kind === "user", most = (U * (user ? 9n : 14n)) / 10n;
  it("the owner's wish can be taken back after the same time on both kinds: the first whole second after 20", async () => {
    const a = await world(kind, true), from = a.w.time; a.ask().must(); while (a.w.time - from <= (RED ? 30n : 20n)) { expect(a.drop().code).toBe(1052); a.w.warp(1n); } a.drop().must();
  });
  for (const [who, long] of sides) for (const [why, o] of [["the price was past `worst`", { worst: long ? PRICE * 2n : 1n, flat: false, px: PRICE }], ["the pool holds nothing and the price was 12 % away", { worst: undefined, flat: true, px: off(long, 120n) }]] as const)
    it(`${who}: a fill landed and closed nothing (${why}): the wish is over, step 2 lands at each of the next 40 prices and never closes; only step 1 again does`, async () => {
      const a = await world(kind, long, o.flat); a.ask(o.worst === undefined ? {} : { worst: o.worst }).must(); expect(await landing(a, o.px)).toBe(true); expect(a.t.size()).toBe(buy.qty); expect((await a.t.seat()).asked).toBe(false);
      if (RED) a.ask().must(); const said = new Set<unknown>(); for (let i = 0; i < 40; i++) { a.post(); const r = await a.settle(); said.add(r.ok ? "landed" : r.code); } expect([...said]).toEqual(["landed"]); expect(a.t.size()).toBe(buy.qty); expect(a.drop().code).toBe(1042);
      a.ask().must(); expect(await a.until(30)).toBe(0n);
    });
  for (const [who, long] of sides) it(`${who}: the four steps with sendIxs, as a program sends them (one transaction holds both \`fresh\` and the fill)`, async () => {
    const a = await world(kind, long), post = still(a.s), k = a.pool, step = (...ixs: Parameters<typeof signersOf>[0]) => sendIxs(a.conn, a.s.wallet, ixs); if (!RED) await step(po.askClose(k, { ...a.mine, qty: po.ALL, worst: long ? (PRICE * 95n) / 100n : (PRICE * 105n) / 100n }));
    let landed = 0; for (let i = 0; i < 30 && a.t.size(); i++) { post(a.x, PRICE, 5n); await step(po.fresh(k, a.t.account), po.fresh(k, k.lpPortfolio), po.settleClose(k, { seat: a.mine.seat, portfolio: a.t.account, relayCfg: k.feedProof!.relayCfg, price: k.feedProof!.feed })).then(() => landed++, () => 0); } expect(landed).toBe(1); expect(await a.client.getPositions(a.t.account)).toEqual([]);
  }, 60_000);
  for (const [who, long] of sides) it(`${who}, steps 1 to 4 as README had them until round 9 (not \`asked\`: 1 again; \`asked\`: 2 at the next price, or dropClose): it closes after a missed worst, a far price and a long silence`, async () => {
    const a = await world(kind, long, true); a.ask({ worst: long ? PRICE * 2n : 1n }).must(); let n = 0;
    for (; n < 200 && a.t.size(); n++) { if (n === 20) a.w.warp(300n); a.post(n < 12 ? off(long, 120n) : PRICE); await a.settle(); if (!a.t.size()) break; if (!(await a.t.seat()).asked) { if (!RED) a.ask().must(); } else if (n >= 12) a.drop(); }
    expect(a.t.size()).toBe(0n);
  });
  for (const [who, long] of sides) it(`${who}: the feed goes on but nobody has cranked for maxStaleness: step 2 is refused at each price (106), and buildExit would end the market; one crank by anybody, with calls of the package, and it closes`, async () => {
    const a = await world(kind, long), px = off(long, 3n), k = a.pool, proof = k.feedProof!, relay = a.addons.programs.feedRelay!; stale(a); a.ask().must(); const said = new Set<unknown>();
    const crank = () => a.w.send([po.look(k), feedRelay.crank(relay, { cfg: proof.relayCfg, market: k.market, source: proof.feed, relayPda: feedRelay.deriveRelayPda(relay, proof.relayCfg)[0], percolator: k.percolator, pool: k })]);
    if (RED) { a.post(px); crank().must(); } for (let i = 0; i < 10; i++) { a.post(px); const r = await a.settle(); said.add(r.ok ? "landed" : r.code); } expect([...said]).toEqual([1052, 106]); expect(a.t.size()).toBe(buy.qty); expect((await a.exit()).steps.map((s) => s.op)).toContain("windDown");
    a.post(px); crank().must(); a.w.warp(60n); a.drop().must(); a.ask().must(); expect(await a.until(30, px)).toBe(0n); expect((await a.client.getMarket("COIN")).market.statusName).toBe("Active");
  });
  for (const [who, long] of sides) it(`${who}: \`look\` and \`crank\` as README writes them move the market's price towards the feed's, and the seat that loses by it pays at once`, async () => {
    const a = await world(kind, long), k = a.pool, { market } = await a.client.getMarket("COIN"), eq = async () => (await a.client.getHealth(a.t.account)).equity, was = await eq(), mark = a.w.mark(a.x);
    a.post(off(long, RED ? -30n : 30n), 60n); a.w.send([po.look(k), feedRelay.crank(a.addons.programs.feedRelay!, { cfg: k.feedProof!.relayCfg, market: k.market, source: k.feedProof!.feed, relayPda: market.oracleAuth, percolator: k.percolator, pool: k })]).must();
    expect(a.w.mark(a.x) < mark).toBe(long); expect(await eq()).toBeLessThan(was);
  });
  for (const [who, long] of sides) it(`${who}: how far a price may be: 7 % away, the pool holding nothing, closes on a user's market only; with the pool on the other side it closes on both`, async () => {
    for (const flat of [true, false]) { const a = await world(kind, long, flat); a.ask().must(); expect(await landing(a, off(long, !RED ? 70n : user ? 120n : 40n))).toBe(true); expect(a.t.size()).toBe(flat && !user ? buy.qty : 0n); }
  });
  for (const [who, long] of sides) it(`${who}: a pool that holds no position but is owed a gain: \`fresh\` for it may be left out`, async () => {
    const a = await world(kind, long); for (let i = 0; i < 12; i++) a.w.tick(a.x, off(long, 30n), 4n); await other(a.s, !long, buy.qty); expect(a.w.portfolio(a.pool.lpPortfolio).legs.map((l) => l.sideName)).toEqual(["flat"]); expect(await a.client.getPositions(a.pool.lpPortfolio)).toEqual([]);
    if (!RED) a.ask().must(); expect(await a.until(30, a.w.mark(a.x))).toBe(0n);
  });
  for (const [who, long] of sides) it(`${who}: a wish left behind when the market ends still holds the money after buildExit, until dropClose`, async () => {
    const a = await world(kind, long); if (!RED) a.ask().must(); stale(a); a.w.send((await a.exit()).ixs).must(); expect(a.t.size()).toBe(0n); expect((await a.take(U)).code).toBe(1042); a.drop().must(); (await a.take(U)).must();
  });
  it("buildExit does not take out a seat that has lost more than it has: Core refuses it (107)", async () => {
    const a = await world(kind, true, false, most); await free(a); if (!RED) jump(a.s, PRICE / 2n); stale(a); expect(a.w.send((await a.exit()).ixs).code).toBe(107); expect(a.t.size()).toBe(most);
  });
  for (const [who, long] of sides) it(`${who}, worth no contract: neither an order nor a wish closes it, buildExit clears it, and the market goes on`, async () => {
    const a = await world(kind, long), d = a.w.data(a.x.market); if (!RED) for (const at of [MktOff.oiLong, MktOff.oiShort]) d.writeBigUInt64LE(0n, at); a.w.setData(a.x.market, a.pool.percolator, d); a.w.tick(a.x, PRICE); expect((await a.client.getPositions(a.t.account)).map((p) => p.closeSize)).toEqual([0n]);
    a.s.desk.price = a.w.mark(a.x); expect(await fast(a, () => a.order({ buys: !long, qty: po.ALL, reduceOnly: true }))).toEqual({ filled: false, code: 1023 }); a.ask().must(); expect(await a.until(12)).toBe(buy.qty);
    a.w.send((await a.exit()).ixs).must(); expect(a.t.size()).toBe(0n); expect(a.w.market(a.x.market).statusName).toBe("Active");
  }, 90_000);
  for (const [who, long] of sides) it(`${who} under closeLine: closeUnder closes it while the pool holds the other side; if the pool holds nothing only a user's market does, on a public feed Core's takeover is left. \`state\` says "healthy" on a user's market`, async () => {
    for (const flat of [false, true]) {
      const a = await world(kind, long, flat, most); await free(a); const line = (await a.client.getLiquidationPrice(a.t.account, "COIN", po.closeLine))!; jump(a.s, (line * (long !== RED ? 997n : 1003n)) / 1000n); expect((await a.client.getHealth(a.t.account)).state).toBe(user ? "healthy" : "takeover");
      a.w.send([po.closeUnder(a.pool, { relayCfg: a.pool.feedProof!.relayCfg, source: a.pool.feedProof!.feed, seats: [{ seat: a.mine.seat, portfolio: a.t.account }] })]).must(); expect(a.t.size()).toBe(flat && !user ? most : 0n);
    }
  });
  for (const [who, long] of sides) for (const [alone, buffer] of [[true, 0n], [false, 0n], [true, 3_000n], [false, 3_000n]] as const) it(`${who}: an account on the other side goes broke, ${alone ? "it was all of that side" : "others are left on that side"}, the buffer pool holds ${buffer} USDC: ${!buffer ? "the market ENDS, nothing is cut" : alone ? "the position is cut to nothing, and buildExit clears it" : "the position is cut"}`, async () => {
    const a = await world(kind, long), o = await other(a.s, !long, most, 100n); if (!alone) await other(a.s, !long, most, 2_000n); await free(a, o.account, (await o.seat()).address, o.wallet);
    if (buffer) { const r = Keypair.generate(); a.w.send(await a.client.poolDeposit({ market: a.x.market, kind: "buffer", amount: buffer * U, owner: a.s.me, sourceToken: a.w.tokenAccount(a.s.me, buffer * U), receipt: r.publicKey }), [a.s.wallet, r]).must(); }
    const p = a.w.portfolio(o.account), way = ((p.capital + p.totalLockedMm) * U) / most; if (!RED) jump(a.s, ((long ? PRICE + way : PRICE - way) * (long ? 1002n : 998n)) / 1000n); a.w.send(await a.client.liquidate({ portfolio: o.account })).must();
    const [q] = await a.client.getPositions(a.t.account), m = a.w.market(a.x.market); if (!buffer) return expect([m.statusName, q.size]).toEqual(["WindDown", buy.qty]); expect(m.statusName).toBe("Active"); if (!alone) { expect(q.size).toBeLessThan(buy.qty); return expect(q.size).toBeGreaterThan(0n); }
    expect(q.closeSize).toBe(0n); a.w.send((await a.exit()).ixs).must(); expect(a.t.size()).toBe(0n);
  });
  for (const [who, long] of sides) it(`${who}: a large order pays at most costBps over the servers' price; Core's fee is of the worth at the MARKET's price; a close pays no fee, also where the pool takes the position over`, async () => {
    const a = await world(kind), big = 60n * U, cost = a.pool.riskCfg.spreadBps + a.pool.riskCfg.utilMaxBps, { market: m } = await a.client.getMarket("COIN"), eq = async () => (await a.client.getHealth(a.t.account)).equity;
    a.w.send(await a.client.deposit({ portfolio: a.t.account, depositor: a.s.me, sourceToken: a.w.tokenAccount(a.s.me, 9_000n * U), amount: 9_000n * U }), [a.s.wallet]).must(); const was = await eq(), px = off(!long, 9n); a.s.desk.price = px; const r = await a.order({ buys: long, qty: big }); if (!r.filled) throw new Error(`${r.code}`);
    expect(long ? r.px - px : px - r.px).toBeLessThanOrEqual((px * cost) / 10_000n + 1n); const mark = a.w.mark(a.x), gap = ((long ? r.px - mark : mark - r.px) * big) / U, fee = was - (await eq()) - gap, due = (m.tradeFeeBps * big * mark) / U / 10_000n; expect(fee).toBeGreaterThanOrEqual(due); expect(fee).toBeLessThan(due + 3n);
    const b = await world(kind, long, true, U / 2n), had = (await b.client.getHealth(b.t.account)).equity; b.s.desk.price = b.w.mark(b.x); expect(await b.order({ buys: !long, qty: po.ALL, reduceOnly: true })).toMatchObject({ filled: true, px: b.w.mark(b.x) }); expect((await b.client.getHealth(b.t.account)).equity).toBe(had);
  });
  for (const [who, long] of sides) it(`${who}: an opening whose limit cannot be met does not fill (the pool's part is not in it)`, async () => {
    const a = await world(kind); a.s.desk.price = a.w.mark(a.x); expect(await fast(a, () => a.order({ buys: long, worst: a.w.mark(a.x) }))).toEqual({ filled: false, code: 1049 }); expect(a.t.size()).toBe(0n);
  }, 90_000);
  for (const [who, long] of sides) it(`${who}, closed, its gain still owed: a place without a position. Free money goes out also with \`holds: false\`; the seat cannot be given back (119) until who owes it is refreshed`, async () => {
    const a = await world(kind, long), o = await other(a.s, !long, buy.qty * 4n); for (let i = 0; i < 12; i++) a.w.tick(a.x, off(!long, 30n), 4n); a.s.desk.price = a.w.mark(a.x); expect(await a.order({ buys: !long, qty: po.ALL, reduceOnly: true })).toMatchObject({ filled: true });
    expect(await a.client.getPositions(a.t.account)).toEqual([]); expect(a.places()).toBe(true); const { amount } = await po.seatWithdrawable(a.conn, await a.found()); (await a.take(amount, false)).must(); expect(a.w.send([po.closeSeat(a.pool, { wallet: a.s.me, portfolio: a.t.account })], [a.s.wallet]).code).toBe(119);
    a.w.send([po.fresh(a.pool, o.account)]).must(); a.w.send([po.fresh(a.pool, a.t.account)]).must(); const rest = (await po.seatWithdrawable(a.conn, await a.found())).amount; expect(rest).toBeGreaterThan(0n); (await a.take(rest)).must(); a.w.send([po.closeSeat(a.pool, { wallet: a.s.me, portfolio: a.t.account })], [a.s.wallet]).must();
  });
  it("the kind of a public market's row is null while its feed is silent and once it ends; a user's market keeps its kind", async () => {
    const a = await world(kind, true), row = async () => (await a.addons.findMarketRecord(a.x.market)).map((r) => r.kind), then = user ? "user" : null; expect(await row()).toEqual([kind]); a.w.warp(200n); expect(await row()).toEqual([then]); stale(a); a.w.send((await a.exit()).ixs).must(); expect(await row()).toEqual([then]);
  });
  it("`send` answers \"asked\" and \"key\" by itself, no server has said it; too little money or too large for the pool: orderErrorText has no sentence", async () => {
    const a = await world(kind, true), orders = () => a.s.desk.got.filter((g) => g.m.t === "order").length, n = orders(); expect(await a.order({ key: Keypair.generate() })).toEqual({ filled: false, code: "key" }); a.ask().must(); expect(await a.order({ buys: false, qty: po.ALL, reduceOnly: true })).toEqual({ filled: false, code: "asked" }); expect(orders()).toBe(n);
    const b = await world(kind), o = await fast(b, () => b.order({ qty: 10n * U })); expect(o).toEqual({ filled: false, code: 107 }); expect(orderErrorText(107)).toBeNull(); expect(orderErrorText(1025)).toBeNull();
  }, 90_000);
  it("askClose and its like give ONE instruction: sendIxs and signersOf want a list", async () => {
    const a = await world(kind, true), ix = po.askClose(a.pool, { ...a.mine, qty: po.ALL }); expect(Array.isArray(ix)).toBe(false); expect(await failed(sendIxs(a.conn, a.s.wallet, ix as never))).toMatch(/iterable/); expect(() => signersOf(ix as never)).toThrow(/iterable/); expect(signersOf([ix]).map(String)).toEqual([a.s.me.toBase58()]);
  });
  it("a plain web3.js read over the same connection can be older than the transaction, the package's own cannot", async () => {
    const a = await world(kind), c = a.conn as never as { getAccountInfo(k: unknown): Promise<unknown> }, old = await c.getAccountInfo(a.s.ata), real = c.getAccountInfo.bind(c); let lag = 1;
    await sendIxs(a.conn, a.s.wallet, po.seatWithdraw(a.pool, { ...(await a.client.vaultAccounts()), wallet: a.s.me, portfolio: a.t.account, holds: false, dest: a.s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount: U })); c.getAccountInfo = async (k) => (lag-- > 0 ? old : real(k)); expect((await getAccount(a.conn, a.s.ata)).amount).toBe(0n); expect(a.w.tokens(a.s.ata)).toBe(U);
  });
  it("the key given with newSeatIxs is at place 0, and setKey at place 0 takes it away", async () => {
    const a = await world(kind), p = Keypair.generate(), w2 = Keypair.generate(), k = [0, 1].map(() => Keypair.generate().publicKey), at = { wallet: w2.publicKey, keyEnd: 99_999n }, keys = async () => (await po.readSeat(a.conn, a.pool, w2.publicKey))!.keys.map((q) => [q.place, k.findIndex((x) => x.equals(q.key))]); a.w.fund(w2.publicKey);
    a.w.send(po.newSeatIxs(a.pool, { ...at, portfolio: p.publicKey, key: k[0] }), [w2, p]).must(); expect(await keys()).toEqual([[0, 0]]); a.w.send([po.setKey(a.pool, { ...at, place: 0, key: k[1] })], [w2]).must(); expect(await keys()).toEqual([[0, 1]]);
  });
  it("the buffer pool of a market whose pool takes signed orders: a wallet without a seat puts in, asks, waits, takes, closes", async () => {
    const s = setUp(kind), c = new LeanClient(s.conn, deploymentFromManifest(s.manifest)), r = Keypair.generate(), at = { receipt: r.publicKey, owner: s.me }, q = await c.previewPoolDeposit({ market: s.x.market, kind: "buffer", amount: 5n * U }); s.w.send(await c.poolDeposit({ ...q, owner: s.me, sourceToken: s.ata, receipt: r.publicKey }), [s.wallet, r]).must();
    s.w.send(await c.poolRequestWithdraw(at), [s.wallet]).must(); const { worth, request, cooldownUntil, pool } = await c.getStake(r.publicKey); expect(request!.unlockSlot).toBeGreaterThan(pool.slot); expect(cooldownUntil).toBeGreaterThan(pool.slot); s.w.warp(request!.unlockSlot - s.w.slot);
    const d = s.w.data(s.x.market), before = s.w.tokens(s.ata); d.writeBigUInt64LE((s.w.market(s.x.market).buffer * 9n) / 10n, MktOff.buffer); s.w.setData(s.x.market, s.w.programs.percolator, d); // a loss of a tenth
    s.w.send(await c.poolWithdraw({ ...at, destToken: s.ata }), [s.wallet]).must(); const got = s.w.tokens(s.ata) - before; expect(got).toBeLessThan(worth); expect(got).toBeGreaterThan((worth * 89n) / 100n); s.w.send(await c.poolClose(at), [s.wallet]).must(); expect(await c.findStakes({ owner: s.me })).toEqual([]);
  });
});
it.skipIf(!haveOrders)("one wallet with a seat in each of a network's two dexes: findSeats gives both, each LeanClient reads only its own, and a CompanionClient of the other manifest finds no pool", async () => {
  let v!: Launched, dex = "", launcherCfg = ""; const s = setUp("user", ORDERS_DIR, (w) => { v = w.verified(); dex = w.dex.publicKey.toBase58(); launcherCfg = w.lcfg.publicKey.toBase58(); }), mk = (m: unknown) => ({ core: new LeanClient(s.conn, deploymentFromManifest(m)), addons: new CompanionClient(s.conn, companionsFromManifest(m)) });
  const A = mk({ ...s.manifest, singletons: { ...s.manifest.singletons, dex, launcherCfg }, markets: { V: { market: v.market.toBase58(), marketId: v.id.toString() } } }), B = mk(s.manifest);
  for (const [k, c] of [[v, A], [s.x, B]] as const) { const p = Keypair.generate(); s.w.send(po.newSeatIxs((await c.addons.getRiskPool(k.market, c.core.coreKeys))!, { wallet: s.me, portfolio: p.publicKey }), [s.wallet, p]).must(); }
  const seats = await po.findSeats(s.conn, B.addons.programs.riskController!, s.me); expect(seats).toHaveLength(2); expect((await Promise.all(seats.map((q) => failed(B.core.getPositions(q.portfolio))))).filter((x) => /belongs to another dex/.test(x))).toHaveLength(1); expect(await B.addons.getRiskPool(v.market, A.core.coreKeys)).toBeNull();
});
it.skipIf(!haveOrders)("a market of the Launcher whose creator stopped after LaunchMarket has no buffer pool yet", async () => {
  let h!: Launched; const s = setUp("user", ORDERS_DIR, (w) => { h = w.userMarket({ relay: false }); }), c = new LeanClient(s.conn, deploymentFromManifest(s.manifest)); expect(await failed(c.previewPoolDeposit({ market: h.market, kind: "buffer", amount: 5n * U }))).toMatch(/account not found/);
});
it.skipIf(!haveOrders)("a users' market has no pool, an empty one, or is ending: a deposit throws where there is none or it is ending, and nothing is sent; an empty one takes it", async () => {
  let h!: Launched; const s = setUp("user", ORDERS_DIR, (w) => { h = w.userMarket({ relay: false }); }), c = new LeanClient(s.conn, deploymentFromManifest(s.manifest)), n = s.sent.length, put = (market: PublicKey) => { const r = Keypair.generate(); return c.poolDeposit({ market, kind: "buffer", amount: 5n * U, owner: s.me, sourceToken: s.ata, receipt: r.publicKey }).then((ixs) => s.w.send(ixs, [s.wallet, r])); };
  expect(await failed(c.getPool({ market: h.market, kind: "buffer" }))).toMatch(/account not found/); expect(await failed(put(h.market))).toMatch(/account not found/);
  const at = { market: s.x.market, kind: "buffer" } as const; expect((await c.getPool(at)).pool.totalShares).toBe(0n); (await put(s.x.market)).must(); expect((await c.getPool(at)).pool.totalShares).toBe(5n * U);
  s.w.warp(s.w.market(s.x.market).maxStaleness + 10n); s.w.send(c.startWindDown({ market: s.x.market })).must(); expect(await failed(put(s.x.market))).toMatch(/market is ending/); expect(await failed(c.previewPoolDeposit({ ...at, amount: 5n * U }))).toMatch(/market is ending/); expect(s.sent.length).toBe(n);
});
