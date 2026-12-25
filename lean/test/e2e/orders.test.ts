/**
 * Pools that take signed orders, on the compiled programs (LEAN_ORDERS_ELF_DIR): a trader's seat from the first signature to closing it, one fill with
 * two price keys, the close without price servers, and what the builders of the older pools say here.
 */
import { describe, expect, it } from "vitest";
import { ComputeBudgetProgram, Keypair, Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { U, PRICE } from "./world.js";
import { LaunchWorld, haveOrders, ORDERS_DIR, type Launched } from "./launch-world.js";
import { PORTFOLIO_SIZE, companions, createProgramAccount, depositCollateral } from "../../src/index.js";
import { deriveRelayRoot } from "../../src/companions/feedrelay.js";
import { fastFill } from "../../src/companions/orders.js"; // the price servers' instruction: not offered by the package

const { poolOrders: po, riskController: rc, riskExit, orderErrorText } = companions;
const KINDS = ["verified", "user"] as const;
const KEY_END = 1_000_000n;

/** one wallet signature (and the new portfolio's): seat, portfolio, record, trading key, money */
async function sit(w: LaunchWorld, x: Launched, money = 5_000n * U) {
  const wallet = Keypair.generate(), portfolio = Keypair.generate(), key = Keypair.generate(), pool = x.keys;
  w.fund(wallet.publicKey);
  const tokens = w.tokenAccount(wallet.publicKey, money);
  expect(await po.readSeat(w.connection(), pool, wallet.publicKey)).toBeNull();
  w.send([
    ...po.prepareSeatIxs(pool, { wallet: wallet.publicKey, payer: wallet.publicKey, lamports: w.rent(po.SEAT_SIZE) }),
    createProgramAccount({ payer: wallet.publicKey, account: portfolio.publicKey, programId: pool.percolator, space: PORTFOLIO_SIZE, lamports: w.rent(PORTFOLIO_SIZE) }),
    po.openSeat(pool, { wallet: wallet.publicKey, portfolio: portfolio.publicKey, key: key.publicKey, keyEnd: KEY_END }),
    po.seatRecord(pool, { payer: wallet.publicKey, portfolio: portfolio.publicKey }),
    depositCollateral(pool.percolator, { dex: pool.dex, mint: w.mint.publicKey, vault: w.vault, portfolio: portfolio.publicKey, depositor: wallet.publicKey, sourceToken: tokens, amount: money }),
  ], [wallet, portfolio]).must();
  const seat = async () => (await po.readSeat(w.connection(), pool, wallet.publicKey))!;
  return { wallet, portfolio: portfolio.publicKey, key, tokens, money, seat, address: po.deriveSeat(pool.program, pool.cfg, wallet.publicKey)[0] };
}
type Sat = Awaited<ReturnType<typeof sit>>;
const leg = (w: LaunchWorld, t: Sat, x: Launched) => w.portfolio(t.portfolio).legs.find((l) => l.market.equals(x.market) && l.side !== 0);
const fresh = (w: LaunchWorld, x: Launched, t: Sat) => [t.portfolio, x.keys.lpPortfolio].filter((k) => w.portfolio(k).legs.length).map((k) => po.fresh(x.keys, k));
/** what two price servers send: the signed order first, then their fill with both prices */
async function fill(w: LaunchWorld, x: Launched, t: Sat, o: { buys: boolean; qty: bigint; reduceOnly?: boolean; price?: bigint }) {
  const s = await t.seat(), price = o.price ?? PRICE, servers = w.pushers.slice(0, 2);
  const order: companions.poolOrders.Order = { seat: s.address, seq: s.seq, qty: o.qty, worst: o.buys ? (price * 102n) / 100n : (price * 98n) / 100n, buys: o.buys, reduceOnly: o.reduceOnly, madeSlot: w.slot, lastSlot: w.slot + 25n };
  // the order has to be the first instruction of the transaction, before the compute budget, so `w.send` (which puts that first) cannot send a fill
  const tx = new Transaction({ feePayer: w.payer.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(
    po.signOrderIx(t.key, order), ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...fresh(w, x, t),
    fastFill(x.keys, { seat: s.address, portfolio: t.portfolio, relayCfg: x.relayCfg, relayRoot: deriveRelayRoot(w.addons.feedRelay)[0], pusherSet: w.set.publicKey, source: x.source,
      quotes: servers.map((k, i) => ({ keyIdx: i, key: k.publicKey, price })), capUsd: 1_000_000n * U, seenSlot: w.slot, time: Number(w.time) }));
  tx.sign(w.payer, ...servers);
  return w.sendSigned(tx);
}
const exitOf = (w: LaunchWorld, x: Launched, t: Sat, qty?: bigint) => riskExit.buildExit(w.connection(), { ...x.keys, holderPortfolio: t.portfolio, holderOwner: t.address }, qty);
const takeOut = (w: LaunchWorld, x: Launched, t: Sat, amount: bigint) => w.send(po.seatWithdraw(x.keys, {
  wallet: t.wallet.publicKey, portfolio: t.portfolio, holds: !!leg(w, t, x), dest: t.tokens, mint: w.mint.publicKey, vault: w.vault, tokenProgram: TOKEN_PROGRAM_ID, amount,
}), [t.wallet]);

describe.skipIf(!haveOrders)("a pool that takes signed orders", () => {
  const world = (kind: (typeof KINDS)[number]) => { const w = new LaunchWorld(undefined, ORDERS_DIR), x = kind === "verified" ? w.verified() : w.userMarket(); return { w, x }; };

  for (const kind of KINDS) it(`${kind}: seat, deposit, a fill with two price keys, keys, asks, withdraw, close`, async () => {
    const { w, x } = world(kind);
    expect(rc.parseRiskCfg(w.data(x.keys.cfg)).version).toBe(rc.RC_CFG_ORDERS);
    const t = await sit(w, x), s = await t.seat();
    expect(s).toMatchObject({ asked: false, portfolio: t.portfolio, wallet: t.wallet.publicKey, rcfg: x.keys.cfg, address: t.address });
    expect(s.keys).toEqual([{ place: 0, key: t.key.publicKey, end: KEY_END }]);
    expect(po.mayTrade(s, t.key.publicKey, s.slot)).toBe(true);
    expect(w.portfolio(t.portfolio).capital).toBe(t.money);

    const opened = await fill(w, x, t, { buys: true, qty: 10n * U });
    opened.must();
    expect(po.fillEvent(opened.logs.split("\n"))).toMatchObject({ seq: s.seq, qty: 10n * U, exit: false });
    expect(leg(w, t, x)).toMatchObject({ sideName: "long", rawBasis: 10n * U });
    expect((await t.seat()).seq).toBe(s.seq + 1n);

    // the builders of the older pools say no, in words
    const conn = w.connection(), trade = { ...x.keys, takerPortfolio: t.portfolio, takerOwner: t.address, buys: true, qty: U, limitPx: rc.NO_LIMIT as companions.riskController.LimitPx };
    await expect(riskExit.buildTrade(conn, trade)).rejects.toThrow("this pool takes signed orders only: companions.poolOrders");
    await expect(riskExit.priceGate(conn, { ...x.keys, feedProof: x.keys.feedProof! })).rejects.toThrow(/signed orders only/);
    for (const qty of [undefined, U]) await expect(exitOf(w, x, t, qty)).rejects.toThrow(/signed orders only.*askClose/);

    // a part of the money goes out while the position is open
    takeOut(w, x, t, 1_000n * U).must();
    expect(w.tokens(t.tokens)).toBe(1_000n * U);

    // a close asked on chain holds other orders back; after 20 s it can be dropped
    const ask = () => w.send([po.askClose(x.keys, { seat: t.address, signer: t.key.publicKey, qty: po.ALL })], [t.key]).must();
    const drop = () => w.send([po.dropClose(x.keys, { seat: t.address, signer: t.key.publicKey })], [t.key]);
    ask();
    expect(await t.seat()).toMatchObject({ asked: true, askQty: po.ALL, askWorst: 0n });
    expect((await fill(w, x, t, { buys: true, qty: U })).code).toBe(po.OERR.busy);
    expect(drop().code).toBe(po.OERR.notYet);
    w.warp(60n);
    drop().must();
    expect((await t.seat()).asked).toBe(false);

    // the other device key is set and removed; without a key only the wallet trades
    const other = Keypair.generate(), setKey = (place: number, key?: Keypair) => w.send([po.setKey(x.keys, { wallet: t.wallet.publicKey, place, key: key?.publicKey, keyEnd: key ? KEY_END : 0n })], [t.wallet]).must();
    setKey(1, other);
    expect((await t.seat()).keys.map((k) => k.place)).toEqual([0, 1]);
    setKey(1); setKey(0);
    expect((await t.seat()).keys).toEqual([]);
    w.tick(x, PRICE);
    const refused = await fill(w, x, t, { buys: true, qty: U });
    expect(refused.code).toBe(po.OERR.notTrader);
    expect(orderErrorText(refused.code!)).toMatch(/Sign once with your wallet/);
    setKey(0, t.key);

    // all resting numbers are ended at once
    const before = (await t.seat()).restBase;
    w.send([po.cancelResting(x.keys, { seat: t.address, signer: t.key.publicKey, restBase: before, which: "all" })], [t.key]).must();
    expect((await t.seat()).restBase).toBe(before + 64n);

    // the close without price servers: anybody settles it at the first price after the wish
    ask();
    w.tick(x, PRICE, 32n); // 12 s: the first price after ASK_DELAY
    w.send([...fresh(w, x, t), po.settleClose(x.keys, { seat: t.address, portfolio: t.portfolio, relayCfg: x.relayCfg, price: x.source })]).must();
    expect(leg(w, t, x)).toBeUndefined();
    expect((await t.seat()).asked).toBe(false);
    expect((await exitOf(w, x, t)).ixs).toEqual([]);

    const left = w.portfolio(t.portfolio).capital, had = w.tokens(t.tokens);
    takeOut(w, x, t, left).must();
    expect(w.tokens(t.tokens)).toBe(had + left);
    w.send([po.closeSeat(x.keys, { wallet: t.wallet.publicKey, portfolio: t.portfolio })], [t.wallet]).must();
    expect(await po.readSeat(conn, x.keys, t.wallet.publicKey)).toBeNull();
    expect(w.exists(t.portfolio)).toBe(false);
  });

  for (const kind of KINDS) it(`${kind}: on a price that is too old buildExit still takes a seat out, through Core and with no signature of the seat`, async () => {
    const { w, x } = world(kind), t = await sit(w, x);
    (await fill(w, x, t, { buys: true, qty: 10n * U })).must();
    w.warp(w.market(x.market).maxStaleness + 10n);
    await expect(exitOf(w, x, t, U)).rejects.toThrow(/too old/);
    const exit = await exitOf(w, x, t);
    expect(exit.steps.map((s) => s.op)).toEqual(["windDown", "refresh", "clear", "syncRec"]);
    w.send(exit.ixs).must();
    expect(leg(w, t, x)).toBeUndefined();
    takeOut(w, x, t, w.portfolio(t.portfolio).capital).must();
  });

  it("a seat is read only as the wallet's own seat of this pool", async () => {
    const { w, x } = world("user"), t = await sit(w, x), other = w.userMarket(), conn = w.connection(), wallet = t.wallet.publicKey;
    expect(await po.readSeat(conn, other.keys, wallet)).toBeNull();
    const [there] = po.deriveSeat(other.keys.program, other.keys.cfg, wallet);
    w.setData(there, x.keys.program, w.data(t.address)); // a copy of this pool's seat at the other pool's address
    await expect(po.readSeat(conn, other.keys, wallet)).rejects.toThrow(/another wallet or pool/);
    w.setData(there, x.keys.program, Buffer.alloc(po.SEAT_SIZE)); // PrepareSeat has run, OpenSeat has not
    expect(await po.readSeat(conn, other.keys, wallet)).toBeNull();
  });
});
