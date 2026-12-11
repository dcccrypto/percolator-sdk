// Census of Meteora DLMM binSteps for pools in the v2.2 keeper registry.
// 1) devnet (read-only): do the pool / market accounts exist there, and which owner?
// 2) offline: recover bin_step from the LbPair PDA (seeds [min(x,y), max(x,y), bin_step u16 LE]
//    and the v2 variant [..., base_factor u16 LE]) since the pools are mainnet accounts.
// Usage: npx tsx scratch-dexo/census.mts <pools.json> <out.json>
import { Connection, PublicKey } from "@solana/web3.js";
import fs from "node:fs";

const DLMM = new PublicKey("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo");
const QUOTES: Record<string, string> = {
  USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  WSOL: "So11111111111111111111111111111111111111112",
};
const ILM_BASE = new PublicKey("MFGQxwAmB91SwuYX36okv2Qmdc9aMuHTwWGUrp4AtB1");
const PRESET_STEPS = [1, 2, 4, 5, 8, 10, 15, 16, 20, 25, 30, 50, 80, 100, 125, 150, 200, 250, 300, 400];

interface Entry { symbol: string; poolAddress: string; marketAddress?: string; mint?: string }
const entries: Entry[] = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const out: Record<string, unknown>[] = [];

const conn = new Connection("https://api.devnet.solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
const keys = [...new Set(entries.flatMap((e) => [e.poolAddress, ...(e.marketAddress ? [e.marketAddress] : [])]))];
const devnet: Record<string, string> = {};
for (let i = 0; i < keys.length; i += 100) {
  let infos: Awaited<ReturnType<typeof conn.getMultipleAccountsInfo>> = [];
  for (let attempt = 0; ; attempt++) {
    try { infos = await conn.getMultipleAccountsInfo(keys.slice(i, i + 100).map((k) => new PublicKey(k))); break; }
    catch (e) { if (attempt >= 8) throw e; await new Promise((r) => setTimeout(r, 15_000)); }
  }
  infos.forEach((a, j) => { devnet[keys[i + j]] = a ? `${a.owner.toBase58()} ${a.data.length}B` : "missing"; });
}
const slot = await conn.getSlot();

const le16 = (n: number) => Buffer.from([n & 0xff, n >> 8]);
function solve(mint: string, pool: string): { quote: string; binStep: number; baseFactor?: number } | null {
  const target = new PublicKey(pool);
  for (const [qn, q] of Object.entries(QUOTES)) {
    const a = new PublicKey(mint).toBuffer(), b = new PublicKey(q).toBuffer();
    const [lo, hi] = Buffer.compare(a, b) < 0 ? [a, b] : [b, a];
    for (let s = 1; s <= 10_000; s++) {
      if (PublicKey.findProgramAddressSync([lo, hi, le16(s)], DLMM)[0].equals(target)) return { quote: qn, binStep: s };
    }
    // Customizable permissionless pair: seeds [ILM base key, min, max] (bin step not in seeds).
    if (PublicKey.findProgramAddressSync([ILM_BASE.toBuffer(), lo, hi], DLMM)[0].equals(target)) {
      return { quote: qn, binStep: -1 };
    }
  }
  if (!process.env.DEXO_BF) return null;
  for (const [qn, q] of Object.entries(QUOTES)) {
    const a = new PublicKey(mint).toBuffer(), b = new PublicKey(q).toBuffer();
    const [lo, hi] = Buffer.compare(a, b) < 0 ? [a, b] : [b, a];
    for (const s of PRESET_STEPS) {
      for (let bf = 0; bf < 65_536; bf++) {
        if (PublicKey.findProgramAddressSync([lo, hi, le16(s), le16(bf)], DLMM)[0].equals(target)) {
          return { quote: qn, binStep: s, baseFactor: bf };
        }
      }
    }
  }
  return null;
}

for (const e of entries) {
  const t0 = Date.now();
  const r = e.mint ? solve(e.mint, e.poolAddress) : null;
  const row = { ...e, devnetPool: devnet[e.poolAddress], devnetMarket: e.marketAddress ? devnet[e.marketAddress] : null, pda: r, ms: Date.now() - t0 };
  console.log(JSON.stringify(row));
  out.push(row);
}
fs.writeFileSync(process.argv[3], JSON.stringify({ devnetSlot: slot, rows: out }, null, 2));
