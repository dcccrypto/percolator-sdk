// Byte + decode diff: fixture bytes vs live bytes (from fetch.ts output), current SDK decoders.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decodeStakePool, decodeDepositPda } from "../../src/solana/stake.js";
import { parseHeader, parseConfig, parseEngine, detectSlabLayout, parseParams } from "../../src/solana/slab.js";

const live = JSON.parse(readFileSync(process.argv[2] ?? "/tmp/J1211drift-live.json", "utf8"));
const fx = (n: string) => JSON.parse(readFileSync(resolve("fixtures/accounts", n + ".json"), "utf8"));
const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

function ranges(a: Uint8Array, b: Uint8Array, n: number): string[] {
  const out: string[] = [];
  let s = -1;
  for (let i = 0; i <= n; i++) {
    const d = i < n && a[i] !== b[i];
    if (d && s < 0) s = i;
    if (!d && s >= 0) { out.push(`[${s},${i})`); s = -1; }
  }
  return out;
}
const norm = (v: unknown): unknown => {
  if (typeof v === "bigint") return v.toString();
  if (v && typeof v === "object" && typeof (v as { toBase58?: unknown }).toBase58 === "function") return (v as { toBase58(): string }).toBase58();
  if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]));
  return v;
};
function fieldDiff(a: unknown, b: unknown, pre = ""): string[] {
  const A = norm(a) as Record<string, unknown>, B = norm(b) as Record<string, unknown>;
  const out: string[] = [];
  for (const k of new Set([...Object.keys(A ?? {}), ...Object.keys(B ?? {})])) {
    const x = A?.[k], y = B?.[k];
    if (x && y && typeof x === "object" && typeof y === "object" && !Array.isArray(x)) out.push(...fieldDiff(x, y, pre + k + "."));
    else if (JSON.stringify(x) !== JSON.stringify(y)) out.push(`${pre}${k}: ${JSON.stringify(x)} -> ${JSON.stringify(y)}`);
  }
  return out;
}
function tryDec<T>(f: () => T): { ok: true; v: T } | { ok: false; err: string } {
  try { return { ok: true, v: f() }; } catch (e) { return { ok: false, err: String((e as Error).message ?? e) }; }
}
// Same stamping the killers test uses: captured 0..288 + SPOOL_V1 at 320 + version byte.
function stampPool(raw: Uint8Array): Uint8Array {
  const d = new Uint8Array(384);
  d.set(raw.subarray(0, 288), 0);
  d.set([0x53, 0x50, 0x4f, 0x4f, 0x4c, 0x5f, 0x56, 0x31], 320);
  d[328] = 2;
  return d;
}
function stampDep(raw: Uint8Array): Uint8Array {
  const d = new Uint8Array(raw);
  // killers test layout: see test/account-decode.killers.test.ts; we only report decode under the raw bytes here.
  return d;
}

const report: string[] = [];
const P = (s: string) => { report.push(s); console.log(s); };
P(`live slot ${live.slot} fetched ${live.fetched_at}`);

for (const n of ["devnet-stake-pool", "devnet-stake-deposit", "devnet-wrapper-slab-v1d"]) {
  const f = fx(n), L = live.accounts[n];
  P(`\n== ${n} ${f.account_address}`);
  P(`exists=${L.exists} owner fixture=${f.owner} live=${L.owner} match=${f.owner === L.owner}`);
  const old = b64(f.data_base64), neu = b64(L.data_base64);
  P(`fixture bytes=${old.length} fixture total_data_length=${f.total_data_length ?? "(none)"} live len=${neu.length} lamports fixture=${f.lamports} live=${L.lamports}`);
  const n2 = Math.min(old.length, neu.length);
  const r = ranges(old, neu, n2);
  P(`differing byte ranges in common prefix [0,${n2}): ${r.length ? r.join(" ") : "NONE"}`);
  if (neu.length > old.length) {
    const tail = neu.subarray(old.length);
    const nz: number[] = [];
    tail.forEach((x, i) => { if (x && nz.length < 20) nz.push(old.length + i); });
    let cnt = 0; tail.forEach((x) => { if (x) cnt++; });
    P(`live tail beyond fixture prefix [${old.length},${neu.length}): nonzero bytes=${cnt}${cnt ? " first@ " + nz.join(",") : ""}`);
  }
  if (n === "devnet-stake-pool") {
    for (const [lbl, d] of [["old raw", old], ["live raw", neu]] as const) {
      const r2 = tryDec(() => decodeStakePool(d));
      P(`decodeStakePool(${lbl}): ${r2.ok ? "OK" : "THROWS " + r2.err}`);
    }
    const a = tryDec(() => decodeStakePool(stampPool(old))), b = tryDec(() => decodeStakePool(stampPool(neu)));
    if (a.ok && b.ok) { const d = fieldDiff(a.v, b.v); P(`stamped-v2 field diffs: ${d.length ? "\n  " + d.join("\n  ") : "NONE"}`); }
    else P(`stamped decode: old ${a.ok ? "OK" : a.err} live ${b.ok ? "OK" : b.err}`);
    if (b.ok) P(`live stamped decode vs expected_decoded: ${fieldDiff(Object.fromEntries(Object.keys(f.expected_decoded).map((k) => [k, (b.v as Record<string, unknown>)[k]])), f.expected_decoded).join("; ") || "all equal"}`);
  }
  if (n === "devnet-stake-deposit") {
    for (const [lbl, d] of [["old raw", old], ["live raw", neu]] as const) {
      const r2 = tryDec(() => decodeDepositPda(d));
      P(`decodeDepositPda(${lbl}): ${r2.ok ? "OK " + JSON.stringify(norm(r2.v)) : "THROWS " + r2.err}`);
    }
    void stampDep;
  }
  if (n === "devnet-wrapper-slab-v1d") {
    const pad = new Uint8Array(f.total_data_length); pad.set(old, 0);
    const lo = detectSlabLayout(pad.length, pad), ln = detectSlabLayout(neu.length, neu);
    P(`detectSlabLayout old: v${lo?.version} engineOff=${lo?.engineOff} acct=${lo?.accountSize} max=${lo?.maxAccounts}; live: v${ln?.version} engineOff=${ln?.engineOff} acct=${ln?.accountSize} max=${ln?.maxAccounts}`);
    for (const [nm, fn] of [["parseHeader", parseHeader], ["parseConfig", parseConfig], ["parseParams", parseParams], ["parseEngine", parseEngine]] as const) {
      const a = tryDec(() => (fn as (d: Uint8Array) => unknown)(pad)), b = tryDec(() => (fn as (d: Uint8Array) => unknown)(neu));
      if (a.ok && b.ok) { const d = fieldDiff(a.v, b.v); P(`${nm} field diffs (padded fixture -> live): ${d.length ? "\n  " + d.join("\n  ") : "NONE"}`); }
      else P(`${nm}: old ${a.ok ? "OK" : "THROWS " + a.err} live ${b.ok ? "OK" : "THROWS " + b.err}`);
    }
  }
}
