import { describe, expect, it } from "vitest";
import { SystemProgram } from "@solana/web3.js";
import { startWindDown, trade } from "../../../src/index.js";
import { U, PRICE, LaunchWorld, people, order, gate, exit, send, p2p, leg, manifest, node, newcomer, rc, riskExit } from "./addon-kit.js";
// @ts-expect-error plain js
import { quickstart as run } from "../../../examples/quickstart.mjs";
const KINDS = ["verified", "user"] as const;
const mk = (w: LaunchWorld, k: string) => (k === "verified" ? w.verified() : w.userMarket());

describe("quickstart", () => {
  for (const k of KINDS) for (const d of [1n, 1_234_567n]) it(`${k}: mark not a multiple of 100 atoms (+${d})`, async () => {
    const w = new LaunchWorld(), x = mk(w, k), P = PRICE + d;
    for (let i = 0; i < 40 && w.mark(x) !== P; i++) w.tick(x, P, 5n);
    console.log(k, "mark", w.mark(x), "source", P);
    const { wallet, ata } = newcomer(w), lines: string[] = [];
    await run(node(w, x, () => P), manifest(w, x), wallet, "COIN", (s: string) => lines.push(s));
    expect(w.tokens(ata)).toBeGreaterThan(99n * U);
  });
  for (const k of KINDS) it(`${k}: the gate is shut when a newcomer runs it: is the money told?`, async () => {
    const w = new LaunchWorld(), x = mk(w, k), { wallet, ata } = newcomer(w), lines: string[] = [];
    w.warp(1n); w.post(x, (PRICE * 103n) / 100n);
    const e = await run(node(w, x, () => (PRICE * 106n) / 100n), manifest(w, x), wallet, "COIN", (s: string) => lines.push(s)).then(() => null, (e: Error) => e);
    console.log(k, "said:", lines, "error:", e?.message, "wallet now:", w.tokens(ata));
    expect(e).not.toBeNull();
    expect(w.tokens(ata)).toBe(100n * U);
  });
});
describe("gate against the program", () => {
  for (const k of KINDS) it(`${k}: the market winds down, its source is alive`, async () => {
    const w = new LaunchWorld(), x = mk(w, k), [a] = await people(w, 1);
    w.warp(w.market(x.market).maxStaleness + 10n);
    w.send([startWindDown(w.programs.percolator, { market: x.market })]).must();
    w.post(x, PRICE);
    const o = { takerPortfolio: a.portfolio, buys: true, qty: U }, g = await gate(w, x, o), r = w.send(await order(w, x, a, true, U), [a.kp]);
    console.log(k, "winddown gate", g.refusal, "program", r.code);
    expect(g.refusal === null).toBe(r.ok);
  });
  for (const k of KINDS) it(`${k}: nobody cranked for longer than maxStaleness, the source is alive`, async () => {
    const w = new LaunchWorld(), x = mk(w, k), [a] = await people(w, 1);
    w.warp(w.market(x.market).maxStaleness + 10n); w.post(x, PRICE);
    const o = { takerPortfolio: a.portfolio, buys: true, qty: U }, g = await gate(w, x, o), r = w.send(await order(w, x, a, true, U), [a.kp]);
    const r2 = w.send(await order(w, x, a, true, U, rc.NO_LIMIT, { first: [w.crankIx(x)] }), [a.kp]);
    console.log(k, "stale mark gate", g.refusal, "program", r.code, "with a crank first", r2.ok, r2.code);
    expect(g.refusal === null).toBe(r.ok);
  });
  it("user: open interest is over the cap, asked without an order", async () => {
    const w = new LaunchWorld(), x = w.userMarket({ capUsd: 2_000n * U }), [a, b] = await people(w, 2);
    p2p(w, x.market, a, b, 13n * U);
    console.log("oi", w.market(x.market).oiLong, "mark", w.mark(x));
    const g = await gate(w, x), r = w.send(await order(w, x, a, true, 10n * U), [a.kp]);
    console.log("no order gate", g.refusal, "program", r.code);
  });
  it("user: the feed is closed and somebody sends lamports to its address", async () => {
    const w = new LaunchWorld(), x = w.userMarket(), [a] = await people(w, 1);
    w.setData(x.source, SystemProgram.programId, new Uint8Array(0));
    const g = await gate(w, x, { takerPortfolio: a.portfolio, buys: true, qty: U }).then((g) => g.refusal, (e: Error) => `threw: ${e.message}`);
    console.log("closed feed + gift:", g);
    expect(g).toBe("no-price");
  });
});
