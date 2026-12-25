/** The findings of the fifth review (rw-sdk-1224-r5), each as the reviewer ran it. */
import { describe, expect, it } from "vitest";
import { Keypair, SystemProgram, type PublicKey } from "@solana/web3.js";
import { CompanionClient, MktOff, PORTFOLIO_SIZE, closeMarket, depositBuffer, liquidatePortfolio, resolveMarket, startWindDown } from "../../../src/index.js";
import { World } from "../world.js";
import { U, PRICE, LaunchWorld, rc, riskExitFallback, order, exit, gate, p2p, leg, people, node, newcomer, manifest, send, type Launched, type Trader } from "./addon-kit.js";
import { holder, own, pooled, put } from "./kit.js";
// @ts-expect-error plain .mjs
import { quickstart as run } from "../../../examples/quickstart.mjs";

const KINDS = ["verified", "user"] as const, make = (w: LaunchWorld, k: string) => (k === "user" ? w.userMarket() : w.verified());
const old = (w: LaunchWorld, x: Launched) => w.warp(w.market(x.market).maxStaleness + 10n);
const gone = (w: World, market: PublicKey) => [startWindDown(w.programs.percolator, { market }), resolveMarket(w.programs.percolator, { market }), closeMarket(w.programs.percolator, { market, rentTo: w.admin.publicKey })];
const gift = (w: World, to: PublicKey) => w.send([SystemProgram.transfer({ fromPubkey: w.payer.publicKey, toPubkey: to, lamports: 890_880 })]).must();
type Quick = (c: unknown, m: unknown, wallet: Keypair, symbol: string, log: (s: string) => void, account?: PublicKey) => Promise<{ account: PublicKey; amount: bigint }>;
const quickstart = run as Quick;

describe("F1: the holder's worst price is in every order of an exit", () => {
  for (const cut of [false, true]) it(cut ? "his side is cut before the covered part lands, and somebody left a price check: refused, not sold at the spread" : "undisturbed it fills at the mark", async () => {
    const w = new LaunchWorld(), x = w.userMarket(), [v] = await people(w, 1), core = w.programs.percolator, thin = await w.trader(260n * U);
    w.send([depositBuffer(core, { ...(await w.client.vaultAccounts()), market: x.market, depositor: w.admin.publicKey, sourceToken: w.tokenAccount(w.admin.publicKey, 5_000n * U), amount: 5_000n * U })], [w.admin]).must();
    w.tick(x, PRICE);
    w.send(await order(w, x, v, false, 10n * U), [v.kp]).must(); p2p(w, x.market, thin, v, 10n * U); // 10 with the pool, 10 with a thin account
    for (let i = 0; i < 80; i++) w.tick(x, 72n * U, 40n);
    for (let i = 0; i < 200 && w.mark(x) !== 72n * U; i++) w.tick(x, 72n * U, 2n);
    const limitPx = (w.mark(x) * 10_010n) / 10_000n, e = await exit(w, x, v, undefined, { limitPx });
    expect(e.steps).toMatchObject([{ op: "trade", qty: 10n * U, free: true }]);
    expect(e.ixs.at(-1)!.data.readBigUInt64LE(16)).toBe(limitPx);
    if (cut) {
      w.send([liquidatePortfolio(core, { dex: w.dex.publicKey, portfolio: thin.portfolio, markets: [x.market] })]).must();
      w.send([rc.feedCheck(x.keys.program, { cfg: x.keys.cfg, market: x.market, ...x.keys.feedProof! })]).must();
    }
    const r = send(w, e.ixs, v);
    expect([r.ok, r.code]).toEqual(cut ? [false, 1027] : [true, null]);
  });
  for (const long of [true, false]) it(`a ${long ? "long" : "short"}: a price past the limit is told before anything is sent, on an old price too`, async () => {
    const w = new LaunchWorld(), x = w.verified(), [a] = await people(w, 1);
    await open(w, x, a, long); const mark = w.mark(x), past = long ? mark + 1n : mark - 1n;
    for (let i = 0; i < 2; i++) {
      await expect(exit(w, x, a, undefined, { limitPx: past })).rejects.toThrow(/past your limit/);
      expect((await exit(w, x, a, undefined, { limitPx: mark })).steps).toMatchObject([{ op: "trade" }]);
      old(w, x);
    }
    w.send([startWindDown(w.programs.percolator, { market: x.market })]).must(); // no order any more, so no limit
    send(w, (await exit(w, x, a, undefined, { limitPx: past })).ixs, a).must(); expect(leg(w, a, x.market)).toBeUndefined();
  });
});
const open = async (w: LaunchWorld, x: Launched, t: Trader, buys: boolean, qty = 10n * U) => w.send(await order(w, x, t, buys, qty), [t.kp]).must();

