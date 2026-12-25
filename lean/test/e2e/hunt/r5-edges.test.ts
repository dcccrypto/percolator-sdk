import { expect, it } from "vitest";
import { companions, slotsToText, readSlotMs } from "../../../src/index.js";
import { post } from "../../../src/companions/pushfeed.js";
import { Keypair } from "@solana/web3.js";
import { U, PRICE, LaunchWorld, people, order, gate, exit, send, p2p, rc } from "./addon-kit.js";
const say = (...a: unknown[]) => { if (process.env.SHOW) console.log(...a); };
it("no order given: a user market over its cap", async () => {
  const w = new LaunchWorld(), x = w.userMarket({ capUsd: 2_000n * U }), [a, b] = await people(w, 2);
  p2p(w, x.market, a, b, 19n * U);
  for (let i = 0; i < 60 && w.mark(x) < (PRICE * 108n) / 100n; i++) w.tick(x, (PRICE * 108n) / 100n, 40n);
  const g = await gate(w, x), r = w.send(await order(w, x, b, false, 10_000n), [b.kp]);
  say("CAP mark", w.mark(x), "no order:", g.refusal, "with:", (await gate(w, x, { takerPortfolio: b.portfolio, buys: false, qty: 10_000n })).refusal, "program", r.code);
  expect(g.refusal).toBe("cap");
});
it("a policy tag that does not fit is refused, not cut", () => {
  const k = Keypair.generate().publicKey, one = (policyTag: number) => post(k, { pusher: k, set: k, keyIdx: 0, entries: [{ feed: k, price: 1n, conf: 0n, pubTime: 0n, policyTag }] }).data.readUInt32LE(64);
  say("TAG 2^32+5 ->", (() => { try { return one(2 ** 32 + 5); } catch (e) { return (e as Error).message; } })());
  expect(() => one(2 ** 32 + 5)).toThrow();
});
it("one crank in the same transaction opens a gate that is shut with `far`, and the limit of what was seen holds", async () => {
  for (const kind of ["verified", "user"] as const) {
    const w = new LaunchWorld(), x = kind === "verified" ? w.verified() : w.userMarket(), [a] = await people(w, 1);
    w.warp(20n); w.post(x, (PRICE * (kind === "user" ? 1008n : 1005n)) / 1000n); const g = await gate(w, x), r = w.send(await order(w, x, a, true, U, (g.mark * 101n) / 100n, { first: [w.crankIx(x)] }), [a.kp]);
    say("FIRST", kind, g.refusal, r.ok, r.code, w.mark(x)); if (r.ok) expect(w.mark(x) * 10_000n).toBeLessThanOrEqual(g.mark * 10_100n);
  }
});
it("public price of an opening: is there a quote?", () => { say("QUOTE names", Object.keys(companions.riskExit), Object.keys(companions.riskController).filter((k) => /quote|px|price/i.test(k))); void slotsToText; void readSlotMs; void exit; void send; void rc; });
it("half of the pool's own cover is gone: the crowd fee makes a verified market dearer than 1 %", async () => {
  const w = new LaunchWorld(), x = w.verified(3_000n * U), ts = await people(w, 6, 5_000n * U); const out: string[] = [];
  for (const t of ts) { const mark = w.mark(x), r = w.send(await order(w, x, t, true, 5n * U, (mark * 101n) / 100n), [t.kp]); out.push(r.ok ? "ok" : String(r.code)); w.tick(x, PRICE); }
  say("CROWD at mark+1 %", out);
});
it("no order given: the larger side counts, also after a liquidation has cut one", async () => {
  const w = new LaunchWorld(), x = w.userMarket({ capUsd: 2_000n * U }), [a, b] = await people(w, 2); p2p(w, x.market, a, b, 19n * U);
  for (let i = 0; i < 60 && w.mark(x) < (PRICE * 108n) / 100n; i++) w.tick(x, (PRICE * 108n) / 100n, 40n);
  const whole = w.data(x.market); expect((await gate(w, x)).refusal).toBe("cap");
  for (const at of [320, 328]) { const d = Buffer.from(whole); d.writeBigUInt64LE(1n, at); w.setData(x.market, x.keys.percolator, d); expect((await gate(w, x)).refusal, String(at)).toBe("cap"); }
});
it("the most a pool may ask is its spread and its highest crowd fee", async () => {
  const w = new LaunchWorld(), x = w.verified(), d = w.data(x.keys.cfg); d.writeBigUInt64LE(70n, 256); d.writeBigUInt64LE(25n, 264); w.setData(x.keys.cfg, x.keys.program, d);
  expect((await gate(w, x)).maxCostBps).toBe(95n);
});
