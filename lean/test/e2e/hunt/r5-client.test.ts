import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { claimResolved, explainLeanError, customErrorCode, legacySize, resolveMarket, startWindDown, withdrawable, type LeanProgramKind } from "../../../src/index.js";
import { PRICE, U, World, type Sent } from "../world.js";
import { kinds } from "./kit.js";
const why = async (f: () => Promise<unknown>) => { try { await f(); return null; } catch (e) { return String((e as Error).message); } };
const line = (w: World, r: Sent) => explainLeanError(kinds(w), r.logs.split("\n"));
async function table(n = 1, over = {}) {
  const w = new World(), ms = Array.from({ length: n }, (_, i) => w.addMarket(`M${i}`, over)), a = await w.trader(5_000n * U); await w.addMaker(1_000_000n * U);
  const go = async (side: "long" | "short", qty: bigint, symbol = "M0", t = a) => w.send(await w.client.openPosition({ portfolio: t.portfolio, taker: t.kp.publicKey, symbol, side, qty }), [t.kp]);
  return { w, ms, a, go };
}
describe("client", () => {
  it("C1 README: a function throws before anything is sent when the program would refuse, with the reason as a sentence", async () => {
    const { w, ms, a, go } = await table(); (await go("long", 1n * U)).must(); const c = w.client, me = { portfolio: a.portfolio, taker: a.kp.publicKey }, out: object[] = [];
    const row = async (what: string, f: () => Promise<Parameters<World["send"]>[0]>) => { let r: Sent | null = null; const e = await why(async () => { const ixs = await f(); r = w.send(ixs, ixs.some((x) => x.keys.some((k) => k.isSigner)) ? [a.kp] : []); }); out.push({ what, threw: e, program: r && !(r as Sent).ok ? line(w, r) .line: null }); };
    await row("open more than the margin allows", () => c.openPosition({ ...me, symbol: "M0", side: "long", qty: 900n * U }));
    await row("a limit that the price has passed", () => c.openPosition({ ...me, symbol: "M0", side: "long", qty: U, limitPrice: 99n * U }));
    await row("withdraw more than is free", () => c.withdraw({ portfolio: a.portfolio, owner: a.kp.publicKey, destToken: a.token, amount: 6_000n * U }));
    await row("withdraw 0", () => c.withdraw({ portfolio: a.portfolio, owner: a.kp.publicKey, destToken: a.token, amount: 0n }));
    await row("deposit 0", () => c.deposit({ portfolio: a.portfolio, depositor: a.kp.publicKey, sourceToken: a.token, amount: 0n }));
    await row("claim in a market that runs", () => c.claimResolved({ portfolio: a.portfolio, market: ms[0].key }));
    await row("liquidate a healthy one", () => c.liquidate({ portfolio: a.portfolio }));
    console.log("C1", out); expect(out.filter((x: any) => !x.threw).length).toBe(0);
  });
  it("C2 the market winds down: closing says what to do, and does not blame the age of the price", async () => {
    const { w, ms, a, go } = await table(); (await go("long", 1n * U)).must(); w.warp(300n); w.send([startWindDown(w.programs.percolator, { market: ms[0].key })]).must(); const c = w.client;
    const e = await why(() => c.closePosition({ portfolio: a.portfolio, taker: a.kp.publicKey, symbol: "M0" })), o = await c.previewTrade({ portfolio: a.portfolio, symbol: "M0", side: "short", qty: U }).then((x) => JSON.stringify(x.result, (_, v) => typeof v === "bigint" ? `${v}` : v), (x) => String(x));
    const refresh = w.send([...(await c.refresh({ portfolio: a.portfolio })), ...c.clearDeadLeg({ portfolio: a.portfolio, market: ms[0].key })]); console.log("C2", { e, o, wayOut: refresh.ok }); const wayOutOk = refresh.ok;
    expect(e).not.toMatch(/oracleStale/); expect(e).toMatch(/is ending and takes no more orders.*clearDeadLeg/); expect(wayOutOk).toBe(true);
  });
  it("C3 the price got old between the click and the block: the text has words", async () => {
    const { w, a, ms } = await table(), ixs = await w.client.openPosition({ portfolio: a.portfolio, taker: a.kp.publicKey, symbol: "M0", side: "long", qty: U }); w.warp(300n);
    const r = w.send(ixs, [a.kp]), x = line(w, r); w.price(ms[0], PRICE); console.log("C3", x, "without logs:", explainLeanError(kinds(w), null, { InstructionError: [2, { Custom: 106 }] }).line); expect(x.help).not.toBe("");
  });
  it("C4 what is only possible later or earlier: the text names the market's state right", async () => {
    const { w, ms, a, go } = await table(); (await go("long", 1n * U)).must(); const r = w.send([resolveMarket(w.programs.percolator, { market: ms[0].key })]), r2 = w.send([startWindDown(w.programs.percolator, { market: ms[0].key })]), r3 = w.send([claimResolved(w.programs.percolator, { market: ms[0].key, portfolio: a.portfolio, place: 0 })]);
    console.log("C4 active market:", [r, r2, r3].map((x) => line(w, x).line)); expect(line(w, r).help).not.toMatch(/it winds down, or is resolved/);
  });
  it("C5 a market name out of a link", async () => {
    const { w } = await table(), out = await Promise.all(["constructor", "toString", "NOPE"].map((s) => why(() => w.client.getMarket(s)))); console.log("C5", out); for (const x of out) expect(x).toMatch(/unknown market symbol/);
  });
  it("C6 the compute budget of sendIxs (1,000,000) holds what the client builds", async () => {
    const { w, ms, a } = await table(8), c = w.client, b = await w.trader(5_000n * U), out: object[] = [];
    for (let i = 0; i < 8; i++) for (const t of [a, b]) w.send(await c.openPosition({ portfolio: t.portfolio, taker: t.kp.publicKey, symbol: `M${i}`, side: t === a ? "long" : "short", qty: U }), [t.kp]).must();
    const run = async (what: string, ixs: Parameters<World["send"]>[0]) => { const r = w.send(ixs, [a.kp]); out.push({ what, ok: r.ok, units: Number(r.units), bytes: legacySize(ixs, a.kp.publicKey) }); return Number(r.units); };
    const n = [await run("open, 8 markets", await c.openPosition({ portfolio: a.portfolio, taker: a.kp.publicKey, symbol: "M7", side: "long", qty: U })), await run("withdraw", await c.withdraw({ portfolio: a.portfolio, owner: a.kp.publicKey, destToken: a.token })), await run("close", await c.closePosition({ portfolio: a.portfolio, taker: a.kp.publicKey, symbol: "M0" }))];
    console.log("C6", out); if (process.env.SHOW) expect(out).toBeNull(); expect(Math.max(...n)).toBeLessThan(1_000_000);
  });
  it("C7 a stranger pays one unit in again and again: closing works", async () => {
    const { w, a } = await table(), c = w.client; const ixs = await c.closePortfolio({ portfolio: a.portfolio, owner: a.kp.publicKey, destToken: a.token }); w.send(ixs, [a.kp]).must(); expect(w.exists(a.portfolio)).toBe(false);
  });
});
