// unpackAccount scan bench over real devnet token accounts.
// Usage: node --expose-gc --max-semi-space-size=256 --import tsx bench/unpack-account-scan/bench.mts <datadir> [rounds=5] [passes=10]
// Variants: spl (@solana/spl-token 0.4.14), lite (src at HEAD), A (subarray keys), B (A + shared empty tlvData).
// Prints: identity check over every account (fields + throw/no-throw, both programIds), then per-variant
// median-of-rounds ns/call on the scan, and bytes allocated per call (no-GC window) and retained per Account.
import { readFileSync, existsSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import type { AccountInfo } from "@solana/web3.js";
import { PerformanceObserver } from "node:perf_hooks";
import * as spl from "@solana/spl-token";
import * as lite from "../../src/solana/spl-token-lite.js";
import { unpackAccountA, unpackAccountB, unpackAccountC } from "./candidate.js";
import v8 from "node:v8";

const dir = process.argv[2];
const ROUNDS = Number(process.argv[3] ?? 5);
const PASSES = Number(process.argv[4] ?? 10);
const gc = (globalThis as any).gc as () => void;

type Row = { pubkey: string; owner: string; data: string };
const load = (f: string): Row[] => (existsSync(`${dir}/${f}`) ? JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) : []);
// web3.js decodes getProgramAccounts data with Buffer.from(base64): pooled Buffers, non-zero byteOffset. Same here.
type Case = { address: PublicKey; info: AccountInfo<Buffer>; programId: PublicKey };
const mk = (rows: Row[], programId: PublicKey): Case[] =>
  rows.map((r) => ({
    address: new PublicKey(r.pubkey),
    info: { data: Buffer.from(r.data, "base64"), owner: new PublicKey(r.owner), lamports: 2039280, executable: false, rentEpoch: 0 },
    programId,
  }));

const classicRows = [...load("classic-all.json"), ...load("classic-wsol.json")];
const t22Rows = load("t22.json");
const classic = mk(classicRows, spl.TOKEN_PROGRAM_ID);
const t22 = mk(t22Rows, spl.TOKEN_2022_PROGRAM_ID);
const sizes = (cs: Case[]) => { const m = new Map<number, number>(); for (const c of cs) m.set(c.info.data.length, (m.get(c.info.data.length) ?? 0) + 1); return JSON.stringify([...m]); };
console.log(`node ${process.version}; classic ${classic.length} sizes ${sizes(classic)}; t22 ${t22.length} sizes ${sizes(t22)}`);
console.log(`classic distinct-address ${new Set(classicRows.map((r) => r.pubkey)).size}; delegate-set ${classic.filter((c) => c.info.data.readUInt32LE(72)).length}; close-auth-set ${classic.filter((c) => c.info.data.readUInt32LE(129)).length}; native ${classic.filter((c) => c.info.data.readUInt32LE(109)).length}`);

type Fn = (a: PublicKey, i: AccountInfo<Buffer> | null, p?: PublicKey) => unknown;
const V: [string, Fn][] = [["spl", spl.unpackAccount as Fn], ["lite", lite.unpackAccount as Fn], ["A", unpackAccountA as Fn], ["B", unpackAccountB as Fn], ["C", unpackAccountC as Fn]];

// ---- identity ----
const norm = (a: any) => JSON.stringify({
  address: a.address.toBase58(), mint: a.mint.toBase58(), owner: a.owner.toBase58(), amount: a.amount.toString(),
  delegate: a.delegate?.toBase58() ?? null, delegatedAmount: a.delegatedAmount.toString(), isInitialized: a.isInitialized,
  isFrozen: a.isFrozen, isNative: a.isNative, rentExemptReserve: a.rentExemptReserve?.toString() ?? null,
  closeAuthority: a.closeAuthority?.toBase58() ?? null, tlvData: a.tlvData.toString("hex"), tlvIsBuffer: Buffer.isBuffer(a.tlvData),
  keys: Object.keys(a).join(","),
});
const outcome = (f: () => unknown) => { try { return norm(f()); } catch (e) { return `throw:${(e as Error).name}:${(e as Error).message}`; } };
let checked = 0, mism = 0;
for (const [set, cs] of [["classic", classic], ["t22", t22]] as const) {
  for (const c of cs) {
    // Decode with the account's own program and with the other program (owner-mismatch throw path).
    for (const pid of [c.programId, c.programId.equals(spl.TOKEN_PROGRAM_ID) ? spl.TOKEN_2022_PROGRAM_ID : spl.TOKEN_PROGRAM_ID]) {
      const want = outcome(() => spl.unpackAccount(c.address, c.info, pid));
      for (const [name, f] of V.slice(1)) {
        checked++;
        const got = outcome(() => f(c.address, c.info, pid));
        if (got !== want) { mism++; if (mism < 5) console.log("MISMATCH", set, name, c.address.toBase58(), want.slice(0, 200), got.slice(0, 200)); }
      }
    }
  }
}
console.log(`identity: ${checked} comparisons (4 variants x ${classic.length + t22.length} accounts x 2 programIds) vs spl-token, mismatches ${mism}`);

