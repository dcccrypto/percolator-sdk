/** The single steps of a close without the price servers as README had them before `leaveWithoutServers` (r42), followed to the letter by a program that knows nothing else (written by a reader who had not seen the work), on both kinds of market; and what the same reader found without a row. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Transaction, Keypair, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { LeanClient, MktOff, companions, deploymentFromManifest, describeCompanionError, leanErrorName, sendIxs } from "../../../src/index.js";
import { deriveRelayRoot } from "../../../src/companions/feedrelay.js";
import { fastFill, signOrderIx } from "../../../src/companions/orders.js";
import { haveOrders } from "../launch-world.js";
import { PRICE, U, buy, kinds, sides, stale, world } from "./r40-kit.js";
import { failed, setUp, still } from "./r7-kit.js";
import { jump } from "./jump.js";
afterEach(() => { vi.unstubAllGlobals(); });
const { poolOrders, feedRelay, riskExit, orderErrorText } = companions;
type W = Awaited<ReturnType<typeof world>>;
const pct = (long: boolean, x: bigint) => (PRICE * (long ? 1000n - x : 1000n + x)) / 1000n;
/** steps 1 to 5. `tick` makes the next price; `stay`: never tries `dropClose`; gives back in how many prices it was closed, or null */
async function follow(a: W, o: { real: (i: number) => bigint; tick: (i: number) => void; rounds?: number; stay?: boolean; any?: boolean }) {
  const { conn, pool, addons, client } = a, wallet = a.s.wallet, me = wallet.publicKey, [{ portfolio, address: seat }] = await poolOrders.findSeats(conn, addons.programs.riskController!, me), long = (await client.getPositions(portfolio))[0].side === "long", { relayCfg, feed } = pool.feedProof!;
  const send = (...ixs: TransactionInstruction[]) => sendIxs(conn, wallet, ixs).then(() => true, () => false), ask = (i: number) => send(poolOrders.askClose(pool, { seat, signer: me, qty: poolOrders.ALL, ...(o.any ? {} : { worst: (o.real(i) * (long ? 99n : 101n)) / 100n }) }));
  await ask(0); let no = 0;
  for (let i = 0; i < (o.rounds ?? 60); i++) {
    o.tick(i); const held = []; for (const p of [portfolio, pool.lpPortfolio]) if ((await client.getPositions(p)).length) held.push(poolOrders.fresh(pool, p));
    no = (await send(...held, poolOrders.settleClose(pool, { seat, portfolio, relayCfg, price: feed }))) ? 0 : no + 1;
    const now = (await poolOrders.readSeat(conn, pool, me))!; if (!(await client.getPositions(portfolio)).length) return i + 1;
    if (!now.asked) await ask(i); else if (!o.stay && (await send(poolOrders.dropClose(pool, { seat, signer: me })))) await ask(i);
    if (no >= 3) { const { market } = await client.getMarket("COIN"); await send(poolOrders.look(pool), feedRelay.crank(addons.programs.feedRelay!, { cfg: relayCfg, market: pool.market, source: feed, relayPda: market.oracleAuth, percolator: pool.percolator, pool })); }
  }
  return null;
}
/** a new price, with the time of the one before it in it, as Pyth writes it */
const poster = (a: W) => { still(a.s); let last = a.w.time; return (px: bigint, slots = 5n) => { a.w.warp(slots); a.w.post(a.x, px); if (a.x.kind === "verified") { const d = a.w.data(a.x.source); d.writeBigInt64LE(last, 101); a.w.setData(a.x.source, a.w.sourceOwner, d); last = a.w.time; } }; };

