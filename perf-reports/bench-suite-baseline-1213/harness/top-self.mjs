// Top self-time functions from a .cpuprofile, with file:line (1-based line of the function definition).
// Usage: node top-self.mjs <file.cpuprofile> [N=8]
import fs from "node:fs";
const p = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const N = Number(process.argv[3] ?? 8);
const dt = new Map();
for (let i = 0; i < p.samples.length; i++) dt.set(p.samples[i], (dt.get(p.samples[i]) ?? 0) + (p.timeDeltas[i] ?? 0));
const total = [...dt.values()].reduce((a, b) => a + b, 0);
const agg = new Map();
for (const n of p.nodes) {
  const cf = n.callFrame;
  const url = cf.url.replace(/^file:\/\//, "").replace(/.*\/(src|node_modules)\//, "$1/");
  const key = `${cf.functionName || "(anonymous)"} ${url}:${cf.lineNumber + 1}`;
  agg.set(key, (agg.get(key) ?? 0) + (dt.get(n.id) ?? 0));
}
const rows = [...agg].sort((a, b) => b[1] - a[1]).slice(0, N);
for (const [k, v] of rows) console.log(`${((100 * v) / total).toFixed(1).padStart(5)}%  ${k}`);
