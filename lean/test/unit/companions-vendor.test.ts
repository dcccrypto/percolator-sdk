import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { FIXTURE_NAMES, encodesAs, fixtureIsStale, loadCompanionFixture } from "../helpers/companions.js";

const manifest = JSON.parse(readFileSync(new URL("../../vendor/companions/UPSTREAM.json", import.meta.url), "utf8"));

describe("vendored companion clients", () => {
  it("vendor/companions is byte-identical to the recorded companions commit (no local edits)", () => {
    const out = execFileSync("node", ["scripts/sync-companions.mjs", "--check"], { encoding: "utf8" });
    expect(out).toMatch(new RegExp(`companions vendor check ok: 13 files == companions ${manifest.commit.slice(0, 8)}`));
  });
  it("records the sha256 of both the vendored file and the source it came from, one pair per client", () => {
    expect(manifest.files).toHaveLength(13); expect(manifest.sources).toHaveLength(13);
    for (const l of [...manifest.files, ...manifest.sources]) expect(l).toMatch(/^[0-9a-f]{64} {2}\S+$/);
  });
  it("no vendored client reaches outside the package (the only transformation is the percolator-cli import path)", () => {
    const dir = new URL("../../vendor/companions/", import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      const text = readFileSync(new URL(f, dir), "utf8");
      // allowed: Toly's helpers through the rewritten path, and a sibling vendored file (e.g. btranche -> ./launcher.js, ltv -> ./ltv-rc3.js)
      for (const m of text.matchAll(/from "(\.[^"]+)"/g)) {
        if (/^\.\.\/percolator-cli\/lean\/[\w-]+\.js$/.test(m[1])) continue;
        const sib = /^\.\/([\w-]+)\.js$/.exec(m[1]);
        expect(sib && readdirSync(dir).includes(`${sib[1]}.ts`), `${f} imports ${m[1]}`).toBeTruthy();
      }
      expect(createHash("sha256").update(text).digest("hex")).toBe(manifest.files.find((l: string) => l.endsWith(`  ${f}`))!.slice(0, 64));
    }
  });
  it("every fixture exercised exactly the client source that is vendored (sha256 of the committed source file)", () => {
    const sources = Object.fromEntries(manifest.sources.map((l: string) => { const [h, ...p] = l.split("  "); return [p.join("  "), h]; }));
    let n = 0;
    for (const name of FIXTURE_NAMES) {
      if (fixtureIsStale(name)) continue; // listed (and pinned) by companions-stale-fixtures.test.ts
      const fx = loadCompanionFixture(name);
      expect(fx.source.companionsCommit, name).toMatch(/^[0-9a-f]{40}$/);
      for (const [path, sha] of Object.entries(fx.source.clients)) { expect(encodesAs(path, sha), `${name}: ${path}`).toBe(sources[path]); n++; }
    }
    expect(n).toBeGreaterThanOrEqual(FIXTURE_NAMES.filter((n) => !fixtureIsStale(n)).length);
  });
});
