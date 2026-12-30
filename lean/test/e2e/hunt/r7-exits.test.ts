/** Rows of the hunt before the public review (HUNT6: M4, M5, L1, L2, L4, L5, L10). Ways out of a pool of signed orders in the states that the quickstart and the readers meet. A red row is a finding. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { PRICE, U, buy, companions, failed, idOf, po, seated, setUp, type S, still, asks } from "./r7-kit.js";
import { CompanionClient, LeanClient, closeMarket, companionsFromManifest, deploymentFromManifest, resolveMarket, startWindDown } from "../../../src/index.js";
import { freshEq as rc_eq, setDials } from "../../../src/companions/risk.js";
afterEach(() => { vi.unstubAllGlobals(); });
const clients = (s: S) => ({ core: new LeanClient(s.conn, deploymentFromManifest(s.manifest)), addons: new CompanionClient(s.conn, companionsFromManifest(s.manifest)) });
const pays = (s: S, account: PublicKey, amount: bigint, pool = s.x.keys, holds = false) => s.w.send(po.seatWithdraw(pool, { wallet: s.me, portfolio: account, holds, dest: s.ata, mint: s.w.mint.publicKey, vault: s.w.vault, tokenProgram: TOKEN_PROGRAM_ID, amount }), [s.wallet]);
const end = (s: S) => { const core = s.w.programs.percolator, market = s.x.market; s.w.warp(s.w.market(market).maxStaleness + 10n); s.w.send([startWindDown(core, { market }), resolveMarket(core, { market }), closeMarket(core, { market, rentTo: s.x.creator.publicKey })]).must(); };

describe("a stopped quickstart is run again", () => {
  it("money in the seat, no position, the price servers are away: it comes out", async () => {
    const s = setUp(), t = await seated(s); s.desk.down.add(0).add(1).add(2);
    expect(s.w.tokens(s.ata)).toBe(0n);
    const said = await failed(s.quick());
    if (s.w.tokens(s.ata) === 0n) pays(s, t.account, 100n * U).must(); // control: the program pays without any server
    expect(said).toBe("it went through");
  });
  it("a position, and the market winds down meanwhile: it comes out with the plain calls", async () => {
    const s = setUp(), t = await seated(s);
    expect((await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).filled).toBe(true);
    s.w.warp(s.w.market(s.x.market).maxStaleness + 10n); s.w.send([startWindDown(s.w.programs.percolator, { market: s.x.market })]).must();
    const said = await failed(s.go());
    expect(said).toBe("it went through");
  });
  it("the same, and the servers have no price (that is why it winds down): it comes out, or the text names the way that is left", async () => {
    const s = setUp(), t = await seated(s);
    expect((await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).filled).toBe(true);
    s.w.warp(s.w.market(s.x.market).maxStaleness + 10n); s.w.send([startWindDown(s.w.programs.percolator, { market: s.x.market })]).must();
    s.desk.odd = (_, m, say) => { if (m.t !== "order") return false; say({ t: "no", id: idOf(m), code: "price", why: "no live price", never: true }); return true; };
    const said = await failed(s.go());
    expect(said).toMatch(/it went through|buildExit|ending|wind/);
  });
  it("control: the same seat leaves by riskExit.buildExit and seatWithdraw", async () => {
    const s = setUp(), t = await seated(s), { core, addons } = clients(s);
    await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    s.w.warp(s.w.market(s.x.market).maxStaleness + 10n); s.w.send([startWindDown(s.w.programs.percolator, { market: s.x.market })]).must();
    const pool = (await addons.getRiskPool(s.x.market, core.coreKeys))!, e = await companions.riskExit.buildExit(s.conn, { ...pool, holderPortfolio: t.account, holderOwner: (await t.seat()).address });
    s.w.send(e.ixs).must(); const w = await core.getWithdrawable(t.account); pays(s, t.account, w.amount, pool, s.w.portfolio(t.account).legs.length > 0).must();
   
  });
  it("a position, the servers away: the close is asked on the chain, once; when it is filled, the next run takes the money out", async () => {
    const s = setUp(), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }); s.desk.down.add(0).add(1); const post = still(s);
    expect(await failed(s.go())).toMatch(/^0\.\d+ contracts are still open: a close of it is asked on the chain.*trading account \w+: run this program again$/);
    expect(await failed(s.go())).not.toMatch(/last answer/); // 1052, not yet: that is said already
    const seat = await t.seat(); expect(asks(s)).toBe(1); expect(seat).toMatchObject({ asked: true, askQty: po.ALL }); expect(seat.askWorst).toBe((s.w.mark(s.x) * 95n) / 100n);
    expect(await failed(s.go())).toMatch(/asked on the chain/); expect(asks(s)).toBe(1); expect((await t.seat()).askSlot).toBe(seat.askSlot);
    // nobody came for so long that it can no longer be filled: dropped and asked again
    s.w.warp(po.PUSH_LIFE + 1n); post(s.x, PRICE); expect(await failed(s.go())).toMatch(/asked on the chain/);
    expect((await t.seat()).askSlot).toBeGreaterThan(seat.askSlot + po.PUSH_LIFE);
    post(s.x, PRICE, 20n); s.w.send([po.fresh(s.x.keys, t.account), po.fresh(s.x.keys, s.x.keys.lpPortfolio), po.settleClose(s.x.keys, { seat: seat.address, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]).must();
    await s.go(); expect(s.w.tokens(s.ata)).toBeGreaterThan(99n * U);
  });
  it("a close that was asked on chain and that nobody filled: it comes out", async () => {
    const s = setUp(), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    s.w.send([po.askClose(s.x.keys, { seat: (await t.seat()).address, signer: s.me, qty: po.ALL })], [s.wallet]).must();
    s.w.warp(200n); s.w.tick(s.x, PRICE);
    const said = await failed(s.go()); expect(said).toBe("it went through");
  });
});

describe("the market is closed (anybody may do that to an empty one), 100 USDC are in the seat", () => {
  it("findSeats names the seat and its pool, so an app can take the money out", async () => {
    const s = setUp(), t = await seated(s), { core, addons } = clients(s);
    end(s);
    await expect(addons.getRiskPool(s.x.market, core.coreKeys)).rejects.toThrow(/not found/);
    const [seat, ...more] = await po.findSeats(s.conn, s.x.keys.program, s.me), { feedProof: _, ...pool } = s.x.keys;
    expect(more).toEqual([]); expect(seat).toMatchObject({ portfolio: t.account, address: (await t.seat()).address, pool });
    pays(s, t.account, 100n * U, seat.pool).must(); expect(s.w.tokens(s.ata)).toBe(100n * U);
  });
  it("the quickstart takes it out too, with the servers away", async () => {
    const s = setUp(); await seated(s); end(s); s.desk.down.add(0).add(1).add(2);
    await s.quick(); expect(s.w.tokens(s.ata)).toBe(100n * U);
  });
});

describe("findSeats", () => {
  it("one seat for each pool; what cannot be read is named and stops nothing", async () => {
    const s = setUp(), t = await seated(s), other = s.w.userMarket(), p2 = Keypair.generate(), address = (await t.seat()).address, program = s.x.keys.program;
    s.w.send(po.newSeatIxs(other.keys, { wallet: s.me, portfolio: p2.publicKey }), [s.wallet, p2]).must();
    const find = async () => { const skipped: string[] = [], got = await po.findSeats(s.conn, program, s.me, (k, why) => skipped.push(`${k.toBase58()} ${why}`)); return { ids: got.map((x) => x.portfolio.toBase58()).sort(), skipped }; };
    const both = [t.account, p2.publicKey].map(String).sort();
    expect(await find()).toEqual({ ids: both, skipped: [] });
    expect(await po.findSeats(s.conn, program, Keypair.generate().publicKey)).toEqual([]);
    const odd = Keypair.generate().publicKey; s.w.setData(odd, program, s.w.data(address)); // a seat's bytes at an address that is no seat
    expect(await find()).toEqual({ ids: both, skipped: [`${odd} not a seat of this wallet`] });
    const version = s.w.data(address); version[5] = 2; s.w.setData(address, program, version);
    s.w.setData(other.keys.cfg, s.w.programs.percolator, s.w.data(other.keys.cfg));
    const left = await find(); expect(left.ids).toEqual([]); expect(left.skipped.map((x) => x.replace(/^\w+ /, "")).sort()).toEqual(["its pool is gone", "not a seat", "not a seat of this wallet"]);
  });
});

describe("texts and readers", () => {
  it("what a pool asks can change while its addresses stay: `riskCfg` is read again before a cost is shown", async () => {
    const s = setUp(), { core, addons } = clients(s), a = (await addons.getRiskPool(s.x.market, core.coreKeys))!, c = a.riskCfg;
    s.w.send([setDials(a.program, { cfg: a.cfg, riskAuth: s.x.creator.publicKey, market: a.market, lambdaBps: c.lambdaBps, kinkBps: c.kinkBps, utilMaxBps: 400n, thr: c.thr as [bigint, bigint, bigint], lev: c.lev as [bigint, bigint, bigint] })], [s.x.creator]).must();
    const b = (await addons.getRiskPool(s.x.market, core.coreKeys))!, { riskCfg: _, ...before } = a, { riskCfg, ...after } = b;
    expect(after).toEqual(before); expect(riskCfg.utilMaxBps).toBe(400n);
  });
  it("lossBook of a verified market's pool does not send a keeper to CloseWinner, which does nothing there", async () => {
    const s = setUp("verified"), t = await seated(s), from = s.w.tokenAccount(s.me, 5_000n * U);
    s.w.send(await s.w.client.deposit({ portfolio: t.account, depositor: s.me, sourceToken: from, amount: 5_000n * U }), [s.wallet]).must();
    const r0 = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: 150n * U }); expect(r0).toMatchObject({ filled: true });
    const lp = s.w.portfolio(s.x.keys.lpPortfolio), l = lp.legs[0], m = s.w.market(s.x.market), b = po.lossBook(s.w.data(s.x.keys.cfg), { maxMoveBps: m.maxMoveBps, mark: m.markPrice, slot: s.w.slot, equity: lp.capital + lp.totalLockedMm, position: l.sideName === "short" ? -l.rawBasis : l.rawBasis });
    const r = s.w.send([po.closeWinner(s.x.keys, { seat: (await t.seat()).address, portfolio: t.account })]);
    expect(r.code).toBeNull(); expect(await t.seat()).toMatchObject({ asked: false, forced: false }); expect(b).toBeNull();
  });
  it("control: lossBook of a user market's pool agrees with the program after a rise", async () => {
    const s = setUp(), t = await seated(s), from = s.w.tokenAccount(s.me, 5_000n * U);
    s.w.send(await s.w.client.deposit({ portfolio: t.account, depositor: s.me, sourceToken: from, amount: 5_000n * U }), [s.wallet]).must();
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: 40n * U })).toMatchObject({ filled: true });
    for (let i = 0, p = PRICE; i < 60; i++) { p = (p * 1008n) / 1000n; s.w.tick(s.x, p, 25n); }
    const lp = s.w.portfolio(s.x.keys.lpPortfolio), l = lp.legs[0], m = s.w.market(s.x.market), book = po.lossBook(s.w.data(s.x.keys.cfg), { maxMoveBps: m.maxMoveBps, mark: m.markPrice, slot: s.w.slot, equity: rc_eq(m, lp, s.x.market), position: l.sideName === "short" ? -l.rawBasis : l.rawBasis })!;
    const r = s.w.send([po.closeWinner(s.x.keys, { seat: (await t.seat()).address, portfolio: t.account })]);
    const at = s.w.data(s.x.keys.cfg).readBigUInt64LE(392);
    expect(r.ok).toBe(true); const did = (await t.seat()).forced; expect(did).toBe(book.closeWinners); if (did) expect(at).toBe(book.loss);
  });
  it("newSeatIxs: a trading key without its last slot could never trade, so it is refused", () => {
    const s = setUp(), key = Keypair.generate().publicKey, a = { wallet: s.me, portfolio: key };
    for (const odd of [{ key }, { key, keyEnd: 0n }, { keyEnd: 5n }]) expect(() => po.newSeatIxs(s.x.keys, { ...a, ...odd })).toThrow(/belong together/);
    expect(po.newSeatIxs(s.x.keys, { ...a, key, keyEnd: 5n })).toHaveLength(6);
  });
  it("askClose with a worst price of 0 (a wrong sum) is refused, as Trade's 0 is", async () => {
    const s = setUp(), t = await seated(s), seat = (await t.seat()).address;
    expect(() => po.askClose(s.x.keys, { seat, signer: s.me, qty: po.ALL, worst: 0n })).toThrow();
  });
  it("a word that no server has is not shown as 0xNaN", async () => {
    const s = setUp(); s.desk.odd = (_, m, say) => { if (m.t !== "order") return false; const o = po.parseOrder(Buffer.from(m.order, "base64")); say({ t: "no", id: `${o.seat.toBase58()}/${o.seq}`, code: "failed", why: "", never: true }); return true; };
    const said = await failed(s.quick()); expect(said).not.toMatch(/NaN|refused: custom/);
  });
});
