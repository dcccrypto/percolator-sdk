#!/usr/bin/env node
/**
 * The add-on clients are written next to their programs (percolator-lean, companions/client) and copied here byte for byte.
 *   node scripts/sync-companions.mjs --copy <percolator-lean tree> [<file>=<another tree> ...]
 *   node scripts/sync-companions.mjs            checks the copies against src/companions/PINS.json (CI: vendor:check)
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../src/companions");
const PINS = join(OUT, "PINS.json");
const FILES = [
  "launcher.ts", "feedrelay.ts", "pushfeed.ts", "risk.ts", "risk-exit.ts", "risk-exit-fallback.ts", "orders.ts",
];
const sha = (b) => createHash("sha256").update(b).digest("hex");

if (process.argv[2] === "--copy") {
  const [tree, ...more] = process.argv.slice(3);
  const others = new Map(more.map((x) => x.split("=", 2)));
  if (!tree || [...others].some(([file, from]) => !FILES.includes(file) || !from)) throw new Error("--copy takes a percolator-lean tree, then <file>=<tree> for a file that is newer on another branch");
  const pins = {};
  for (const file of FILES) {
    const from = others.get(file) ?? tree, path = `companions/client/${file}`;
    const git = (...args) => execFileSync("git", ["-C", from, ...args], { encoding: "utf8" }).trim();
    const bytes = readFileSync(join(from, path));
    writeFileSync(join(OUT, file), bytes);
    pins[file] = {
      branch: git("rev-parse", "--abbrev-ref", "HEAD"), commit: git("log", "-1", "--format=%H", "--", path),
      uncommitted: git("status", "--porcelain", "--", path) !== "", sha256: sha(bytes),
    };
  }
  writeFileSync(PINS, JSON.stringify(pins, null, 2) + "\n");
  console.log(`copied ${FILES.length} files`);
} else {
  const pins = JSON.parse(readFileSync(PINS, "utf8"));
  const bad = FILES.filter((f) => pins[f]?.sha256 !== sha(readFileSync(join(OUT, f))));
  if (bad.length) { console.error(`vendored add-on clients differ from PINS.json: ${bad.join(", ")}`); process.exit(1); }
  console.log(`${FILES.length} vendored add-on clients match PINS.json`);
}
