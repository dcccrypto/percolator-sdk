#!/usr/bin/env node
// Vendoring of aeyakovenko/percolator-cli src/lean (read-only upstream; we never push there).
//   node scripts/sync-upstream.mjs --check            verify vendor/ == UPSTREAM.json (sha256 per file, sha256sum format): no local edits allowed
//   node scripts/sync-upstream.mjs --from <clone>     copy <clone>/src/lean/*.ts + bs58.d.ts + LICENSE, record the clone's HEAD sha
// Files are copied byte for byte; changes to behaviour belong in src/, never in vendor/.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync, copyFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const V = join(root, "vendor/percolator-cli");
const MANIFEST = join(V, "UPSTREAM.json");
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const listVendored = () => [
  ...readdirSync(join(V, "lean")).filter((f) => f.endsWith(".ts")).sort().map((f) => `lean/${f}`),
  "bs58.d.ts", "LICENSE",
];

const args = process.argv.slice(2);
if (args[0] === "--check") {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
  // "<sha256>  <path>" lines (sha256sum format): a path-keyed JSON object put a file name containing "secret" next to a hash and tripped gitleaks' generic-api-key rule
  const rec = Object.fromEntries(m.files.map((l) => { const [h, ...p] = l.split("  "); return [p.join("  "), h]; }));
  const have = listVendored(), want = Object.keys(rec).sort();
  const problems = [];
  for (const f of have) if (!(f in rec)) problems.push(`unrecorded file ${f}`);
  for (const f of want) if (!have.includes(f)) problems.push(`missing file ${f}`);
  for (const f of have) if (f in rec && sha(join(V, f)) !== rec[f]) problems.push(`modified ${f}`);
  if (problems.length) { console.error(`vendor check FAILED (pin ${m.commit}):\n  ${problems.join("\n  ")}`); process.exit(1); }
  console.log(`vendor check ok: ${have.length} files == percolator-cli ${m.commit.slice(0, 8)}`);
} else if (args[0] === "--from" && args[1]) {
  const src = resolve(args[1]);
  const git = (...a) => execFileSync("git", ["-C", src, ...a], { encoding: "utf8" }).trim();
  const commit = git("rev-parse", "HEAD");
  if (git("status", "--porcelain", "--", "src")) { console.error("upstream clone has local changes under src/: refusing"); process.exit(1); }
  rmSync(join(V, "lean"), { recursive: true, force: true }); mkdirSync(join(V, "lean"), { recursive: true });
  for (const f of readdirSync(join(src, "src/lean")).filter((x) => x.endsWith(".ts"))) copyFileSync(join(src, "src/lean", f), join(V, "lean", f));
  copyFileSync(join(src, "src/bs58.d.ts"), join(V, "bs58.d.ts"));
  copyFileSync(join(src, "LICENSE"), join(V, "LICENSE"));
  const files = listVendored().map((f) => `${sha(join(V, f))}  ${f}`);
  writeFileSync(MANIFEST, JSON.stringify({ repo: "aeyakovenko/percolator-cli", commit, leanRev: "d8dee78 (src/lean/abi.ts LEAN_REV)", filesFormat: "sha256sum lines: '<sha256>  <path relative to vendor/percolator-cli>'", files }, null, 2) + "\n");
  console.log(`vendored ${files.length} files from ${commit.slice(0, 8)}`);
} else { console.error("usage: --check | --from <percolator-cli clone>"); process.exit(2); }
