// Self-time table from a .cpuprofile. Usage: node reports/nft-parse-perf-1211/top.mjs <file.cpuprofile> [n]
import { readFileSync } from "node:fs";
const p = JSON.parse(readFileSync(process.argv[2], "utf8"));
const n = Number(process.argv[3] ?? 12);
const byId = new Map(p.nodes.map((x) => [x.id, x]));
// Window = first..last sample with parsePositionNftAccount on the stack (drops tsx load / cache noise).
const parent = new Map();
for (const x of p.nodes) for (const c of x.children ?? []) parent.set(c, x.id);
const onStack = (id) => { for (let k = id; k !== undefined; k = parent.get(k)) if (byId.get(k).callFrame.functionName === "parsePositionNftAccount") return true; return false; };
let first = -1, last = -1;
for (let i = 0; i < p.samples.length; i++) if (onStack(p.samples[i])) { if (first < 0) first = i; last = i; }
const dt = new Map();
for (let i = Math.max(first, 0); i <= last; i++) dt.set(p.samples[i], (dt.get(p.samples[i]) ?? 0) + (p.timeDeltas[i + 1] ?? 0));
const self = new Map();
let total = 0;
for (const [id, t] of dt) {
  const cf = byId.get(id).callFrame;
  const key = `${cf.functionName || "(anon)"} ${cf.url.split("/").slice(-2).join("/")}:${cf.lineNumber + 1}`;
  self.set(key, (self.get(key) ?? 0) + t);
  total += t;
}
const rows = [...self].sort((a, b) => b[1] - a[1]).slice(0, n);
console.log(`total ${(total / 1e3).toFixed(0)} ms`);
for (const [k, t] of rows) console.log(`${((100 * t) / total).toFixed(1).padStart(5)}%  ${(t / 1e3).toFixed(0).padStart(6)} ms  ${k}`);
