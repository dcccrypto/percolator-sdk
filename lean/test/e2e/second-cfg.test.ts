/**
 * Two launcher cfgs on one dex that differ in one number: where the creator's 68 % of the trading fees goes. A: 20 % protocol, 12 % loss buffer, 68 % creator
 * (the deployment's). B: 20 % protocol, 80 % loss buffer, 0 % creator. On the compiled programs (LEAN_ORDERS_ELF_DIR), from the launch to the closed market;
 * and what a creator, a trader and a stranger can not gain from B.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PRICE, U } from "./world.js";
import { LaunchWorld, ORDERS_DIR, haveOrders, type Launched } from "./launch-world.js";
import {
  MODULE_INS_RECEIPT_SIZE, PORTFOLIO_SIZE, closeMarket, companions, createProgramAccount, depositCollateral, insDeposit, insRequestWithdraw, insWithdraw, parseInsPool, parseModuleInsReceipt,
  resolveMarket, startWindDown,
} from "../../src/index.js";
import { deriveRelayRoot } from "../../src/companions/feedrelay.js";
import { LAUNCHER_CFG_SIZE, FEED_REGISTRY_SIZE, deriveBufferPool, deriveSplitPda, distribute, initLauncher, parseLauncherCfg, parseMarketRecord } from "../../src/companions/launcher.js";
import { fastFill } from "../../src/companions/orders.js";
import { lpWithdraw } from "../../src/companions/risk.js";
import { readMarketCreator } from "../../src/companions/risk-read.js";

const { poolOrders: po, CompanionClient } = companions;
const COOL = 150n, DELAY = 4_500n, BPS = 10_000n;
const LERR = { cfgMismatch: 904, nothingAccrued: 909, notAuthorized: 919 };

/** a cfg like the world's own in everything but the split */
function cfgWith(w: LaunchWorld, split: { protocolBps: bigint; bufferBps: bigint }, o: { launcher?: PublicKey; authority?: Keypair; protocolOwner?: PublicKey } = {}) {
  const launcher = o.launcher ?? w.addons.launcher, authority = o.authority ?? w.admin, base = parseLauncherCfg(w.data(w.lcfg.publicKey)), cfg = Keypair.generate(), registry = Keypair.generate();
  const sent = w.send([w.fresh(cfg, launcher, LAUNCHER_CFG_SIZE), w.fresh(registry, launcher, FEED_REGISTRY_SIZE), initLauncher(launcher, {
    cfg: cfg.publicKey, percolator: base.percolator, dex: base.dex, protocolOwner: o.protocolOwner ?? base.protocolOwner, insuranceModule: base.insuranceModule, oracleAdapter: base.oracleAdapter, ...split,
    minTradeFeeBps: base.minTradeFeeBps, bufCooldown: base.bufCooldown, bufDelay: base.bufDelay, feedOwners: base.feedOwners, authority: authority.publicKey, registry: registry.publicKey, feedRelay: base.feedRelay, pythPushProg: base.pythPushProg,
  })], [cfg, registry, authority]);
  return { cfg, registry, sent };
}
/** the world with a market under each cfg; both have $50 of their creator in the loss buffer */
function world(bufferOfCreator = 50n * U) {
  const w = new LaunchWorld(undefined, ORDERS_DIR), a = w.userMarket(), A = w.lcfg, { cfg: B, sent } = cfgWith(w, { protocolBps: 2_000n, bufferBps: 8_000n });
  sent.must(); w.lcfg = B;
  const b = w.userMarket(); w.lcfg = A;
  const [ha, hb] = [a, b].map((x) => (bufferOfCreator > 0n ? cover(w, x, x.creator, bufferOfCreator) : null));
  return { w, A: A.publicKey, B: B.publicKey, a, b, ha, hb };
}
/** the numbers of a run, one line each (PROOF_OUT=file) */
const say = (x: unknown) => { if (process.env.PROOF_OUT) appendFileSync(process.env.PROOF_OUT, `${JSON.stringify(x, (_, v) => (typeof v === "bigint" ? `${v}` : v))}\n`); };
const vaultOf = (w: LaunchWorld) => ({ dex: w.dex.publicKey, mint: w.mint.publicKey, vault: w.vault });
const poolOf = (w: LaunchWorld, x: Launched) => deriveBufferPool(w.programs.insuranceModule, x.market, COOL, DELAY)[0];
/** money into the loss buffer, as the app's launch does it */
function cover(w: LaunchWorld, x: Launched, who: Keypair, amount: bigint) {
  const receipt = Keypair.generate(), token = w.tokenAccount(who.publicKey, amount), m = w.programs.insuranceModule, at = { ...vaultOf(w), pool: poolOf(w, x), receipt: receipt.publicKey, owner: who.publicKey, market: x.market, percolatorProgram: w.programs.percolator };
  w.send([w.fresh(receipt, m, MODULE_INS_RECEIPT_SIZE), insDeposit(m, { ...at, sourceToken: token, amount, minShares: 1n, freshReceipt: true })], [receipt, who]).must();
  const shares = parseModuleInsReceipt(w.data(receipt.publicKey)).shares;
  return {
    shares, token, ask: () => w.send([insRequestWithdraw(m, { pool: at.pool, receipt: receipt.publicKey, owner: who.publicKey, market: x.market, shares })], [who]),
    leave: () => w.send([insWithdraw(m, { ...at, destToken: token, shares, minPayout: 1n, poolKind: 1 })], [who]),
    /** what the shares are worth now */ worth: () => (w.market(x.market).buffer * shares) / parseInsPool(w.data(at.pool)).totalShares,
  };
}
async function sit(w: LaunchWorld, x: Launched, money = 5_000n * U, wallet = Keypair.generate()) {
  const portfolio = Keypair.generate(), key = Keypair.generate(), pool = x.keys; w.fund(wallet.publicKey);
  const tokens = w.tokenAccount(wallet.publicKey, money);
  w.send([
    ...po.prepareSeatIxs(pool, { wallet: wallet.publicKey, payer: wallet.publicKey, lamports: w.rent(po.SEAT_SIZE) }),
    createProgramAccount({ payer: wallet.publicKey, account: portfolio.publicKey, programId: pool.percolator, space: PORTFOLIO_SIZE, lamports: w.rent(PORTFOLIO_SIZE) }),
    po.openSeat(pool, { wallet: wallet.publicKey, portfolio: portfolio.publicKey, key: key.publicKey, keyEnd: 1_000_000n }), po.seatRecord(pool, { payer: wallet.publicKey, portfolio: portfolio.publicKey }),
    depositCollateral(pool.percolator, { ...vaultOf(w), portfolio: portfolio.publicKey, depositor: wallet.publicKey, sourceToken: tokens, amount: money }),
  ], [wallet, portfolio]).must();
  return { wallet, portfolio: portfolio.publicKey, key, tokens, money, address: po.deriveSeat(pool.program, pool.cfg, wallet.publicKey)[0], seat: async () => (await po.readSeat(w.connection(), pool, wallet.publicKey))! };
}
type Sat = Awaited<ReturnType<typeof sit>>;
const fresh = (w: LaunchWorld, x: Launched, t: Sat) => [t.portfolio, x.keys.lpPortfolio].filter((k) => w.portfolio(k).legs.length).map((k) => po.fresh(x.keys, k));
async function fill(w: LaunchWorld, x: Launched, t: Sat, buys: boolean, qty: bigint) {
  w.tick(x, PRICE);
  const s = await t.seat(), servers = w.pushers.slice(0, 2), order = { seat: s.address, seq: s.seq, qty, worst: buys ? (PRICE * 105n) / 100n : (PRICE * 95n) / 100n, buys, madeSlot: w.slot, lastSlot: w.slot + 25n };
  const tx = new Transaction({ feePayer: w.payer.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(po.signOrderIx(t.key, order), ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...fresh(w, x, t),
    fastFill(x.keys, { seat: s.address, portfolio: t.portfolio, relayCfg: x.relayCfg, relayRoot: deriveRelayRoot(w.addons.feedRelay)[0], pusherSet: w.set.publicKey, source: x.source, quotes: servers.map((k, i) => ({ keyIdx: i, key: k.publicKey, price: PRICE })), capUsd: 1_000_000n * U, seenSlot: w.slot, time: Number(w.time) }));
  tx.sign(w.payer, ...servers); return w.sendSigned(tx);
}
/** the close without price servers, then the money home and the seat closed */
async function leave(w: LaunchWorld, x: Launched, t: Sat) {
  w.send([po.askClose(x.keys, { seat: t.address, signer: t.key.publicKey, qty: po.ALL })], [t.key]).must(); w.tick(x, PRICE, 32n);
  w.send([...fresh(w, x, t), po.settleClose(x.keys, { seat: t.address, portfolio: t.portfolio, relayCfg: x.relayCfg, price: x.source })]).must();
  w.send(po.seatWithdraw(x.keys, { wallet: t.wallet.publicKey, portfolio: t.portfolio, holds: false, dest: t.tokens, mint: w.mint.publicKey, vault: w.vault, tokenProgram: TOKEN_PROGRAM_ID, amount: w.portfolio(t.portfolio).capital }), [t.wallet]).must();
  w.send([po.closeSeat(x.keys, { wallet: t.wallet.publicKey, portfolio: t.portfolio })], [t.wallet]).must();
  return w.tokens(t.tokens);
}
/** token accounts of one market's payouts; `pay` is sent by the world's payer, who has no role in it */
function payout(w: LaunchWorld, x: Launched, cfg: PublicKey, o: { launcher?: PublicKey } = {}) {
  const lp = o.launcher ?? w.addons.launcher, [split] = deriveSplitPda(lp, x.record), protocolTok = w.tokenAccount(w.protocol.publicKey), creatorTok = w.tokenAccount(x.creator.publicKey), bufTok = w.tokenAccount(split);
  const ix = (over: Partial<Parameters<typeof distribute>[1]> = {}) => distribute(lp, { cfg, record: x.record, percolator: w.programs.percolator, dex: w.dex.publicKey, market: x.market, splitPda: split, mint: w.mint.publicKey, dexVault: w.vault, protocolTok, creatorTok, tokenProgram: TOKEN_PROGRAM_ID, bufTok, bufPool: poolOf(w, x), ...over });
  const now = () => ({ protocol: w.tokens(protocolTok), creator: w.tokens(creatorTok), buffer: w.market(x.market).buffer, vault: w.tokens(w.vault), waits: w.market(x.market).rewardAccrued, rec: parseMarketRecord(w.data(x.record)) });
  return { ix, now, protocolTok, creatorTok, bufTok, pay: () => w.send([ix()]) };
}
/** one payout, checked to the atom against floor(fees x bps); returns what each got */
function exact(w: LaunchWorld, p: ReturnType<typeof payout>, split: { protocolBps: bigint; bufferBps: bigint }, toBuffer = true) {
  const x = p.now(), fees = x.waits; p.pay().must(); const y = p.now();
  const want = { protocol: (fees * split.protocolBps) / BPS + (toBuffer ? 0n : (fees * split.bufferBps) / BPS), buffer: toBuffer ? (fees * split.bufferBps) / BPS : 0n };
  const got = { protocol: y.protocol - x.protocol, buffer: y.buffer - x.buffer, creator: y.creator - x.creator };
  expect(got).toEqual({ ...want, creator: fees - (fees * split.protocolBps) / BPS - (fees * split.bufferBps) / BPS });
  expect(got.protocol + got.buffer + got.creator).toBe(fees);
  expect([y.waits, x.vault - y.vault, w.tokens(p.bufTok)]).toEqual([0n, got.protocol + got.creator, 0n]); // the buffer's part never leaves the vault for good
  expect([y.rec.cumProtocol - x.rec.cumProtocol, y.rec.cumBuffer - x.rec.cumBuffer, y.rec.cumCreator - x.rec.cumCreator, y.rec.distributions - x.rec.distributions]).toEqual([got.protocol, got.buffer, got.creator, 1n]);
  return { fees, ...got };
}
const SPLIT = { A: { protocolBps: 2_000n, bufferBps: 1_200n }, B: { protocolBps: 2_000n, bufferBps: 8_000n } };

describe.skipIf(!haveOrders)("a second launcher cfg on the same dex", () => {
  it("launch, open, trade, payouts to the atom, close, end: beside a market of the first cfg, with the same trades", async () => {
    const { w, A, B, a, b, ha, hb } = world(), out: Record<string, unknown> = {};
    const [ca, cb] = [A, B].map((k) => parseLauncherCfg(w.data(k)));
    expect({ ...cb, bufferBps: 0n, feedRegistry: null }).toEqual({ ...ca, bufferBps: 0n, feedRegistry: null }); // one number, and a registry of its own (no user market reads it)
    expect([ca.marketCount, cb.marketCount]).toEqual([1n, 1n]);
    for (const [name, x, cfg, hold] of [["A", a, A, ha!], ["B", b, B, hb!]] as const) {
      const rec = parseMarketRecord(w.data(x.record)), split = SPLIT[name], p = payout(w, x, cfg);
      expect([rec.cfg.toBase58(), rec.protocolBps, rec.bufferBps]).toEqual([cfg.toBase58(), split.protocolBps, split.bufferBps]);
      expect(p.pay().code).toBe(LERR.nothingAccrued);
      const t = await sit(w, x), rows = [];
      for (const [buys, qty] of [[true, 10n * U], [true, 1_234_567n], [false, 7_000_003n], [true, 1n * U + 1n], [true, 3n * U + 333_333n]] as const) {
        (await fill(w, x, t, buys, qty)).must();
        if (w.market(x.market).rewardAccrued > 0n) rows.push(exact(w, p, split));
      }
      expect(rows.length).toBeGreaterThanOrEqual(4);
      const back = await leave(w, x, t), capital = w.portfolio(x.keys.lpPortfolio).capital;
      if (w.market(x.market).rewardAccrued > 0n) rows.push(exact(w, p, split));
      // the creator leaves: the buffer with what it earned, the market ends, the liquidity goes home, the market closes and gives its rent back
      const worth = hold.worth(); hold.ask().must(); w.warp(DELAY + 1n); hold.leave().must(); expect(w.tokens(hold.token)).toBe(worth);
      const home = w.tokenAccount(x.creator.publicKey), core = w.programs.percolator;
      w.send([lpWithdraw(x.keys.program, { cfg: x.keys.cfg, percolator: core, dex: w.dex.publicKey, lpPortfolio: x.keys.lpPortfolio, rcPda: x.keys.rcPda, lpAuth: x.creator.publicKey, destTok: home, mint: w.mint.publicKey, vault: w.vault, tokenProgram: TOKEN_PROGRAM_ID, market: x.market, amount: w.portfolio(x.keys.lpPortfolio).capital })], [x.creator]).must();
      w.warp(w.market(x.market).maxStaleness + 10n);
      w.send([startWindDown(core, { market: x.market }), resolveMarket(core, { market: x.market })]).must();
      const last = w.market(x.market).rewardAccrued > 0n ? exact(w, p, split, false) : null, left = w.market(x.market);
      out[name] = { rows, back, capital, worth, home: w.tokens(home), last, left: { buffer: left.buffer, insurance: left.insurance, waits: left.rewardAccrued } };
      const end = w.send([closeMarket(core, { market: x.market, rentTo: x.creator.publicKey })]); (out[name] as Record<string, unknown>).closeCode = end.code;
      (out[name] as Record<string, unknown>).closed = !w.exists(x.market);
    }
    say(out);
    const [ra, rb] = [out.A, out.B] as { rows: { fees: bigint }[]; back: bigint; capital: bigint }[];
    expect(rb.rows.map((r) => r.fees)).toEqual(ra.rows.map((r) => r.fees)); // the split changes nothing for the trader and the pool
    expect([rb.back, rb.capital]).toEqual([ra.back, ra.capital]);
    const ends = [out.A, out.B].map((o) => { const { closed, closeCode } = o as { closed: boolean; closeCode: number | null }; return { closed, closeCode }; });
    expect(ends[1]).toEqual(ends[0]); // the shares that nobody owns keep about 0.001 USDC in a buffer that was used: such a market ends and its account stays, under either cfg
  });

  it("fees that still wait when the market has ended: the buffer's part goes to the protocol; an account whose buffer was never used closes", async () => {
    const { w, A, B, a, b } = world(0n), got: Record<string, unknown> = {}, core = w.programs.percolator;
    for (const [name, x, cfg, split] of [["A", a, A, SPLIT.A], ["B", b, B, SPLIT.B]] as const) {
      const p = payout(w, x, cfg), t = await sit(w, x); (await fill(w, x, t, true, 10n * U)).must(); await leave(w, x, t);
      w.warp(w.market(x.market).maxStaleness + 10n); w.send([startWindDown(core, { market: x.market }), resolveMarket(core, { market: x.market })]).must();
      got[name] = exact(w, p, split, false);
      w.send([closeMarket(core, { market: x.market, rentTo: x.creator.publicKey })]).must(); expect(w.exists(x.market)).toBe(false);
    }
    say(got); expect((got.B as { creator: bigint }).creator).toBeLessThanOrEqual(1n);
  });

  it("the last fees reach a used buffer while the market winds down, and no longer when it has ended", async () => {
    for (const ended of [false, true]) {
      const { w, B, b } = world(), core = w.programs.percolator, p = payout(w, b, B), t = await sit(w, b); (await fill(w, b, t, true, 10n * U)).must(); await leave(w, b, t);
      w.warp(w.market(b.market).maxStaleness + 10n); w.send([startWindDown(core, { market: b.market }), ...(ended ? [resolveMarket(core, { market: b.market })] : [])]).must();
      exact(w, p, SPLIT.B, !ended);
    }
  });

  it("no depositor in the buffer: its 80 % go to the protocol, and the creator gets nothing", async () => {
    const { w, A, B, a, b } = world(0n);
    for (const [x, cfg, split] of [[a, A, SPLIT.A], [b, B, SPLIT.B]] as const) { const t = await sit(w, x); (await fill(w, x, t, true, 10n * U)).must(); exact(w, payout(w, x, cfg), split, false); }
  });

  it("a market pays by its own record: naming the other cfg is refused both ways", async () => {
    const { w, A, B, a, b } = world();
    for (const [x, own, other] of [[a, A, B], [b, B, A]] as const) {
      const t = await sit(w, x); (await fill(w, x, t, true, 10n * U)).must();
      expect(payout(w, x, other).pay().code).toBe(LERR.cfgMismatch); payout(w, x, own).pay().must();
    }
    const q = payout(w, b, B); (await fill(w, b, await sit(w, b), true, 5n * U)).must();
    const thief = w.tokenAccount(Keypair.generate().publicKey);
    for (const over of [{ protocolTok: thief }, { creatorTok: thief }, { bufTok: thief }, { bufPool: poolOf(w, a) }, { record: a.record }, { market: a.market }]) expect(w.send([q.ix(over)]).ok, Object.keys(over)[0]).toBe(false);
  });

  it("only our upgrade authority makes a cfg; a stranger's launcher and its cfg are not ours to any reader", async () => {
    const { w, A, B, b } = world(), stranger = Keypair.generate(); w.fund(stranger.publicKey);
    expect(cfgWith(w, { protocolBps: 0n, bufferBps: 0n }, { authority: stranger }).sent.code).toBe(LERR.notAuthorized);
    // the same program at an address of the stranger's, with a cfg that says it is ours in every field but the split
    const theirs = w.load(join(ORDERS_DIR, "launcher.so")), { cfg, sent } = cfgWith(w, { protocolBps: 0n, bufferBps: 0n }, { launcher: theirs }); sent.must();
    const ours = w.addons.launcher, lcfg = w.lcfg; w.addons.launcher = theirs; w.lcfg = cfg;
    const x = w.userMarket(); w.addons.launcher = ours; w.lcfg = lcfg;
    const conn = w.connection(), core = { core: w.programs.percolator, dex: w.dex.publicKey, launcherProgram: ours };
    const reader = (launcherCfgs: PublicKey[]) => new CompanionClient(conn, { programs: w.addons, launcherCfgs });
    for (const cfgs of [[A], [A, B], [A, B, cfg.publicKey]]) {
      expect(await reader(cfgs).findMarketRecord(x.market)).toEqual([]);
      expect(await readMarketCreator(conn, { ...core, launcherCfgs: cfgs, market: x.market })).toBeNull();
    }
    // a market of B is ours exactly when the deployment names B
    const kind = async (cfgs: PublicKey[]) => (await reader(cfgs).findMarketRecord(b.market)).map((r) => [r.kind, r.why]);
    expect(await kind([A, B])).toEqual([["user", null]]);
    expect(await kind([A])).toEqual([[null, "the record's launcher cfg is not one of this deployment"]]);
    expect(await readMarketCreator(conn, { ...core, launcherCfgs: [A], market: b.market })).toBeNull();
    expect((await readMarketCreator(conn, { ...core, launcherCfgs: [A, B], market: b.market }))!.creator.equals(b.creator.publicKey)).toBe(true);
  });

  it("who owns nearly all of the buffer and trades with himself loses, under both cfgs", async () => {
    const { w, A, B, a, b } = world(), out: string[] = [];
    for (const [name, x, cfg] of [["A", a, A], ["B", b, B]] as const) {
      const me = Keypair.generate(); w.fund(me.publicKey);
      const h = cover(w, x, me, 50_000n * U), put = h.worth(), t = await sit(w, x, 20_000n * U, me), p = payout(w, x, cfg);
      for (let i = 0; i < 4; i++) (await fill(w, x, t, i % 2 === 0, 40n * U)).must();
      const fees = w.market(x.market).rewardAccrued; p.pay().must();
      const back = await leave(w, x, t), gain = h.worth() - put, cost = t.money - back;
      out.push(`${name}: fees ${fees}, back through the buffer ${gain}, cost of the trades ${cost}`);
      expect(gain).toBeGreaterThan(0n); expect(gain).toBeLessThan(cost);
    }
    say(out);
  });

  it("a stranger who pays into the buffer just before a payout shares in it by size, and stays 30 minutes", async () => {
    const { w, A, B, a, b, ha, hb } = world(), out: string[] = [];
    for (const [name, x, cfg, own] of [["A", a, A, ha!], ["B", b, B, hb!]] as const) {
      const t = await sit(w, x), me = Keypair.generate(); w.fund(me.publicKey); (await fill(w, x, t, true, 20n * U)).must();
      const fees = w.market(x.market).rewardAccrued, h = cover(w, x, me, 950n * U), was = [h.worth(), own.worth()]; payout(w, x, cfg).pay().must();
      const got = [h.worth() - was[0], own.worth() - was[1]]; out.push(`${name}: fees ${fees}, the stranger ${got[0]}, the creator's own deposit ${got[1]}`);
      expect(got[0] + got[1]).toBeLessThanOrEqual((fees * SPLIT[name].bufferBps) / BPS);
      w.warp(COOL + 1n); h.ask().must(); w.warp(DELAY - 2n); expect(h.leave().ok).toBe(false); w.warp(3n); h.leave().must();
    }
    say(out);
  });
});
