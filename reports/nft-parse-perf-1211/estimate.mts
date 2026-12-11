// Estimate only (not a proposed patch): SDK parse vs the same parse with PublicKeys deferred
// (raw subarray views stored instead of decoded keys = lower bound for a lazy-key API).
// Usage: node --import tsx reports/nft-parse-perf-1211/estimate.mts /tmp/nftbench/raw.json
import { readFileSync } from "node:fs";
import { parsePositionNftAccount } from "../../src/abi/nft.js";

const raw = JSON.parse(readFileSync(process.argv[2] ?? "/tmp/nftbench/raw.json", "utf8"));
const real: Uint8Array[] = [];
for (const p of raw.programs) for (const a of p.accounts) {
  const d = new Uint8Array(Buffer.from(a.data, "base64"));
  if (Buffer.from(d.subarray(0, 8)).toString("hex") === "0054464e43524550") real.push(d);
}
const page = Array.from({ length: 1000 }, (_, i) => {
  const o = new Uint8Array(239); o.set(real[i % real.length].subarray(0, 199)); o[8] = 3;
  for (let k = 199; k < 239; k++) o[k] = (k * 13 + i) & 0xff;
  return o;
});
function lazyVariant(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getBigUint64(0, true) !== 0x5045_5243_4e46_5400n) throw new Error("magic");
  const i128 = (o: number) => (view.getBigInt64(o + 8, true) << 64n) | view.getBigUint64(o, true);
  return {
    version: data[8], bump: data[9],
    portfolioAccount: data.subarray(10, 42), nftMint: data.subarray(42, 74),
    assetIndex: view.getUint32(74, true), sideAtMint: data[78],
    basisPosQAtMint: i128(79), fSnapAtMint: i128(95),
    marketIdAtMint: view.getBigUint64(111, true), epochSnapAtMint: view.getBigUint64(119, true),
    positionOwnerAtMint: data.subarray(127, 159), mintedAt: view.getBigInt64(159, true),
    lastHolder: data.subarray(167, 199), portfolioMarketGroup: data.subarray(199, 231),
    portfolioIdAtMint: view.getBigUint64(231, true), isLegacyV2: false,
  };
}
const ns = () => Number(process.hrtime.bigint());
const a: number[] = [], b: number[] = [];
for (let w = 0; w < 50; w++) for (const d of page) { parsePositionNftAccount(d); lazyVariant(d); }
for (let r = 0; r < 101; r++) {
  let t = ns(); for (const d of page) parsePositionNftAccount(d); a.push(ns() - t);
  t = ns(); for (const d of page) lazyVariant(d); b.push(ns() - t);
}
const med = (x: number[]) => [...x].sort((p, q) => p - q)[x.length >> 1];
console.log(`v3 page 1000, median of 101 interleaved: SDK ${(med(a) / 1e6).toFixed(3)} ms, deferred-keys ${(med(b) / 1e6).toFixed(3)} ms, ratio ${(med(b) / med(a)).toFixed(2)}`);
