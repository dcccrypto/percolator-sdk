#!/usr/bin/env node
/**
 * The add-on clients are written next to their programs (percolator-lean, companions/client) and copied here byte for byte.
 *   node scripts/sync-companions.mjs --copy <companions repo tree of launcher/relay> <of riskController> <of custody/tranche>
 *   node scripts/sync-companions.mjs            checks the copies against src/companions/PINS.json (CI: vendor:check)
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../src/companions");
const PINS = join(OUT, "PINS.json");
/** which tree each file comes from (index into the --copy arguments) */
const FILES = {
  "launcher.ts": 0, "feedrelay.ts": 0, "betagate.ts": 0, "pushfeed.ts": 0,
  "risk.ts": 1, "risk-exit.ts": 1, "risk-exit-fallback.ts": 1, "risk-keeper.ts": 1, "ltv.ts": 1,
  "custody.ts": 2, "btranche.ts": 2,
};
const sha = (b) => createHash("sha256").update(b).digest("hex");

if (process.argv[2] === "--copy") {
  const trees = process.argv.slice(3);
  if (trees.length !== 3) throw new Error("--copy takes three trees: launcher/relay, riskController, custody/tranche");
  const git = (tree, ...args) => execFileSync("git", ["-C", tree, ...args], { encoding: "utf8" }).trim();
  const pins = {};
  for (const [file, at] of Object.entries(FILES)) {
    const tree = trees[at], path = `companions/client/${file}`;
    const bytes = readFileSync(join(tree, path));
    writeFileSync(join(OUT, file), bytes);
    pins[file] = {
      branch: git(tree, "rev-parse", "--abbrev-ref", "HEAD"), commit: git(tree, "log", "-1", "--format=%H", "--", path),
      uncommitted: git(tree, "status", "--porcelain", "--", path) !== "", sha256: sha(bytes),
    };
  }
  writeFileSync(PINS, JSON.stringify(pins, null, 2) + "\n");
  console.log(`copied ${Object.keys(FILES).length} files`);
} else {
  const pins = JSON.parse(readFileSync(PINS, "utf8"));
  const bad = Object.keys(FILES).filter((f) => pins[f]?.sha256 !== sha(readFileSync(join(OUT, f))));
  if (bad.length) { console.error(`vendored add-on clients differ from PINS.json: ${bad.join(", ")}`); process.exit(1); }
  console.log(`${Object.keys(FILES).length} vendored add-on clients match PINS.json`);
}
