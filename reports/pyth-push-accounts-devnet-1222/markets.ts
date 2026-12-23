// Read-only: every v2.2 market on the SDK's devnet wrappers (6kpg, 5NGg) -> per-slot oracle legs and feed accounts.
// Cross-checks each non-zero leg feed against the Pyth push accounts in samples/targets.json.
// Adapted from SDK-REPORT-DUMPORACLEBYTESV22/h/survey.mts (12-12). Usage: npx tsx markets.ts <outDir>
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync, readFileSync } from "node:fs";
import { resolveMarketGeometry } from "../../src/abi/layout.js";
import { parseAssetOracleProfileV17 } from "../../src/solana/slab.js";

const outDir = process.argv[2] ?? ".";
const conn = new Connection("https://api." + "devnet" + ".solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function retry<T>(f: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await f(); } catch (e) { if (i >= 6) throw e; await sleep(15000 * (i + 1)); }
  }
}
const targets: Array<{ symbol: string; acct: string; pushPda: string }> = JSON.parse(readFileSync(`${outDir}/samples/targets.json`, "utf8"));
const known = new Map<string, string>();
for (const t of targets) { known.set(t.acct, `${t.symbol}(sdk-derive)`); known.set(t.pushPda, `${t.symbol}(push-pda)`); }
known.set("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE", "SOL(spot-gate const)");
const PROGS = ["5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe", "6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM"];
const ZERO = PublicKey.default.toBase58();
const lines: string[] = [];
const summary: Record<string, unknown> = {};
for (const prog of PROGS) {
  const res = await retry(() => conn.getProgramAccounts(new PublicKey(prog), { withContext: true, filters: [{ memcmp: { offset: 10, bytes: "2" } }] }));
  let markets = 0, slots = 0, slotsWithLegs = 0, geomErr = 0;
  const feedRefs: string[] = [];
  const modes: Record<string, number> = {};
  for (const a of res.value) {
    const d = a.account.data;
    let g;
    try { g = resolveMarketGeometry(d, { parser: "pyth-survey", strictLength: false }); } catch (e) { geomErr++; lines.push(`${a.pubkey.toBase58()} ${d.length} GEOM-ERR ${(e as Error).message.slice(0, 60)}`); continue; }
    markets++;
    for (let i = 0; i < g.slotCount; i++) {
      const p = parseAssetOracleProfileV17(d, g.slotOff(i) + g.layout.wrapperSlot.oracleProfile);
      slots++;
      modes[String(p.oracleMode)] = (modes[String(p.oracleMode)] ?? 0) + 1;
      const feeds = p.oracleLegFeeds.map((f) => f.toBase58()).filter((f) => f !== ZERO);
      if (p.oracleLegCount > 0) slotsWithLegs++;
      for (const f of feeds) feedRefs.push(`${a.pubkey.toBase58()} a${i} ${f} ${known.get(f) ?? "not-a-known-pyth-push-acct"}`);
      lines.push(`${a.pubkey.toBase58()} ${d.length} a${i} om=${p.oracleMode} legs=${p.oracleLegCount} feeds=${feeds.join(",") || "-"} lgs=${p.lastGoodOracleSlot}`);
    }
  }
  summary[prog] = { slot: res.context.slot, accounts: res.value.length, markets, geomErr, slots, slotsWithLegs, modes, feedRefs };
  await sleep(3000);
}
writeFileSync(`${outDir}/markets.json`, JSON.stringify(summary, null, 1));
writeFileSync(`${outDir}/markets.txt`, lines.join("\n") + "\n");
console.log(JSON.stringify(summary, null, 1));
