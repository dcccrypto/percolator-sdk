import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Browser-safety guard. Walks the static import graph from the package's browser entry and fails if any reachable file
 * (vendored bytes included) imports a Node builtin (`node:*`, fs, crypto, path, ...) or calls a Buffer BigInt accessor
 * outside the recorded baseline. Not a bundler: it follows `import ... from`, `export ... from`, `import "x"`, `import("x")` and `require("x")`.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);
const isBuiltin = (spec: string) => spec.startsWith("node:") || BUILTINS.has(spec) || BUILTINS.has(spec.split("/")[0]);

const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g;
function resolveRel(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const c of [base.replace(/\.js$/, ".ts"), base, `${base}.ts`, resolve(base, "index.ts")]) if (existsSync(c) && /\.ts$/.test(c)) return c;
  return null;
}
export function reachable(entry: string): { files: string[]; nodeImports: { file: string; spec: string }[]; unresolved: { file: string; spec: string }[] } {
  const seen = new Set<string>(), nodeImports: { file: string; spec: string }[] = [], unresolved: { file: string; spec: string }[] = [];
  const stack = [entry];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const text = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const m of text.matchAll(SPEC)) {
      const spec = m[1];
      if (spec.startsWith(".")) { const r = resolveRel(f, spec); if (r) stack.push(r); else unresolved.push({ file: f, spec }); }
      else if (isBuiltin(spec)) nodeImports.push({ file: f, spec });
    }
  }
  return { files: [...seen].sort(), nodeImports, unresolved };
}
const rel = (f: string) => relative(root, f);

const graph = reachable(resolve(root, "src/index.ts"));

describe("browser entry (src/index.ts and everything it imports)", () => {
  it("the walker found the vendored Core client and the companion clients (it is not vacuous)", () => {
    const files = graph.files.map(rel);
    expect(files.length).toBeGreaterThan(30);
    expect(files).toContain("vendor/companions/launcher.ts");
    expect(files).toContain("vendor/companions/risk-exit.ts");
    expect(files).toContain("vendor/percolator-cli/lean/instructions.ts");
    expect(graph.unresolved).toEqual([]);
  });
  it("no reachable file imports a Node builtin (node:*, fs, crypto, path, ...)", () => {
    expect(graph.nodeImports.map((i) => `${rel(i.file)} -> ${i.spec}`)).toEqual([]);
  });
  it("the walker detects a Node import (self-check on a synthetic file)", async () => {
    const { writeFileSync, mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const d = mkdtempSync(`${tmpdir()}/bs-`);
    writeFileSync(`${d}/a.ts`, `import { b } from "./b.js";\nexport const a = b;\n`);
    writeFileSync(`${d}/b.ts`, `import * as fs from "fs";\nimport { createHash } from "node:crypto";\nexport const b = fs && createHash;\n`);
    const g = reachable(`${d}/a.ts`);
    rmSync(d, { recursive: true, force: true });
    expect(g.nodeImports.map((i) => i.spec).sort()).toEqual(["fs", "node:crypto"]);
  });
});

/**
 * Buffer BigInt accessors (`readBigUInt64LE`, `writeBigInt64LE`, ...). They exist in Node and in the `buffer` npm package >= 6, but NOT in
 * `buffer` 5.x (what an unconfigured webpack 4 / old polyfill ships). Toly's vendored percolator-cli parsers and the companion clients use them
 * throughout and may not be edited, so the contract is: the browser build must provide `buffer@>=6` (Next.js 13+/Vite with the `buffer` package does).
 * This test is a ratchet: it records how many calls each reachable file makes and fails when a file gains calls or a new file appears with
 * any, so browser-hostile code cannot grow unnoticed; lowering a count is always allowed (update the baseline).
 */
const BIGINT_ACCESSOR = /\.(?:read|write)Big(?:U?Int64)(?:LE|BE)\s*\(/g;
const BASELINE_MIN = 100; // the walker must see at least this many calls overall, otherwise it is not looking
describe("Buffer BigInt accessors reachable from the browser entry", () => {
  it("no file outside the recorded baseline uses them, and none uses more than recorded", () => {
    const counts: Record<string, number> = {};
    for (const f of graph.files) {
      const n = (readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").match(BIGINT_ACCESSOR) ?? []).length;
      if (n) counts[rel(f)] = n;
    }
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBeGreaterThan(BASELINE_MIN);
    const worse = Object.entries(counts).filter(([f, n]) => n > (BUFFER_BIGINT_BASELINE[f] ?? 0)).map(([f, n]) => `${f}: ${n} > ${BUFFER_BIGINT_BASELINE[f] ?? 0}`);
    expect(worse).toEqual([]);
  });
});
const BUFFER_BIGINT_BASELINE: Record<string, number> = {
  "src/decode.ts": 1, "src/pyth-browser.ts": 8,
  "vendor/companions/betagate.ts": 3, "vendor/companions/buffer-tranche.ts": 9, "vendor/companions/custody.ts": 35, "vendor/companions/earn-tranche.ts": 14, // v8 client: minOut on completeExit and claimSettled
  "vendor/companions/feedrelay.ts": 9, "vendor/companions/launcher.ts": 16, "vendor/companions/long-tail-vault.ts": 6, "vendor/companions/ltv-rc3.ts": 3, "vendor/companions/risk.ts": 3,
  "vendor/percolator-cli/lean/governance-module.ts": 7, "vendor/percolator-cli/lean/incentives-module.ts": 14, "vendor/percolator-cli/lean/instructions.ts": 44,
  "vendor/percolator-cli/lean/insurance-module.ts": 20, "vendor/percolator-cli/lean/parsers.ts": 3, "vendor/percolator-cli/lean/percolator-vault.ts": 22, "vendor/percolator-cli/lean/prize-monitor.ts": 2,
};
