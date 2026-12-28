/** What round 2 of the review found: a close that nothing moved and nobody explained, and `send` with a node that is wrong or slow. The rows are the reviewers' own cases. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { noOlderThan } from "../../../src/index.js";
import { haveOrders } from "../launch-world.js";
import { U, buy, po, seated, setUp, type S } from "./r7-kit.js";
const realSet = setTimeout, realNow = Date.now.bind(Date), X = 25;
const faster = () => { const t0 = realNow(); vi.stubGlobal("setTimeout", (f: () => void, ms = 0) => realSet(f, ms / X)); vi.spyOn(Date, "now").mockImplementation(() => t0 + (realNow() - t0) * X); };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
type Call = (...a: unknown[]) => Promise<unknown>;
const other = async (s: S, long: boolean, qty: bigint, money: bigint) => {
  const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const ata = s.w.tokenAccount(me, money * U), u = await seated({ ...s, wallet, me, ata } as S); s.w.send(await s.w.client.deposit({ portfolio: u.account, depositor: me, sourceToken: ata, amount: (money - 100n) * U }), [wallet]).must();
  s.desk.price = s.w.mark(s.x); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, buys: long, qty, worst: long ? s.w.mark(s.x) * 2n : 1n })).toMatchObject({ filled: true }); return u;
};
/** the user has won 1.6 times their stake at 5x, and the seat that lost it was never refreshed: Core owes the gain. The token is `gap` thousandths worse than the market's price */
const owed = async (gap: bigint) => {
  const s = setUp(), { w, x } = s, k = x.keys, d = w.data(k.cfg); d.writeBigUInt64LE(500n, 360); d.writeBigUInt64LE(500n, 272); w.setData(k.cfg, k.program, d); const t = await seated(s), loser = await other(s, false, 4n * U, 3_000n);
  s.desk.price = w.mark(x); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: true, qty: (U * 46n) / 10n, worst: w.mark(x) * 2n })).toMatchObject({ filled: true });
  const goal = (w.mark(x) * 26n) / 10n; for (let i = 0; i < 420 && w.mark(x) < goal; i++) { w.warp(25n); w.post(x, (w.mark(x) * 103n) / 100n); w.send([po.look(k), w.crankIx(x)]).must(); }
  const px = (w.mark(x) * (1000n - gap)) / 1000n, seat = { pool: k, portfolio: t.account, address: (await t.seat()).address }, step = (worst = 1n) => po.closeStep(s.conn, seat, { signer: s.me, worst, feedProof: k.feedProof });
  /** what the README's program does, every 3 slots; nobody else sends anything but the pushers' prices */
  const alone = async (rounds: number, worst?: bigint) => { const did: string[] = []; for (let n = 1; n <= rounds; n++) { w.warp(3n); w.post(x, px); const q = await step(worst); if (!q.open) return { did, rounds: n }; if (q.ixs.length) w.send(q.ixs, [s.wallet]).must(); for (const [name, ixs] of [["crank", q.crank], ["settle", q.settle]] as const) if (ixs) { const r = w.send(ixs); did.push(`${name}${r.ok ? "" : ` ${r.code}`}`); } } return { did, rounds: 0 }; };
  return { s, t, k, seat, loser, px, alone };
};
describe.skipIf(!haveOrders)("a gain that Core still owes, and the way from the market's price to the token's is more than the settled money", () => {
  it.each([90n, 120n])("%s/1000: `crank` is there, and the user gets out alone", async (gap) => {
    const { t, alone } = await owed(gap), { did, rounds } = await alone(60); expect(rounds).toBeGreaterThan(0); expect(t.size()).toBe(0n); expect(did).toContain("crank"); expect(did.at(-1)).toBe("settle");
  }, 60_000);
  it("a part of it: refused with 108 as well, and then closed", async () => {
    const { s, t, k, seat, px, alone } = await owed(90n), all = t.size(); s.w.send([po.askClose(k, { seat: seat.address, signer: s.me, qty: 2n * U, worst: 1n })], [s.wallet]).must();
    s.w.warp(16n); s.w.post(s.x, px); const refused = s.w.send([po.fresh(k, t.account), po.fresh(k, k.lpPortfolio), po.settleClose(k, { seat: seat.address, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]); expect(refused.code).toBe(108);
    const { did, rounds } = await alone(90); expect(did).toContain("crank"); expect(rounds).toBeGreaterThan(0); expect(all).toBeGreaterThan(2n * U); expect(t.size()).toBe(0n);
  }, 60_000);
  it("no crank against the user when the settled money is enough, when the gain is settled, or when the price is past their `worst`", async () => {
    expect((await (await owed(40n)).alone(30)).did).toEqual(["settle"]);
    const b = await owed(90n); b.s.w.send([po.fresh(b.k, b.loser.account)]).must(); expect((await b.alone(30)).did).toEqual(["settle"]);
    const c = await owed(90n), said = await c.alone(20, (c.px * 102n) / 100n); expect(said).toEqual({ did: [], rounds: 0 });
  }, 90_000);
});
describe.skipIf(!haveOrders)("`send` with a node that is wrong or slow", () => {
  for (const ms of [400, 450, 500, 700]) for (const servers of ["silent", "one lies, one objects, one is silent"]) it(`a node whose slot is always 60 ahead, ${ms} ms a slot, servers: ${servers}: never "late" before the order is dead`, async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let m0: Record<string, string> | null = null, at = 0, s0 = 0n; faster();
    const sync = () => { if (!m0) return; const want = s0 + BigInt(Math.floor((Date.now() - at) / ms)); if (want > s.w.slot) s.w.warp(want - s.w.slot); };
    s.desk.odd = (from, m, tell) => { if (m.t === "order") { if (!m0) { m0 = m; at = Date.now(); s0 = s.w.slot; } return true; } if (!m0) return false; if (servers === "silent" || from === 2) return true; sync(); if (from === 0) { tell({ t: "ready", pool: m.pool, slot: `${s.w.slot + 100n}`, price: "1", capUsd: "1", minUsd: "1" }); return true; } return false; };
    node.getMultipleAccountsInfo = async (...a) => { sync(); const r = await old(...a) as { data: Buffer }[]; if (m0) { const d = Buffer.from(r.at(-1)!.data); d.writeBigUInt64LE(s.w.slot + 60n, 0); r[r.length - 1] = { ...r.at(-1)!, data: d }; } return r; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" }); const took = Date.now() - at; expect(took).toBeLessThan(26_000); sync();
    s.w.post(s.x, s.w.mark(s.x)); expect(s.desk.fill(m0!).ok).toBe(false); expect(t.size()).toBe(0n);
  }, 30_000);
  it("a node that is behind and takes 15 s for each answer, before anything is signed: a minute, `nothing was sent`, and the wallet is free again", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let slow = true; faster(); noOlderThan(s.conn, s.w.slot + 1_000n);
    node.getMultipleAccountsInfo = async (...a) => { if (slow) await new Promise((ok) => realSet(ok, 15_000 / X)); return old(...a); };
    const t0 = Date.now(); await expect(t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).rejects.toThrow("nothing was sent"); expect(Date.now() - t0).toBeLessThan(66_000);
    slow = false; s.w.warp(1_001n); s.w.tick(s.x, s.w.mark(s.x)); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
  }, 30_000);
});
