/**
 * The pool client against the launched programs: whoever holds a position gets out with what `buildExit` returns, `openGate` says what
 * the program will say, and an account that the program would refuse is not used.
 */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { U, PRICE, type Trader } from "./world.js";
import { LaunchWorld, haveAddons, type Launched } from "./launch-world.js";
import { LegOff, MktOff, PflOff, closeMarket, companions, readRiskCfg, resolveMarket, startWindDown, trade } from "../../src/index.js";
import { setHalt } from "../../src/companions/feedrelay.js";
import { lowerCap } from "../../src/companions/pushfeed.js";

const { riskController: rc, riskExit, riskExitFallback } = companions;
const key = () => Keypair.generate().publicKey;
const KINDS = ["verified", "user"] as const;
type Kind = (typeof KINDS)[number];
const make = (w: LaunchWorld, kind: Kind, money?: bigint) => (kind === "verified" ? w.verified(money) : w.userMarket({ money }));
const order = (w: LaunchWorld, x: Launched, t: Trader, buys: boolean, qty: bigint) => riskExit.buildTrade(w.connection(), { ...x.keys, takerPortfolio: t.portfolio, takerOwner: t.kp.publicKey, buys, qty, limitPx: rc.NO_LIMIT });
const open = async (w: LaunchWorld, x: Launched, t: Trader, buys: boolean, qty: bigint) => w.send(await order(w, x, t, buys, qty), [t.kp]).must();
const exit = (w: LaunchWorld, x: Launched, t: Trader, qty?: bigint, o: Partial<companions.riskExit.ExitCtx> = {}) => riskExit.buildExit(w.connection(), { ...x.keys, holderPortfolio: t.portfolio, holderOwner: t.kp.publicKey, ...o }, qty);
/** `held`: earlier markets in which the two have a position, named with nothing to trade */
const p2p = (w: LaunchWorld, market: PublicKey, buyer: Trader, seller: Trader, qty: bigint, held: PublicKey[] = []) =>
  w.send([trade(w.programs.percolator, { dex: w.dex.publicKey, buyerPortfolio: buyer.portfolio, sellerPortfolio: seller.portfolio, buyer: buyer.kp.publicKey, seller: seller.kp.publicKey, orders: [...held.map((market) => ({ market, qty: 0n })), { market, qty }] })], [buyer.kp, seller.kp]).must();
/** as a wallet sends it: the way out through Core asks for nobody's signature */
const send = (w: LaunchWorld, ixs: TransactionInstruction[], t: Trader) => w.send(ixs, ixs.some((ix) => ix.keys.some((k) => k.isSigner && k.pubkey.equals(t.kp.publicKey))) ? [t.kp] : []);
const leg = (w: LaunchWorld, t: Trader, market: PublicKey) => w.portfolio(t.portfolio).legs.find((l) => l.market.equals(market) && l.side !== 0);
const size = (w: LaunchWorld, t: Trader, x: Launched) => leg(w, t, x.market)?.rawBasis ?? 0n;
const money = (w: LaunchWorld, t: Trader) => w.portfolio(t.portfolio).capital + w.portfolio(t.portfolio).totalLockedMm;
const patch = (w: LaunchWorld, k: PublicKey, f: (d: Buffer) => void) => { const d = w.data(k); f(d); w.setData(k, w.programs.percolator, d); };
const ops = (e: { steps: { op: string }[] }) => e.steps.map((s) => s.op).join("+");
/** the market's price becomes too old for Core */
const age = (w: LaunchWorld, x: Launched) => w.warp(w.market(x.market).maxStaleness + 10n);
const people = async (w: LaunchWorld, n: number, each = 20_000n * U) => { const out: Trader[] = []; for (let i = 0; i < n; i++) out.push(await w.trader(each)); return out; };

