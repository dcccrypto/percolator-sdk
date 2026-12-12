// Scratch census setup (not committed): tallies Keypair keygen calls + ms per test file.
import { Keypair } from "@solana/web3.js";
import { afterAll, expect } from "vitest";
import { appendFileSync } from "node:fs";
import { performance } from "node:perf_hooks";

type T = { n: number; ms: number; firstMs?: number };
const tally: Record<string, T> = { generate: { n: 0, ms: 0 }, fromSeed: { n: 0, ms: 0 }, fromSecretKey: { n: 0, ms: 0 } };
const K = Keypair as unknown as Record<string, (...a: unknown[]) => unknown> & { __kgWrapped?: boolean };
if (!K.__kgWrapped) {
  K.__kgWrapped = true;
  for (const name of Object.keys(tally)) {
    const orig = K[name];
    K[name] = function (this: unknown, ...a: unknown[]) {
      const t0 = performance.now();
      try {
        return orig.apply(this, a);
      } finally {
        const d = performance.now() - t0;
        if (tally[name].n === 0) tally[name].firstMs = d;
        tally[name].ms += d;
        tally[name].n += 1;
      }
    };
  }
}
const wallStart = performance.now();
afterAll(() => {
  const file = expect.getState().testPath ?? (globalThis as any).__vitest_worker__?.filepath ?? "unknown";
  appendFileSync(
    process.env.KG_OUT ?? "/tmp/kg-census/dyn.jsonl",
    JSON.stringify({ file, pid: process.pid, wallMs: performance.now() - wallStart, ...tally }) + "\n",
  );
});
