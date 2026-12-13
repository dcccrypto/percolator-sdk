// SCRATCH profile driver: replays exactly one committed-bench case body in a loop for --cpu-prof.
// Run: node --import /tmp/bsb/ts-resolve.mjs --cpu-prof --cpu-prof-dir=<dir> /tmp/bsb/prof-driver.ts <case> <seconds>
// Case bodies are copied verbatim from bench/{dex-oracle,matcher-v2,nft-parse}.bench.ts at 34ee809.
import { Keypair, PublicKey } from "@solana/web3.js";
const SDK = process.env.SDK_ROOT!;
const nft = await import(`${SDK}/src/abi/nft.ts`);
const mv2 = await import(`${SDK}/src/abi/matcher-v2.ts`);
const dex = await import(`${SDK}/src/solana/dex-oracle.ts`);

const which = process.argv[2];
const secs = Number(process.argv[3] ?? 20);

// --- nft-parse.bench.ts setup (verbatim) ---
function mk(len: number, version: number, seed: number): Uint8Array {
  const d = new Uint8Array(len);
  const v = new DataView(d.buffer);
  v.setBigUint64(0, 0x5045_5243_4e46_5400n, true);
  d[8] = version; d[9] = 250;
  for (let i = 10; i < len; i++) d[i] = (i * 7 + seed) & 0xff;
  d[78] = seed & 1;
  return d;
}
const accounts: Uint8Array[] = [];
for (let i = 0; i < 1000; i++) accounts.push(i % 2 ? mk(239, 3, i) : mk(199, 2, i));
const owners = Array.from({ length: 1000 }, () => Keypair.generate().publicKey);
const mints = Array.from({ length: 1000 }, () => Keypair.generate().publicKey);

// --- matcher-v2.bench.ts setup (verbatim) ---
const k = () => Keypair.generate().publicKey;
const args = { matcherProgramId: k(), wrapperProgramId: k(), market: k(), lpPortfolio: k(), lpOwner: k(), matcherCtx: k() };
const ext = mv2.encodeMatcherCallExt({ headroomQ: 5n, markSlot: 9n, execBandBps: 300, takerReducing: true, acceptsFeeRequest: false });
const legs = [0, 1, 2, 3].map((i) => ({ assetIndex: i, oraclePriceE6: 1_000_000n + BigInt(i), reqSize: i % 2 ? -5n : 7n }));
const exts = legs.map(() => ext);

// --- dex-oracle.bench.ts pumpswap setup (verbatim generator) ---
let s = 0x9e3779b9;
const u32 = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
const int = (lo: number, hi: number) => lo + (u32() % (hi - lo + 1));
const fill = (b: Uint8Array) => { for (let i = 0; i < b.length; i++) b[i] = u32() & 0xff; };
function token(amount: bigint): Uint8Array { const b = new Uint8Array(165); fill(b); new DataView(b.buffer).setBigUint64(64, amount, true); return b; }
function pumpswap() {
  const pool = new Uint8Array(301); fill(pool);
  if (int(0, 9) < 8) pool.set(dex.WSOL_MINT.toBytes(), 75);
  return { pool, vault: { base: token(BigInt(int(1_000_000, 2 ** 31)) * 1000n), quote: token(BigInt(int(1_000_000_000, 2 ** 31))) }, decimals: { base: int(0, 9), quote: int(0, 9) }, sol: BigInt(int(50_000_000, 400_000_000)) };
}
function meteora(maxStep: number) {
  const pool = new Uint8Array(904); fill(pool);
  const step = int(1, maxStep);
  const maxId = Math.min(500_000, Math.floor(30 / Math.log10(1 + step / 10_000)));
  const dv = new DataView(pool.buffer);
  dv.setUint16(73, step, true); dv.setUint16(80, step, true); dv.setInt32(76, int(-maxId, maxId), true);
  return { pool, decimals: { base: int(0, 12), quote: int(0, 12) } };
}
function cases(kind: string, make: () => any) {
  const out: any[] = [];
  while (out.length < 1024) { const c = make(); try { dex.computeDexSpotPriceE6(kind, c.pool, c.vault, c.decimals, c.sol); out.push(c); } catch {} }
  return out;
}
const ADDR = new PublicKey(new Uint8Array(32).fill(1));
let sink = 0;

const bodies: Record<string, () => () => void> = {
  "nft-parse": () => () => { for (let i = 0; i < accounts.length; i++) nft.parsePositionNftAccount(accounts[i]); },
  "nft-pda": () => () => { for (let i = 0; i < owners.length; i++) nft.deriveNftPda(owners[i], i); },
  "nft-extra": () => () => { for (let i = 0; i < mints.length; i++) nft.deriveExtraAccountMetas(mints[i]); },
  "nft-mintauth": () => () => { for (let i = 0; i < 1000; i++) nft.deriveMintAuthority(); },
  "mv2-feecap": () => () => { mv2.buildMatcherConfigureBackingFeeCapIx(args, 10_000); },
  "mv2-batch": () => () => { mv2.encodeMatcherBatchCall(7n, 9n, legs, exts); },
  "pumpswap-parse": () => { const ps = cases("pumpswap", pumpswap); let j = 0; return () => { sink += dex.parseDexPool("pumpswap", ADDR, ps[j++ % 1024].pool).quoteMint ? 1 : 0; }; },
  "meteora-hot": () => { const m = cases("meteora-dlmm", () => meteora(400)); let j = 0; return () => { const c = m[j++ % 1024]; sink += Number(dex.computeDexSpotPriceE6("meteora-dlmm", c.pool, c.vault, c.decimals, c.sol) & 1n); }; },
  "meteora-cold": () => { const m = cases("meteora-dlmm", () => meteora(10_000)); let j = 0; return () => { const c = m[j++ % 1024]; sink += Number(dex.computeDexSpotPriceE6("meteora-dlmm", c.pool, c.vault, c.decimals, c.sol) & 1n); }; },
};
const f = bodies[which]();
const t0 = performance.now();
let n = 0;
while (performance.now() - t0 < secs * 1000) { f(); n++; }
console.log(`${which}: ${n} iterations in ${secs}s (${(n / secs).toFixed(1)} /s), sink ${sink}`);
