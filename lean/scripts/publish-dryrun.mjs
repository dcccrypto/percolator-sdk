#!/usr/bin/env node
// Publish DRY RUN for @percolator/lean. Never publishes: it never runs `npm publish`, `npm login`, or writes ~/.npmrc.
// Steps: clean build -> `npm pack --dry-run --json` + real `npm pack` into a temp dir -> tarball checks -> install the .tgz into a fresh
// temp project -> smoke tests (ESM, CJS, subpaths, strict tsc consumer, browser bundle) -> publint + attw (via npx).
// The only network use is `npm install` of the third-party dependencies (read-only) and npx for publint/attw/esbuild/typescript.
// Usage: node scripts/publish-dryrun.mjs [--skip-build] [--no-npx] [--keep]   (pnpm release:dryrun)
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const SKIP_BUILD = args.has("--skip-build");
const NO_NPX = args.has("--no-npx");
const KEEP = args.has("--keep");

// ---- policy -------------------------------------------------------------------------------------------------------------------------
const MAX_PACKED = 1_000_000;    // bytes, tarball
const MAX_UNPACKED = 4_000_000;  // bytes, unpacked
// every file in the tarball must match one of these (exact string or RegExp); anything else fails the run
const ALLOW = [
  "package.json", "README.md", "LICENSE", "NOTICE",
  "vendor/percolator-cli/LICENSE", "vendor/percolator-cli/UPSTREAM.json", "vendor/companions/UPSTREAM.json",
  /^dist\/(src|vendor)\/.+\.(js|d\.ts)$/,
];
const REQUIRED = ["package.json", "README.md", "LICENSE", "NOTICE", "vendor/percolator-cli/LICENSE", "dist/src/index.js", "dist/src/index.d.ts", "dist/src/node.js", "dist/src/node.d.ts"];
const FORBIDDEN = [/\.map$/, /(^|\/)test(s)?\//, /(^|\/)node_modules\//, /(^|\/)\.env/, /\.(pem|key)$/, /keypair/i, /\.ts$(?<!\.d\.ts)/];
const SECRET_RES = [
  ["github token", /\bgh[pousr]_[A-Za-z0-9]{30,}\b/], ["github pat", /\bgithub_pat_[A-Za-z0-9_]{30,}\b/], ["openai/anthropic style key", /\bsk-[A-Za-z0-9_-]{20,}/],
  ["npm token", /\bnpm_[A-Za-z0-9]{30,}\b/], ["aws key id", /\bAKIA[0-9A-Z]{16}\b/], ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["absolute user path", /(\/Users\/[A-Za-z0-9_.-]+\/|\/home\/[A-Za-z0-9_.-]+\/|[A-Z]:\\Users\\)/], ["keyed rpc url", /[?&](api[-_]?key|apikey|token)=[A-Za-z0-9_-]{8,}/i],
  ["keypair json (64 bytes)", /\[\s*(\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/],
];
const CONSUMER_TS = `import { LeanClient, deploymentFromManifest, codePinFromJson, DEFAULT_CODE_PIN, CompanionClient, companions, describeError, sendIxs } from "@percolator/lean";
import { PublicKey } from "@solana/web3.js";
import * as node from "@percolator/lean/node";
export const pin: string = DEFAULT_CODE_PIN.rev;
export const fns = [LeanClient, deploymentFromManifest, codePinFromJson, CompanionClient, companions, describeError, sendIxs, PublicKey, node];
`;
const BROWSER_ENTRY = `import * as lean from "@percolator/lean"; console.log(Object.keys(lean).length);`;

// ---- helpers ------------------------------------------------------------------------------------------------------------------------
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  -- " + detail : ""}`); return ok; };
const run = (cmd, argv, opts = {}) => {
  const r = spawnSync(cmd, argv, { encoding: "utf8", maxBuffer: 64 << 20, ...opts });
  return { code: r.status ?? (r.error ? 127 : 1), out: (r.stdout || "") + (r.stderr || ""), stdout: r.stdout || "" };
};
const tail = (s, n = 12) => s.trim().split("\n").slice(-n).join("\n");
const matches = (p, a) => (typeof a === "string" ? p === a : a.test(p));
const walk = (d, base = d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name), base) : [join(d, e.name).slice(base.length + 1)]));

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const tmp = mkdtempSync(join(tmpdir(), "lean-dryrun-"));
console.log(`@percolator/lean ${pkg.version}  tmp=${tmp}`);
let toolVersions = {};

