/**
 * The programs of percolator-lean#103 (controller c40, FeedRelay, PushFeed) and the Launcher of #101, in LEAN_ORDERS_ELF_DIR; the programs before them in LEAN_ADDON_ELF_DIR.
 * Crank names the pool. The market's price waits while the pool is at its stop, and nobody is shut in by that. Records whose fees go in three parts, and in four.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { MktOff, MODULE_INS_RECEIPT_SIZE, CompanionClient, depositBuffer, describeCompanionError, insDeposit, parseInsPool } from "../../../src/index.js";
import { LaunchWorld, haveAddons, haveOrders, ORDERS_DIR, type Launched } from "../launch-world.js";
import { PRICE, U, buy, companions, failed, po, seated, setUp, type S } from "./r7-kit.js";
import { parseRelayRoot, parseRelayCfg, deriveRelayRoot } from "../../../src/companions/feedrelay.js";
import { parseFeed } from "../../../src/companions/pushfeed.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const L = companions.launcher, F = companions.feedRelay, R = companions.riskController;
const at = (pct: bigint) => (PRICE * (100n + pct)) / 100n;

// ---------------------------------------------------------------- fees
const COOL = 150n, DELAY = 4_500n;
const put = (w: LaunchWorld, x: Launched, fees: bigint) => { const d = w.data(x.market); d.writeBigUInt64LE(fees, MktOff.rewardAccrued); w.setData(x.market, w.programs.percolator, d); return fees; };
const pot = (w: LaunchWorld, k: PublicKey) => { const p = w.portfolio(k); return p.capital + p.totalLockedMm; };
const recOf = (w: LaunchWorld, x: Launched) => L.parseMarketRecord(w.data(x.record));
const bufferOf = (w: LaunchWorld, x: Launched) => L.deriveBufferPool(w.programs.insuranceModule, x.market, COOL, DELAY)[0];
/** as an app does it: the two accounts more only for a record with a liquidity part, and the portfolio only when the pool is there */
function payer(w: LaunchWorld, x: Launched, lcfg = w.lcfg.publicKey) {
  const splitPda = L.deriveSplitPda(w.addons.launcher, x.record)[0], protocolTok = w.tokenAccount(w.protocol.publicKey), creatorTok = w.tokenAccount(x.creator.publicKey), bufTok = w.tokenAccount(splitPda);
  const rec = recOf(w, x), cfg = R.deriveRiskCfg(L.parseLauncherCfg(w.data(lcfg)).riskController, x.market, x.creator.publicKey)[0], portfolio = w.exists(cfg) ? R.parseRiskCfg(w.data(cfg)).lpPortfolio : null;
  const ix = L.distribute(w.addons.launcher, { cfg: lcfg, record: x.record, percolator: w.programs.percolator, dex: w.dex.publicKey, market: x.market, splitPda, mint: w.mint.publicKey, dexVault: w.vault, protocolTok, creatorTok,
    tokenProgram: w.data(protocolTok) && TOKEN, bufTok, bufPool: bufferOf(w, x), ...(rec.liquidityBps > 0n && { liquidity: { cfg, portfolio } }) });
  const got = () => ({ protocol: w.tokens(protocolTok), creator: w.tokens(creatorTok) });
  return { ix, got };
}
const TOKEN = new (Keypair.generate().publicKey.constructor as typeof PublicKey)("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
function pays(w: LaunchWorld, x: Launched, fees: bigint, o: { buffer: boolean; pool: boolean; lcfg?: PublicKey }) {
  put(w, x, fees); const p = payer(w, x, o.lcfg), lp = x.keys?.lpPortfolio, was = { pool: lp ? pot(w, lp) : 0n, buffer: w.market(x.market).buffer }; w.send([p.ix]).must();
  const sum = { ...p.got(), buffer: w.market(x.market).buffer - was.buffer, liquidity: (lp ? pot(w, lp) : 0n) - was.pool };
  expect(sum).toEqual(L.feeParts(recOf(w, x), fees, o)); expect(sum.protocol + sum.creator + sum.buffer + sum.liquidity).toBe(fees); expect(w.market(x.market).rewardAccrued).toBe(0n); return { sum, ix: p.ix };
}
function stake(w: LaunchWorld, x: Launched, amount: bigint) {
  const who = Keypair.generate(), receipt = Keypair.generate(), im = w.programs.insuranceModule; w.fund(who.publicKey);
  w.send([w.fresh(receipt, im, MODULE_INS_RECEIPT_SIZE), insDeposit(im, { pool: bufferOf(w, x), receipt: receipt.publicKey, owner: who.publicKey, dex: w.dex.publicKey, market: x.market, mint: w.mint.publicKey, vault: w.vault, percolatorProgram: w.programs.percolator,
    sourceToken: w.tokenAccount(who.publicKey, amount), amount, minShares: 0n, freshReceipt: true })], [receipt, who]).must();
}
const ours = (w: LaunchWorld, x: Launched, market = { key: x.market, data: w.data(x.market) }) => { const k = bufferOf(w, x); return L.isOurBufferPool(L.parseLauncherCfg(w.data(w.lcfg.publicKey)), market, { owner: w.programs.insuranceModule, data: w.data(k) }); };

describe.skipIf(!haveOrders)("Distribute, records of both kinds under the next Launcher", () => {
  it("a record of three parts takes 13 accounts and is paid as before; one of four takes 15, and its pool gets 48 %", () => {
    const w = new LaunchWorld(undefined, ORDERS_DIR), x = w.userMarket(), old = w.lcfg.publicKey, fees = 1_000_003n;
    w.fourParts(); const y = w.userMarket(), cfg = L.parseLauncherCfg(w.data(w.lcfg.publicKey)), before = L.parseLauncherCfg(w.data(old));
    expect([before.liquidityBps, cfg.liquidityBps]).toEqual([0n, L.FEE_SPLIT.liquidityBps]); expect(cfg).toMatchObject(L.FEE_SPLIT); expect(cfg.riskController.equals(w.addons.riskController)).toBe(true);
    expect(recOf(w, x)).toMatchObject({ protocolBps: 2000n, bufferBps: 1200n, liquidityBps: 0n, cumLiquidity: 0n }); expect(recOf(w, y)).toMatchObject({ ...L.FEE_SPLIT, cumLiquidity: 0n });
    const a = pays(w, x, fees, { buffer: false, pool: true, lcfg: old }); expect(a.ix.keys).toHaveLength(13); expect(a.sum).toEqual({ protocol: 200_000n + 120_000n, buffer: 0n, liquidity: 0n, creator: 680_003n });
    const b = pays(w, y, fees, { buffer: false, pool: true }); expect(b.ix.keys).toHaveLength(15); expect(b.sum).toEqual({ protocol: 200_000n, buffer: 0n, liquidity: 640_003n, creator: 160_000n });
    stake(w, x, 100n * U); stake(w, y, 100n * U); expect(parseInsPool(w.data(bufferOf(w, y))).totalShares).toBeGreaterThanOrEqual(L.MIN_POOL_SHARES); expect([ours(w, y), ours(w, y, { key: x.market, data: w.data(x.market) }), ours(w, y, { key: y.market, data: w.data(x.market) })]).toEqual([true, false, false]);
    expect(pays(w, x, fees, { buffer: true, pool: true, lcfg: old }).sum).toEqual({ protocol: 200_000n, buffer: 120_000n, liquidity: 0n, creator: 680_003n });
    expect(pays(w, y, fees, { buffer: true, pool: true }).sum).toEqual({ protocol: 200_000n, buffer: 160_000n, liquidity: 480_003n, creator: 160_000n });
    expect(recOf(w, y)).toMatchObject({ cumLiquidity: 1_120_006n, distributions: 2n });
  });
  it("a record of four parts is refused with 13 accounts, and with 14 as long as its pool is there; before the pool, 14 are right", () => {
    const w = new LaunchWorld(undefined, ORDERS_DIR); w.userMarket(); w.fourParts(); const y = w.userMarket(), z = w.userMarket({ relay: false }); put(w, y, U);
    for (const n of [13, 14]) { const { ix } = payer(w, y); ix.keys = ix.keys.slice(0, n); const r = w.send([ix]); expect(r.ok).toBe(false); expect(r.logs).toMatch(/NotEnoughAccountKeys|insufficient account keys/i); }
    const { ix } = payer(w, y); ix.keys[13] = { ...ix.keys[13], pubkey: Keypair.generate().publicKey }; const no = w.send([ix]); expect(describeCompanionError(no.code!, "launcher")).toMatchObject({ name: "badRiskCfg" });
    const { sum, ix: ix14 } = pays(w, z, U, { buffer: false, pool: false }); expect(ix14.keys).toHaveLength(14); expect(sum.creator).toBe(800_000n);
  });
  it("what reads a market is the same for both: `findMarketRecord`, `getRiskPool`", async () => {
    const w = new LaunchWorld(undefined, ORDERS_DIR); w.userMarket(); const old = w.launchDeployment().launcherCfgs[0], x = w.userMarket(); w.fourParts(); const y = w.userMarket();
    const c = new CompanionClient(w.connection(), { ...w.launchDeployment(), launcherCfgs: [old, w.lcfg.publicKey] }), core = { core: w.programs.percolator, dex: w.dex.publicKey };
    for (const m of [x, y]) { expect(await c.findMarketRecord(m.market)).toMatchObject([{ kind: "user", why: null }]); expect((await c.getRiskPool(m.market, core))!.lpPortfolio.equals(m.keys.lpPortfolio)).toBe(true); }
  });
});
it.skipIf(!haveAddons)("the Launcher of today pays its records out of the same call", () => { const w = new LaunchWorld(), x = w.verified(); expect(L.parseLauncherCfg(w.data(w.lcfg.publicKey))).toMatchObject({ liquidityBps: 0n }); stake(w, x, 100n * U); expect(pays(w, x, 1_000_003n, { buffer: true, pool: true }).ix.keys).toHaveLength(13); });

// ---------------------------------------------------------------- the market's price
type Side = { long: boolean; /** has anybody cranked since there are positions? */ cranked?: boolean };
/** the pool is at its stop: its book says that it has lost all it has */
const stop = (s: S, on = true) => { const d = s.w.data(s.x.keys.cfg); d.writeBigUInt64LE(on ? 40_000n * U : 0n, 392); d.writeBigUInt64LE(s.w.mark(s.x), 400); d.writeBigUInt64LE(s.w.slot, 408); s.w.setData(s.x.keys.cfg, s.x.keys.program, d); };
/** another trader of the same pool */
const other = async (s: S, long: boolean, qty: bigint, money = 900n) => {
  const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const ata = s.w.tokenAccount(me, money * U), u = await seated({ ...s, wallet, me, ata } as S); s.w.send(await s.w.client.deposit({ portfolio: u.account, depositor: me, sourceToken: ata, amount: (money - 100n) * U }), [wallet]).must(); const worst = (s.w.mark(s.x) * (long ? 104n : 96n)) / 100n;
  s.desk.price = s.w.mark(s.x); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, buys: long, qty, worst })).toMatchObject({ filled: true }); return { ...u, me, seatAt: (await po.readSeat(s.conn, s.x.keys, me))!.address };
};
const me = async (o: Side & { qty?: bigint }) => {
  const s = setUp(), t = await seated(s), k = s.x.keys, qty = o.qty ?? U / 10n; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: o.long, qty, worst: at(o.long ? 3n : -3n) })).toMatchObject({ filled: true }); if (o.cranked !== false) s.w.tick(s.x, s.w.mark(s.x) + 100n); // from here on the relay shows that it is a new one
  const address = (await t.seat()).address, step = (worst = o.long ? 1n : 9n * PRICE) => po.closeStep(s.conn, { pool: k, portfolio: t.account, address }, { signer: s.me, worst, feedProof: k.feedProof });
  return { s, t, k, step, address };
};
type Me = Awaited<ReturnType<typeof me>>;
/** what the quickstart does, nobody else sends anything but the pushers' prices: a round every 3 slots. What it sent, by the first byte of the last instruction */
const alone = async ({ s, step }: Me, px: bigint, rounds: number, worst?: bigint) => {
  const ops: string[] = []; for (let i = 0; i < rounds; i++) { s.w.warp(3n); s.w.post(s.x, px); const r = await step(worst); if (r.ixs.length) s.w.send(r.ixs, [s.wallet]).must();
    for (const ixs of [r.crank, r.settle]) if (ixs) { const last = ixs.at(-1)!, sent = s.w.send(ixs); ops.push(`${last.programId.equals(s.w.addons.feedRelay) ? "crank" : `op${last.data[0]}x${ixs.filter((x) => x.data[0] === last.data[0] && x.programId.equals(last.programId)).length}`}${sent.ok ? "" : ` ${sent.code}`}`); } if (!r.open) return { done: true, ops }; } return { done: false, ops };
};
const runs = (ops: string[]) => ops.filter((x, i) => x !== ops[i - 1]);

