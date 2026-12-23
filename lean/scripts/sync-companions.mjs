#!/usr/bin/env node
// Vendoring of the Percolator companion programs' TypeScript clients (Lean add-ons: launcher, betagate, feedrelay, ...).
// Source = the companions repo (local git, ~/leanmig/companions; dcccrypto/percolator-lean#2). Only COMMITTED content is read
// (`git show <rev>:<path>`), never the working tree, so another lane's uncommitted edits cannot leak in.
//   node scripts/sync-companions.mjs --check                     verify vendor/companions == UPSTREAM.json (sha256 per file)
//   node scripts/sync-companions.mjs --from <repo> [--rev REV] [--subdir companions/]
//                                                                copy the client files at REV (default HEAD), record the commit.
//                                                                --subdir: the companions tree lives under that path of the repo
//   ... --from <repo> --rev REV [--subdir ..] --only <companion>  copy ONE client (a key of CLIENTS) and leave the rest at the pin;
//                                                                its commit is recorded under `overrides`. A full sync clears them.
//                                                                (dcccrypto/percolator-lean int/lean-1217 keeps it in companions/).
// The ONLY transformation is the import path of Toly's percolator-cli helpers (the companions' repo reaches them through
// ../../work/percolator-cli-local/src/lean/*.js; here they sit in ../percolator-cli/lean/*.js). Both hashes are recorded.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const V = join(root, "vendor/companions");
const MANIFEST = join(V, "UPSTREAM.json");
/** companion -> [path in the companions repo, vendored file name] */
export const CLIENTS = {
  launcher: ["client/launcher.ts", "launcher.ts"],
  betagate: ["client/betagate.ts", "betagate.ts"],
  feedrelay: ["client/feedrelay.ts", "feedrelay.ts"],
  custody: ["client/custody.ts", "custody.ts"],
  risk: ["client/risk.ts", "risk.ts"],
  earnTranche: ["earn-tranche/client/tranche.ts", "earn-tranche.ts"],
  bufferTranche: ["client/btranche.ts", "buffer-tranche.ts"],
  longTailVault: ["client/ltv.ts", "long-tail-vault.ts"],
  longTailVaultRc3: ["client/ltv-rc3.ts", "ltv-rc3.ts"],
  riskExit: ["client/risk-exit.ts", "risk-exit.ts"],
  riskKeeper: ["client/risk-keeper.ts", "risk-keeper.ts"],
  riskPlan: ["client/risk-plan.ts", "risk-plan.ts"],
  stake: ["stake-buffer/client/stake.ts", "stake.ts"],
};
const sha = (b) => createHash("sha256").update(b).digest("hex");
// "../../work/percolator-cli-local/src/lean/x.js" or "../../../work/..." -> "../percolator-cli/lean/x.js"
const REWRITE = /(["'])(?:\.\.\/)+work\/percolator-cli-local\/src\/lean\//g;
const transform = (text) => text.replace(REWRITE, "$1../percolator-cli/lean/");

const args = process.argv.slice(2);
if (args[0] === "--check") {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const rec = Object.fromEntries(m.files.map((l) => { const [h, ...p] = l.split("  "); return [p.join("  "), h]; }));
  const have = readdirSync(V).filter((f) => f.endsWith(".ts")).sort(), want = Object.keys(rec).sort();
  const problems = [];
  for (const f of have) if (!(f in rec)) problems.push(`unrecorded file ${f}`);
  for (const f of want) if (!have.includes(f)) problems.push(`missing file ${f}`);
  for (const f of have) if (f in rec && sha(readFileSync(join(V, f))) !== rec[f]) problems.push(`modified ${f}`);
  if (/work\/percolator-cli-local/.test(have.map((f) => readFileSync(join(V, f), "utf8")).join("\n"))) problems.push("a vendored file still imports ../work/percolator-cli-local");
  if (problems.length) { console.error(`companions vendor check FAILED (pin ${m.commit}):\n  ${problems.join("\n  ")}`); process.exit(1); }
  const over = Object.entries(m.overrides ?? {}).map(([f, c]) => `; ${f} at ${c.slice(0, 8)}`).join("");
  console.log(`companions vendor check ok: ${have.length} files == companions ${m.commit.slice(0, 8)}${over}`);
} else if (args[0] === "--from" && args[1]) {
  const repo = resolve(args[1]);
  const ri = args.indexOf("--rev"); const rev = ri > 0 ? args[ri + 1] : "HEAD";
  const si = args.indexOf("--subdir");
  if (si > 0 && !args[si + 1]) { console.error("--subdir needs a path"); process.exit(2); }
  const sub = si > 0 ? args[si + 1].replace(/\/?$/, "/") : "";
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "buffer", maxBuffer: 1 << 26 });
  const commit = git("rev-parse", rev).toString().trim();
  const oi = args.indexOf("--only");
  if (oi > 0) {
    const name = args[oi + 1];
    if (!Object.hasOwn(CLIENTS, name)) { console.error(`--only needs one of: ${Object.keys(CLIENTS).join(", ")}`); process.exit(2); }
    const [src, out] = CLIENTS[name];
    const raw = git("show", `${commit}:${sub}${src}`), text = transform(raw.toString("utf8"));
    const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
    const put = (lines, path, hash) => { const i = lines.findIndex((l) => l.endsWith(`  ${path}`)); if (i < 0) throw new Error(`${path} is not in the manifest: run a full sync`); lines[i] = `${hash}  ${path}`; };
    put(m.files, out, sha(Buffer.from(text))); put(m.sources, src, sha(raw));
    writeFileSync(join(V, out), text);
    writeFileSync(MANIFEST, JSON.stringify({ ...m, overrides: { ...m.overrides, [out]: commit } }, null, 2) + "\n");
    console.log(`vendored ${out} from ${commit.slice(0, 8)} (the rest stays at ${m.commit.slice(0, 8)})`);
    process.exit(0);
  }
  rmSync(V, { recursive: true, force: true }); mkdirSync(V, { recursive: true });
  const files = [], sources = [];
  for (const [name, [src, out]] of Object.entries(CLIENTS)) {
    const raw = git("show", `${commit}:${sub}${src}`);
    const text = transform(raw.toString("utf8"));
    writeFileSync(join(V, out), text);
    files.push(`${sha(Buffer.from(text))}  ${out}`); sources.push(`${sha(raw)}  ${src}`);
    void name;
  }
  writeFileSync(MANIFEST, JSON.stringify({
    repo: sub ? `dcccrypto/percolator-lean (path ${sub})` : "companions (local git ~/leanmig/companions; PR dcccrypto/percolator-lean#2)", commit,
    transform: "import path ../(../)work/percolator-cli-local/src/lean/ -> ../percolator-cli/lean/ (nothing else)",
    filesFormat: "sha256sum lines: '<sha256>  <path relative to vendor/companions>' (files = vendored output, sources = bytes at commit in the companions repo)",
    files, sources,
  }, null, 2) + "\n");
  console.log(`vendored ${files.length} companion clients from ${commit.slice(0, 8)}`);
} else { console.error("usage: --check | --from <companions repo> [--rev REV] [--subdir companions/]"); process.exit(2); }