describe.skipIf(!haveAddons)("open and close", () => {
  for (const kind of KINDS) for (const long of [true, false]) {
    it(`${kind} ${long ? "long" : "short"}: an order against the pool opens, the exit closes all of it for free`, async () => {
      const w = new LaunchWorld(), x = make(w, kind), [a] = await people(w, 1);
      await open(w, x, a, long, 10n * U);
      expect(leg(w, a, x.market)?.sideName).toBe(long ? "long" : "short");
      const before = money(w, a), e = await exit(w, x, a);
      expect(ops(e)).toBe("trade");
      expect(e).toMatchObject({ rest: 0n, steps: [{ free: true, buys: !long }] });
      send(w, e.ixs, a).must();
      expect(size(w, a, x)).toBe(0n);
      expect(money(w, a)).toBe(before);
      expect((await exit(w, x, a)).ixs).toEqual([]);
    });
    it(`${kind} ${long ? "long" : "short"}: a covered exit works on an old price and does not end the market`, async () => {
      const w = new LaunchWorld(), x = make(w, kind), [a] = await people(w, 1);
      await open(w, x, a, long, 10n * U);
      age(w, x);
      const e = await exit(w, x, a);
      expect(ops(e)).toBe("trade");
      send(w, e.ixs, a).must();
      expect(size(w, a, x)).toBe(0n);
      expect(w.market(x.market).status).toBe(0);
    });
  }
  for (const kind of KINDS) it(`${kind}: an order that can open is not built without the price accounts; a covered close is`, async () => {
    const w = new LaunchWorld(), x = make(w, kind), [a] = await people(w, 1), { feedProof: _, ...bare } = x.keys;
    const ask = { ...bare, riskCfg: rc.parseRiskCfg(w.data(x.keys.cfg)), takerPortfolio: a.portfolio, takerOwner: a.kp.publicKey, buys: true, qty: U, limitPx: rc.NO_LIMIT as companions.riskController.LimitPx };
    await expect(riskExit.buildTrade(w.connection(), ask)).rejects.toThrow(/feedProof/);
    const read = () => ({ m: w.market(x.market), taker: w.portfolio(a.portfolio), rec: null });
    expect(() => riskExit.orderIxs({ ...ask, ...read() })).toThrow(/feedProof/);
    expect(() => riskExit.orderIxs({ ...ask, feedProof: x.keys.feedProof, m: w.market(x.market), taker: w.portfolio(a.portfolio) } as never)).toThrow(/record/);
    w.send(riskExit.orderIxs({ ...ask, feedProof: x.keys.feedProof, ...read() }), [a.kp]).must();
    const rec = await w.connection().getAccountInfo(rc.deriveTakerRec(x.keys.program, x.keys.cfg, a.portfolio)[0]);
    w.send(riskExit.orderIxs({ ...ask, ...read(), rec: rec as never, buys: false, reduceOnly: true, limitPx: undefined }), [a.kp]).must();
    expect(size(w, a, x)).toBe(0n);
  });
});

describe.skipIf(!haveAddons)("openGate says what the program says", () => {
  type State = (w: LaunchWorld, x: Launched) => void;
  const moved = (bps: bigint): State => (w, x) => { w.warp(1n); w.post(x, PRICE + (PRICE * bps) / 10_000n); };
  const rows: [string, readonly Kind[], companions.riskController.Refusal | null, State][] = [
    ["a fresh price at the mark", KINDS, null, () => {}],
    ["the source 0.15 % from the mark", KINDS, null, moved(15n)],
    ["the source 1 % above the mark", KINDS, "far", moved(100n)],
    ["the source 1 % below the mark", KINDS, "far", moved(-100n)],
    ["no price for 200 slots", KINDS, "old", (w) => w.warp(200n)],
    ["the relay is halted", KINDS, "halted", (w, x) => { const by = x.kind === "user" ? w.registrar : w.protocol; w.send([setHalt(w.addons.feedRelay, { cfg: x.relayCfg, guardian: by.publicKey, halt: true })], [by]).must(); }],
    ["a cap of 500 dollars on the feed", ["user"], "cap", (w, x) => { w.send([lowerCap(w.addons.pushFeed, { feed: x.source, set: w.set.publicKey, signer: w.feedAdmin.publicKey, capUsd: 500n * U })], [w.feedAdmin]).must(); }],
    ["a cap of 5000 dollars on the feed", ["user"], null, (w, x) => { w.send([lowerCap(w.addons.pushFeed, { feed: x.source, set: w.set.publicKey, signer: w.feedAdmin.publicKey, capUsd: 5_000n * U })], [w.feedAdmin]).must(); }],
  ];
  for (const [name, kinds, refusal, state] of rows) for (const kind of kinds) it(`${kind}: ${name}: ${refusal ?? "open"}`, async () => {
    const w = new LaunchWorld(), x = make(w, kind), [a] = await people(w, 1);
    state(w, x);
    const g = await riskExit.openGate(w.connection(), { ...x.keys, feedProof: x.keys.feedProof! }, { takerPortfolio: a.portfolio, buys: true, qty: 10n * U });
    expect(g.refusal).toBe(refusal);
    expect(g.text).toBe(refusal ? rc.REFUSAL_TEXT[refusal] : "");
    const r = w.send(await order(w, x, a, true, 10n * U), [a.kp]);
    expect(r.code).toBe(refusal ? 1034 : null);
    expect(r.ok).toBe(!refusal);
  });
});

