// Scratch: record real devnet getProgramAccounts + getMultipleAccounts responses (raw bytes) and
// build 1 / 10 / 50 MB replay payloads by repeating the recorded account entries.
// Usage: npx tsx perf-reports/timeout-fetch-body-copy/record.ts <outDir>
import { writeFileSync, mkdirSync } from "node:fs";

const RPC = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
const PROGRAM = "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"; // live v2.2 devnet wrapper
const out = process.argv[2] ?? "/tmp/tfb-payloads";
mkdirSync(out, { recursive: true });

async function rpc(method: string, params: unknown[]): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (r.status === 429) { await new Promise((s) => setTimeout(s, 15_000)); continue; }
    const t = await r.text();
    if (!r.ok) throw new Error(`${method} ${r.status} ${t.slice(0, 200)}`);
    return t;
  }
  throw new Error(`${method}: 429 x5`);
}

const gpaRaw = await rpc("getProgramAccounts", [PROGRAM, { encoding: "base64", commitment: "confirmed" }]);
writeFileSync(`${out}/gpa-recorded.json`, gpaRaw);
const gpa = JSON.parse(gpaRaw);
const accts: { pubkey: string; account: { data: [string, string] } }[] = gpa.result;
console.log(`gPA: ${accts.length} accounts, ${gpaRaw.length} bytes`);
accts.sort((a, b) => b.account.data[0].length - a.account.data[0].length);
const keys = accts.slice(0, 100).map((a) => a.pubkey);
await new Promise((s) => setTimeout(s, 4000));
const gmaRaw = await rpc("getMultipleAccounts", [keys, { encoding: "base64", commitment: "confirmed" }]);
writeFileSync(`${out}/gma-recorded.json`, gmaRaw);
const gma = JSON.parse(gmaRaw);
console.log(`gMA: ${gma.result.value.length} accounts, ${gmaRaw.length} bytes`);

// Build size targets by repeating recorded entries (same shape web3.js parses).
function grow(kind: "gpa" | "gma", target: number): string {
  const src = kind === "gpa" ? gpa.result : gma.result.value;
  const items: unknown[] = [];
  let size = 0;
  for (let i = 0; size < target; i++) {
    const e = src[i % src.length];
    items.push(e);
    size += JSON.stringify(e).length + 1;
  }
  const body = kind === "gpa"
    ? { jsonrpc: "2.0", id: 1, result: items }
    : { jsonrpc: "2.0", id: 1, result: { context: gma.result.context, value: items } };
  return JSON.stringify(body);
}
for (const mb of [1, 10, 50]) {
  for (const k of ["gpa", "gma"] as const) {
    const s = grow(k, mb * 1024 * 1024);
    writeFileSync(`${out}/${k}-${mb}mb.json`, s);
    console.log(`${k}-${mb}mb.json ${s.length} bytes`);
  }
}
