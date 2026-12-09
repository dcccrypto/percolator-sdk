// Read-only devnet census of AssetRiskLimitsV17 records on every v2.2 (VERSION 19) market.
// Decodes each active asset twice: default layout (assetRiskLimitsAccountOffsetP1(i), LAYOUT_V21)
// and resolved layout (decodeAssetRiskLimitsP1 / resolveMarketGeometry(data).layout).
// Usage: SDK_DIR=<sdk checkout> npx tsx census.mts <outDir>   (PERCOLATOR_RPC_URL optional; default public devnet)
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync, mkdirSync } from "node:fs";
const W = (process.env.SDK_DIR ?? "/Users/khubair/agent-work/wt/J-20261209-SDK-REPORT-RISKLIMITSDEVNETCENSUS") + "/src";
const rl = await import(`${W}/abi/risk-limits-p1.ts`);
const lay = await import(`${W}/abi/layout.ts`);
const cfg = await import(`${W}/config/program-id-strings.ts`);

const outDir = process.argv[2] ?? "/tmp/rlcensus-1209/out";
mkdirSync(outDir, { recursive: true });
const rpc = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(rpc, { commitment: "confirmed", disableRetryOnRateLimit: false });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PROGRAMS: [string, string][] = [
  ["sdk-v22(PROGRAM_IDS_DEVNET_V22.percolator)", cfg.PROGRAM_IDS_DEVNET_V22.percolator],
  ["active-v22(5NGgnU2j, prog 30081c90)", "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"],
];

const B = {
  execBandBps: rl.MAX_EXEC_BAND_BPS_P1, lpExposureKBps: rl.MAX_LP_EXPOSURE_K_BPS_P1,
  sideOiCapQ: rl.MAX_OI_SIDE_Q_P1, maxRequestedFeeBps: rl.MAX_REQUESTED_FEE_BPS_P1, matcherExtMode: rl.MATCHER_EXT_MODE_V1_P1,
};
function oob(r: any, rec: Uint8Array | null): string[] {
  const o: string[] = [];
  if (r.execBandBps > B.execBandBps) o.push(`execBandBps=${r.execBandBps}`);
  if (r.lpExposureKBps > B.lpExposureKBps) o.push(`lpExposureKBps=${r.lpExposureKBps}`);
  if (r.sideOiCapQ > B.sideOiCapQ) o.push(`sideOiCapQ=${r.sideOiCapQ}`);
  if (r.maxRequestedFeeBps > B.maxRequestedFeeBps) o.push(`maxRequestedFeeBps=${r.maxRequestedFeeBps}`);
  if (r.matcherExtMode > B.matcherExtMode) o.push(`matcherExtMode=${r.matcherExtMode}`);
  if (r.lpFloorAtoms >= 1n << 64n) o.push(`lpFloorAtoms>=2^64(${r.lpFloorAtoms})`);
  if (rec && rec[39] !== 0) o.push(`reserved0=${rec[39]}`);
  return o;
}
const ser = (x: any) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
const eq = (a: any, b: any) => JSON.stringify(ser(a)) === JSON.stringify(ser(b));

const A58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(b: Uint8Array): string { let n = 0n; for (const x of b) n = n * 256n + BigInt(x); let s = ""; while (n > 0n) { s = A58[Number(n % 58n)] + s; n /= 58n; } for (const x of b) { if (x !== 0) break; s = "1" + s; } return s; }
// header: magic u64 LE, version u16 = 19, kind u8 = 1 (market)
const magic = Buffer.alloc(8); magic.writeBigUInt64LE(lay.WRAPPER_ACCOUNT_MAGIC);
const hdr = b58(Buffer.concat([magic, Buffer.from([19, 0, 1])]));

