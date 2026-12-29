/** HUNT17 (a fresh reader of the answers to HUNT16): a node and a server that are wrong together, a buy that fills behind the quickstart's back, servers whose feeds stand still. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicKey, SYSVAR_CLOCK_PUBKEY, type Connection } from "@solana/web3.js";
import { jump } from "./jump.js";
import { signOrderIx, orderMessage } from "../../../src/companions/orders.js";
import { PRICE, buy, idOf, po, seated, setUp, type S } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
type Multi = Connection["getMultipleAccountsInfo"]; type M = Record<string, string>;
const ready = (s: S, m: M, slot: bigint, price = PRICE, more = {}) => ({ t: "ready", pool: m.pool, slot: `${slot}`, price: `${price}`, capUsd: "1000000000000", minUsd: "1000000", ...more });
/** the clock of the user's node is `ahead()` slots before the chain */
const early = (s: S, ahead: () => bigint) => { const real = s.conn.getMultipleAccountsInfo.bind(s.conn) as Multi; s.conn.getMultipleAccountsInfo = (async (k: PublicKey[], c?: never) => { const out = await real(k, c), i = k.findIndex((x) => x.equals(SYSVAR_CLOCK_PUBKEY)); if (i >= 0 && ahead()) { const d = Buffer.from(out[i]!.data); d.writeBigUInt64LE(d.readBigUInt64LE(0) + ahead(), 0); out[i] = { ...out[i]!, data: d }; } return out; }) as Multi; };

describe("A: a node that runs ahead after the order is signed", () => {
  for (const liar of [true, false]) for (const off of [0, 46_000]) it(`liar ${liar}, ${off} ms later, three servers answer`, async () => {
    const s = setUp(), t = await seated(s); let taken: M | null = null, ahead = 0n;
    s.desk.odd = (from, m, tell) => { if (m.t === "order") { taken ??= m; ahead = 40n; return true; } if (from !== 0 || !liar) return false; tell(ready(s, m, s.w.slot + 1000n)); return true; };
    early(s, () => ahead); const now = Date.now; let plus = 0; vi.spyOn(Date, "now").mockImplementation(() => now() + plus);
    let said: unknown = null; const run = t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }).then((r) => { said = r; }, (e: Error) => { said = e.message; });
    await new Promise((ok) => setTimeout(ok, 1_500)); plus = off; await new Promise((ok) => setTimeout(ok, 1_500)); const then = said, f = s.desk.fill(taken!);
    plus = 70_000; await run; expect(f.ok).toBe(true); expect(then).toBeNull();
  }, 30_000);
});
describe("B: the slot of the order", () => {
  for (const [name, ahead, slots, down] of [["node +20, all honest", 20n, [0n, 0n, 0n], []], ["node +1000, all honest", 1000n, [0n, 0n, 0n], []], ["node +1000, one of three +1000", 1000n, [1000n, 0n, 0n], []], ["honest node, one +1000", 0n, [1000n, 0n, 0n], []], ["honest node, one 0, one down", 0n, [-1n, 0n, 0n], [2]], ["node -10, one 0, one down", -10n, [-1n, 0n, 0n], [2]]] as const) it(name, async () => {
    const s = setUp(); for (const i of down) s.desk.down.add(i); s.w.warp(500n); const t = await seated(s); let last = 0n, at = 0n;
    s.desk.odd = (from, m, tell) => { if (m.t === "order") { const o = po.parseOrder(Buffer.from(m.order, "base64")); last = o.lastSlot; at = s.w.slot; tell({ t: "no", id: idOf(m), code: "busy", never: true }); return true; } tell(ready(s, m, slots[from] < 0n ? 0n : s.w.slot - 1n + slots[from])); return true; };
    early(s, () => ahead); const run = t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }).catch((e: Error) => e.message); const n = setInterval(() => s.w.warp(5n), 100); await Promise.race([run, vi.waitFor(() => { if (!last) throw new Error("no order yet"); }, 20_000)]); clearInterval(n); // the order is what this row looks at; the answer can take a minute
    expect(last - at).toBeLessThanOrEqual(25n); expect(last - at).toBeGreaterThan(5n);
  }, 30_000);
});
describe("C: stopped while its buy is on the way, run again at once", () => {
  it("the fill lands after the nth read of the second run", async () => {
    const out: string[] = [];
    for (let nth = 1; nth <= 14; nth++) {
      const s = setUp(), t = await seated(s), seat = await t.seat(), o = { seat: seat.address, seq: seat.seq, qty: buy.qty, worst: buy.worst, buys: true, reduceOnly: false, madeSlot: s.w.slot, lastSlot: s.w.slot + 25n };
      const m = { t: "order", pool: s.x.keys.cfg.toBase58(), order: orderMessage(o).toString("base64"), sig: Buffer.from(signOrderIx(s.wallet, o).data.subarray(48, 112)).toString("base64"), key: s.me.toBase58(), portfolio: t.account.toBase58() };
      const real = s.conn.getMultipleAccountsInfo.bind(s.conn) as Multi; let n = 0, ok: boolean | null = null; s.conn.getMultipleAccountsInfo = (async (k: PublicKey[], c?: never) => { const r = await real(k, c); if (++n === nth) ok = s.desk.fill(m).ok; return r; }) as Multi;
      const r = await s.quick().then((x) => `ends well, ${Number(x.amount) / 1e6} back`, (e: Error) => `throws: ${e.message.slice(0, 90)}`), left = s.w.exists(t.account) ? s.w.portfolio(t.account) : null, pos = left?.legs.find((l) => l.side !== 0)?.rawBasis ?? 0n;
      const silent = pos > 0n && r.startsWith("ends well") && !s.lines.join("\n").match(/open/i); out.push(`${nth}: fill ${ok}; ${r}; left open ${pos}, capital ${left?.capital ?? 0n}, silent ${silent}`);
    }
    expect(out.filter((x) => x.endsWith("silent true"))).toEqual([]);
  }, 120_000);
});
describe("D: the feeds of the servers stand still, the token has fallen", () => {
  for (const [stale, name] of [[true, "servers with an old price"], [false, "servers away (control)"]] as const) it(name, async () => {
    const s = setUp(), t = await seated(s); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); const seat = (await t.seat()).address, low = (PRICE * 70n) / 100n; jump(s, low);
    if (!stale) for (const i of [0, 1, 2]) s.desk.down.add(i);
    // as orders-server/server.ts: `ready` carries the last price and its age; an order gets "price", signed by nobody
    s.desk.odd = (_, m, tell) => { if (m.t === "hello") { tell(ready(s, m, s.w.slot, PRICE, { ageMs: 3_600_000 })); return true; } if (m.t !== "order") return false; tell({ t: "no", id: idOf(m), code: "price", never: true }); return true; };
    const said: string[] = []; let done = false;
    for (let i = 0; i < 3 && !done; i++) {
      said.push(await s.go(0).then((x) => { done = true; return `done ${x.amount}`; }, (e: Error) => e.message)); if (done) break;
      s.w.warp(po.PUSH_DELAY + 2n); s.w.post(s.x, low);
      s.w.send([po.fresh(s.x.keys, t.account), po.fresh(s.x.keys, s.x.keys.lpPortfolio), po.settleClose(s.x.keys, { seat, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]); s.w.warp(110n); s.w.post(s.x, low); s.w.tick(s.x, low);
    }
    expect(done).toBe(true);
  }, 60_000);
});
