/** What round 3 of the review found: `late` said too early. The rows are the reviewers' own cases. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { haveOrders } from "../launch-world.js";
import { buy, po, seated, setUp } from "./r7-kit.js";
const realSet = setTimeout, realNow = Date.now.bind(Date), X = 4;
const faster = () => { const t0 = realNow(); vi.stubGlobal("setTimeout", (f: () => void, ms = 0) => realSet(f, ms / X)); vi.spyOn(Date, "now").mockImplementation(() => t0 + (realNow() - t0) * X); };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
type Call = (...a: unknown[]) => Promise<unknown>;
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