describe.skipIf(!haveAddons)("a position opened partly in Core", () => {
  for (const kind of KINDS) it(`${kind}: the covered part goes first and for free, then the rest`, async () => {
    const w = new LaunchWorld(), x = make(w, kind), [a, b, d] = await people(w, 3);
    await open(w, x, d, true, 20n * U); // the pool is short: it may take over what `a` has from Core (else 1031)
    await open(w, x, a, true, 4n * U);
    p2p(w, x.market, a, b, 6n * U);
    const before = money(w, a), e = await exit(w, x, a);
    expect(e).toMatchObject({ rest: 6n * U, steps: [{ op: "trade", qty: 4n * U, free: true }] });
    send(w, e.ixs, a).must();
    expect(size(w, a, x)).toBe(6n * U);
    expect(money(w, a)).toBe(before);
    const rest = await exit(w, x, a);
    expect(ops(rest)).toBe("feedCheck+trade");
    expect(rest.rest).toBe(0n);
    send(w, rest.ixs, a).must();
    expect(size(w, a, x)).toBe(0n);
  });
  for (const [name, own] of [["none of it from the pool", 0n], ["half of it from the pool", 5n * U]] as const) it(`an old price, ${name}, the pool short by others: the exit lands`, async () => {
    const w = new LaunchWorld(), x = w.verified(), [a, b, d] = await people(w, 3);
    if (own) await open(w, x, a, true, own);
    p2p(w, x.market, a, b, 10n * U - own);
    await open(w, x, d, true, 20n * U);
    age(w, x);
    if (own) { // what the record covers needs no price: it leaves at the mark, and the market goes on
      const before = money(w, a), first = await exit(w, x, a);
      expect(first).toMatchObject({ rest: 10n * U - own, steps: [{ op: "trade", qty: own, free: true }] });
      send(w, first.ixs, a).must();
      expect([size(w, a, x), w.market(x.market).status, money(w, a)]).toEqual([10n * U - own, 0, before]);
    }
    const e = await exit(w, x, a);
    expect(ops(e)).toContain("windDown");
    send(w, e.ixs, a).must();
    expect(size(w, a, x)).toBe(0n);
  });
  it("a part that the pool refuses does not keep the covered part in", async () => {
    const w = new LaunchWorld(), x = w.verified(6_000n * U), [a, b] = await people(w, 2, 100_000n * U);
    await open(w, x, a, true, 5n * U);
    p2p(w, x.market, a, b, 100n * U);
    const out = await riskExitFallback.exitWithSplitFallback({
      build: (n) => exit(w, x, a, n), send: async (ixs) => { const r = send(w, ixs, a); return { landed: r.ok, code: r.code }; }, legQty: async () => size(w, a, x), pause: async () => {},
    });
    expect(out.remaining).toBeLessThanOrEqual(100n * U);
  });
  it("an old price in another market is named, and winding it down on request gets the position out", async () => {
    const w = new LaunchWorld(), x = w.verified(), dead = w.addMarket("DEAD", { maxStaleness: 50n }), [a, b, d] = await people(w, 3);
    await open(w, x, d, true, 20n * U); // the pool is short: it may take over what `a` has from Core
    p2p(w, x.market, a, b, 10n * U); p2p(w, dead.key, a, b, U, [x.market]);
    w.warp(60n); w.tick(x, PRICE);
    await expect(exit(w, x, a)).rejects.toThrow(dead.key.toBase58());
    const e = await exit(w, x, a, undefined, { windDownOthers: true });
    send(w, e.ixs, a).must();
    expect(size(w, a, x)).toBe(0n);
  });
  it("an old price in another market does not stop a covered exit", async () => {
    const w = new LaunchWorld(), x = w.verified(), dead = w.addMarket("DEAD", { maxStaleness: 50n }), [a, b] = await people(w, 2);
    await open(w, x, a, true, 10n * U); p2p(w, dead.key, a, b, U, [x.market]);
    w.warp(60n); w.tick(x, PRICE);
    send(w, (await exit(w, x, a)).ixs, a).must();
    expect(size(w, a, x)).toBe(0n);
    expect(w.market(dead.key).status).toBe(0);
  });
});

