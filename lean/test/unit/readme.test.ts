/** What the README shows is the example that the tests run. */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CompanionClient, LeanClient, companions } from "../../src/index.js";

const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
it.each(["pool"])("the README shows examples/%s.mjs as it is", (name) => {
  const blocks = [...read("README.md").matchAll(/```(?:js|ts|javascript)\n([\s\S]*?)```/g)].map((m) => m[1].trim());
  expect(blocks).toContain(read(`examples/${name}.mjs`).trim());
});
it("every call that the README names is there", () => {
  const all = read("README.md"), names = (x: string) => [...new Set([...all.matchAll(new RegExp(`\\b${x}\\.(\\w+)`, "g"))].map((m) => m[1]))];
  const table = [...all.matchAll(/^\| `(\w+)(?=[(`])/gm)].map((m) => m[1]).filter((n) => n !== "src"), missing: string[] = [];
  expect(names("poolOrders").length).toBeGreaterThan(5); expect(names("client").length).toBeGreaterThan(5); expect(table).toEqual(["askClose", "fresh", "look", "dropClose", "closeWinner", "closeUnder"]);
  for (const n of [...names("poolOrders"), ...table]) if (!(n in companions.poolOrders)) missing.push(`poolOrders.${n}`);
  for (const n of names("client")) if (!(n in LeanClient.prototype) && !["ts", "coreKeys", "deployment"].includes(n)) missing.push(`client.${n}`);
  for (const n of names("addons")) if (!(n in CompanionClient.prototype) && !["deployment", "programs"].includes(n)) missing.push(`addons.${n}`);
  expect(missing).toEqual([]);
});
