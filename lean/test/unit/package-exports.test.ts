import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));

describe("package exports", () => {
  it("exposes exactly the browser-safe entry and the node entry the docs name", () => {
    expect(Object.keys(pkg.exports).sort()).toEqual([".", "./node"]);
  });
  it("every export points at the build output of an existing source file", () => {
    for (const [sub, e] of Object.entries(pkg.exports as Record<string, { types: string; default: string }>)) {
      for (const f of [e.types, e.default]) {
        const m = /^\.\/dist\/src\/(.+)\.(?:d\.ts|js)$/.exec(f);
        expect(m, `${sub}: ${f} is under dist/src`).not.toBeNull();
        expect(existsSync(new URL(`src/${m![1]}.ts`, root)), `${sub}: src/${m![1]}.ts exists`).toBe(true);
      }
    }
  });
  it("the node entry is the one src/node.ts, src/index.ts and the README document", () => {
    expect(pkg.exports["./node"].default).toBe("./dist/src/node.js");
    expect(readFileSync(new URL("README.md", root), "utf8")).toContain("@percolator/lean/node");
  });
});