describe.skipIf(!haveOrders)("Crank under the new relay", () => {
  it("with positions it names the pool: 984 without, and the wrong pool too; an empty market needs none; the root names our controller, once", async () => {
    const s = setUp(), w = s.w, ix = (pool?: { cfg: PublicKey; lpPortfolio: PublicKey }) => [F.crank(w.addons.feedRelay, { cfg: s.x.relayCfg, market: s.x.market, source: s.x.source, relayPda: s.x.relayPda, percolator: w.programs.percolator, pool })];
    w.tick(s.x, PRICE); w.warp(2n); w.post(s.x, PRICE); w.send(ix()).must(); await other(s, true, U / 10n); w.warp(2n); w.post(s.x, PRICE);
    const y = w.userMarket(); for (const pool of [undefined, y.keys, { cfg: s.x.keys.cfg, lpPortfolio: y.keys.lpPortfolio }]) expect(describeCompanionError(w.send(ix(pool)).code!, "feedRelay")).toMatchObject({ code: 984, name: "noPool" });
    expect(ix(s.x.keys)[0].keys).toHaveLength(8); w.send(ix(s.x.keys)).must(); expect(parseRelayRoot(w.data(deriveRelayRoot(w.addons.feedRelay)[0])).control.equals(w.addons.riskController)).toBe(true); expect(w.control().ok).toBe(false);
  });
  it("`paceRoom` and `markWaits` say what the crank does", async () => {
    const { s, k } = await me({ long: true }), w = s.w, lp = () => w.portfolio(k.lpPortfolio), waits = () => po.markWaits(w.data(k.cfg), { maxMoveBps: w.market(s.x.market).maxMoveBps, mark: w.mark(s.x), slot: w.slot, equity: pot(w, k.lpPortfolio), position: -lp().legs[0].rawBasis }); await other(s, true, 10n * U);
    for (const slots of [3n, 20n, 90n]) { w.warp(slots); w.post(s.x, at(30n)); const m = w.mark(s.x), room = F.paceRoom(parseRelayCfg(w.data(s.x.relayCfg)), m, parseFeed(w.data(s.x.source)), w.slot); w.crank(s.x).must(); const step = (m * 90n) / 10_000n; expect(w.mark(s.x) - m).toBe(room < step ? room : step); expect(room).toBeLessThanOrEqual(m / 60n + 1n); }
    expect(waits()).toBeNull(); stop(s); expect(waits()).toBe("up"); const m = w.mark(s.x); w.warp(30n); w.post(s.x, at(30n)); w.crank(s.x).must(); expect(w.mark(s.x)).toBe(m);
  });
});
it.skipIf(!haveAddons)("the relay of today takes the crank with the pool as well", () => { const w = new LaunchWorld(), x = w.verified(), u = w.userMarket(); for (const y of [x, u]) { expect(w.crankIx(y).keys).toHaveLength(8); w.tick(y, PRICE); } });

