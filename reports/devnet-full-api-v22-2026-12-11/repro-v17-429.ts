// Minimal offline repro: on a v2.2-only program (no legacy slabs), a 429 on the PERCV16
// memcmp query (the only query that can find v2.2 markets) makes discoverMarkets resolve
// [] -- indistinguishable from "this program has no markets". No network.
import { PublicKey } from "@solana/web3.js";
import { discoverMarkets } from "../../src/solana/discovery.js";

const pid = new PublicKey(new Uint8Array(32).fill(7));
const rateLimited = () => new Error('429 Too Many Requests:  {"jsonrpc":"2.0","error":{"code": 429, "message":"Too many requests for a specific RPC call"}}');

const conn: any = {
  rpcEndpoint: "mock",
  getProgramAccounts: async (_p: PublicKey, cfg: any) => {
    const f = JSON.stringify(cfg?.filters ?? []);
    if (f.includes("memcmp") && !f.includes("F6P2")) throw rateLimited(); // PERCV16 memcmp
    return []; // legacy dataSize tiers + TALOCREP fallback: answer, empty (true on v2.2 devnet)
  },
};

const origWarn = console.warn; let warns = 0; console.warn = () => { warns++; };
try {
  const out = await discoverMarkets(conn, pid);
  console.warn = origWarn;
  console.log(`BUG: resolved ${out.length} markets, no throw (warns=${warns}, none name the PERCV16 failure)`);
  process.exit(1);
} catch (e: any) {
  console.warn = origWarn;
  console.log("OK: threw", e?.name, String(e?.message).slice(0, 100));
}
