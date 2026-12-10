// Read-only: count real RPC calls the close-plan input path makes on live devnet markets.
// Usage: SDK_DIR=<sdk> PERCOLATOR_RPC_URL=https://api.devnet.solana.com npx tsx rpc-live.mts <out/raw.json>
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
const S = process.env.SDK_DIR! + "/src";
const aux = await import(`${S}/solana/close-slab-aux-v22.ts`);
const ML = await import(`${S}/solana/market-lifecycle.ts`);
const raw = JSON.parse(readFileSync(process.argv[2] ?? "out/raw.json", "utf8"));
const conn = new Connection(process.env.PERCOLATOR_RPC_URL!, { commitment: "confirmed", disableRetryOnRateLimit: true });
const counts: Record<string, number> = {};
const wrap: any = new Proxy(conn, { get(t: any, k: string) { const v = t[k]; if (typeof v !== "function") return v; return (...a: any[]) => { counts[k] = (counts[k] ?? 0) + 1; return v.apply(t, a); }; } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rows: any[] = [];
for (const p of raw.programs) {
  for (const mk of Object.keys(p.markets).slice(0, 3)) {
    let tail: any, ms = 0, info: any, tries = 0;
    for (;; tries++) {
      try {
        for (const k of Object.keys(counts)) delete counts[k];
        const t0 = performance.now();
        tail = await aux.fetchCloseSlabAuxTailV22(wrap, new PublicKey(p.pid), new PublicKey(mk), { commitment: "confirmed" });
        ms = performance.now() - t0;
        await sleep(2500);
        info = await conn.getAccountInfo(new PublicKey(mk), "confirmed");
        break;
      } catch (e: any) { if (tries >= 4) throw e; await sleep(15000); }
    }
    rows.push({ wrapper: p.label.slice(0, 4), market: mk.slice(0, 6), rpc: { ...counts }, wallMs: Math.round(ms), retries429: tries, auxMetas: tail.metas.length, tombstone: ML.isClosedMarketTombstone(info ? new Uint8Array(info.data) : null) });
    await sleep(2500);
  }
}
console.log(JSON.stringify(rows, null, 1));