describe("F2: on an old price what the pool can close goes at the mark", () => {
  for (const kind of KINDS) for (const long of [true, false]) it(`${kind} ${long ? "long" : "short"}: 10 covered, the pool can close 7`, async () => {
    const w = new LaunchWorld(), x = make(w, kind), [a, b] = await people(w, 2);
    await open(w, x, a, long); await open(w, x, b, !long, 3n * U); old(w, x);
    const e = await exit(w, x, a);
    expect(e).toMatchObject({ rest: 3n * U, steps: [{ op: "trade", qty: 7n * U, free: true }] });
    const out = await riskExitFallback.exitWithSplitFallback({
      build: (n) => exit(w, x, a, n), send: async (ixs) => { const r = send(w, ixs, a); return { landed: r.ok, code: r.code }; }, legQty: async () => leg(w, a, x.market)?.rawBasis ?? 0n, pause: async () => {},
    });
    expect([out.stop, out.remaining, w.market(x.market).status]).toEqual(["needs-wind-down", 3n * U, 0]);
    expect((await exit(w, x, a)).steps.map((s) => s.op)).toContain("windDown");
  });
});

describe("F3: one foreign account does not stop a list", () => {
  for (const [name, put] of [["a stranger's lamports", (w: World, k: PublicKey) => gift(w, k)], ["another program's account", (w: World, k: PublicKey) => w.setData(k, Keypair.generate().publicKey, Buffer.alloc(8))],
    ["a copy of a market under another program", (w: World, k: PublicKey) => w.setData(k, Keypair.generate().publicKey, w.data(w.markets[0].key))], ["another account of Core", (w: World, k: PublicKey) => w.setData(k, w.programs.percolator, Buffer.alloc(PORTFOLIO_SIZE))]] as const) it(`getMarkets: ${name} at the address of a closed market`, async () => {
    const w = new World(); w.addMarket("SOL"); const x = w.addMarket("DEAD", { maxStaleness: 10n });
    w.warp(30n); w.send(gone(w, x.key)).must(); put(w, x.key);
    expect(Object.keys(await w.client.getMarkets())).toEqual(["SOL"]);
  });
  it("a closed trading account with somebody's lamports is no account", async () => {
    const w = new World(); w.addMarket("SOL"); const a = await w.trader(0n);
    w.send(await w.client.closePortfolio({ portfolio: a.portfolio, owner: a.kp.publicKey }), [a.kp]).must(); gift(w, a.portfolio);
    expect([await w.client.getPortfolio(a.portfolio), await w.client.realizeFlat({ portfolio: a.portfolio })]).toEqual([null, []]);
  });
  for (const space of [PORTFOLIO_SIZE, 0]) it(`findStakes and poolClose: the maker of a dead market puts an account of ${space} bytes at its address`, async () => {
    const p = pooled("buffer"), w = p.w, h = holder(w), good = pooled("buffer", 10n, 20n, w, Keypair.generate(), "GOOD"), second = { ...h, receipt: Keypair.generate() }, c = w.client;
    (await put(p, h, 100n * U)).must(); (await put(good, second, 500n * U)).must();
    const d = w.data(p.market); d.writeBigUInt64LE(0n, MktOff.buffer); w.setData(p.market, w.programs.percolator, d); // a loss as large as the buffer
    w.warp(6_000n); w.send(gone(w, p.market)).must();
    w.send([SystemProgram.createAccount({ fromPubkey: w.payer.publicKey, newAccountPubkey: p.market, lamports: 10_000_000, space, programId: w.programs.percolator })], [p.key]).must();
    expect((await c.findStakes({ owner: h.kp.publicKey })).map((s) => [s.pool.closed, s.worth]).sort()).toEqual([[null, 500n * U - 1_000n], ["the market is closed", 0n]].sort());
    w.send(await c.poolClose(own(h)), [h.kp]).must();
    expect(w.exists(h.receipt.publicKey)).toBe(false);
  });
});

describe("a market's own accounts, odd", () => {
  it("findMarketRecord: a feed made again under other pushers has no price, and an odd account at the market's address is a closed market", async () => {
    const w = new LaunchWorld(), x = w.userMarket(), row = async () => (await new CompanionClient(w.connection(), w.launchDeployment()).findMarketRecord(x.market))[0];
    expect((await row()).user!.feed.price).toBe(PRICE);
    const a = (await w.connection().getAccountInfo(x.source))!, d = Buffer.from(a.data); Keypair.generate().publicKey.toBuffer().copy(d, 40); w.setData(x.source, a.owner, d);
    expect((await row()).user!.feed.price).toBeNull();
    for (const space of [PORTFOLIO_SIZE, 0]) { w.setData(x.market, w.programs.percolator, Buffer.alloc(space)); expect(await row()).toMatchObject({ kind: null, user: null }); }
  });
});

