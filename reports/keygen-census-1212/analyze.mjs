// node analyze.mjs dyn.jsonl static.txt prmap.json
import { readFileSync } from "node:fs";
const [dyn, stat, prmap] = process.argv.slice(2);
const root = "/Users/khubair/agent-work/wt/J-20261212-SDK-REPORT-KEYGENCALLCENSUS/";
const rows = readFileSync(dyn, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const st = Object.fromEntries(readFileSync(stat, "utf8").trim().split("\n").map((l) => { const [f, n] = l.split(":"); return [f, +n]; }));
const pr = JSON.parse(readFileSync(prmap, "utf8"));
const by = {};
for (const r of rows) {
  const f = r.file.replace(root, "");
  const e = (by[f] ??= { f, n: 0, ms: 0, seedN: 0, seedMs: 0, skN: 0, skMs: 0, wall: 0 });
  e.n += r.generate.n; e.ms += r.generate.ms; e.seedN += r.fromSeed.n; e.seedMs += r.fromSeed.ms;
  e.skN += r.fromSecretKey.n; e.skMs += r.fromSecretKey.ms; e.wall = Math.max(e.wall, r.wallMs);
}
const all = Object.values(by);
const kg = all.filter((e) => e.n + e.seedN + e.skN > 0).sort((a, b) => b.ms + b.seedMs + b.skMs - (a.ms + a.seedMs + a.skMs));
const tot = (k) => all.reduce((s, e) => s + e[k], 0);
console.log(`files reported: ${all.length}; files with any keygen: ${kg.length}`);
console.log(`generate: ${tot("n")} calls ${tot("ms").toFixed(0)} ms | fromSeed: ${tot("seedN")} calls ${tot("seedMs").toFixed(0)} ms | fromSecretKey: ${tot("skN")} calls ${tot("skMs").toFixed(0)} ms`);
console.log("rank | file | static | gen calls | gen ms | ms/call | file wall ms | keygen % of file | open PR");
kg.forEach((e, i) => {
  const ms = e.ms + e.seedMs + e.skMs;
  console.log(`${i + 1} | ${e.f} | ${st[e.f] ?? 0} | ${e.n}${e.seedN ? `+seed${e.seedN}` : ""}${e.skN ? `+sk${e.skN}` : ""} | ${ms.toFixed(0)} | ${(ms / (e.n + e.seedN + e.skN)).toFixed(1)} | ${e.wall.toFixed(0)} | ${((100 * ms) / e.wall).toFixed(1)} | ${pr[e.f] ?? "-"}`);
});
const covered = kg.filter((e) => pr[e.f]).reduce((s, e) => s + e.ms + e.seedMs + e.skMs, 0);
const rest = kg.filter((e) => !pr[e.f]).reduce((s, e) => s + e.ms + e.seedMs + e.skMs, 0);
console.log(`keygen ms in PR-covered files: ${covered.toFixed(0)}; uncovered: ${rest.toFixed(0)}; uncovered/4 workers: ${(rest / 4).toFixed(0)}`);
const statOnly = Object.keys(st).filter((f) => !by[f]);
console.log(`static files with no dynamic row (excluded / tsx / not run): ${statOnly.join(", ")}`);
