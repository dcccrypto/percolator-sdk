/** What round 3 of the review found: a close that Core refuses for the margin of the rest, small seats that hid what helps, a node that lists nothing, and `late` said too early. The rows are the reviewers' own cases. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { PflOff } from "../../../src/index.js";
import { haveOrders } from "../launch-world.js";
import { U, buy, po, seated, setUp, type S } from "./r7-kit.js";
const realSet = setTimeout, realNow = Date.now.bind(Date), X = 4;
const faster = () => { const t0 = realNow(); vi.stubGlobal("setTimeout", (f: () => void, ms = 0) => realSet(f, ms / X)); vi.spyOn(Date, "now").mockImplementation(() => t0 + (realNow() - t0) * X); };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
/** the pool is at its stop: the market's price waits */
const stop = ({ w, x }: S) => { const d = w.data(x.keys.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(w.mark(x), 400); d.writeBigUInt64LE(w.slot, 408); w.setData(x.keys.cfg, x.keys.program, d); };
type Call = (...a: unknown[]) => Promise<unknown>;
const other = async (s: S, long: boolean, qty: bigint, money: bigint) => {
  const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const ata = s.w.tokenAccount(me, money * U), u = await seated({ ...s, wallet, me, ata } as S); s.w.send(await s.w.client.deposit({ portfolio: u.account, depositor: me, sourceToken: ata, amount: (money - 100n) * U }), [wallet]).must();
  s.desk.price = s.w.mark(s.x); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, buys: long, qty, worst: long ? s.w.mark(s.x) * 2n : 1n })).toMatchObject({ filled: true }); return u;
};
/** a long at 5x whose price has risen to `grow` tenths; the seat that lost it was never refreshed, so Core owes the gain. The token is `gap` thousandths under the market's price */
const owed = async (gap: bigint, grow: bigint, rich = 3_000n, theirs = 4n * U) => {
  const s = setUp(), { w, x } = s, k = x.keys, d = w.data(k.cfg); d.writeBigUInt64LE(500n, 360); d.writeBigUInt64LE(500n, 272); w.setData(k.cfg, k.program, d); const t = await seated(s), loser = await other(s, false, theirs, rich);
  s.desk.price = w.mark(x); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: true, qty: (U * 46n) / 10n, worst: w.mark(x) * 2n })).toMatchObject({ filled: true });
  const goal = (w.mark(x) * grow) / 10n; for (let i = 0; i < 420 && w.mark(x) < goal; i++) { w.warp(25n); w.post(x, (w.mark(x) * 103n) / 100n); w.send([po.look(k), w.crankIx(x)]).must(); }
  const seat = { pool: k, portfolio: t.account, address: (await t.seat()).address }, step = (worst = 1n) => po.closeStep(s.conn, seat, { signer: s.me, worst, feedProof: k.feedProof });
  /** what the README's program does, every 3 slots; nobody else sends anything but the pushers' prices */
  const alone = async (rounds: number, path?: bigint) => { const px = path ?? (w.mark(x) * (1000n - gap)) / 1000n, did: string[] = []; let why = ""; for (let n = 1; n <= rounds; n++) { w.warp(3n); w.post(x, px); const q = await step(); if (!q.open) return { did, why, rounds: n }; why ||= q.why ?? ""; if (q.ixs.length) w.send(q.ixs, [s.wallet]).must(); for (const [name, ixs] of [["crank", q.crank], ["settle", q.settle]] as const) if (ixs) { const r = w.send(ixs); did.push(`${name}${r.ok ? "" : ` ${r.code}`}`); } } return { did, why, rounds: 0 }; };
  return { s, t, k, seat, loser, alone, step };
};
describe.skipIf(!haveOrders)("the token is more than 10 % from the market's price: the pool closes only what it holds, and Core wants the initial margin for the rest", () => {
  it("a gain is owed: a Refresh of the seat that lost it, and the user gets out alone with it", async () => {
    const { t, alone } = await owed(120n, 15n), { rounds, why, did } = await alone(40);
    expect(rounds).toBeGreaterThan(0); expect(t.size()).toBe(0n); expect(why).toContain("Core owes this seat a gain"); expect(did.filter((x) => x === "settle 107").length).toBeLessThan(3);
  }, 60_000);
  it("no gain at all, 3 % down: steps of the market's price, `why` says so, and the user gets out alone", async () => {
    const o = await owed(0n, 10n), { w, x } = o.s; for (let i = 0; i < 4; i++) { w.warp(25n); w.post(x, (w.mark(x) * 97n) / 100n); w.send([po.look(o.k), w.crankIx(x)]).must(); } w.send([po.fresh(o.k, o.t.account), po.fresh(o.k, o.k.lpPortfolio)]);
    const { rounds, why } = await o.alone(60, (w.mark(x) * 880n) / 1000n); expect(rounds).toBeGreaterThan(0); expect(o.t.size()).toBe(0n); expect(why).toContain("too far from the market's");
  }, 60_000);
  it("the price is past the user's `worst`: no crank for it", async () => {
    const { s, step } = await owed(120n, 15n), px = (s.w.mark(s.x) * 880n) / 1000n; s.w.warp(3n); s.w.post(s.x, px); const q = await step((px * 102n) / 100n); expect(q).not.toHaveProperty("crank"); expect(q).not.toHaveProperty("why");
  }, 60_000);
  it("the pool has too little money for its side: `why` does not blame this seat for it", async () => {
    const { s, t, k, step } = await owed(40n, 26n), { w, x } = s; w.send([po.fresh(k, k.lpPortfolio)]).must(); const p = w.data(k.lpPortfolio), l = w.portfolio(k.lpPortfolio), want = 60n * U; p.writeBigUInt64LE(want > l.totalLockedMm ? want - l.totalLockedMm : 0n, PflOff.capital); w.setData(k.lpPortfolio, k.percolator, p);
    const px = (w.mark(x) * 960n) / 1000n; let refused = 0; for (let i = 0; i < 25; i++) { w.warp(3n); w.post(x, px); const q = await step(); expect(q.why).toBeUndefined(); if (q.ixs.length) w.send(q.ixs, [s.wallet]).must(); if (q.settle && w.send(q.settle).code === 107) refused++; } expect(refused).toBeGreaterThan(5); expect(t.size()).toBeGreaterThan(0n);
  }, 60_000);
});
describe.skipIf(!haveOrders)("small seats, and a list that shows nothing", () => {
  it("the seat that lost is broke, and 30 small seats owe a little: `crank` refreshes them and moves the price in one transaction, so they delay nobody", async () => {
    const free = await owed(160n, 26n, 500n), a = await free.alone(120); expect(a.rounds).toBeGreaterThan(0);
    const { s, alone } = await owed(160n, 26n, 500n), px = (s.w.mark(s.x) * 840n) / 1000n; for (let i = 0; i < 30; i++) await other(s, true, U / 100n, 900n);
    const b = await alone(120, px); expect(b.rounds).toBeGreaterThan(0); expect(b.rounds).toBeLessThan(a.rounds + 12); expect(b.did.filter((x) => x.startsWith("crank ")).length).toBe(0);
  }, 110_000);
  it("a node that lists no seats and gives no error: `why` does not say that nobody is left", async () => {
    const { s, step } = await owed(90n, 26n); s.w.warp(3n); s.w.post(s.x, (s.w.mark(s.x) * 910n) / 1000n); (s.conn as never as Record<string, Call>).getProgramAccounts = async () => [];
    const q = await step(); expect(q.why).toContain("this node did not show them"); expect(q.why).not.toContain("nobody is left"); expect(q.crank).toBeDefined();
  }, 60_000);
  it("the same while the market's price waits for its pool", async () => {
    const s = setUp(), { w, x } = s, k = x.keys, t = await seated(s); s.desk.price = w.mark(x); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: true, qty: U / 10n, worst: w.mark(x) * 2n })).toMatchObject({ filled: true }); w.tick(x, w.mark(x)); await other(s, false, 10n * U, 900n);
    const px = (w.mark(x) * 85n) / 100n, seat = { pool: k, portfolio: t.account, address: (await t.seat()).address }; stop(s); w.warp(3n); w.post(x, px); (s.conn as never as Record<string, Call>).getProgramAccounts = async () => [];
    const q = await po.closeStep(s.conn, seat, { signer: s.me, worst: 1n, feedProof: k.feedProof }); expect(q.why).toContain("its list leaves out this very seat"); expect(q).not.toHaveProperty("crank");
  }, 60_000);
  it("a gain is owed, the market's price waits and the node refuses lists: `why` still names the gain, which comes first", async () => {
    const { s, step } = await owed(120n, 24n, 9_000n, 10n * U); /* the pool is long, so the price waits on its way down; 9 % under it is not too far for Core, but more than this seat's settled money */ stop(s); s.w.warp(3n); s.w.post(s.x, (s.w.mark(s.x) * 910n) / 1000n); (s.conn as never as Record<string, Call>).getProgramAccounts = async () => { throw new Error("410 Gone"); };
    const q = await step(); expect(q.why).toContain("Core owes this seat a gain"); expect(q.why).toContain("410 Gone"); expect(q).not.toHaveProperty("crank");
  }, 60_000);
  it("the market has had no price for `maxStaleness` and its price waits: `crank` brings the price first, and closes nobody", async () => {
    const s = setUp(), { w, x } = s, k = x.keys, t = await seated(s); s.desk.price = w.mark(x); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: true, qty: U / 10n, worst: w.mark(x) * 2n })).toMatchObject({ filled: true }); w.tick(x, w.mark(x)); await other(s, false, 10n * U, 900n);
    const seat = { pool: k, portfolio: t.account, address: (await t.seat()).address }; w.warp(w.market(x.market).maxStaleness + 5n); stop(s); w.post(x, (w.mark(x) * 85n) / 100n);
    const q = await po.closeStep(s.conn, seat, { signer: s.me, worst: 1n, feedProof: k.feedProof }); expect(q.why).toBeUndefined(); expect(q.crank?.at(-1)?.data).toEqual(w.crankIx(x).data);
  }, 60_000);
});
describe.skipIf(!haveOrders)("`late` from a node whose slot is ahead and whose state is behind", () => {
  it.each([[380, false], [440, false], [380, true], [440, true]] as const)("%s ms a slot, one server names the node's slot: %s. An order that filled in its last slot is not called late", async (slotMs, liar) => {
    for (const lag of [3n, 4n]) {
      const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn), address = (await t.seat()).address; faster();
      let m0: Record<string, string> | null = null, at = 0, s0 = 0n, last = 0n, before: { data: Buffer }[] | null = null;
      const sync = async () => { if (!m0) return; const want = s0 + BigInt(Math.floor((Date.now() - at) / slotMs)); if (!before && want >= last) { if (last > s.w.slot) s.w.warp(last - s.w.slot); s.w.post(s.x, s.w.mark(s.x)); s.desk.price = s.w.mark(s.x); before = await old([address], "confirmed") as { data: Buffer }[]; expect(s.desk.fill(m0).ok).toBe(true); } if (want > s.w.slot) s.w.warp(want - s.w.slot); };
      s.desk.odd = (from, m, tell) => { if (m.t === "order") { if (!m0) { m0 = m; at = Date.now(); s0 = s.w.slot; last = po.parseOrder(Buffer.from(m.order, "base64")).lastSlot; } return true; } void sync().then(() => { tell({ t: "ready", pool: m.pool, slot: `${liar && from === 0 && m0 ? s.w.slot + 60n : s.w.slot - 1n}`, price: `${s.w.mark(s.x)}`, capUsd: "1000000000000", minUsd: "1" }); }); return true; };
      node.getMultipleAccountsInfo = async (...a) => { await sync(); let r = await old(...a) as { data: Buffer }[]; if (m0) { const d = Buffer.from(r.at(-1)!.data); if (before && s.w.slot < last + lag) r = [before[0], ...r.slice(1)]; d.writeBigUInt64LE(s.w.slot + 60n, 0); r = [...r.slice(0, -1), { ...r.at(-1)!, data: d }]; } return r; };
      expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); vi.unstubAllGlobals(); vi.restoreAllMocks();
    }
  }, 40_000);
});