// Timing/alloc set for Token-2022: the few real accounts replicated into ~10k fresh Buffers (identity ran on the real ones).
const T22_REP = t22.length ? Math.ceil(10000 / t22.length) : 0;
const t22Scan = mk(Array.from({ length: T22_REP }, () => t22Rows).flat(), spl.TOKEN_2022_PROGRAM_ID);
console.log(`t22 timing set: ${t22.length} real accounts x ${T22_REP} = ${t22Scan.length}`);

// ---- timing: interleaved rounds, median ----
let sink = 0;
// The scan reads every field (as a portfolio/holder scan that keys by owner would), so lazy getters pay their cost.
const scan = (f: Fn, cs: Case[]) => { for (let p = 0; p < PASSES; p++) for (const c of cs) { const a = f(c.address, c.info, c.programId) as any; sink += a.tlvData.length + (a.mint ? 1 : 0) + (a.owner ? 1 : 0) + (a.delegate ? 1 : 0) + (a.closeAuthority ? 1 : 0) + Number(a.amount & 1n); } };
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
for (const [set, cs] of [["classic", classic], ["t22", t22Scan]] as const) {
  if (!cs.length) continue;
  for (const [, f] of V) scan(f, cs); // warm-up
  const t: Record<string, number[]> = Object.fromEntries(V.map(([n]) => [n, []]));
  for (let r = 0; r < ROUNDS; r++) {
    for (const [n, f] of r % 2 ? [...V].reverse() : V) {
      gc();
      const s = process.hrtime.bigint();
      scan(f, cs);
      t[n].push(Number(process.hrtime.bigint() - s) / (PASSES * cs.length));
    }
  }
  const base = med(t.lite);
  console.log(`timing ${set} (${cs.length} accts x ${PASSES} passes, ${ROUNDS} rounds) ns/call median [all rounds]:`);
  for (const [n] of V) console.log(`  ${n.padEnd(4)} ${med(t[n]).toFixed(1).padStart(8)}  speedup vs lite ${(base / med(t[n])).toFixed(3)}x  [${t[n].map((x) => x.toFixed(0)).join(" ")}]`);
}

// ---- allocations ----
let gcs = 0;
const HOLD: unknown[] = [];
new PerformanceObserver((l) => { gcs += l.getEntries().length; }).observe({ entryTypes: ["gc"] });
await new Promise((r) => setTimeout(r, 0));
for (const [set, cs] of [["classic", classic], ["t22", t22Scan]] as const) {
  if (!cs.length) continue;
  console.log(`alloc ${set} (one pass, ${cs.length} calls):`);
  for (const [n, f] of V) {
    // Transient: everything allocated in one pass with results dropped, inside a no-GC window (256 MB semi-space).
    gc(); await new Promise((r) => setTimeout(r, 0)); const g0 = gcs;
    let h0 = process.memoryUsage().heapUsed;
    for (const c of cs) { const a = f(c.address, c.info, c.programId) as any; sink += a.tlvData.length; }
    const alloc = (process.memoryUsage().heapUsed - h0) / cs.length;
    await new Promise((r) => setTimeout(r, 0)); const gcDuring = gcs - g0;
    // Retained: keep every Account alive, then full GC.
    gc(); gc(); h0 = v8.getHeapStatistics().used_heap_size;
    HOLD.push(cs.map((c) => f(c.address, c.info, c.programId)));
    gc(); gc(); const retained = (v8.getHeapStatistics().used_heap_size - h0) / cs.length;
    HOLD.length = 0;
    console.log(`  ${n.padEnd(4)} allocated ${alloc.toFixed(0).padStart(5)} B/call (gc during: ${gcDuring})  retained ${retained.toFixed(0).padStart(5)} B/Account`);
  }
}

// ---- where the time goes: one 32-byte key ----
{
  const d = classic[0]?.info.data ?? Buffer.alloc(165);
  const N = 200_000;
  const go = (lbl: string, f: () => unknown) => { for (let i = 0; i < 20000; i++) f(); const r: number[] = []; for (let k = 0; k < ROUNDS; k++) { const s = process.hrtime.bigint(); for (let i = 0; i < N; i++) sink += (f() as any) ? 1 : 0; r.push(Number(process.hrtime.bigint() - s) / N); } console.log(`  ${lbl.padEnd(34)} ${med(r).toFixed(1)} ns`); };
  console.log("per-op ns (median):");
  go("Buffer.slice(32 B) [view]", () => d.slice(0, 32));
  go("Buffer.subarray(32 B)", () => d.subarray(0, 32));
  go("Uint8Array.prototype.slice (copy)", () => Uint8Array.prototype.slice.call(d, 0, 32));
  go("new PublicKey(buf.slice)", () => new PublicKey(d.slice(0, 32)));
  go("new PublicKey(buf.subarray)", () => new PublicKey(d.subarray(0, 32)));
  go("Buffer.alloc(0)", () => Buffer.alloc(0));
  console.log(`Buffer.slice shares memory: ${d.slice(0, 1).buffer === d.buffer}`);
}
if (sink === 42) console.log("");