describe.skipIf(!haveAddons)("leaving on an old price (CORE-03)", () => {
  for (const kind of KINDS) for (const long of [true, false]) {
    const side = long ? "long" : "short";
    it(`${kind} ${side}: a position that no record covers winds the market down and leaves`, async () => {
      const w = new LaunchWorld(), x = make(w, kind), [a, b, c] = await people(w, 3);
      await open(w, x, a, long, 10n * U); // the pool could close these
      p2p(w, x.market, long ? b : c, long ? c : b, 5n * U);
      age(w, x);
      const e = await exit(w, x, b);
      expect(ops(e)).toBe("windDown+refresh+clear");
      send(w, e.ixs, b).must();
      expect(size(w, b, x)).toBe(0n);
      const rest = await exit(w, x, a); // the others leave too
      expect(ops(rest)).toBe("refresh+clear+syncRec");
      send(w, rest.ixs, a).must();
      expect(size(w, a, x)).toBe(0n);
    });
    it(`${kind} ${side}: a covered position trades at the mark while the pool can close it, and winds down when the pool cannot`, async () => {
      const w = new LaunchWorld(), x = make(w, kind), [a, b, c] = await people(w, 3);
      await open(w, x, a, long, 10n * U); await open(w, x, c, long, 2n * U); await open(w, x, b, !long, 7n * U); // the pool has 5 against a
      age(w, x);
      const small = await exit(w, x, c);
      expect(ops(small)).toBe("trade");
      send(w, small.ixs, c).must();
      expect(w.market(x.market).status).toBe(0);
      const part = await exit(w, x, a, 3n * U); // 3 left on the pool's side: it closes them all
      expect(ops(part)).toBe("trade");
      send(w, part.ixs, a).must();
      await expect(exit(w, x, a, U)).rejects.toThrow(/too old/);
      const e = await exit(w, x, a);
      expect(ops(e)).toBe("windDown+refresh+clear+syncRec");
      send(w, e.ixs, a).must();
      expect(size(w, a, x)).toBe(0n);
    });
  }
});

