/** Rows of the third hunt before the public review (HUNT8: H1, M1, L1, L2, L3): one no belongs to one order, and examples/quickstart.mjs run again. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { type PublicKey } from "@solana/web3.js";
import { PRICE, U, buy, failed, idOf, po, seated, setUp, type S, still } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); });
const settle = (s: S, seat: PublicKey, account: PublicKey) => s.w.send([po.fresh(s.x.keys, account), po.fresh(s.x.keys, s.x.keys.lpPortfolio), po.settleClose(s.x.keys, { seat, portfolio: account, relayCfg: s.x.relayCfg, price: s.x.source })]);
const open = async () => { const s = setUp(), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }); return { s, t }; };

for (const wish of [true, false]) it(`the servers answer hello but have no live price (wish on chain before: ${wish}), a slow keeper fills every wish that is open after a run`, async () => {
  const { s, t } = await open(), said: string[] = [];
  if (wish) { s.desk.down.add(0).add(1).add(2); said.push(await failed(s.go())); s.desk.down.clear(); s.w.tick(s.x, PRICE, 60n); }
  s.desk.odd = (from, m) => { if (m.t !== "order") return false; s.desk.say(from, { t: "no", id: idOf(m), code: "price", why: "", never: true }); return true; };
  const asked: boolean[] = [];
  for (let i = 0; i < 4 && s.w.tokens(s.ata) < 98n * U; i++) { said.push(await failed(s.go())); const a = await t.seat().catch(() => null); asked.push(!!a?.asked); s.w.tick(s.x, PRICE, 60n); if (a?.asked) said.push(`keeper ${settle(s, a.address, t.account).ok}`); }
  expect(asked[0]).toBe(!wish); /* the wish of the run before is old enough: the program fills it itself */ expect(s.w.tokens(s.ata), said.join("\n")).toBeGreaterThan(98n * U);
});
it("a close that the servers refuse is asked on the chain, whatever they say", async () => { // "far": their own prices are too far apart; "number", "asked", "key", "flat": they remember a block that is gone; 1050: the program refused the fill
  for (const code of ["far", "busy", "late", "twice", "price", "spoil", "number", "asked", "key", "flat", "a word of tomorrow", 1050]) {
    const { s, t } = await open(); s.desk.odd = (from, m) => { if (m.t !== "order") return false; if (typeof code === "number") { s.desk.say(from, { t: "failed", id: idOf(m), sig: "x", error: code }); if (from === 2) setTimeout(() => s.w.warp(30n), 50); } else s.desk.say(from, { t: "no", id: idOf(m), code, why: "", never: true }); return true; };
    expect(await failed(s.go()), String(code)).toMatch(/asked on the chain/); expect((await t.seat()).asked, String(code)).toBe(true);
  }
});
it("but not when the owner's own limit is what refuses", async () => {
  for (const code of ["worst"]) {
    const { s, t } = await open(); s.desk.odd = (from, m) => { if (m.t !== "order") return false; s.desk.say(from, { t: "no", id: idOf(m), code, why: "", never: true }); return true; };
    expect(await failed(s.quick()), code).toMatch(/not closed/); expect((await t.seat()).asked, code).toBe(false);
  }
});
it("the same with the servers away", async () => {
  const { s, t } = await open(), said: string[] = []; s.desk.down.add(0).add(1).add(2);
  for (let i = 0; i < 4 && s.w.tokens(s.ata) < 98n * U; i++) { said.push(await failed(s.go())); const a = await t.seat().catch(() => null); s.w.tick(s.x, PRICE, 20n); if (a?.asked) said.push(`keeper ${settle(s, a.address, t.account).ok}`); }
  expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U);
});
it("the answer to the last transaction (closeSeat) is lost: what is said, and what the next run does", async () => {
  const s = setUp(), real = (s.conn as never as { sendRawTransaction: (r: Uint8Array) => Promise<string> }).sendRawTransaction; let n = 0;
  Object.assign(s.conn, { sendRawTransaction: async (raw: Uint8Array) => { const r = await real(raw); if (++n === 3) throw new Error("the node did not answer"); return r; } });
  const said = await failed(s.quick()), back = s.w.tokens(s.ata), k = s.lines.length; const again = await failed(s.quick());
  expect(said).toBe("it went through"); expect(back).toBeGreaterThan(98n * U); expect(s.lines.slice(0, k).join()).toMatch(/the money is out, but the node does not say/); expect(again).toMatch(/100 are needed/);
});
it("a node of a group that is behind does not show the seat for one call (line 87)", async () => {
  const { s } = await open(), c = s.conn as never as { getProgramAccounts: (...a: unknown[]) => Promise<unknown> }, real = c.getProgramAccounts?.bind(c); let n = 0;
  c.getProgramAccounts = async (...a) => { const r = await real(...a); return ++n === 2 ? (Array.isArray(r) ? [] : { ...(r as object), value: [] }) : r; };
  const said = await failed(s.quick()); expect(said).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U);
});