describe("F4: the program that people copy", () => {
  /** runs it; `after` happens once its n-th transaction has landed */
  const go = async (w: LaunchWorld, x: Launched, n: number, after: () => void) => {
    const { wallet, ata } = newcomer(w), lines: string[] = [], c = node(w, x, () => w.mark(x)), raw = c.sendRawTransaction.bind(c); let sent = 0;
    c.sendRawTransaction = (async (b: Uint8Array) => { const s = await raw(b as never); if (++sent === n) after(); return s; }) as never;
    const once = (account?: PublicKey) => quickstart(c, manifest(w, x), wallet, "COIN", (s) => lines.push(s), account).then(() => null, (e: Error) => e);
    return { wallet, ata, lines, once, error: await once() };
  };
  for (const kind of KINDS) it(`${kind}: the price moves 4 % between the deposit and the order: it asks again and goes on`, async () => {
    const w = new LaunchWorld(), x = make(w, kind); for (let i = 0; i < 5; i++) w.tick(x, PRICE);
    const { ata, lines, error } = await go(w, x, 1, () => { for (let i = 0; i < 60; i++) w.tick(x, (PRICE * 104n) / 100n, 5n); });
    expect(error).toBeNull();
    expect(lines.filter((l) => /^buying .* at (100|104)/.test(l)).length).toBe(2);
    expect(w.tokens(ata)).toBeGreaterThan(99n * U);
  });
  for (const kind of KINDS) it(`${kind}: there is no fresh price any more between the deposit and the order: the money comes back, and the reason has words`, async () => {
    const w = new LaunchWorld(), x = make(w, kind); for (let i = 0; i < 5; i++) w.tick(x, PRICE);
    const { ata, error } = await go(w, x, 1, () => w.warp(200n));
    expect(error?.message).toMatch(/not filled, and the money is back in the wallet: refused: feedGate \(1034\)/);
    expect(w.tokens(ata)).toBe(100n * U);
  });
  it("the price gets old while the position is open: it says how to go on, and that works", async () => {
    const w = new LaunchWorld(), x = w.verified(), [d] = await people(w, 1); for (let i = 0; i < 5; i++) w.tick(x, PRICE);
    const o = await order(w, x, d, false, 10n * U);
    const { ata, lines, once, error } = await go(w, x, 2, () => { w.send(o, [d.kp]).must(); old(w, x); });
    expect(w.market(x.market).status).toBe(0);
    const account = /[1-9A-HJ-NP-Za-km-z]{43,44}/.exec(lines.find((l) => /trading account/.test(l))!)![0];
    expect(error?.message).toContain(account); expect(error?.message).toMatch(/run .* again/i);
    for (let i = 0; i < 5; i++) w.tick(x, PRICE);
    const { PublicKey: Key } = await import("@solana/web3.js");
    expect(await once(new Key(account))).toBeNull();
    expect(w.tokens(ata)).toBeGreaterThan(99n * U);
  });
  it("a pool that asks for much is not traded with, and what it may ask is printed", async () => {
    const w = new LaunchWorld(), x = w.userMarket(), d = w.data(x.keys.cfg); d.writeBigUInt64LE(600n, 264); w.setData(x.keys.cfg, x.keys.program, d); for (let i = 0; i < 5; i++) w.tick(x, PRICE);
    const dear = await go(w, x, 0, () => {});
    expect(dear.error?.message).toMatch(/7 %/); expect(w.tokens(dear.ata)).toBe(100n * U);
    d.writeBigUInt64LE(100n, 264); w.setData(x.keys.cfg, x.keys.program, d);
    const fair = await go(w, x, 0, () => {});
    expect(fair.error).toBeNull(); expect(fair.lines.join("\n")).toMatch(/at most 2 %/);
  });
});

describe("F5: Core's own limit of contracts", () => {
  for (const target of [103n * U, 97n * U]) for (const buys of [true, false]) it(`a user market launched at 100, now at ${target / U}, ${buys ? "buy" : "sell"}: the largest order that the gate lets in lands, one more unit is refused`, async () => {
    const w = new LaunchWorld(), x = w.userMarket({ capUsd: 5_000n * U }), [a] = await people(w, 1);
    for (let i = 0; i < 60; i++) w.tick(x, target);
    const says = async (qty: bigint) => (await gate(w, x, { takerPortfolio: a.portfolio, buys, qty })).refusal;
    let lo = 1n, hi = 200n * U; while (hi - lo > 1n) { const mid = (lo + hi) / 2n; if (await says(mid)) hi = mid; else lo = mid; }
    expect(await says(hi)).toBe("cap");
    expect(w.send(await order(w, x, a, buys, hi), [a.kp]).ok).toBe(false);
    w.send(await order(w, x, a, buys, lo), [a.kp]).must();
  });
});
