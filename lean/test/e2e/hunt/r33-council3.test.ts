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
    const px = (w.mark(x) * 880n) / 1000n; w.warp(4n); w.post(x, px); w.send((await o.step()).crank!).must(); const soon = await o.step(); expect(soon.why).toContain("the market's has to move first"); expect(soon).not.toHaveProperty("crank");
    const { rounds, why } = await o.alone(60, px); expect(rounds).toBeGreaterThan(0); expect(o.t.size()).toBe(0n); expect(why).toContain("too far from the market's");
  }, 60_000);
  it("the price is past the user's `worst`: no crank for it", async () => {
    const { s, step } = await owed(120n, 15n), px = (s.w.mark(s.x) * 880n) / 1000n; s.w.warp(3n); s.w.post(s.x, px); const q = await step((px * 102n) / 100n); expect(q).not.toHaveProperty("crank"); expect(q).not.toHaveProperty("why");
  }, 60_000);
  /** the pool with little money: it carries only a part of the close */
  const poor = async (theirs = 4n * U, has = 60n) => { const o = await owed(40n, 26n, 9_000n, theirs), { w } = o.s, { k } = o; w.send([po.fresh(k, k.lpPortfolio)]).must(); const p = w.data(k.lpPortfolio), l = w.portfolio(k.lpPortfolio), want = has * U; p.writeBigUInt64LE(want > l.totalLockedMm ? want - l.totalLockedMm : 0n, PflOff.capital); w.setData(k.lpPortfolio, k.percolator, p); return { ...o, px: (w.mark(o.s.x) * 960n) / 1000n }; };
  it("the pool takes only a part, and Core owes the seat a gain: the Refresh that lets that part through is there, and `why` says so", async () => {
    const { t, alone, px } = await poor(), before = t.size(), r = await alone(12, px); expect(r.why).toContain("Core owes this seat a gain"); expect(r.did[r.did.indexOf("crank") + 1]).toBe("settle"); expect(t.size()).toBeLessThan(before);
  }, 60_000);
  it("the pool takes only a part, a gain is owed, and the seat's money pays for the part that the pool holds: nothing holds that up", async () => {
    const { s, k, t, step } = await poor(), { w, x } = s, p = w.portfolio(t.account), d = w.data(t.account); d.writeBigUInt64LE(121n * U - p.totalLockedMm, PflOff.capital); w.setData(t.account, k.percolator, d);
    let q = await step(); w.send(q.ixs, [s.wallet]).must(); w.warp(16n); w.post(x, (w.mark(x) * 995n) / 1000n); q = await step(); expect(q).not.toHaveProperty("why"); expect(q).not.toHaveProperty("crank"); const before = t.size(); w.send(q.settle!).must(); expect(t.size()).toBeLessThan(before);
  }, 60_000);
  it("the pool itself closes the seat and has no money for the owner's part: a gain is owed, the margin of the rest is missing, and `why` says so", async () => {
    const { s, k, t, seat, step } = await poor(), { w, x } = s, d = w.data(t.account); d.writeBigUInt64LE(0n, PflOff.capital); w.setData(t.account, k.percolator, d); stop(s); w.send([po.closeWinner(k, { seat: seat.address, portfolio: t.account })]).must();
    let q = await step(); expect(q.forced).toBe(true); w.send(q.ixs, [s.wallet]).must(); w.warp(16n); w.post(x, (w.mark(x) * 995n) / 1000n); q = await step(); expect(w.send(q.settle!).code).toBe(108); expect(q.why).toContain("Core owes this seat a gain"); w.send(q.crank!).must(); w.send(q.settle!).must();
  }, 60_000);
  it("the pool counts its money without what this seat pays it for the way: it takes less than all, the margin of the rest is missing, and `why` says so", async () => {
    const o = await owed(60n, 15n), { s, k, t, step } = o, { w, x } = s; w.send([po.fresh(k, k.lpPortfolio)]).must(); for (const [a, want] of [[k.lpPortfolio, 80n * U], [t.account, 47n * U]] as const) { const p = w.portfolio(a), d = w.data(a); d.writeBigUInt64LE(want - p.totalLockedMm, PflOff.capital); w.setData(a, k.percolator, d); }
    const px = (w.mark(x) * 940n) / 1000n; let q = await step(); w.send(q.ixs, [s.wallet]).must(); w.warp(16n); w.post(x, px); q = await step(); expect(w.send(q.settle!).code).toBe(108); expect(q.why).toContain("Core owes this seat a gain"); w.send(q.crank!).must(); const before = t.size(); w.send(q.settle!).must(); expect(t.size()).toBeLessThan(before);
  }, 60_000);
  it("the pool holds nothing of the other side and takes only a part, a gain is owed: `why` says so", async () => {
    const { s, k, t, step } = await poor(6n * U, 200n), { w, x } = s, d = w.data(t.account); d.writeBigUInt64LE(0n, PflOff.capital); w.setData(t.account, k.percolator, d);
    let q = await step(); w.send(q.ixs, [s.wallet]).must(); w.warp(16n); w.post(x, (w.mark(x) * 995n) / 1000n); q = await step(); expect(w.send(q.settle!).code).toBe(108); expect(q.why).toContain("Core owes this seat a gain"); w.send(q.crank!).must(); const before = t.size(); w.send(q.settle!).must(); expect(t.size()).toBeLessThan(before);
  }, 60_000);
  it("the pool takes only a part and the gain is paid: what is left waits for the pool's money, and `why` does not blame the seat", async () => {
    const { s, k, t, loser, step, px } = await poor(), { w, x } = s; w.send([po.fresh(k, loser.account)]).must(); for (let i = 0; i < 12; i++) { w.warp(3n); w.post(x, px); const q = await step(); expect(q.why).toBeUndefined(); expect(q).not.toHaveProperty("crank"); if (q.ixs.length) w.send(q.ixs, [s.wallet]).must(); if (q.settle) w.send(q.settle); } expect(t.size()).toBeGreaterThan(0n);
  }, 60_000);
});
describe.skipIf(!haveOrders)("a step of the market's price that would do harm", () => {
  /** the seat's own money, all of it settled */
  const money = ({ s, t }: Awaited<ReturnType<typeof owed>>) => { const p = s.w.portfolio(t.account); return p.capital + p.totalLockedMm; };
  it.each([[190n, "further than the tenth", 0n], [60n, "nearer than the tenth", 0n], [104n, "a little further than the tenth, and the seat has 109 thousandths", 109n]] as const)("the pool itself closes the seat, the token %s thousandths away (%s), no gain owed: no crank and no `why`, and the seat gets the price of now", async (gap, _, has) => {
    const o = await owed(gap, 10n, 3_000n, U / 100n), { w, x } = o.s, px = (w.mark(x) * (1000n - gap)) / 1000n; stop(o.s); w.send([po.closeWinner(o.k, { seat: o.seat.address, portfolio: o.t.account })]).must();
    if (has) { const p = w.portfolio(o.t.account), d = w.data(o.t.account); d.writeBigUInt64LE((((w.mark(x) * 46n) / 10n) * has) / 1000n - p.totalLockedMm, PflOff.capital); w.setData(o.t.account, o.k.percolator, d); }
    const had = money(o); let q = await o.step(); for (let i = 0; i < 3 && !q.settle; i++) { w.warp(4n); w.post(x, px); q = await o.step(); expect(q.forced).toBe(true); expect(q).not.toHaveProperty("crank"); expect(q).not.toHaveProperty("why"); if (q.ixs.length) w.send(q.ixs, [o.s.wallet]).must(); }
    w.send(q.settle!).must(); const off = (w.mark(x) * (gap > 100n ? 100n : gap)) / 1000n; expect(o.t.size()).toBeLessThan(U / 10n); expect(had - money(o)).toBeLessThanOrEqual((off * 46n) / 10n + U / 100n);
  }, 60_000);
  it("the pool itself closes the seat again and again, the token is more than a tenth away, a gain is owed and its loser is broke: then steps of the market's price are the way out", async () => {
    const o = await owed(150n, 26n, 300n, (U * 26n) / 10n), { w, x } = o.s, px = (w.mark(x) * 850n) / 1000n, had = money(o), start = 100n * U; let rounds = 0, last = 0n;
    for (; rounds < 90 && o.t.size() > 0n; rounds++) { w.warp(3n); w.post(x, px); stop(o.s); if (w.slot > last + 151n) { w.send([po.closeWinner(o.k, { seat: o.seat.address, portfolio: o.t.account })]); last = w.slot; } const q = await o.step(); if (q.ixs.length) w.send(q.ixs, [o.s.wallet]); for (const ixs of [q.crank, q.settle]) if (ixs) w.send(ixs); }
    expect(o.t.size()).toBe(0n); expect(rounds).toBeGreaterThan(5); const owes = w.portfolio(o.t.account).legs.reduce((sum, l) => sum + l.posPnl, 0n); expect(money(o) + owes).toBeGreaterThan(had + ((px - start) * 46n) / 10n - U); // all of it at the token's price: a little paid, the rest on record until the broke seat is closed
  }, 90_000);
  it.each([[250n, "the pool holds a part"], [80n, "nearer than the tenth, after a loss"]] as const)("the seat has less than the way to the token's price, %s thousandths (%s): no crank, which would only cost it, and `why` says what it waits for", async (gap, how) => {
    const o = await owed(gap, 10n), { w, x } = o.s; if (how !== "the pool holds a part") { for (let i = 0; i < 20 && w.mark(x) > 86n * U; i++) { w.warp(25n); w.post(x, (w.mark(x) * 97n) / 100n); w.send([po.look(o.k), w.crankIx(x)]).must(); } w.send([po.fresh(o.k, o.t.account), po.fresh(o.k, o.k.lpPortfolio)]).must(); }
    const had = money(o), px = (w.mark(x) * (1000n - gap)) / 1000n, r = await o.alone(20, px); expect(r.did.filter((d) => d.startsWith("crank"))).toEqual([]); expect(r.why).toContain("does not pay for this close at the token's price"); expect(money(o)).toBe(had);
    w.warp(3n); w.post(x, w.mark(x)); for (let i = 0; i < 6 && o.t.size() > 0n; i++) { const q = await o.step(); expect(q).not.toHaveProperty("why"); if (q.ixs.length) w.send(q.ixs, [o.s.wallet]).must(); if (q.settle) w.send(q.settle).must(); w.warp(3n); w.post(x, w.mark(x)); } expect(o.t.size()).toBe(0n); // the token came back: out at once, with all of it
  }, 60_000);
  it("the pool holds nothing of the other side and the seat has less than the way: the same", async () => {
    const o = await owed(250n, 10n, 9_000n, 10n * U), r = await o.alone(12); expect(r.did.filter((d) => d.startsWith("crank"))).toEqual([]); expect(r.why).toContain("does not pay for this close at the token's price");
  }, 60_000);
  it("the seat is broke at the market's own price: `why` names `closeUnder`", async () => {
    const o = await owed(0n, 10n), { w, x } = o.s, d = w.data(x.market); for (let i = 0; i < 40 && w.mark(x) > 78n * U; i++) { w.warp(25n); w.post(x, (w.mark(x) * 97n) / 100n); w.send([po.look(o.k), w.crankIx(x)]).must(); } void d;
    w.warp(3n); w.post(x, w.mark(x)); const q = await o.step(); expect(q.why).toContain("`closeUnder` closes it"); if (q.settle) expect(w.send(q.settle).code).toBe(107);
    w.warp(w.market(x.market).maxStaleness + 5n); w.post(x, w.mark(x)); const old = await o.step(); expect(old).toMatchObject({ ixs: [], crank: [{}, {}] }); expect(old.why).toContain("`closeUnder` closes it"); // and without a price for long: the crank that brings one, and the reason all the same
  }, 60_000);
});
describe.skipIf(!haveOrders)("small seats, and a list that shows nothing", () => {
  it("the seat that lost is broke, and 30 small seats owe a little: `crank` refreshes them and moves the price in one transaction, so they delay nobody", async () => {
    const free = await owed(160n, 26n, 500n), a = await free.alone(120); expect(a.rounds).toBeGreaterThan(0);
    const { s, alone } = await owed(160n, 26n, 500n), px = (s.w.mark(s.x) * 840n) / 1000n; for (let i = 0; i < 30; i++) await other(s, true, U / 100n, 900n);
    const b = await alone(120, px); expect(b.rounds).toBeGreaterThan(0); expect(b.rounds).toBeLessThan(a.rounds + 12); expect(b.did.filter((x) => x.startsWith("crank ")).length).toBe(0);
  }, 110_000);
  it("small longs that a step makes broke do not undo it: the Refreshes come first, the step last", async () => {
    const o = await owed(300n, 26n, 500n), { w } = o.s, px = (w.mark(o.s.x) * 700n) / 1000n;
    for (let i = 0n; i < 6n; i++) { const u = await other(o.s, true, U / 10n, 300n), l = w.portfolio(u.account), d = w.data(u.account), want = 3_500_000n + i * 17_000n; d.writeBigUInt64LE(want - l.totalLockedMm, PflOff.capital); w.setData(u.account, o.k.percolator, d); } // they go broke on the way, each at another place within two steps
    const r = await o.alone(300, px); expect(r.rounds).toBeGreaterThan(0); expect(r.did.filter((x) => x.startsWith("crank ")).length).toBeLessThan(5);
  }, 110_000);
  it("another winner's gain on record has shrunk: its Refresh lowers what the market owes, so it is in `crank`", async () => {
    const o = await owed(90n, 22n, 9_000n), { w, x } = o.s, rich = await other(o.s, true, U, 900n); for (let i = 0; i < 60; i++) { w.warp(25n); w.post(x, (w.mark(x) * 103n) / 100n); w.send([po.look(o.k), w.crankIx(x)]).must(); } w.send([po.fresh(o.k, rich.account), po.fresh(o.k, o.t.account)]).must(); expect(w.portfolio(rich.account).legs[0].posPnl).toBeGreaterThan(0n);
    for (let i = 0; i < 12; i++) { w.warp(25n); w.post(x, (w.mark(x) * 97n) / 100n); w.send([po.look(o.k), w.crankIx(x)]).must(); } w.warp(3n); w.post(x, (w.mark(x) * 910n) / 1000n);
    const q = await o.step(), named = (a: { toBase58(): string }) => q.crank?.some((ix) => ix.keys.some((k) => k.pubkey.toBase58() === a.toBase58())); expect(q.why).toContain("Core owes this seat a gain"); expect(named(rich.account)).toBe(true); expect(named(o.t.account)).toBe(false);
  }, 90_000);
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
