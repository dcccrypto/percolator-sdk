/** What the README shows is the example that the tests run, what it names is there, and its two formulas are the limit that they say. */
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { companions } from "../../src/index.js";
import { ORDER_SIZE } from "../../src/companions/orders.js";
import { RC_CFG_ORDERS } from "../../src/companions/risk.js";
import { spansOf, wrongNames } from "./readme-names.js";

const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8"), all = read("README.md"), prose = all.replace(/```[\s\S]*?```/g, "");
it.each(["pool"])("the README shows examples/%s.mjs as it is", (name) => {
  const blocks = [...all.matchAll(/```(?:js|ts|javascript)\n([\s\S]*?)```/g)].map((m) => m[1].trim());
  expect(blocks).toContain(read(`examples/${name}.mjs`).trim());
});
it("every name in the README is there, and every call takes the arguments that it shows", () => {
  expect(spansOf(all).length).toBeGreaterThan(100); expect(wrongNames(all)).toEqual([]);
  for (const f of ["src/core2/snapshot.ts", "src/client.ts", "src/pool.ts", "src/deployment.ts", "src/tx.ts", "src/companions/PINS.json", "src/companions/public"]) expect(existsSync(new URL(`../../${f}`, import.meta.url)), f).toBe(true);
}, 60_000);
it("its limits: 1 % and the pool's part above the price for a buyer, below it for a seller", () => {
  const sums = spansOf(all).filter((s) => s.startsWith("markPrice *")), of = (s: string) => new Function("markPrice", "ORDER_GAP", "costBps", `return ${s}`)(200_000_000n, companions.poolOrders.ORDER_GAP, 200n) as bigint;
  expect(sums.map(of)).toEqual([206_040_000n, 194_040_000n]); expect(ORDER_SIZE).toBe(96); expect(prose).toContain("You sign 96 bytes"); expect(prose).toContain(`(\`riskCfg.version\` ${RC_CFG_ORDERS - 1})`);
});
it("no waiting time and no distance of a price: they differ from market to market, and the program's page has them", () => {
  expect(prose.match(/\d[\d.,]* ?(%|percent|slots?|s|ms|seconds?|minutes?|min)(?![\w-])/g)).toBeNull(); expect(prose.match(/\b(second|minute|quarter|half|tenth)s?\b/g)).toBeNull();
  expect(prose).toContain("https://github.com/dcccrypto/percolator-lean/blob/rw/launch/companions/docs/pool-orders.md");
});
