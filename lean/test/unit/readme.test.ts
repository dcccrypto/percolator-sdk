/** What the README shows is the example that the tests run. */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
it.each(["quickstart", "pool"])("the README shows examples/%s.mjs as it is", (name) => {
  const blocks = [...read("README.md").matchAll(/```(?:js|ts|javascript)\n([\s\S]*?)```/g)].map((m) => m[1].trim());
  expect(blocks).toContain(read(`examples/${name}.mjs`).trim());
});
