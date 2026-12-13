// Summarise bench outputs: median of 3 runs per case (ops/s, p50, p95 where the bench prints them).
// Usage: node summarize.mjs <dir> <prefix>   e.g. /tmp/bsb/ab new-   or /tmp/bsb/head ""
import fs from "node:fs";
const [dir, prefix = ""] = process.argv.slice(2);
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const rows = new Map();
const add = (name, k, v) => { if (!rows.has(name)) rows.set(name, {}); (rows.get(name)[k] ??= []).push(v); };
for (const r of [1, 2, 3]) {
  const dexF = `${dir}/${prefix}dex-${r}.txt`;
  for (const l of fs.readFileSync(dexF, "utf8").split("\n")) {
    const m = l.match(/^(.+?)\s+([\d,]+) ops\/s\s+p50 (\d+) ns\s+p95 (\d+) ns/);
    if (m) { const n = "dex " + m[1].trim(); add(n, "ops", +m[2].replace(/,/g, "")); add(n, "p50", +m[3]); add(n, "p95", +m[4]); }
  }
  for (const l of fs.readFileSync(`${dir}/${prefix}matcher-${r}.txt`, "utf8").split("\n")) {
    const m = l.match(/^(\S+)\s+median ([\d,]+) ops\/s/);
    if (m) add("matcher " + m[1], "ops", +m[2].replace(/,/g, ""));
  }
  for (const l of fs.readFileSync(`${dir}/${prefix}nft-${r}.txt`, "utf8").split("\n")) {
    // vitest bench row: · name hz min max mean p75 p99 ...
    const m = l.match(/·\s+(.+? x1000)\s+([\d.,]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
    if (m) { const n = "nft " + m[1]; add(n, "ops", +m[2].replace(/,/g, "")); add(n, "mean_ms", +m[5]); add(n, "p75_ms", +m[6]); add(n, "p99_ms", +m[7]); }
  }
}
const out = {};
for (const [n, o] of rows) { out[n] = {}; for (const [k, v] of Object.entries(o)) out[n][k] = { median: med(v), runs: v }; }
console.log(JSON.stringify(out, null, 1));
