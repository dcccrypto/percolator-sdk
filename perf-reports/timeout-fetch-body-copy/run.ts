// Scratch orchestrator: start the replay server, run the timing + memory matrix, write results.jsonl + table.md.
// Usage (from this dir): npx tsx run.ts <payloadDir> <outDir> [runs=30]
import { fork, execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync, mkdirSync } from "node:fs";
import { loadavg } from "node:os";

const [dir, out, runsArg] = process.argv.slice(2);
const runs = Number(runsArg ?? 30);
mkdirSync(out, { recursive: true });
const jsonl = `${out}/results.jsonl`;
writeFileSync(jsonl, "");

const srv = fork("server.mjs", [dir, "0"], { stdio: "inherit" });
const port: number = await new Promise((r) => srv.once("message", (m: { port: number }) => r(m.port)));
const PAYLOADS = ["gpa-1mb", "gma-1mb", "gpa-10mb", "gma-10mb", "gpa-50mb", "gma-50mb"];
const VARIANTS = ["plain", "timeout", "stream"];
const bench = (...a: string[]) => {
  const la = loadavg()[0].toFixed(1);
  const o = execFileSync("node", ["--expose-gc", "--import", "tsx", "bench.ts", ...a], { maxBuffer: 1 << 26 }).toString();
  const j = JSON.parse(o.trim().split("\n").pop()!);
  j.load1 = la;
  appendFileSync(jsonl, JSON.stringify(j) + "\n");
  return j;
};

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const MB = (b: number) => (b / 1048576).toFixed(1);
const ms = (x: number) => x.toFixed(1);

const rows: string[] = [];
rows.push("| payload | variant | fetch+text p50 / p95 ms | +JSON.parse p50 / p95 ms | peak RSS MB (maxRSS) | peak heapUsed MB | peak arrayBuffers MB | mem-proc fetch+text p50 ms |");
rows.push("|---|---|---|---|---|---|---|---|");
try {
  for (const p of PAYLOADS) {
    const url = `http://127.0.0.1:${port}/${p}`;
    const t = bench("time", url, String(runs));
    const mem: Record<string, any> = {};
    for (const v of VARIANTS) mem[v] = bench("mem", url, String(runs), v);
    for (const v of VARIANTS) {
      const r = t.res[v];
      const m = mem[v];
      rows.push(
        `| ${p} | ${v} | ${ms(pct(r.text, 50))} / ${ms(pct(r.text, 95))} | ${ms(pct(r.total, 50))} / ${ms(pct(r.total, 95))} | ${MB(m.maxRSS)} | ${MB(m.peak.heapUsed)} | ${MB(m.peak.arrayBuffers)} | ${ms(pct(m.text, 50))} |`,
      );
    }
    console.log(rows.slice(-3).join("\n"));
  }
} finally {
  srv.kill();
}
writeFileSync(`${out}/table.md`, rows.join("\n") + "\n");
