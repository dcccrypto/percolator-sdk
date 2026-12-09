// Read-only: dump every VERSION 19 portfolio (kind 2) and market (kind 1) on both devnet v2.2 wrappers to out/raw.json.
// Usage: SDK_DIR=<sdk checkout> npx tsx fetch.mts <outDir>
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync, mkdirSync } from "node:fs";
const W = (process.env.SDK_DIR ?? "/Users/khubair/agent-work/wt/J-20261209-SDK-REPORT-PORTFOLIOLIQDEVNETCALLERS") + "/src";
const lay = await import(`${W}/abi/layout.ts`);
const cfg = await import(`${W}/config/program-id-strings.ts`);
const outDir = process.argv[2] ?? "out";
mkdirSync(outDir, { recursive: true });
const rpc = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(rpc, { commitment: "confirmed" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const A58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(b: Uint8Array): string { let n = 0n; for (const x of b) n = n * 256n + BigInt(x); let s = ""; while (n > 0n) { s = A58[Number(n % 58n)] + s; n /= 58n; } for (const x of b) { if (x !== 0) break; s = "1" + s; } return s; }
const magic = Buffer.alloc(8); magic.writeBigUInt64LE(lay.WRAPPER_ACCOUNT_MAGIC);
const hdr = (kind: number) => b58(Buffer.concat([magic, Buffer.from([19, 0, kind])]));
const PROGRAMS: [string, string][] = [
  ["6kpg (SDK PROGRAM_IDS_DEVNET_V22)", cfg.PROGRAM_IDS_DEVNET_V22.percolator],
  ["5NGg (active, prog 30081c90)", "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"],
];
const out: any = { rpcHost: new URL(rpc).host, at: new Date().toISOString(), slot: await conn.getSlot(), programs: [] };
for (const [label, pid] of PROGRAMS) {
  const p: any = { label, pid, markets: {}, portfolios: {} };
  for (const [kind, key] of [[1, "markets"], [2, "portfolios"]] as const) {
    for (let attempt = 0; ; attempt++) {
      try {
        const accts = await conn.getProgramAccounts(new PublicKey(pid), { commitment: "confirmed", filters: [{ memcmp: { offset: 0, bytes: hdr(kind) } }] });
        for (const a of accts) p[key][a.pubkey.toBase58()] = Buffer.from(a.account.data).toString("base64");
        break;
      } catch (e: any) { if (attempt >= 3) { p[key + "Error"] = String(e?.message ?? e).slice(0, 200); break; } await sleep(15000); }
    }
    await sleep(2500);
  }
  out.programs.push(p);
  console.log(label, Object.keys(p.markets).length, "markets", Object.keys(p.portfolios).length, "portfolios");
}
writeFileSync(`${outDir}/raw.json`, JSON.stringify(out));
