/** What round 4 of the review found: an old market where the pool's own close goes at once and a step only costs, a list that leaves out the seat that lost, and the reason in the quickstart's last sentence, which no row held. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { LegOff, PflOff } from "../../../src/index.js";
import { haveOrders } from "../launch-world.js";
import { U, failed, po, seated, setUp, type S } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const other = async (s: S, long: boolean, qty: bigint, money: bigint) => {
  const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const ata = s.w.tokenAccount(me, money * U), u = await seated({ ...s, wallet, me, ata } as S); s.w.send(await s.w.client.deposit({ portfolio: u.account, depositor: me, sourceToken: ata, amount: (money - 100n) * U }), [wallet]).must();
  s.desk.price = s.w.mark(s.x); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, buys: long, qty, worst: long ? s.w.mark(s.x) * 2n : 1n })).toMatchObject({ filled: true }); return u;
};
/** the user has `mine` of the long side, somebody else 1 of the short one; then the price has gone to `goal` hundredths, and nobody was refreshed */
const world = async (mine: bigint, lev: bigint, goal: bigint, money: bigint) => {
  const s = setUp(), { w, x } = s, k = x.keys, d = w.data(k.cfg); d.writeBigUInt64LE(lev, 360); d.writeBigUInt64LE(lev, 272); w.setData(k.cfg, k.program, d); const t = await seated(s), loser = await other(s, false, goal > 100n ? 4n * U : U, money), start = w.mark(x);
  s.desk.price = start; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: true, qty: mine, worst: start * 2n })).toMatchObject({ filled: true });
  for (let i = 0; i < 420 && (goal > 100n ? w.mark(x) < (start * goal) / 100n : w.mark(x) > (start * goal) / 100n); i++) { w.warp(25n); w.post(x, (w.mark(x) * (goal > 100n ? 103n : 97n)) / 100n); w.send([po.look(k), w.crankIx(x)]).must(); }
  const seat = { pool: k, portfolio: t.account, address: (await t.seat()).address }, step = () => po.closeStep(s.conn, seat, { signer: s.me, worst: 1n, feedProof: k.feedProof });
  return { s, w, x, k, t, loser, seat, step, money: () => { const p = w.portfolio(t.account); return p.capital + p.totalLockedMm; } };
};
describe.skipIf(!haveOrders)("round 4", () => {
  /** an old market: no crank for longer than maxStaleness, and the pool closes the seat, which is worth `per` thousandths of its position */
  const old = async (per: bigint) => {
    const r = await world((19n * U) / 10n, 300n, 96n, 2_000n), { w, x, k, t, seat } = r; w.send([po.fresh(k, t.account)]).must();
    const mark = w.mark(x), size = t.size(), want = (((size * mark) / U) * per) / 1000n, p = w.portfolio(t.account), d = w.data(t.account), lock = want < p.totalLockedMm ? want : p.totalLockedMm;
    d.writeBigUInt64LE(want - lock, PflOff.capital); d.writeBigUInt64LE(lock, PflOff.totalLockedMm); d.writeBigUInt64LE(lock, PflOff.headerSize + p.legs[0].index * PflOff.legStride + LegOff.lockedMm); w.setData(t.account, k.percolator, d);
    w.warp(4_600n); const c = w.data(k.cfg); c.writeBigUInt64LE(40_000n * U, 392); c.writeBigUInt64LE(mark, 400); c.writeBigUInt64LE(w.slot, 408); w.setData(k.cfg, k.program, c); w.send([po.closeWinner(k, { seat: seat.address, portfolio: t.account })]).must();
    return { ...r, mark, size, want };
  };
  // the token's price in thousandths of the market's. 930: the seat's money does not pay for the way there, and the market's own price is all that the pool's close needs
  for (const [per, first, token] of [[20n, "settle", 970n], [45n, "settle", 970n], [60n, "crank", 970n], [250n, "crank", 970n], [60n, "crank", 930n]] as const) it(`no crank for longer than maxStaleness, the pool closes the seat, which is worth ${per} thousandths of its position, the token stands at ${token}: ${first} comes first`, async () => {
    const { s, w, x, t, step, money, mark, size, want } = await old(per);
    const did: string[] = [];
    for (let n = 0; n < 10 && t.size() === size; n++) { w.warp(3n); w.post(x, (mark * token) / 1000n); const q = await step(); if (q.ixs.length) w.send(q.ixs, [s.wallet]).must(); for (const [name, ixs] of [["crank", q.crank], ["settle", q.settle]] as const) if (ixs) { did.push(name); w.send(ixs).must(); } }
    expect(did).toEqual(first === "settle" ? ["settle"] : ["crank", "settle"]); expect(t.size()).toBe(size - U + U / 10n); // the pool had 0.9 of the other side
    if (first === "settle") { expect(w.mark(x)).toBe(mark); expect(money()).toBe(want); } // nothing was taken
  }, 60_000);
  it("the same with the token's price on the seat's side: a step would help, and the close goes at once all the same: both are offered", async () => {
    const { w, x, t, step, money, mark, size, want } = await old(20n); w.warp(3n); w.post(x, (mark * 1_030n) / 1000n); const q = await step();
    expect(q.crank).toBeDefined(); expect(q.settle).toBeDefined(); w.send(q.settle!).must(); expect(t.size()).toBe(size - U + U / 10n); expect(w.mark(x)).toBe(mark); expect(money()).toBe(want);
  }, 60_000);
  it("the node's list has the user's own seat and not the one that lost: `why` does not say that nobody is left", async () => {
    const { s, w, x, seat, step } = await world((46n * U) / 10n, 500n, 260n, 3_000n), node = s.conn as never as { getProgramAccounts: (...a: unknown[]) => Promise<unknown> }, real = node.getProgramAccounts.bind(s.conn); let hide = true;
    node.getProgramAccounts = async (...a) => { const r = await real(...a) as { value?: unknown }, rows = (r.value ?? r) as { pubkey: { equals(k: unknown): boolean } }[], kept = hide ? rows.filter((v) => v.pubkey.equals(seat.address)) : rows; expect(rows).toHaveLength(2); return Array.isArray(r) ? kept : { ...r, value: kept }; };
    w.warp(3n); w.post(x, (w.mark(x) * 910n) / 1000n); const part = await step(); hide = false; const whole = await step();
    expect(part.why).toContain("the list is not whole (ask another node as well)"); expect(part.why).not.toContain("nobody is left"); expect(part.crank).toBeDefined();
    expect(whole.why).toContain("`crank` does that"); expect(whole.crank).toHaveLength(1);
  }, 60_000);
  it("the quickstart gives up on a close that is asked on the chain: its last sentence has the limit, and what holds the close up", async () => {
    const { s, w, x } = await world((46n * U) / 10n, 500n, 100n, 3_000n); s.desk.down.add(0).add(1).add(2); w.warp(3n); w.post(x, (w.mark(x) * 700n) / 1000n);
    const said = await failed(s.go()); expect(said).toMatch(/still open: a close of it is asked on the chain at .* or better/); expect(said).toContain("this seat's money does not pay for this close at the token's price: it waits until that comes back");
  }, 60_000);
});
