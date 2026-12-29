/** What README says, sentence by sentence, on the programs and on BOTH kinds of market: one on a public feed, one that our own pushers price. A sentence that is true on one of them only does not stay in README. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { CompanionClient, LeanClient, companionsFromManifest, customErrorCode, deploymentFromManifest, describeCompanionError, explainLeanError, resolveMarket, closeMarket, startWindDown, sendIxs, signersOf } from "../../../src/index.js";
import { haveOrders } from "../launch-world.js";
import { PRICE, U, buy, companions, failed, idOf, po, seated, setUp, still, type S } from "./r7-kit.js";
import { jump } from "./jump.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const { riskExit, orderErrorText } = companions, far = (long: boolean) => (long ? 1n : PRICE * 9n);
const other = async (s: S, long: boolean, qty: bigint) => {
  const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const u = await seated({ ...s, wallet, me, ata: s.w.tokenAccount(me, 200n * U) } as S);
  s.desk.price = s.w.mark(s.x); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, buys: long, qty, worst: long ? PRICE * 2n : 1n })).toMatchObject({ filled: true }); return u;
};
/** a seat with 100 USDC; `long`: and a position of that side, all of it against the pool. `flat`: another user holds the other side, the pool nothing */
const world = async (kind: "verified" | "user", long?: boolean, flat = false) => {
  const s = setUp(kind), { w, x, conn } = s, t = await seated(s), client = new LeanClient(conn, deploymentFromManifest(s.manifest)), addons = new CompanionClient(conn, companionsFromManifest(s.manifest)), pool = (await addons.getRiskPool(x.market, client.coreKeys))!;
  const order = (o: Partial<Parameters<typeof t.servers.send>[1]>) => t.servers.send(conn, { wallet: s.me, key: s.wallet, buys: true, qty: buy.qty, worst: o.buys === false ? 1n : PRICE * 2n, ...o });
  if (long !== undefined) { expect(await order({ buys: long })).toMatchObject({ filled: true }); if (flat) { await other(s, !long, buy.qty); expect(w.portfolio(pool.lpPortfolio).legs.length).toBe(0); } }
  const { address } = await t.seat(), mine = { seat: address, signer: s.me }, { relayCfg, feed: price } = pool.feedProof!;
  const ask = (o: { qty?: bigint; worst?: bigint } = {}) => w.send([po.askClose(pool, { ...mine, qty: po.ALL, worst: far(long ?? true), ...o })], [s.wallet]), drop = () => w.send([po.dropClose(pool, mine)], [s.wallet]);
  /** the fill as a keeper sends it: `fresh` for each account that holds a position, and `settleClose` */
  const settle = () => w.send([...[t.account, pool.lpPortfolio].filter((p) => w.portfolio(p).legs.length).map((p) => po.fresh(pool, p)), po.settleClose(pool, { seat: address, portfolio: t.account, relayCfg, price })]);
  const post = (px = PRICE, slots = 5n) => { w.warp(slots); w.post(x, px); }, holds = () => w.portfolio(t.account).legs.length > 0;
  /** new prices, and the fill sent after each one, until the position is gone or `n` prices have come */
  const until = (n: number, px = PRICE) => { for (let i = 0; i < n && t.size(); i++) { post(px); settle(); } return t.size(); };
  const take = async (amount: bigint, signer = s.wallet) => w.send(po.seatWithdraw(pool, { ...(await client.vaultAccounts()), wallet: signer.publicKey, portfolio: t.account, holds: holds(), dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount }), [signer]);
  const found = async () => (await po.findSeats(conn, addons.programs.riskController!, s.me))[0], signedLong = () => { const l = w.portfolio(t.account).legs.find((y) => y.side !== 0); return l ? (l.sideName === "long" ? l.rawBasis : -l.rawBasis) : 0n; };
  return { s, w, x, t, conn, client, addons, pool, order, mine, ask, drop, settle, post, until, take, found, signedLong, send: (ixs: TransactionInstruction[], ...k: Keypair[]) => w.send(ixs, [s.wallet, ...k]) };
};
const stale = (a: Awaited<ReturnType<typeof world>>) => a.w.warp(a.w.market(a.x.market).maxStaleness + 10n);