describe.skipIf(!haveOrders)("closeStep without a keeper and without the servers", () => {
  for (const long of [true, false]) {
    const side = long ? "a long" : "a short", against = long ? at(-15n) : at(15n);
    it(`${side} whose price is out of reach while the market's waits for its pool: \`crank\` closes the pool's winners, all marked first, then goes on, and the close goes through`, async () => {
      const a = await me({ long }), { s, t } = a, others = []; for (let i = 0; i < 8; i++) others.push(await other(s, !long, 3n * U)); stop(s);
      const { done, ops } = await alone(a, against, 90); expect(done, runs(ops).join(" ")).toBe(true); expect(runs(ops).slice(0, 6)).toEqual(["op21x6", "op21x2", "op16x3", "op16x2", ...runs(ops).slice(4, 6)]); expect(runs(ops)).toContain("crank"); expect(runs(ops).at(-1)).toBe("op16x1");
      expect(t.size()).toBe(0n); expect(others.reduce((n, o) => n + o.size(), 0n)).toBe(U / 10n); // as much as this trader held against them: the pool holds nothing then
    });
    it(`${side} who wins while the market's price waits: no crank that changes nothing, the close goes at the market's price`, async () => {
      const a = await me({ long }), { s, t } = a; await other(s, long, 10n * U); stop(s); const m = s.w.mark(s.x); const { done, ops } = await alone(a, long ? at(15n) : at(-15n), 30); expect(done).toBe(true); expect(runs(ops)).toEqual(["op16x1"]); expect(s.w.mark(s.x)).toBe(m); expect(t.size()).toBe(0n);
    });
    it(`${side}, the pool is well, the price is 15 % away: cranks at the mark's own speed, then the close`, async () => {
      const a = await me({ long }), { s } = a; await other(s, !long, U); const { done, ops } = await alone(a, against, 90); expect(done).toBe(true); expect(runs(ops)).toEqual(["crank", "op16x1"]); expect(ops.length).toBeGreaterThan(6);
    });
    it(`${side} past their own worst price, shut in: nobody is closed for that`, async () => { const a = await me({ long }), { s } = a, u = await other(s, !long, 10n * U); stop(s); const { ops } = await alone(a, against, 20, long ? at(-5n) : at(5n)); expect(ops).toEqual([]); expect(u.size()).toBe(10n * U); });
  }
  for (const rich of [true, false]) it(`\`endWait\`: a winner that is broke at the market's price goes last, by closeUnder (Core refreshes it no more: 107); ${rich ? "the buffer pays" : "without a buffer the market ends, and closeStep says what is left"}`, async () => {
    const a = await me({ long: true }), { s, k } = a, w = s.w, u = await other(s, false, 3n * U, 200n), v = await other(s, false, 2n * U), next = () => po.endWait(s.conn, k, k.feedProof!); expect((await next())!.map((x) => x.data[0])).toEqual([21, 21]);
    if (rich) w.send([depositBuffer(w.programs.percolator, { ...(await w.client.vaultAccounts()), market: s.x.market, depositor: w.admin.publicKey, sourceToken: w.tokenAccount(w.admin.publicKey, 5_000n * U), amount: 5_000n * U })], [w.admin]).must();
    for (let i = 0; i < 200 && w.send([po.fresh(k, u.account)]).ok; i++) { w.warp(9n); w.post(s.x, (w.mark(s.x) * 108n) / 100n); w.crank(s.x); stop(s, false); }
    stop(s); expect(w.send([po.fresh(k, u.account), po.closeWinner(k, { seat: u.seatAt, portfolio: u.account })]).code).toBe(107); w.warp(2n); w.post(s.x, PRICE);
    const did: number[] = []; for (let i = 0; i < 5; i++) { const ixs = await next(); if (!ixs) break; did.push(ixs.at(-1)!.data[0]); w.send(ixs).must(); } expect(did).toEqual([21, 16, 22]); expect([u.size(), v.size()]).toEqual([0n, 0n]); expect(await next()).toBeNull();
    expect(w.market(s.x.market).status).toBe(rich ? 0 : 1); if (rich) return; expect(await failed(a.step())).toMatch(/the market is ending: riskExit.buildExit/);
  });
  it("a node that lists no accounts, or fails: closeStep still answers, and says why it cannot help", async () => {
    const a = await me({ long: true }), { s, k, t, address } = a; await other(s, false, 10n * U); stop(s); s.w.warp(3n); s.w.post(s.x, at(-15n)); s.w.send((await a.step()).ixs, [s.wallet]).must(); s.w.warp(3n); expect((await a.step()).crank).toHaveLength(1);
    const ref = { pool: k, portfolio: t.account, address }, how = { signer: s.me, worst: 1n, feedProof: k.feedProof }; expect(await po.closeStep({ getMultipleAccountsInfo: s.conn.getMultipleAccountsInfo.bind(s.conn) }, ref, how)).toEqual({ open: true, forced: false, ixs: [], why: expect.stringMatching(/this node does not list them: ask another node.*no getProgramAccounts/) });
    s.conn.getProgramAccounts = (async () => { throw new Error("no lists here"); }) as never; expect(await a.step()).toEqual({ open: true, forced: false, ixs: [], why: expect.stringContaining("no lists here") });
  });
  it("the pool's close waits for nothing: `settle` is there at once, on a price of up to 150 slots, and lands", async () => {
    const { s, t, k, step, address } = await me({ long: true }), w = s.w; w.warp(5n); w.post(s.x, PRICE); stop(s); w.warp(140n); w.send([po.closeWinner(k, { seat: address, portfolio: t.account })]).must();
    w.warp(10n); w.send((await step()).ixs, [s.wallet]).must(); const last = await step(); expect(last).toMatchObject({ forced: true, ixs: [] }); expect(last.settle).toHaveLength(3); w.warp(1n); expect((await step()).settle).toBeUndefined(); expect(w.send(last.settle!).code).toBe(1052); w.post(s.x, PRICE); w.send((await step()).settle!).must(); expect(t.size()).toBe(0n);
  });
  it("a crank is offered on a price of up to 150 slots, as the relay takes it, though a wish wants one of 60", async () => {
    const { s, step } = await me({ long: true }), w = s.w; w.warp(5n); for (let i = 0; i < 2; i++) { w.warp(5n); w.post(s.x, at(4n)); } w.warp(150n); const r = await step(); expect(r.crank).toHaveLength(2); w.warp(1n); expect((await step()).crank).toBeUndefined(); expect(w.send(r.crank!).ok).toBe(false);
  });
  it("the chain stood still: a price that is young in slots and old in seconds counts for nothing", async () => {
    const { s, step, k, t, address } = await me({ long: true }), w = s.w; w.send((await step()).ixs, [s.wallet]).must(); w.warp(16n); w.post(s.x, PRICE); expect((await step()).settle).toBeDefined(); expect(parseFeed(w.data(s.x.source)).aggTime).toBe(w.time);
    const later = (n: bigint) => { const c = w.svm.getClock(); c.unixTimestamp += n; w.svm.setClock(c); }; later(60n); const last = await step(); expect(last.settle).toBeDefined(); later(1n); expect((await step()).settle).toBeUndefined(); expect(w.send(last.settle!).code).toBe(1052);
    stop(s); w.send([po.closeWinner(k, { seat: address, portfolio: t.account })]).must(); later(89n); expect((await step()).settle).toBeDefined(); later(1n); expect((await step()).settle).toBeUndefined();
  });
  it("ops 16 and 21 with nothing to do land: read the seat, not the transaction", async () => {
    const { s, t, k, address } = await me({ long: true }), w = s.w; w.warp(3n); w.post(s.x, PRICE); w.send([po.closeWinner(k, { seat: address, portfolio: t.account })]).must(); expect(await t.seat()).toMatchObject({ asked: false, forced: false });
    w.send([po.settleClose(k, { seat: address, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]).must(); expect(t.size()).toBeGreaterThan(0n);
  });
  it("the program of the README: servers gone, the pool at its stop, the price 14 % against the user, no keeper: the money comes out", async () => {
    const a = await me({ long: true }), { s, t } = a; await other(s, false, 10n * U); stop(s); s.desk.down = new Set([0, 1, 2]); let i = 0; const c = s.conn as never as { getMultipleAccountsInfo: (...x: unknown[]) => Promise<unknown> }, real = c.getMultipleAccountsInfo.bind(c);
    s.w.tick = (() => s.w.warp(1n)) as never; c.getMultipleAccountsInfo = async (...x) => { if (i++ % 3 === 0) { s.w.warp(12n); s.w.post(s.x, at(-14n)); } return real(...x); };
    expect(await failed(s.go(null))).toBe("it went through"); expect(s.w.exists(t.account)).toBe(false); expect(s.w.tokens(s.ata)).toBeGreaterThan(97n * U);
  }, 60_000);
});
