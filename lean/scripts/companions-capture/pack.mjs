#!/usr/bin/env node
// usage: pack.mjs <captures root> <out dir> <companions commit> <companions repo> [subdir]
// Turns raw capture output (calls.jsonl, txs.jsonl, accounts.json, e2e.log per companion) into the committed fixtures:
//   <out>/<name>.json  { source, e2e: {summary}, programs: {module: programId}, calls: [{mod, fn, args, result, chain}], accounts: {addr: {owner, data(b64)}} }
// `chain` = what the local validator did with the transaction carrying that exact instruction: {ok:true} | {ok:false, code}.
// Only public data: program ids, account addresses and bytes, instruction data. Deduplicates identical (fn, args) calls.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
const CLIENT_PATH = { launcher: "client/launcher.ts", betagate: "client/betagate.ts", feedrelay: "client/feedrelay.ts", custody: "client/custody.ts", risk: "client/risk.ts", ltv: "client/ltv.ts", btranche: "client/btranche.ts", tranche: "earn-tranche/client/tranche.ts", stake: "stake-buffer/client/stake.ts" };
// sha256 of the (uninstrumented) client file as committed: ties a fixture to the exact client source it exercised
const clientSha = (mod) => createHash("sha256").update(execFileSync("git", ["-C", repo, "show", `${commit}:${subdir ? subdir + "/" : ""}${CLIENT_PATH[mod]}`])).digest("hex");
const [root, out, commit, repo, subdir = ""] = process.argv.slice(2);   // subdir: where companions/ sits in the repo (percolator-lean: "companions")
if (!root || !out || !commit || !repo) { console.error("usage: pack.mjs <captures root> <out dir> <companions commit> <companions repo> [subdir]"); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
// signer/writable flags are NOT part of the key: a transaction merges them per account across its instructions
const ixKey = (i) => `${i.programId}|${i.data}|${i.keys.map((k) => k.pubkey).join(",")}`;
const summary = {};
for (const name of fs.readdirSync(root).filter((n) => fs.existsSync(path.join(root, n, "calls.jsonl")))) {
  const d = path.join(root, name);
  const calls = lines(path.join(d, "calls.jsonl")), txs = lines(path.join(d, "txs.jsonl"));
  const acc = fs.existsSync(path.join(d, "accounts.json")) ? JSON.parse(fs.readFileSync(path.join(d, "accounts.json"), "utf8")) : {};
  const byIx = new Map(); // ix key -> outcomes of the transactions that carried it
  for (const t of txs) for (const i of t.ixs ?? []) { const k = ixKey(i); (byIx.get(k) ?? byIx.set(k, []).get(k)).push(t.ok ? { ok: true } : { ok: false, code: t.code }); }
  const seen = new Set(), outCalls = [];
  const programs = {};
  for (const c of calls) {
    if (c.recordError) continue;
    const results = Array.isArray(c.result) ? c.result : [c.result];
    const key = JSON.stringify([c.mod, c.fn, c.args]);
    if (seen.has(key)) continue; seen.add(key);
    // chain outcome: accepted if any transaction carrying every result instruction succeeded; else the first failure code
    const outs = results.map((r) => byIx.get(ixKey(r)) ?? []);
    const sent = outs.every((o) => o.length > 0);
    const ok = sent && outs.every((o) => o.some((x) => x.ok));
    const failed = sent && !ok ? outs.flat().find((x) => !x.ok) : null;
    outCalls.push({ mod: c.mod, fn: c.fn, args: c.args, result: c.result, chain: !sent ? { sent: false } : ok ? { sent: true, ok: true } : { sent: true, ok: false, code: failed?.code ?? null } });
    for (const r of results) if (!programs[c.mod]) programs[c.mod] = r.programId;
  }
  const owners = new Set(Object.values(programs));
  const accounts = Object.fromEntries(Object.entries(acc).filter(([, a]) => owners.has(a.owner)).map(([k, a]) => [k, { owner: a.owner, data: a.data }]));
  const log = fs.existsSync(path.join(d, "e2e.log")) ? fs.readFileSync(path.join(d, "e2e.log"), "utf8") : "";
  const m = [...log.matchAll(/(\d+) ok(?: \/|,) (\d+) failed/g)].pop();
  // env.json (written by run-capture.sh): the suite-selecting environment of the run (TEST, BT_ABI, ...) and sha256 prefixes of the ELF overrides, no paths
  const env = fs.existsSync(path.join(d, "env.json")) ? JSON.parse(fs.readFileSync(path.join(d, "env.json"), "utf8")) : undefined;
  const fx = { source: { companionsCommit: commit, clients: Object.fromEntries(Object.keys(programs).map((m) => [CLIENT_PATH[m], clientSha(m)])), harness: "scripts/companions-capture (committed e2e script of the companions repo, unchanged apart from port/quic/capture preload)", ...(env ? { env } : {}) },
    e2e: { ok: m ? Number(m[1]) : null, failed: m ? Number(m[2]) : null }, programs, calls: outCalls, accounts };
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(fx));
  summary[name] = { calls: outCalls.length, ofWhichAccepted: outCalls.filter((c) => c.chain.ok).length, refused: outCalls.filter((c) => c.chain.ok === false).length, accounts: Object.keys(accounts).length, e2e: fx.e2e };
}
console.log(JSON.stringify(summary, null, 1));
