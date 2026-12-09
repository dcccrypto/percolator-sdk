// Read-only: list every v2.2 wrapper market with >1 configured asset slot, and its portfolios with active legs.
import { Connection, PublicKey } from "@solana/web3.js";
import { parsePortfolioV17, PROGRAM_IDS_DEVNET_V22 } from "../src/index.js";
import { resolveMarketGeometry } from "../src/abi/layout.js";
import { toEngineDisc20Portfolio } from "../test/helpers/portfolio-disc20.js";

const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", "confirmed");
const W = new PublicKey(PROGRAM_IDS_DEVNET_V22.percolator);
const all = await conn.getProgramAccounts(W);
const byLen = new Map<number, number>();
for (const a of all) byLen.set(a.account.data.length, (byLen.get(a.account.data.length) ?? 0) + 1);
console.log("lengths", [...byLen.entries()].sort((a, b) => a[0] - b[0]));
const markets = new Map<string, number>();
for (const { pubkey, account } of all) {
  if (account.data.length === 10_603) continue;
  try {
    const g = resolveMarketGeometry(account.data, { parser: "enum", strictLength: false });
    const cfg = new DataView(account.data.buffer, account.data.byteOffset, account.data.byteLength).getUint32(g.groupOff + g.layout.group.config + g.layout.group.maxMarketSlotsInConfig, true);
    markets.set(pubkey.toBase58(), cfg);
  } catch { /* not a market */ }
}
const hist = new Map<number, number>();
for (const v of markets.values()) hist.set(v, (hist.get(v) ?? 0) + 1);
console.log("markets by configured slots", [...hist.entries()]);
const legsBy = new Map<string, string[]>();
for (const { pubkey, account } of all) {
  if (account.data.length !== 10_603) continue;
  try {
    const p = parsePortfolioV17(toEngineDisc20Portfolio(new Uint8Array(account.data)));
    const n = p.legs.filter((l) => l.active).length;
    const mk = p.marketGroupId.toBase58();
    if ((markets.get(mk) ?? 0) > 1 && n > 0) {
      if (!legsBy.has(mk)) legsBy.set(mk, []);
      legsBy.get(mk)!.push(`${pubkey.toBase58()} legs=${n} [${p.legs.filter((l) => l.active).map((l) => `${l.assetIndex}:${l.side ? "S" : "L"}${l.basisPosQ}`).join(",")}] cap=${p.capital} owner=${p.owner.toBase58()}`);
    }
  } catch { /* skip */ }
}
for (const [mk, v] of markets) if (v > 1) console.log(`\nmarket ${mk} slots=${v}\n  ${(legsBy.get(mk) ?? ["(no positioned portfolios)"]).join("\n  ")}`);