const report: any = { rpcHost: new URL(rpc).host, at: new Date().toISOString(), sdkHead: process.env.SDK_HEAD ?? null, programs: [] };
const T = { markets: 0, assetsDecoded: 0, disagree: 0, defaultThrows: 0, resolvedThrows: 0, oobDefault: 0, oobResolved: 0, nonZeroResolved: 0, byLayout: {} as Record<string, number>, byLen: {} as Record<string, number> };
const examples: any = { disagree: [], oobDefault: [], oobResolved: [], nonZeroResolved: [] };
for (const [label, pid] of PROGRAMS) {
  let accts: readonly { pubkey: PublicKey; account: { data: Buffer } }[];
  try {
    accts = await conn.getProgramAccounts(new PublicKey(pid), { commitment: "confirmed", filters: [{ memcmp: { offset: 0, bytes: hdr } }] });
  } catch (e: any) { report.programs.push({ label, pid, error: String(e?.message ?? e).slice(0, 200) }); continue; }
  await sleep(2000);
  const markets: any[] = [];
  for (const { pubkey, account } of accts) {
    const d = new Uint8Array(account.data);
    const m: any = { address: pubkey.toBase58(), len: d.length, assets: [] };
    T.byLen[d.length] = (T.byLen[d.length] ?? 0) + 1;
    let g;
    try { g = lay.resolveMarketGeometry(d, { parser: "census", strictLength: false }); }
    catch (e: any) { m.geometryError = String(e.message).slice(0, 160); markets.push(m); continue; }
    m.layout = g.layout.name; m.slotCount = g.slotCount; m.tiles = (d.length - g.slotsBase) % g.layout.assetSlotStride === 0;
    T.byLayout[g.layout.name] = (T.byLayout[g.layout.name] ?? 0) + 1;
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    m.maxMarketSlots = dv.getUint32(g.groupOff + g.layout.group.config + g.layout.group.maxMarketSlotsInConfig, true);
    const n = Math.min(m.maxMarketSlots, g.slotCount);
    T.markets++;
    for (let i = 0; i < n; i++) {
      const a: any = { i };
      const offD = rl.assetRiskLimitsAccountOffsetP1(i);
      const offR = rl.assetRiskLimitsAccountOffsetP1(i, g.layout);
      a.offDefault = offD; a.offResolved = offR;
      let rD: any = null, rR: any = null, recD: Uint8Array | null = null, recR: Uint8Array | null = null;
      if (offD + 64 <= d.length) { recD = d.subarray(offD, offD + 64); rD = rl.decodeAssetRiskLimitsRecordP1(recD); } else { a.defaultError = "past end"; T.defaultThrows++; }
      try { rR = rl.decodeAssetRiskLimitsP1(d, i); recR = d.subarray(offR, offR + 64); } catch (e: any) { a.resolvedError = String(e.message).slice(0, 120); T.resolvedThrows++; }
      if (rR && recR && !eq(rR, rl.decodeAssetRiskLimitsRecordP1(recR))) a.resolvedOffsetMismatch = true;
      a.default = rD && ser(rD); a.resolved = rR && ser(rR);
      a.recResolvedHex = recR ? Buffer.from(recR).toString("hex") : null;
      a.agree = rD !== null && rR !== null && eq(rD, rR) && offD === offR;
      a.sameBytes = !!(recD && recR && Buffer.from(recD).equals(Buffer.from(recR)));
      a.oobDefault = rD ? oob(rD, recD) : [];
      a.oobResolved = rR ? oob(rR, recR) : [];
      T.assetsDecoded++;
      const tag = { market: m.address, program: label, len: d.length, layout: g.layout.name, i, offD, offR };
      if (!a.agree) { T.disagree++; if (examples.disagree.length < 8) examples.disagree.push({ ...tag, default: a.default, resolved: a.resolved, defaultError: a.defaultError }); }
      if (a.oobDefault.length) { T.oobDefault++; if (examples.oobDefault.length < 8) examples.oobDefault.push({ ...tag, fields: a.oobDefault }); }
      if (a.oobResolved.length) { T.oobResolved++; if (examples.oobResolved.length < 8) examples.oobResolved.push({ ...tag, fields: a.oobResolved }); }
      if (recR && recR.some((b) => b !== 0)) { T.nonZeroResolved++; if (examples.nonZeroResolved.length < 12) examples.nonZeroResolved.push({ ...tag, resolved: a.resolved, hex: a.recResolvedHex }); }
      m.assets.push(a);
    }
    m.rawB64 = Buffer.from(d).toString("base64");
    markets.push(m);
  }
  report.programs.push({ label, pid, marketCount: markets.length, markets });
}
report.totals = T; report.examples = examples;
writeFileSync(`${outDir}/census.json`, JSON.stringify(report, null, 1));
console.log(JSON.stringify({ rpcHost: report.rpcHost, at: report.at, perProgram: report.programs.map((p: any) => ({ label: p.label, markets: p.marketCount, error: p.error })), totals: T, examples }, null, 1));
