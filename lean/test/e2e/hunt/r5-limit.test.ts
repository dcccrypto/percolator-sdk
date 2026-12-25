import { expect, it } from "vitest";
import { U, PRICE, LaunchWorld, people, order, manifest, node, newcomer } from "./addon-kit.js";
// @ts-expect-error plain js
import { quickstart as run } from "../../../examples/quickstart.mjs";
const say = (...a: unknown[]) => { if (process.env.SHOW) console.log(...a); };
const spread = (w: LaunchWorld, cfg: Parameters<LaunchWorld["data"]>[0], owner: typeof cfg, bps: bigint) => { const d = w.data(cfg); d.writeBigUInt64LE(bps, 264); w.setData(cfg, owner, d); };
for (const bps of [100n, 150n, 300n]) it(`quickstart on a user market whose pool has a spread of ${bps} bps (the app offers 100 to 300)`, async () => {
  const w = new LaunchWorld(), x = w.userMarket(); spread(w, x.keys.cfg, x.keys.program, bps);
  const P = PRICE + 37n; for (let i = 0; i < 5; i++) w.tick(x, P, 5n);
  const { wallet, ata } = newcomer(w), lines: string[] = [], e = await run(node(w, x, () => P), manifest(w, x), wallet, "COIN", (s: string) => lines.push(s)).then(() => null, (e: Error) => e);
  say("QS", bps, /0x403/.test(e?.message ?? "") ? "1027" : e?.message ?? "ok", "wallet", w.tokens(ata), "printed", lines.length, "names account", lines.some((l) => /[1-9A-HJ-NP-Za-km-z]{32,44}/.test(l)));
  // the smallest fix: the limit from the pool's own numbers
  const [t] = await people(w, 1), mark = w.mark(x), r = w.send(await order(w, x, t, true, U / 5n, (mark * (10_000n + bps + 100n + 100n)) / 10_000n), [t.kp]); say("FIX", bps, r.ok, r.code);
  expect(r.ok).toBe(true); expect(e).toBeNull();
});