describe.skipIf(!haveOrders).each(kinds)("the single steps, %s market", (kind) => {
  for (const [who, long] of sides) it(`${who}: closed after a few prices; also when the token is 3 % away and nobody else brings the market's price there, for \`worst\` counts from the token's; and with \`worst\` left out`, async () => {
    for (const [off, any] of [[0n, false], [30n, false], [30n, true]] as const) { const a = await world(kind, long), post = poster(a), px = pct(long, off); expect(await follow(a, { real: () => px, tick: () => post(px), any })).toBeLessThan(12); }
  });
  for (const [who, long] of sides) it(`${who}, no price for long after the wish: with dropClose it closes; who only goes on with 2 never gets out`, async () => {
    for (const stay of [false, true]) { const a = await world(kind, long), post = poster(a), n = await follow(a, { real: () => PRICE, stay, tick: (i) => { if (i) post(PRICE); else a.w.warp(300n); } }); if (stay) expect(n).toBeNull(); else expect(n).toBeLessThan(20); expect(a.t.size()).toBe(stay ? buy.qty : 0n); }
  }, 60_000);
  for (const [who, long] of sides) it(`${who}: 2 at every price without leaving one out: with a price every 2 s, the one after the right one is refused on a public feed; a user's market takes it. So is every price before`, async () => {
    const a = await world(kind, long), post = poster(a); a.ask().must(); for (let i = 0; i < 2; i++) { post(PRICE); expect((await a.settle()).ok).toBe(false); } for (let i = 0; i < 6; i++) post(PRICE);
    expect((await a.settle()).ok).toBe(kind === "user"); expect(a.t.size()).toBe(kind === "user" ? 0n : buy.qty);
  });
  for (const [who, long] of sides) for (const off of [3n, 300n]) it(`${who}: a market that nobody has priced for more than maxStaleness, the token ${off === 3n ? "0.3" : "30"} % away: step 5 brings it out, and the market does not end`, async () => {
    const a = await world(kind, long); stale(a); const post = poster(a), px = pct(long, off); expect(await follow(a, { real: () => px, tick: () => post(px), any: true, rounds: 150 })).not.toBeNull(); expect(a.w.market(a.x.market).statusName).toBe("Active");
  }, 90_000);
  for (const [who, long] of sides) it(`${who}: what seatWithdrawable says is paid, and not one more, in each state: open, with a gain, ending, left, resolved, claimed. resolveMarket is refused until the pool's position is out too`, async () => {
    const a = await world(kind, long), { client, pool, w } = a, exact = async (state: string) => {
      const { amount } = await po.seatWithdrawable(a.conn, await a.found()); expect(amount, state).toBeGreaterThan(80n * U); const vault = (await client.vaultAccounts()).vault, was = [a.t.account, a.mine.seat, pool.dex, a.x.market, vault, a.s.ata].map((k) => [k, w.data(k)] as const);
      expect((await a.take(amount + 1n)).ok, state).toBe(false); (await a.take(amount)).must(); for (const [k, d] of was) w.setData(k, k.equals(a.mine.seat) ? pool.program : k.equals(vault) || k.equals(a.s.ata) ? TOKEN_PROGRAM_ID : pool.percolator, d); return amount; // paid, and all as before
    }, po = poolOrders, out = async (holderPortfolio = a.t.account, holderOwner = a.mine.seat) => w.send((await riskExit.buildExit(a.conn, { ...(await a.found()).pool, holderPortfolio, holderOwner })).ixs).must();
    await exact("open"); for (let i = 0; i < 12; i++) w.tick(a.x, pct(!long, 40n), 4n); await exact("with a gain"); expect((await po.seatWithdrawable(a.conn, await a.found())).amount).toBeLessThan((await client.getWithdrawable(a.t.account)).amount); expect((await a.take(U, false)).ok).toBe(false); // `holds: false` with a position
    stale(a); const old = await po.seatWithdrawable(a.conn, await a.found()); expect([old.amount, typeof old.reason]).toEqual([0n, "string"]); w.send(client.startWindDown({ market: a.x.market })).must(); await exact("ending"); await out(); const before = await exact("left"); expect(w.send([po.closeSeat(pool, { wallet: a.s.me, portfolio: a.t.account })], [a.s.wallet]).ok).toBe(false);
    expect(w.send(client.resolveMarket({ market: a.x.market })).code).toBe(119); await out(pool.lpPortfolio, pool.creator); w.send(client.resolveMarket({ market: a.x.market })).must(); await exact("resolved"); w.send(await client.claimResolved({ portfolio: a.t.account, market: a.x.market })).must();
    const last = await exact("claimed"); expect(last).toBeGreaterThan(before); (await a.take(last)).must(); w.send([po.closeSeat(pool, { wallet: a.s.me, portfolio: a.t.account })], [a.s.wallet]).must();
  }, 90_000);
  for (const [who, long] of sides) it(`${who} that has lost more than it has: Core refuses what buildExit gives (107)`, async () => {
    const a = await world(kind, long, false, (U * (kind === "user" ? 9n : 14n)) / 10n), { amount } = await poolOrders.seatWithdrawable(a.conn, await a.found()); (await a.take(amount)).must(); jump(a.s, long ? PRICE / 2n : PRICE * 2n); stale(a); expect(a.w.send((await a.exit()).ixs).code).toBe(107);
  });
  it("nothing opens without the keys of two price servers (1047); with them the same order fills", async () => {
    const a = await world(kind), seat = await a.t.seat(), k = a.pool; a.post(); const order = { seat: seat.address, seq: seat.seq, qty: buy.qty, worst: PRICE * 2n, buys: true, madeSlot: a.w.slot, lastSlot: a.w.slot + 25n };
    for (const [keys, code] of [[[Keypair.generate(), Keypair.generate()], 1047], [a.w.pushers.slice(0, 2), null]] as const) {
      const tx = new Transaction({ feePayer: a.s.me, recentBlockhash: a.w.svm.latestBlockhash() }).add(signOrderIx(a.s.wallet, order), fastFill(k, { seat: seat.address, portfolio: a.t.account, relayCfg: k.feedProof!.relayCfg, relayRoot: deriveRelayRoot(a.addons.programs.feedRelay!)[0], pusherSet: a.w.set.publicKey, source: k.feedProof!.feed, quotes: keys.map((q, i) => ({ keyIdx: i, key: q.publicKey, price: PRICE })), capUsd: a.s.desk.capUsd, seenSlot: a.w.slot, time: Number(a.w.time) }));
      tx.sign(a.s.wallet, ...keys); expect(a.w.sendSigned(tx).code ?? null).toBe(code); expect(a.t.size()).toBe(code ? 0n : buy.qty);
    }
  });
  it("the pool behind the market gained after the withdrawal was asked: it pays exactly what it was worth then, and wants `minPayout`", async () => {
    const s = setUp(kind), c = new LeanClient(s.conn, deploymentFromManifest(s.manifest)), r = Keypair.generate(), at = { receipt: r.publicKey, owner: s.me }; s.w.send(await c.poolDeposit({ ...(await c.previewPoolDeposit({ market: s.x.market, kind: "buffer", amount: 5n * U })), owner: s.me, sourceToken: s.ata, receipt: r.publicKey }), [s.wallet, r]).must();
    s.w.send(await c.poolRequestWithdraw(at), [s.wallet]).must(); const { worth, request, cooldownUntil } = await c.getStake(r.publicKey), from = s.w.tokens(s.ata); s.w.warp((request!.unlockSlot > cooldownUntil ? request!.unlockSlot : cooldownUntil) - s.w.slot);
    const d = s.w.data(s.x.market); d.writeBigUInt64LE((s.w.market(s.x.market).buffer * 11n) / 10n, MktOff.buffer); s.w.setData(s.x.market, s.w.programs.percolator, d); expect(await failed(c.poolWithdraw({ ...at, destToken: s.ata }))).toMatch(/gained after/); s.w.send(await c.poolWithdraw({ ...at, destToken: s.ata, minPayout: 1n }), [s.wallet]).must(); expect(s.w.tokens(s.ata) - from).toBe(worth);
  });
});
it("a number that `send` gives and orderErrorText does not know: describeCompanionError or leanErrorName has its name", () => { expect([107, 1025].map(orderErrorText)).toEqual([null, null]); expect(leanErrorName(107)).toBe("insufficientMargin"); expect(describeCompanionError(1025)!.name).toBe("leverage"); });
