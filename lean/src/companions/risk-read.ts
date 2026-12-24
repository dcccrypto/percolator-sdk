/**
 * Finding the RiskController cfg of a market. The program allows one cfg per market and creator (`deriveRiskCfg`) and lets
 * only the market's creator make it: a Launcher market's creator is in its MarketRecord; else it is the market's reward
 * recipient. No survey of look-alike cfgs is needed any more.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import bs58 from "bs58";
import { MARKET_RECORD_SIZE, parseMarketRecord } from "./launcher.js";
import { assertCfgBound, deriveRiskCfg, parseRiskCfg, type RiskCfg } from "./risk.js";

const RECORD_MAGIC = 0x524d4c50, RECORD_MARKET_OFFSET = 40;

/**
 * The launcher MarketRecord of `market`: owned by `launcherProgram`, naming this market, and (when `canonicalCfgs` is given)
 * under one of those launcher cfgs. Null when there is none.
 */
export async function readMarketCreator(conn: Connection, launcherProgram: PublicKey, market: PublicKey, canonicalCfgs?: readonly PublicKey[]): Promise<{ creator: PublicKey; market: PublicKey; record: PublicKey } | null> {
  const magic = Buffer.alloc(4); magic.writeUInt32LE(RECORD_MAGIC);
  const rows = await conn.getProgramAccounts(launcherProgram, { commitment: "confirmed", filters: [
    { dataSize: MARKET_RECORD_SIZE }, { memcmp: { offset: 0, bytes: bs58.encode(magic) } }, { memcmp: { offset: RECORD_MARKET_OFFSET, bytes: market.toBase58() } },
  ] });
  for (const r of rows) {
    if (!r.account.owner.equals(launcherProgram)) continue;
    try {
      const rec = parseMarketRecord(Buffer.from(r.account.data));
      if (!rec.market.equals(market)) continue;
      if (canonicalCfgs && !canonicalCfgs.some((c) => c.equals(rec.cfg))) continue;
      return { creator: rec.creator, market: rec.market, record: r.pubkey };
    } catch { /* not a record */ }
  }
  return null;
}

/**
 * The one cfg a client may trade on: the account at the PDA of market and creator, owned by the pinned RiskController and
 * bound to the pinned Core, dex and market. Null when the creator has not set one up.
 */
export async function readRiskCfg(conn: Connection, a: { riskProgram: PublicKey; percolator: PublicKey; dex?: PublicKey; market: PublicKey; creator: PublicKey }): Promise<{ address: PublicKey; cfg: RiskCfg } | null> {
  const [address] = deriveRiskCfg(a.riskProgram, a.market, a.creator);
  const info = await conn.getAccountInfo(address, "confirmed");
  if (!info || !info.owner.equals(a.riskProgram)) return null;
  const data = Buffer.from(info.data);
  // PrepareCfg leaves an empty account of this program before InitRisk
  if (data.length < 4 || data.readUInt32LE(0) === 0) return null;
  const cfg = parseRiskCfg(data);
  assertCfgBound(cfg, a);
  return { address, cfg };
}