describe.skipIf(!haveOrders).each(["verified", "user"] as const)("README on a %s market", (kind) => {
  const sides = [["a long", true], ["a short", false]] as const;
  it("a seat and its first money: one transaction that the wallet and the new account sign; `client.getMarket` and `getRiskPool` say what the market is, `findMarketRecord` its kind", async () => {
    const a = await world(kind), { market } = await a.client.getMarket("COIN"), p = Keypair.generate().publicKey, ixs = [...po.newSeatIxs(a.pool, { wallet: a.s.me, portfolio: p }), ...(await a.client.deposit({ portfolio: p, depositor: a.s.me, sourceToken: a.s.ata, amount: U }))];
    expect(signersOf(ixs).map(String).sort()).toEqual([a.s.me, p].map(String).sort()); expect(market.statusName).toBe("Active"); expect(market.imBps).toBeGreaterThan(market.mmBps); expect(market.maxStaleness).toBeGreaterThan(0n);
    expect(await a.addons.findMarketRecord(a.x.market)).toMatchObject([{ kind, why: null }]); expect(await a.addons.findMarketRecord(Keypair.generate().publicKey)).toEqual([]);
  });
  for (const [who, long] of sides) it(`${who}: the price is at most the pool's part above the servers', closing pays none of it, Core's fee is at most tradeFeeBps; a close goes at the worse one of the two prices`, async () => {
    const a = await world(kind), { riskCfg } = a.pool, cost = riskCfg.spreadBps + riskCfg.utilMaxBps, { market } = await a.client.getMarket("COIN"), sum = () => { const p = a.w.portfolio(a.t.account); return p.capital + p.totalLockedMm; }, was = sum();
    const markPrice = market.markPrice, worst = long ? (markPrice * (10_000n + po.ORDER_GAP) * (10_000n + cost)) / 100_000_000n : (markPrice * (10_000n - po.ORDER_GAP) * (10_000n - cost)) / 100_000_000n;
    const o = await a.order({ buys: long, worst }); if (!o.filled) throw new Error(`${o.code}`); expect(long ? o.px : -o.px).toBeGreaterThan(long ? PRICE : -PRICE); expect(long ? o.px : -o.px).toBeLessThanOrEqual(long ? worst : -worst);
    expect(long ? o.px - PRICE : PRICE - o.px).toBeLessThanOrEqual((PRICE * cost) / 10_000n + 1n);
    const paid = was - sum(), gap = ((long ? o.px - PRICE : PRICE - o.px) * buy.qty) / U; expect(paid).toBeGreaterThanOrEqual(0n); void gap;
    a.w.send([po.fresh(a.pool, a.t.account)]).must(); expect(was - (await a.client.getHealth(a.t.account)).equity).toBeLessThanOrEqual(gap + (market.tradeFeeBps * buy.qty * markPrice) / U / 10_000n + 3n);
    const mark = a.w.mark(a.x); for (const [off, at] of [[-3n, "servers"], [3n, "market"]] as const) { const px = (mark * (1000n + (long ? off : -off))) / 1000n; a.s.desk.price = px; const c = await a.order({ buys: !long, qty: buy.qty / 4n, reduceOnly: true }); if (!c.filled) throw new Error(`${c.code}`); expect([at, c.px]).toEqual([at, at === "servers" ? px : mark]); a.s.desk.price = PRICE; }
  });
  it("only the wallet takes money out: not a trading key, not a stranger. `seatWithdrawable` is what goes out, to the last unit, and is less than `getWithdrawable` says; when nothing is free it says why", async () => {
    const a = await world(kind, true), key = Keypair.generate(), stranger = Keypair.generate(); a.w.fund(key.publicKey); a.w.fund(stranger.publicKey); a.send([po.setKey(a.pool, { wallet: a.s.me, place: 0, key: key.publicKey, keyEnd: a.w.slot + 1_000n })]).must();
    const { amount } = await po.seatWithdrawable(a.conn, await a.found()), core = await a.client.getWithdrawable(a.t.account); expect(amount).toBeGreaterThan(0n); expect(amount).toBeLessThan(core.amount);
    for (const k of [key, stranger]) { const [seat] = PublicKey.findProgramAddressSync([Buffer.from("seat"), a.pool.cfg.toBuffer(), a.s.me.toBuffer()], a.pool.program), ixs = po.seatWithdraw(a.pool, { ...(await a.client.vaultAccounts()), wallet: k.publicKey, portfolio: a.t.account, holds: true, dest: a.s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount: U }); ixs.at(-1)!.keys[1].pubkey = seat; expect(a.w.send(ixs, [k]).ok).toBe(false); }
    expect((await a.take(amount + 1n)).ok).toBe(false); (await a.take(amount)).must(); expect(a.w.tokens(a.s.ata)).toBe(amount); const none = await po.seatWithdrawable(a.conn, await a.found()); expect([none.amount, typeof none.reason]).toEqual([0n, "string"]);
  });
  it("`filled: true` only for a transaction that is on the chain: servers that say it without one are not believed", async () => {
    const a = await world(kind); still(a.s); a.s.desk.odd = (_, m, say) => { if (m.t !== "order") return false; say({ t: "done", id: idOf(m), sig: "tx99", slot: "1", px: "1", qty: "1", exit: false }); return true; };
    const slots = setInterval(() => a.w.warp(4n), 200), o = await a.order({}); clearInterval(slots); expect(o.filled).toBe(false); expect(a.t.size()).toBe(0n);
  }, 90_000);
  for (const [who, long] of sides) it(`${who}: a part closes with a \`qty\`; an order for more than there is, or for ALL, closes it and never turns it round; closed first, the other side opens`, async () => {
    const a = await world(kind, long); expect(await a.order({ buys: !long, qty: buy.qty / 4n, reduceOnly: true })).toMatchObject({ filled: true }); expect(a.t.size()).toBe(buy.qty - buy.qty / 4n);
    const over = await a.order({ buys: !long, qty: buy.qty * 3n, reduceOnly: true }); expect(a.signedLong() === 0n || a.signedLong() > 0n === long).toBe(true); if (!over.filled) expect(await a.order({ buys: !long, qty: po.ALL, reduceOnly: true })).toMatchObject({ filled: true });
    expect(a.t.size()).toBe(0n); expect(await a.order({ buys: !long })).toMatchObject({ filled: true }); expect(a.signedLong()).toBe(long ? -buy.qty : buy.qty);
  });
  it("a key in the browser (WebCrypto) trades until its last slot, and `setKey` takes it away", async () => {
    const a = await world(kind), pair = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair, publicKey = new PublicKey(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
    const key = { publicKey, sign: async (b: Uint8Array) => new Uint8Array(await crypto.subtle.sign("Ed25519", pair.privateKey, b as BufferSource)) }, set = (keyEnd?: bigint) => a.send([po.setKey(a.pool, { wallet: a.s.me, place: 1, ...(keyEnd ? { key: publicKey, keyEnd } : {}) })]).must();
    set(a.w.slot + 200n); expect(await a.order({ key })).toMatchObject({ filled: true }); set(); expect(await a.order({ key, buys: false, qty: po.ALL, reduceOnly: true })).toEqual({ filled: false, code: "key" });
    set(a.w.slot + 5n); a.w.warp(10n); expect(await a.order({ key, buys: false, qty: po.ALL, reduceOnly: true })).toEqual({ filled: false, code: "key" }); expect(a.t.size()).toBe(buy.qty);
  });

  for (const [who, long] of sides) it(`without the servers, ${who}: ask, fill at a new price, read, and the position is gone; a trading key can ask too`, async () => {
    const a = await world(kind, long), key = Keypair.generate(); a.w.fund(key.publicKey); a.s.desk.down.add(0).add(1).add(2); expect(await failed(po.OrderServers.connect(a.s.desk.urls, a.pool, a.s.desk.make))).toMatch(/servers are away/);
    a.send([po.setKey(a.pool, { wallet: a.s.me, place: 0, key: key.publicKey, keyEnd: a.w.slot + 1_000n })]).must(); a.w.send([po.askClose(a.pool, { seat: a.mine.seat, signer: key.publicKey, qty: po.ALL, worst: far(long) })], [key]).must();
    expect(a.until(30)).toBe(0n); expect((await a.t.seat()).asked).toBe(false); expect(await a.client.getPositions(a.t.account)).toEqual([]);
  });
  for (const [who, long] of sides) it(`${who}: a wish never opens and never turns round: one for three times the position leaves nothing or the same side, and in an empty seat nothing opens`, async () => {
    const a = await world(kind, long); a.ask({ qty: buy.qty * 3n }); a.until(30); expect(a.signedLong() === 0n || a.signedLong() > 0n === long).toBe(true); const b = await world(kind); b.ask({ qty: buy.qty }); for (let i = 0; i < 12; i++) { b.post(); b.settle(); } expect(b.t.size()).toBe(0n);
  });
  for (const [who, long] of sides) it(`${who}: a fill that landed does not mean that something was closed: the price was past \`worst\``, async () => {
    const a = await world(kind, long); a.ask({ worst: long ? PRICE * 2n : 1n }).must(); let landed = 0; for (let i = 0; i < 12 && !landed; i++) { a.post(); if (a.settle().ok) landed++; } expect([landed, a.t.size()]).toEqual([1, buy.qty]);
  });
  for (const [who, long] of sides) it(`${who}: no price for long after the wish, and none fills it any more: it still holds up an order and a withdrawal; dropped and asked again, it closes. What is refused changes nothing`, async () => {
    const a = await world(kind, long); a.ask().must(); const wish = await a.t.seat(), early = a.w.data(a.mine.seat); expect(a.drop().ok).toBe(false); expect(a.settle().ok).toBe(false); expect(a.w.data(a.mine.seat).equals(early)).toBe(true);
    a.w.warp(400n); expect(a.until(6)).toBe(buy.qty); const now = await a.t.seat(); expect([now.asked, now.askSlot]).toEqual([true, wish.askSlot]);
    expect(await a.order({ buys: !long, qty: po.ALL, reduceOnly: true })).toEqual({ filled: false, code: "asked" }); expect((await a.take(U)).ok).toBe(false); expect((await po.seatWithdrawable(a.conn, await a.found())).amount).toBe(0n);
    a.drop().must(); (await a.take(U)).must(); a.ask().must(); expect(a.until(30)).toBe(0n);
  });
  it("`fresh` of an account that holds no position is refused, so it is left out: a position against another user, the pool holds nothing, closes without the pool's", async () => {
    const a = await world(kind, true, true); a.ask().must(); expect(a.w.send([po.fresh(a.pool, a.pool.lpPortfolio)]).ok).toBe(false); expect(a.until(30)).toBe(0n);
  });
  it("`feedProof` comes with the pool of getRiskPool, not with that of findSeats", async () => { const a = await world(kind); expect(Object.keys(a.pool.feedProof!)).toEqual(["relayCfg", "feed"]); expect((await a.found()).pool).not.toHaveProperty("feedProof"); });
  for (const [who, long] of sides) it(`${who}: a close can close only a part, or nothing: the pool has too little money for all of it`, async () => {
    const a = await world(kind, long, true), d = a.w.data(a.pool.lpPortfolio), p = a.w.portfolio(a.pool.lpPortfolio); expect(p.capital).toBeGreaterThan(U); const at = d.indexOf(Buffer.from(new BigUint64Array([p.capital]).buffer)); expect(at).toBeGreaterThan(0); d.writeBigUInt64LE(U, at); a.w.setData(a.pool.lpPortfolio, a.pool.percolator, d);
    a.ask().must(); expect(a.until(12)).toBeGreaterThan(0n);
  });

  it("findSeats finds the seat of a market that was closed, and its money comes out without a price server", async () => {
    const a = await world(kind), core = a.pool.percolator, market = a.x.market; stale(a); a.w.send([startWindDown(core, { market }), resolveMarket(core, { market }), closeMarket(core, { market, rentTo: a.x.creator.publicKey })]).must(); a.s.desk.down.add(0).add(1).add(2);
    const seat = await a.found(); expect(seat).toMatchObject({ address: a.mine.seat, portfolio: a.t.account }); const { amount } = await po.seatWithdrawable(a.conn, seat); expect(amount).toBe(100n * U);
    a.w.send(po.seatWithdraw(seat.pool, { ...(await a.client.vaultAccounts()), wallet: a.s.me, portfolio: seat.portfolio, holds: false, dest: a.s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount }), [a.s.wallet]).must(); expect(a.w.tokens(a.s.ata)).toBe(100n * U);
  });
  for (const [who, long] of sides) it(`${who}, nobody has priced the market for more than maxStaleness: buildExit winds it down and says so in its steps (not before that); a gain that is owed comes with claimResolved, then seatWithdraw`, async () => {
    const a = await world(kind, long), out = (holderPortfolio = a.t.account, holderOwner = a.mine.seat) => riskExit.buildExit(a.conn, { ...a.pool, holderPortfolio, holderOwner });
    expect(await failed(out())).toMatch(/signed orders only/); for (let i = 0; i < 12; i++) a.w.tick(a.x, (PRICE * (long ? 104n : 96n)) / 100n, 4n); const gain = a.w.mark(a.x) - PRICE; expect(long ? gain : -gain).toBeGreaterThan(0n);
    stale(a); const e = await out(); expect(e.steps.map((y) => y.op)).toContain("windDown"); a.w.send(e.ixs).must(); expect((await a.client.getMarket("COIN")).market.statusName).toBe("WindDown"); expect(a.t.size()).toBe(0n);
    const had = (await po.seatWithdrawable(a.conn, await a.found())).amount; a.w.send((await out(a.pool.lpPortfolio, a.x.creator.publicKey)).ixs).must(); a.w.send(a.client.resolveMarket({ market: a.x.market })).must(); expect((await a.client.getMarket("COIN")).market.statusName).toBe("Resolved");
    a.w.send(await a.client.claimResolved({ portfolio: a.t.account, market: a.x.market })).must(); const { amount } = await po.seatWithdrawable(a.conn, await a.found()); expect(amount).toBeGreaterThan(had); (await a.take(amount)).must(); a.send([po.closeSeat(a.pool, { wallet: a.s.me, portfolio: a.t.account })]).must(); expect(await a.found()).toBeUndefined();
  }, 90_000);
  for (const [who, long] of sides) it(`${who}: \`getLiquidationPrice\` with \`closeLine\` is where anybody may close the seat: short of it nothing happens, past it the position goes; a deposit moves it away`, async () => {
    const a = await world(kind), big = (U * (kind === "user" ? 9n : 14n)) / 10n; expect(await a.order({ buys: long, qty: big })).toMatchObject({ filled: true }); const { amount } = await po.seatWithdrawable(a.conn, await a.found()); (await a.take(amount)).must();
    const line = (await a.client.getLiquidationPrice(a.t.account, "COIN", po.closeLine))!, h = await a.client.getHealth(a.t.account), [p] = await a.client.getPositions(a.t.account); expect([p.side, p.size]).toEqual([long ? "long" : "short", big]); expect(h.equity).toBeGreaterThan(h.maintenanceMargin); expect(h.free).toBeGreaterThanOrEqual(0n); expect(typeof h.state).toBe("string"); expect(p.notional).toBeGreaterThan(0n);
    const under = () => a.w.send([po.closeUnder(a.pool, { relayCfg: a.pool.feedProof!.relayCfg, source: a.pool.feedProof!.feed, seats: [{ seat: a.mine.seat, portfolio: a.t.account }] })]).must(), at = (tenths: bigint) => (line * (1000n + (long ? tenths : -tenths))) / 1000n;
    jump(a.s, at(4n)); under(); expect(a.t.size()).toBe(big); jump(a.s, at(-4n)); a.w.send(await a.client.deposit({ portfolio: a.t.account, depositor: a.s.me, sourceToken: a.s.ata, amount: U * 5n }), [a.s.wallet]).must(); under(); expect(a.t.size()).toBe(big);
    const next = (await a.client.getLiquidationPrice(a.t.account, "COIN", po.closeLine))!; expect(long ? next < line : next > line).toBe(true); jump(a.s, (next * (long ? 996n : 1004n)) / 1000n); under(); expect(a.t.size()).toBe(0n);
  });
  it("priceGate and buildTrade throw for a pool of signed orders; a wallet's own account throws exactly where the dex is closed", async () => {
    const a = await world(kind), feedProof = a.pool.feedProof!, closed = (await a.client.getDex()).closed; expect(closed).toBe(kind === "user"); expect(await failed(riskExit.priceGate(a.conn, { ...a.pool, feedProof }))).toMatch(/signed orders only/);
    expect(await failed(riskExit.buildTrade(a.conn, { ...a.pool, takerPortfolio: a.t.account, takerOwner: a.mine.seat, buys: true, qty: U }))).toMatch(/signed orders only/);
    const own = await failed(a.client.createPortfolio({ owner: a.s.me, portfolio: Keypair.generate().publicKey })); if (closed) { expect(own).toMatch(/closed/); expect(await failed(a.client.takeover({ loser: a.pool.lpPortfolio, takerPortfolio: a.t.account, taker: a.s.me, market: a.x.market, contracts: 1n }))).toMatch(/not on this dex/); } else expect(own).toBe("it went through");
  });
  it("what a refusal says: customErrorCode, describeCompanionError, orderErrorText for the pool's, explainLeanError for Core's; and a manifest that names another market's id does not read", async () => {
    const a = await world(kind, true); a.ask().must(); const e = await sendIxs(a.conn, a.s.wallet, [po.dropClose(a.pool, a.mine)]).then(() => null, (x: unknown) => x), no = customErrorCode(e)!; expect(no).toBe(1052); expect(describeCompanionError(no)!.name).toBe("notYet"); expect(orderErrorText(no)).toMatch(/\w+ \w+/);
    expect(orderErrorText("worst")).toMatch(/price/); expect(orderErrorText(1)).toBeNull(); expect(customErrorCode(new Error("no number"))).toBeNull(); expect(describeCompanionError(1)).toBeNull();
    const core = await sendIxs(a.conn, a.s.wallet, [startWindDown(a.pool.percolator, { market: a.x.market })]).then(() => null, (x: unknown) => x), { line } = explainLeanError({}, null, core); expect(line).toMatch(new RegExp(`\\(${customErrorCode(core)}\\)`)); expect(line).not.toMatch(/custom \d/);
    const wrong = { ...a.s.manifest, markets: { COIN: { market: a.x.market.toBase58(), marketId: "999" } } }; expect(await failed(new LeanClient(a.conn, deploymentFromManifest(wrong)).getMarket("COIN"))).not.toBe("it went through");
  });
  it("which price fills a wish is not the same on both: one that comes 60 slots after it, with no other before, fills it on a user's market only", async () => {
    const a = await world(kind, true); a.ask().must(); a.post(PRICE, 60n); a.settle(); expect(a.t.size()).toBe(kind === "user" ? 0n : buy.qty);
  });
});
