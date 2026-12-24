/** What the README shows is the example that the tests run. */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
it("the README shows examples/quickstart.mjs as it is", () => {
  const blocks = [...read("README.md").matchAll(/```(?:js|ts|javascript)\n([\s\S]*?)```/g)].map((m) => m[1].trim());
  expect(blocks).toContain(read("examples/quickstart.mjs").trim());
});
