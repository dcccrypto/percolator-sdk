/** What round 2 of the review found: `send` with a node that is wrong or slow. The rows are the reviewers' own cases. */
import { createPrivateKey, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noOlderThan } from "../../../src/index.js";
import { haveOrders } from "../launch-world.js";
import { buy, seated, setUp } from "./r7-kit.js";
const realSet = setTimeout, realNow = Date.now.bind(Date), X = 25;
const faster = () => { const t0 = realNow(); vi.stubGlobal("setTimeout", (f: () => void, ms = 0) => realSet(f, ms / X)); vi.spyOn(Date, "now").mockImplementation(() => t0 + (realNow() - t0) * X); };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
type Call = (...a: unknown[]) => Promise<unknown>;
describe.skipIf(!haveOrders)("`send` with a node that is wrong or slow", () => {
  for (const ms of [400, 450, 500, 700]) for (const [servers, first] of [["silent", false], ["one lies, one objects, one is silent", false], ["silent", true]] as const) it(`a node whose slot is always 60 ahead, ${ms} ms a slot, servers: ${servers}${first ? ", and the node is ahead before the order is made as well" : ""}: never "late" before the order is dead`, async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let m0: Record<string, string> | null = null, at = 0, s0 = 0n; faster();
    const sync = () => { if (!m0) return; const want = s0 + BigInt(Math.floor((Date.now() - at) / ms)); if (want > s.w.slot) s.w.warp(want - s.w.slot); };
    s.desk.odd = (from, m, tell) => { if (m.t === "order") { if (!m0) { m0 = m; at = Date.now(); s0 = s.w.slot; } return true; } if (!m0) return false; if (servers === "silent" || from === 2) return true; sync(); if (from === 0) { tell({ t: "ready", pool: m.pool, slot: `${s.w.slot + 100n}`, price: "1", capUsd: "1", minUsd: "1" }); return true; } return false; };
    node.getMultipleAccountsInfo = async (...a) => { sync(); const r = await old(...a) as { data: Buffer }[]; if (m0 || first) { const d = Buffer.from(r.at(-1)!.data); d.writeBigUInt64LE(s.w.slot + 60n, 0); r[r.length - 1] = { ...r.at(-1)!, data: d }; } return r; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" }); const took = Date.now() - at; expect(took).toBeLessThan(26_000); sync();
    s.w.post(s.x, s.w.mark(s.x)); expect(s.desk.fill(m0!).ok).toBe(false); expect(t.size()).toBe(0n);
  }, 30_000);
  it("the node and one server say a slot that is 60 ahead, one server is right, one never answers: `send` says `late` only when the right one agrees, and it never fills after that", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let m0: Record<string, string> | null = null, at = 0, s0 = 0n; faster();
    const sync = () => { if (!m0) return; const want = s0 + BigInt(Math.floor((Date.now() - at) / 400)); if (want > s.w.slot) s.w.warp(want - s.w.slot); };
    s.desk.odd = (from, m, tell) => { if (from === 2) return true; if (m.t === "order") { if (!m0) { m0 = m; at = Date.now(); s0 = s.w.slot; } return true; } sync(); if (from === 0) { tell({ t: "ready", pool: m.pool, slot: `${s.w.slot + 60n}`, price: `${s.w.mark(s.x)}`, capUsd: "1", minUsd: "1" }); return true; } return false; };
    node.getMultipleAccountsInfo = async (...a) => { sync(); const r = await old(...a) as { data: Buffer }[], d = Buffer.from(r.at(-1)!.data); d.writeBigUInt64LE(s.w.slot + 60n, 0); r[r.length - 1] = { ...r.at(-1)!, data: d }; return r; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" }); expect(Date.now() - at).toBeGreaterThan(30_000); sync(); for (let i = 0; i < 12; i++) { s.w.warp(5n); s.w.post(s.x, s.w.mark(s.x)); expect(s.desk.fill(m0!).ok).toBe(false); } expect(t.size()).toBe(0n);
  }, 30_000);
  it("a slow chain, 1 s a slot, one server lies, and the node is wrong for two looks after 20 s: that is not enough for `late`", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let m0: Record<string, string> | null = null, at = 0, s0 = 0n, wrong = 0; faster();
    const sync = () => { if (!m0) return; const want = s0 + BigInt(Math.floor((Date.now() - at) / 1_000)); if (want > s.w.slot) s.w.warp(want - s.w.slot); };
    s.desk.odd = (from, m, tell) => { if (m.t === "order") { if (!m0) { m0 = m; at = Date.now(); s0 = s.w.slot; } return true; } if (!m0) return false; sync(); if (from === 0) { tell({ t: "ready", pool: m.pool, slot: `${s.w.slot + 100n}`, price: "1", capUsd: "1", minUsd: "1" }); return true; } return from === 2; };
    node.getMultipleAccountsInfo = async (...a) => { sync(); const r = await old(...a) as { data: Buffer }[]; if (m0 && Date.now() - at > 20_000 && wrong < 2) { wrong++; const d = Buffer.from(r.at(-1)!.data); d.writeBigUInt64LE(s.w.slot + 60n, 0); r[r.length - 1] = { ...r.at(-1)!, data: d }; } return r; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" }); expect(wrong).toBe(2); expect(Date.now() - at).toBeGreaterThan(24_000); sync(); s.w.post(s.x, s.w.mark(s.x)); expect(s.desk.fill(m0!).ok).toBe(false); expect(t.size()).toBe(0n);
  }, 30_000);
  it("one clock: a node that takes 14 s and then a key that never signs, together half a minute", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let n = 0; faster(); node.getMultipleAccountsInfo = async (...a) => { if (!n++) await new Promise((ok) => realSet(ok, 14_000 / X)); return old(...a); };
    const t0 = Date.now(); await expect(t.servers.send(s.conn, { wallet: s.me, key: { publicKey: s.me, sign: () => new Promise(() => {}) }, ...buy })).rejects.toThrow("the key has not signed in half a minute: nothing was sent"); expect(Date.now() - t0).toBeLessThan(33_000);
  }, 30_000);
  it("one server that stands at slot 0 for ever, one down, the node is right: nobody fills the order, and `send` throws within its minute; it does not guess", async () => {
    const s = setUp(), t = await seated(s); s.w.warp(500n); s.w.tick(s.x, s.w.mark(s.x)); let at = 0, s0 = 0n; faster(); const node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); node.getMultipleAccountsInfo = async (...a) => { if (at) { const want = s0 + BigInt(Math.floor((Date.now() - at) / 400)); if (want > s.w.slot) s.w.warp(want - s.w.slot); } return old(...a); };
    s.desk.odd = (from, m, tell) => { if (from === 2) return true; if (m.t === "order") { at = Date.now(); s0 = s.w.slot; return true; } if (from === 0) { tell({ t: "ready", pool: m.pool, slot: "0", price: `${s.w.mark(s.x)}`, capUsd: "1", minUsd: "1" }); return true; } return false; };
    const t0 = Date.now(); await expect(t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).rejects.toThrow("the node does not say what became of the order"); expect(Date.now() - t0).toBeLessThan(64_000);
  }, 30_000);
  it("three servers gave the slot, then one goes silent and one falls back to slot 0: the node and the good one are enough for `late`, after 20 s and well before the minute", async () => {
    const s = setUp(), t = await seated(s); s.w.warp(500n); s.w.tick(s.x, s.w.mark(s.x)); let at = 0, s0 = 0n; faster(); const node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); node.getMultipleAccountsInfo = async (...a) => { if (at) { const want = s0 + BigInt(Math.floor((Date.now() - at) / 400)); if (want > s.w.slot) s.w.warp(want - s.w.slot); } return old(...a); };
    s.desk.odd = (from, m, tell) => { if (m.t === "order") { at ||= Date.now(); s0 ||= s.w.slot; return true; } if (!at) return false; if (from === 0) { tell({ t: "ready", pool: m.pool, slot: "0", price: `${s.w.mark(s.x)}`, capUsd: "1", minUsd: "1" }); return true; } return from === 2; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" }); const took = Date.now() - at; expect(took).toBeGreaterThan(20_000); expect(took).toBeLessThan(45_000);
  }, 30_000);
  it("a node that takes half a minute for the first answer: a key that signs at once still has its time", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let n = 0; faster(); noOlderThan(s.conn, s.w.slot + 1n);
    node.getMultipleAccountsInfo = async (...a) => { if (n++ < 2) await new Promise((ok) => realSet(ok, 14_500 / X)); if (n === 2) s.w.tick(s.x, s.w.mark(s.x)); return old(...a); };
    const secret = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(s.wallet.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" }), key = { publicKey: s.me, sign: async (b: Uint8Array) => { await new Promise((ok) => realSet(ok, 1_500 / X)); return new Uint8Array(sign(null, b, secret)); } };
    expect(await t.servers.send(s.conn, { wallet: s.me, key, ...buy })).toMatchObject({ filled: true });
  }, 30_000);
  it("a node that is behind and takes 15 s for each answer, before anything is signed: half a minute, `nothing was sent`, and the wallet is free again", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as never as Record<string, Call>, old = node.getMultipleAccountsInfo.bind(s.conn); let slow = true; faster(); noOlderThan(s.conn, s.w.slot + 1_000n);
    node.getMultipleAccountsInfo = async (...a) => { if (slow) await new Promise((ok) => realSet(ok, 15_000 / X)); return old(...a); };
    const t0 = Date.now(); await expect(t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).rejects.toThrow("nothing was sent"); expect(Date.now() - t0).toBeLessThan(33_000);
    slow = false; s.w.warp(1_001n); s.w.tick(s.x, s.w.mark(s.x)); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
  }, 30_000);
});
