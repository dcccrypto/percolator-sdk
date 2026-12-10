// Known-bump verify (createProgramAddressSync) vs findProgramAddressSync, same keys.
import { PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
const W = process.argv[2];
const { NFT_PROGRAM_ID } = await import(`${W}/src/abi/nft.ts`);
const raw = JSON.parse(readFileSync(`${W}/reports/nft-pda-memo/devnet-keys.json`, "utf8"));
const ps: PublicKey[] = raw.portfolios.map((p: any) => new PublicKey(p.addr));
const T = new TextEncoder().encode("position_nft");
const u64 = (v: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, v, true); return b; };
const keys: [Uint8Array, Uint8Array][] = [];
for (let m = 1n; keys.length < 2000; m++) for (const p of ps) { if (keys.length >= 2000) break; keys.push([p.toBytes(), u64(m)]); }
const bumps = keys.map(([a, b]) => PublicKey.findProgramAddressSync([T, a, b], NFT_PROGRAM_ID)[1]);
const med = (x: number[]) => [...x].sort((a, b) => a - b)[x.length >> 1];
const f: number[] = [], c: number[] = [];
let mism = 0;
for (let r = 0; r < 5; r++) {
  let t = performance.now();
  const A = keys.map(([a, b]) => PublicKey.findProgramAddressSync([T, a, b], NFT_PROGRAM_ID)[0].toBase58());
  f.push((performance.now() - t) * 1000 / keys.length);
  t = performance.now();
  const B = keys.map(([a, b], i) => PublicKey.createProgramAddressSync([T, a, b, Uint8Array.of(bumps[i])], NFT_PROGRAM_ID).toBase58());
  c.push((performance.now() - t) * 1000 / keys.length);
  for (let i = 0; i < A.length; i++) if (A[i] !== B[i]) mism++;
}
console.log(JSON.stringify({ phase: "knownBump", keys: keys.length, findUs: f.map((x) => +x.toFixed(1)), createWithBumpUs: c.map((x) => +x.toFixed(1)), medianFindUs: +med(f).toFixed(1), medianCreateUs: +med(c).toFixed(1), mismatches: mism }));