try {
  // 0. package.json sanity (things that make the first publish fail or land on `latest`)
  check("package.json: not private", pkg.private !== true);
  check("package.json: prerelease version", /^\d+\.\d+\.\d+-(alpha|beta|rc)\.\d+$/.test(pkg.version), pkg.version);
  check("package.json: publishConfig access public + provenance + tag != latest", pkg.publishConfig?.access === "public" && pkg.publishConfig?.provenance === true && !!pkg.publishConfig?.tag && pkg.publishConfig.tag !== "latest", JSON.stringify(pkg.publishConfig));
  check("package.json: repository/bugs/homepage/license/sideEffects/engines", !!(pkg.repository?.url && pkg.bugs?.url && pkg.homepage && pkg.license && pkg.engines?.node && pkg.sideEffects === false));

  // 1. clean build
  if (!SKIP_BUILD) {
    const b = run("npm", ["run", "build"], { cwd: ROOT });
    if (!check("clean build (npm run build)", b.code === 0, b.code ? tail(b.out) : "")) throw new Error("build failed");
  }

  // 2. pack: dry-run json + real tarball
  const dry = run("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: ROOT });
  let dryInfo;
  try { dryInfo = JSON.parse(dry.stdout)[0]; } catch { /* handled below */ }
  if (!check("npm pack --dry-run --json", dry.code === 0 && !!dryInfo, dry.code ? tail(dry.out) : "")) throw new Error("pack dry-run failed");
  const packDir = join(tmp, "pack"); mkdirSync(packDir);
  const real = run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", packDir], { cwd: ROOT });
  let info;
  try { info = JSON.parse(real.stdout)[0]; } catch { /* handled below */ }
  if (!check("npm pack (real, into temp dir)", real.code === 0 && !!info, real.code ? tail(real.out) : "")) throw new Error("pack failed");
  const tgz = join(packDir, info.filename);
  const files = info.files.map((f) => f.path).sort();
  check("dry-run file list == real tarball file list", JSON.stringify(dryInfo.files.map((f) => f.path).sort()) === JSON.stringify(files));

  // 3. tarball checks
  const notAllowed = files.filter((p) => !ALLOW.some((a) => matches(p, a)));
  check("file list within allow-list", notAllowed.length === 0, notAllowed.slice(0, 10).join(", "));
  const forbidden = files.filter((p) => FORBIDDEN.some((f) => f.test(p)));
  check("no forbidden files (maps, tests, node_modules, env, keys, .ts sources)", forbidden.length === 0, forbidden.slice(0, 10).join(", "));
  const missing = REQUIRED.filter((p) => !files.includes(p));
  check("required files present", missing.length === 0, missing.join(", "));
  check(`size budget (packed ${info.size} <= ${MAX_PACKED}, unpacked ${info.unpackedSize} <= ${MAX_UNPACKED})`, info.size <= MAX_PACKED && info.unpackedSize <= MAX_UNPACKED);

  const xdir = join(tmp, "x"); mkdirSync(xdir);
  const tar = run("tar", ["-xzf", tgz, "-C", xdir]);
  check("extract tarball", tar.code === 0, tar.code ? tar.out : "");
  const pdir = join(xdir, "package");
  const hits = [];
  for (const f of walk(pdir)) {
    const text = readFileSync(join(pdir, f), "utf8");
    for (const [label, re] of SECRET_RES) { const m = re.exec(text); if (m) hits.push(`${f}: ${label}`); }
  }
  check("secret / absolute-path regex scan", hits.length === 0, hits.slice(0, 10).join("; "));

  const tpkg = JSON.parse(readFileSync(join(pdir, "package.json"), "utf8"));
  const targets = new Set([tpkg.main, tpkg.types]);
  const collect = (v) => { if (typeof v === "string") targets.add(v); else if (v && typeof v === "object") Object.values(v).forEach(collect); };
  collect(tpkg.exports);
  const absent = [...targets].filter((t) => t && !existsSync(join(pdir, t)));
  check(`every exports/main/types target exists in the tarball (${targets.size} targets)`, absent.length === 0, absent.join(", "));
  const jsNoDts = files.filter((p) => p.startsWith("dist/") && p.endsWith(".js") && !files.includes(p.replace(/\.js$/, ".d.ts")));
  check("every dist .js has a .d.ts", jsNoDts.length === 0, jsNoDts.slice(0, 5).join(", "));

  // 4. install the tarball into a fresh project (dependencies come from the registry, read-only)
  const proj = join(tmp, "consumer"); mkdirSync(proj);
  writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
  const inst = run("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", tgz], { cwd: proj });
  if (!check("npm install <tarball> into fresh project", inst.code === 0, inst.code ? tail(inst.out) : "")) throw new Error("install failed");
  const dev = run("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", "-D", "typescript@5", "@types/node@20", "esbuild"], { cwd: proj });
  if (!check("npm install dev tools (typescript, esbuild) into consumer", dev.code === 0, dev.code ? tail(dev.out) : "")) throw new Error("dev install failed");
  toolVersions.typescript = JSON.parse(readFileSync(join(proj, "node_modules/typescript/package.json"), "utf8")).version;
  toolVersions.esbuild = JSON.parse(readFileSync(join(proj, "node_modules/esbuild/package.json"), "utf8")).version;
  toolVersions.node = process.version;

  // 5. smoke tests
  const esm = run("node", ["--input-type=module", "-e", `const m = await import("@percolator/lean"); const n = await import("@percolator/lean/node"); if (typeof m.LeanClient !== "function" || typeof m.CompanionClient !== "function" || typeof n.LeanClient !== "function" || !n.upstreamFull) process.exit(3); console.log(Object.keys(m).length, Object.keys(n).length);`], { cwd: proj });
  check("ESM import: root and ./node", esm.code === 0, esm.code ? tail(esm.out) : esm.out.trim());
  const cjs = run("node", ["-e", `const m = require("@percolator/lean"); const n = require("@percolator/lean/node"); if (typeof m.LeanClient !== "function" || typeof n.LeanClient !== "function") process.exit(3); console.log(Object.keys(m).length);`], { cwd: proj, env: { ...process.env, NODE_OPTIONS: "--no-warnings" } });
  check(`CJS require (require(esm), node ${process.version}; engines ${tpkg.engines?.node})`, cjs.code === 0, cjs.code ? tail(cjs.out) : cjs.out.trim());
  const pj = run("node", ["-e", `console.log(require("@percolator/lean/package.json").version)`], { cwd: proj });
  check("subpath ./package.json", pj.code === 0 && pj.out.trim() === pkg.version, pj.out.trim());
  const blocked = run("node", ["--input-type=module", "-e", `try { await import("@percolator/lean/dist/src/client.js"); process.exit(3); } catch (e) { if (e.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") { console.log(e.code); process.exit(4); } }`], { cwd: proj });
  check("deep imports not exported (ERR_PACKAGE_PATH_NOT_EXPORTED)", blocked.code === 0, blocked.out.trim());

  mkdirSync(join(proj, "ts"));
  writeFileSync(join(proj, "ts/consumer.ts"), CONSUMER_TS);
  for (const [label, mod, res] of [["NodeNext", "NodeNext", "NodeNext"], ["Bundler", "ESNext", "Bundler"]]) {
    writeFileSync(join(proj, `tsconfig.${label}.json`), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: "ES2022", module: mod, moduleResolution: res, skipLibCheck: false, types: ["node"] }, files: ["ts/consumer.ts"] }));
    const t = run(join(proj, "node_modules/.bin/tsc"), ["--noEmit", "-p", `tsconfig.${label}.json`], { cwd: proj });
    check(`tsc --noEmit strict, moduleResolution ${res}, skipLibCheck=false`, t.code === 0, t.code ? tail(t.out, 25) : "");
  }

  const bundle = (entry, label, expectOk) => {
    writeFileSync(join(proj, `${label}.entry.mjs`), entry);
    return run(join(proj, "node_modules/.bin/esbuild"), [`${label}.entry.mjs`, "--bundle", "--platform=browser", "--format=esm", `--outfile=out/${label}.js`, `--metafile=out/${label}.meta.json`, "--log-level=error"], { cwd: proj });
  };
  const bb = bundle(BROWSER_ENTRY, "browser", true);
  let nodeIn = [];
  if (bb.code === 0) {
    const meta = JSON.parse(readFileSync(join(proj, "out/browser.meta.json"), "utf8"));
    const importedBuiltins = Object.values(meta.inputs).flatMap((i) => i.imports.map((x) => x.path)).filter((p) => /^node:/.test(p) || /^(fs|path|crypto|os|net|tls|http|https|stream|zlib|child_process|worker_threads|url|util)$/.test(p));
    nodeIn = [...new Set(importedBuiltins)];
  }
  check("browser bundle (esbuild --platform=browser) of the root entry resolves with no node built-ins", bb.code === 0 && nodeIn.length === 0, bb.code ? tail(bb.out) : nodeIn.join(", "));
  const nb = bundle(`import * as n from "@percolator/lean/node"; console.log(Object.keys(n).length);`, "nodeentry", false);
  check("negative control: ./node entry is NOT browser-bundleable (it uses node built-ins)", nb.code !== 0, nb.code === 0 ? "bundled fine, browser check is not discriminating" : "");

  // 6. publint + attw (npx, not added to repo deps)
  if (NO_NPX) console.log("SKIP  publint / attw (--no-npx)");
  else {
    const ver = (n) => run("npm", ["view", n, "version"]).out.trim().split("\n").pop();
    toolVersions.publint = ver("publint"); toolVersions.attw = ver("@arethetypeswrong/cli");
    const pl = run("npx", ["--yes", `publint@${toolVersions.publint}`, "--strict", tgz], { cwd: tmp });
    check(`publint ${toolVersions.publint} --strict`, pl.code === 0, tail(pl.out, 15));
    // ESM-only package: the esm-only profile ignores the CJS resolution rows that require(esm) legitimately satisfies on node >= 20.19
    const at = run("npx", ["--yes", `@arethetypeswrong/cli@${toolVersions.attw}`, "--profile", "esm-only", "--format", "ascii", tgz], { cwd: tmp });
    check(`attw ${toolVersions.attw} --profile esm-only`, at.code === 0, tail(at.out, 25));
  }
} catch (e) {
  check("run aborted", false, String(e.message || e));
} finally {
  if (KEEP) console.log(`kept ${tmp}`); else rmSync(tmp, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. tools: ${JSON.stringify(toolVersions)}`);
if (failed.length) { console.log("FAILED:\n" + failed.map((f) => " - " + f.name).join("\n")); process.exit(1); }
console.log("dry run OK (nothing was published)");