it("a wish is left alone while the program does not give it back, with the servers away; later the run takes out what is free and asks again", async () => {
  const { s, t } = await open(); s.desk.down.add(0).add(1).add(2); still(s); await failed(s.go()); const a = await t.seat();
  s.w.warp(30n); await failed(s.go()); expect((await t.seat()).askSlot).toBe(a.askSlot);
  s.w.warp(40n); await failed(s.go()); expect((await t.seat()).askSlot).toBeGreaterThan(a.askSlot);
});

describe("a no belongs to one order, not to its number", () => {
  const no = (id: string, job: unknown) => ({ t: "no", id, code: "far", why: "", never: true, job });
  for (const [name, job] of [["of the order before it, with the same number", (id: string) => `${id}/0011223344556677`], ["that do not say of which order", () => undefined]] as const) it(`three \`never\` ${name} do not end this one: it fills`, async () => {
    const s = setUp(), t = await seated(s); s.desk.odd = (_, m) => { if (m.t !== "order") return false; s.desk.odd = () => true; [0, 1, 2].forEach((i) => s.desk.say(i, no(idOf(m), job(idOf(m))))); setTimeout(() => s.desk.fill(m), 900); return true; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); expect(t.size()).toBe(buy.qty);
  });
  it("words about the order before it are not this one's reason", async () => {
    const s = setUp(), t = await seated(s); s.desk.odd = (from, m) => { if (m.t !== "order") return false; const id = idOf(m); s.desk.say(from, { t: "no", id, job: `${id}/0011223344556677`, code: "far", why: "" }); s.desk.say(from, { t: "failed", id, job: `${id}/0011223344556677`, sig: "x", error: 1050 }); setTimeout(() => s.w.warp(30n), 100); return true; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" });
  });
  it("the servers say no one after the other, while the seat is read: the reason is told", async () => {
    const s = setUp(), t = await seated(s), c = s.conn as never as Record<string, (...a: unknown[]) => Promise<unknown>>, real = c.getMultipleAccountsInfo.bind(c);
    c.getMultipleAccountsInfo = async (...a) => { const r = await real(...a); await new Promise((ok) => setTimeout(ok, 30)); return r; };
    s.desk.odd = (from, m, say) => { if (m.t !== "order") return false; setTimeout(() => say({ t: "no", id: idOf(m), code: "small", why: "", never: true }), 5 * from); return true; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "small" });
  });
  it("a double click: the second `send` throws and signs nothing; after the answer the next one goes", async () => {
    const s = setUp(), t = await seated(s), go = () => t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    const [a, b] = await Promise.allSettled([go(), go()]);
    expect(a).toMatchObject({ status: "fulfilled", value: { filled: true } }); expect(String((b as PromiseRejectedResult).reason)).toMatch(/still on its way/);
    expect(new Set(s.desk.got.filter((g) => g.m.t === "order").map((g) => g.m.order)).size).toBe(1); expect(await go()).toMatchObject({ filled: true }); expect(t.size()).toBe(2n * buy.qty);
    s.desk.odd = () => true; await expect(go()).rejects.toThrow(/do not answer/); s.desk.odd = null; expect(await go()).toMatchObject({ filled: true }); // an error frees it too
  });
});
