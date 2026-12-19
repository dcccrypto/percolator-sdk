#!/usr/bin/env node
// usage: capture-env.mjs <out env.json> <snapshot dir>   Writes the suite-selecting environment of a capture run (TEST, BT_ABI, LTV_EXIT_LANE, ...) so pack.mjs can
// record it in the fixture's `source.env`. Paths never leave the file: an ELF override `name=/path/x.so` (or a plain *_SO path) is written as `name=x.so@<sha256 prefix>`,
// and `elfs` lists the sha256 prefix of every .so in the snapshot's build dirs.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
const [out, snap] = process.argv.slice(2);
const sha = (f) => createHash("sha256").update(fs.readFileSync(f)).digest("hex").slice(0, 8);
const tag = (p) => (fs.existsSync(p) && fs.statSync(p).isFile() ? `${path.basename(p)}@${sha(p)}` : p);
const KEYS = ["TEST", "ABI", "ELF_V", "BT_ABI", "BT_EXTRA", "LTV_EXIT_LANE", "LIVE_NET", "CUSTODY_ABI", "EXTRA_PROGRAMS", "PROP_SEED", "PROP_SEQS", "PROP_N", "PROP_USDC"];
const env = {};
for (const k of Object.keys(process.env).sort()) {
  if (!KEYS.includes(k) && !/_SO$/.test(k)) continue;
  env[k] = process.env[k].split(/\s+/).map((w) => (w.includes("=") ? w.replace(/=(.*)$/, (m, p) => `=${tag(p)}`) : tag(w))).join(" ");
}
const elfs = {};
for (const d of [path.join(snap, "build"), path.join(snap, "earn-tranche/build")]) if (fs.existsSync(d)) for (const f of fs.readdirSync(d).filter((f) => f.endsWith(".so")).sort()) elfs[f] = sha(path.join(d, f));
fs.writeFileSync(out, JSON.stringify({ ...env, elfs }, null, 1));