describe.skipIf(!haveAddons)("only accounts that the program takes (CORE-06)", () => {
  it("a market that was made again has no pool until its creator makes one; what is left of the old one is not used", async () => {
    const w = new LaunchWorld(), x = w.verified(), a = { riskProgram: x.keys.program, core: x.keys.percolator, dex: x.keys.dex, market: x.market, creator: x.creator.publicKey };
    expect((await readRiskCfg(w.connection(), a))?.cfg.marketId).toBe(x.id);
    const [t, o] = await people(w, 2);
    age(w, x);
    w.send([startWindDown(w.programs.percolator, { market: x.market }), resolveMarket(w.programs.percolator, { market: x.market }), closeMarket(w.programs.percolator, { market: x.market, rentTo: x.creator.publicKey })]).must();
    const m = w.addMarket("AGAIN", { maxStaleness: 20n }, PRICE, x.kp);
    expect(m.id).not.toBe(x.id);
    expect(await readRiskCfg(w.connection(), a)).toBeNull();
    await expect(order(w, x, t, true, U)).rejects.toThrow(/made again/);
    // a position in the new market: no order through the dead pool, but the way out through Core stays
    p2p(w, m.key, t, o, U);
    await expect(exit(w, x, t)).rejects.toThrow(/made again|cannot take this order/);
    w.warp(30n);
    const e = await exit(w, x, t);
    expect(ops(e)).toBe("windDown+refresh+clear");
    send(w, e.ixs, t).must();
    expect(leg(w, t, m.key)).toBeUndefined();
  });
  it("buildTrade, buildExit and openGate refuse accounts of another program, dex or pool", async () => {
    const w = new LaunchWorld(), x = w.verified(), q = w.verified(), [t] = await people(w, 1), conn = w.connection();
    await open(w, x, t, true, U);
    const copy = (k: PublicKey, owner: PublicKey, f?: (d: Buffer) => void) => { const n = key(), d = w.data(k); f?.(d); w.setData(n, owner, d); return n; };
    const ask = (keys: Partial<Launched["keys"]>, takerPortfolio = t.portfolio) => riskExit.buildTrade(conn, { ...x.keys, ...keys, takerPortfolio, takerOwner: t.kp.publicKey, buys: true, qty: U, limitPx: rc.NO_LIMIT });
    await expect(ask({}, copy(t.portfolio, key()))).rejects.toThrow(/not an account of this deployment/);
    await expect(ask({}, copy(t.portfolio, x.keys.percolator, (d) => key().toBuffer().copy(d, PflOff.dex)))).rejects.toThrow(/dex/);
    await expect(ask({ cfg: copy(x.keys.cfg, key()) })).rejects.toThrow(/not an account of this deployment's RiskController/);
    await expect(ask({ cfg: q.keys.cfg })).rejects.toThrow(/market/);
    await expect(ask({ lpPortfolio: q.keys.lpPortfolio })).rejects.toThrow(/pool of this RiskCfg/);
    await expect(ask({ market: copy(x.keys.market, key()) })).rejects.toThrow(/not an account of this deployment/);
    await expect(riskExit.buildExit(conn, { ...x.keys, holderPortfolio: copy(t.portfolio, key()), holderOwner: t.kp.publicKey })).rejects.toThrow(/not an account of this deployment/);
    for (const feedProof of [q.keys.feedProof!, { ...x.keys.feedProof!, feed: q.source }]) await expect(riskExit.openGate(conn, { ...x.keys, feedProof })).rejects.toThrow(/feedProof/);
    expect((await ask({})).length).toBeGreaterThan(0);
  });
  it("somebody's lamports at the record's address stop neither a first order nor an exit", async () => {
    const w = new LaunchWorld(), x = w.verified(), [a, b, c] = await people(w, 3);
    const gift = (t: Trader) => w.send([SystemProgram.transfer({ fromPubkey: w.payer.publicKey, toPubkey: rc.deriveTakerRec(x.keys.program, x.keys.cfg, t.portfolio)[0], lamports: 1_000_000 })]).must();
    p2p(w, x.market, b, c, 5n * U); gift(a); gift(b);
    await open(w, x, a, true, 10n * U);
    age(w, x);
    const e = await exit(w, x, b);
    expect(ops(e)).toBe("windDown+refresh+clear");
    send(w, e.ixs, b).must();
  });
});

describe.skipIf(!haveAddons)("closing in pieces (CORE-14)", () => {
  for (const own of [0n, 5n * U]) it(`an old price, ${own / U} of 10 contracts covered: the market is not ended unless the caller said so`, async () => {
    const w = new LaunchWorld(), x = w.verified(), [a, b] = await people(w, 2);
    if (own) await open(w, x, a, true, own);
    p2p(w, x.market, a, b, 10n * U - own);
    let first = true, sent = 0;
    const out = await riskExitFallback.exitWithSplitFallback({
      build: (qty) => exit(w, x, a, qty),
      send: async (ixs) => { if (first) { first = false; age(w, x); return { landed: false, code: 107 }; } sent++; const s = send(w, ixs, a); return { landed: s.ok, code: s.code }; },
      legQty: async () => size(w, a, x), pause: async () => {},
    });
    expect(w.market(x.market).status).toBe(0);
    expect(out).toMatchObject({ flat: false, stop: "needs-wind-down", remaining: 10n * U - own });
    expect(sent).toBe(own ? 1 : 0);
  });
  it("a price that turns too old after the refused full close: the rest leaves through the wind-down, when the caller allows it", async () => {
    const w = new LaunchWorld(), x = w.verified(), [a, b] = await people(w, 2);
    p2p(w, x.market, a, b, 10n * U);
    let first = true;
    const out = await riskExitFallback.exitWithSplitFallback({
      windDown: true, build: (qty) => exit(w, x, a, qty),
      send: async (ixs) => { if (first) { first = false; age(w, x); return { landed: false, code: 107 }; } const s = send(w, ixs, a); return { landed: s.ok, code: s.code }; },
      legQty: async () => size(w, a, x), pause: async () => {},
    });
    expect(out).toMatchObject({ flat: true, stop: "flat", remaining: 0n });
    expect(size(w, a, x)).toBe(0n);
  });
  it("a done exit is told as done when the node is behind by the closing transaction", async () => {
    const w = new LaunchWorld(), x = w.verified(), [a] = await people(w, 1);
    await open(w, x, a, true, 10n * U);
    const out = await riskExitFallback.exitWithSplitFallback({
      build: (qty) => exit(w, x, a, qty), send: async (ixs) => { const s = send(w, ixs, a); return { landed: s.ok, code: s.code }; },
      legQty: async () => 10n * U, pause: async () => {},
    });
    expect(size(w, a, x)).toBe(0n);
    expect(out).toMatchObject({ flat: true, stop: "flat" });
  });
  it("a piece that cannot be built after one has landed still gives the outcome of what was sent", async () => {
    let held = 100n, n = 0;
    const out = await riskExitFallback.exitWithSplitFallback({
      build: async () => { if (++n > 2) throw new Error("the price is too old"); return { steps: [], ixs: [SystemProgram.transfer({ fromPubkey: key(), toPubkey: key(), lamports: 1 })] }; },
      send: async () => { if (n === 1) return { landed: false, code: 107 }; held -= 90n; return { landed: true, code: null }; },
      legQty: async () => held, pause: async () => {},
    });
    expect(out).toMatchObject({ flat: false, remaining: 10n, stop: "unbuilt", error: "the price is too old" });
    expect(out.steps.map((s) => s.landed)).toEqual([false, true]);
  });
});

describe("the LP lock (CORE-20)", () => {
  it("reads only a cfg of this version", () => {
    const b = Buffer.alloc(rc.RC_CFG_SIZE);
    expect(() => rc.lpWithdrawLocked(b, 0)).toThrow();
    b.writeUInt32LE(0x43524c50, 0); b[7] = rc.RC_CFG_VERSION;
    expect(rc.lpWithdrawLocked(b, 0)).toBe(false);
    b.writeBigUInt64LE(1n, 440);
    expect(rc.lpWithdrawLocked(b, 0)).toBe(true);
    expect(rc.lpWithdrawLocked(b, 1)).toBe(false);
    expect(() => rc.lpWithdrawLocked(b.subarray(0, 464), 0)).toThrow();
    b[7]--;
    expect(() => rc.lpWithdrawLocked(b, 0)).toThrow();
  });
});

describe.skipIf(!haveAddons)("the price accounts that openGate takes", () => {
  const gate = (w: LaunchWorld, x: Launched, feedProof = x.keys.feedProof!) => riskExit.openGate(w.connection(), { ...x.keys, feedProof });
  /** the same account with other bytes or another owner */
  const change = async (w: LaunchWorld, k: PublicKey, f: (d: Buffer) => Buffer | void, owner?: PublicKey) => {
    const a = (await w.connection().getAccountInfo(k))!, d = Buffer.from(a.data);
    w.setData(k, owner ?? a.owner, f(d) ?? d);
  };
  it("no account at relayCfg", async () => {
    const w = new LaunchWorld(), x = w.userMarket();
    await expect(gate(w, x, { ...x.keys.feedProof!, relayCfg: key() })).rejects.toThrow(/no relay account/);
  });
  it("a copy of the relay at another address is not this market's", async () => {
    const w = new LaunchWorld(), x = w.userMarket(), copy = key();
    w.setData(copy, w.addons.feedRelay, w.data(x.relayCfg));
    await expect(gate(w, x, { ...x.keys.feedProof!, relayCfg: copy })).rejects.toThrow(/not the relay of this market/);
  });
  for (const [name, f, why] of [["another market", (d: Buffer) => { d[232] ^= 1; }, /not the relay of this market/], ["another kind of source", (d: Buffer) => { d[5] = 1; }, /not of the kind/]] as const) it(`a relay for ${name}`, async () => {
    const w = new LaunchWorld(), x = w.userMarket();
    await change(w, x.relayCfg, f);
    await expect(gate(w, x)).rejects.toThrow(why);
  });
  it("the bytes of a feed under another program are no price", async () => {
    const w = new LaunchWorld(), x = w.userMarket();
    await change(w, x.source, () => {}, key());
    expect((await gate(w, x)).refusal).toBe("no-price");
  });
  it("a feed that was made again under other pushers is no price, and the program takes no order on it", async () => {
    const w = new LaunchWorld(), x = w.userMarket(), [t] = await people(w, 1), ixs = await order(w, x, t, true, U);
    await change(w, x.source, (d) => { key().toBuffer().copy(d, 40); });
    expect((await gate(w, x)).refusal).toBe("no-price");
    expect(send(w, ixs, t).code).toBe(1033);
  });
  it("a feed of another size", async () => {
    const w = new LaunchWorld(), x = w.userMarket();
    await change(w, x.source, (d) => Buffer.concat([d, Buffer.alloc(1)]));
    await expect(gate(w, x)).rejects.toThrow(/not of the kind/);
  });
  it("a price of a slot that has not come yet is not fresh", async () => {
    const w = new LaunchWorld(), x = w.userMarket();
    await change(w, x.source, (d) => { d.writeBigUInt64LE(w.slot + 1_000n, 24); });
    expect((await gate(w, x)).refusal).toBe("old");
  });
  it("a Pyth price older than the program takes is old, though the relay would allow that age", async () => {
    const w = new LaunchWorld(), x = w.verified();
    await change(w, x.relayCfg, (d) => { d.writeBigUInt64LE(1_000n, 200); });
    w.warp(120n); // 48 s
    expect((await gate(w, x)).refusal).toBe("old");
  });
});

describe.skipIf(!haveAddons)("what buildExit does not send", () => {
  it("an exit of 0", async () => {
    const w = new LaunchWorld(), x = w.verified(), [a] = await people(w, 1);
    await open(w, x, a, true, 10n * U);
    await expect(exit(w, x, a, 0n)).rejects.toThrow(/qty must be above 0/);
  });
  for (const [name, other] of [["is on the same side", 20n], ["is smaller than the position", 7n]] as const) it(`no trade on an old price when the pool ${name}`, async () => {
    const w = new LaunchWorld(), x = w.verified(), [a, b] = await people(w, 2);
    await open(w, x, a, true, 10n * U); await open(w, x, b, false, other * U);
    age(w, x);
    expect(ops(await exit(w, x, a))).toBe("windDown+refresh+clear+syncRec");
  });
  it("no trade on an old price when the pool owes more than it has", async () => {
    const w = new LaunchWorld(), x = w.verified(), [a] = await people(w, 1);
    await open(w, x, a, true, 10n * U);
    age(w, x);
    expect(ops(await exit(w, x, a))).toBe("trade");
    const lp = x.keys.lpPortfolio;
    patch(w, lp, (d) => {
      d.writeBigUInt64LE(0n, PflOff.capital); d.writeBigUInt64LE(0n, PflOff.totalLockedMm);
      d.writeBigUInt64LE(w.market(x.market).kShort + 10n ** 12n, PflOff.headerSize + LegOff.entryK);
    });
    expect(ops(await exit(w, x, a))).toBe("windDown+refresh+clear+syncRec");
  });
  /** a position held against another trader: no record covers it */
  async function uncovered() {
    const w = new LaunchWorld(), x = w.verified(), [a, b] = await people(w, 2);
    p2p(w, x.market, a, b, 5n * U);
    return { w, x, a };
  }
  it("a close that no record covers is not built without the price accounts", async () => {
    const { w, x, a } = await uncovered();
    await expect(exit(w, x, a, undefined, { feedProof: undefined })).rejects.toThrow(/needs the market's price accounts/);
  });
  it("nor while the pool would refuse the price", async () => {
    const { w, x, a } = await uncovered();
    w.send([setHalt(w.addons.feedRelay, { cfg: x.relayCfg, guardian: w.protocol.publicKey, halt: true })], [w.protocol]).must();
    await expect(exit(w, x, a)).rejects.toThrow(/only at a good price: the market's price is halted/);
  });
  it("and it carries the holder's worst price", async () => {
    const { w, x, a } = await uncovered();
    expect((await exit(w, x, a, undefined, { limitPx: 123n })).ixs.at(-1)!.data.readBigUInt64LE(16)).toBe(123n);
  });
});
