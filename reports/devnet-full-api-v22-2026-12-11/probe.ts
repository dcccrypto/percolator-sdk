// Read-only devnet probe: why does discoverMarkets(6kpg) return 0 on public devnet?
import { Connection } from "@solana/web3.js";
import { discoverMarkets, getProgramId } from "../../src/index.js";

const RPC = "https://api.devnet.solana.com";
const pid = getProgramId("devnet");

function wrap(label: string) {
  const c = new Connection(RPC, { commitment: "confirmed", disableRetryOnRateLimit: false });
  const orig = c.getProgramAccounts.bind(c);
  const log: string[] = [];
  (c as any).getProgramAccounts = async (p: any, cfg: any) => {
    const f = JSON.stringify(cfg?.filters ?? []);
    const kind = f.includes("memcmp") ? (f.includes("F6P2") ? "TALOCREP-memcmp" : "PERCV16-memcmp") : "dataSize";
    try {
      const r = await orig(p, cfg);
      log.push(`${kind} ok n=${(r as any).length}`);
      return r;
    } catch (e: any) {
      log.push(`${kind} ERR ${String(e?.message ?? e).slice(0, 80)}`);
      throw e;
    }
  };
  return { c, log, label };
}

async function run(label: string, opts: any) {
  const w = wrap(label);
  const t0 = Date.now();
  let n: number | string;
  try { n = (await discoverMarkets(w.c, pid, opts)).length; } catch (e: any) { n = "THREW " + String(e?.message ?? e).slice(0, 120); }
  const ms = Date.now() - t0;
  const ds = w.log.filter(l => l.startsWith("dataSize"));
  const summary = {
    label, markets: n, ms,
    dataSizeOk: ds.filter(l => l.includes(" ok")).length,
    dataSizeErr: ds.filter(l => l.includes("ERR")).length,
    memcmp: w.log.filter(l => !l.startsWith("dataSize")),
  };
  console.log("RESULT", JSON.stringify(summary));
}

const mode = process.argv[2];
await run(mode, mode === "tier0" ? { maxTierQueries: 0 } : {});
