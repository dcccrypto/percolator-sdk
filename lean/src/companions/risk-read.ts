/**
 * Finding the RiskController cfg and the pool of a market. The program allows one cfg per market and creator (`deriveRiskCfg`) and lets only the market's
 * creator make it: a Launcher market's creator is in its record; else it is the market's reward recipient. A market can be closed and made
 * again at its address: records and cfgs of the old one stay on the chain, and count for nothing here.
 */
import { type Connection, type PublicKey } from "@solana/web3.js";
import { checkedMarket, readTogether, type CoreKeys } from "../core2/snapshot.js";
import { RELAY_CFG_SIZE, deriveRelayPda, parseRelayCfg } from "./feedrelay.js";
import { deriveSplitPda, parseMarketRecord } from "./launcher.js";
import { recordsOf } from "./records.js";
import { assertCfgBound, deriveRcPda, deriveRiskCfg, parseRiskCfg, type RiskCfg } from "./risk.js";
import type { PoolKeys } from "./risk-exit.js";

/** The creator of a market of the Launcher: its record is the program's, under one of `launcherCfgs`, for the market of now, and the market pays its fees to that record. Null when there is none. */
export async function readMarketCreator(conn: Connection, a: CoreKeys & { launcherProgram: PublicKey; launcherCfgs: readonly PublicKey[]; market: PublicKey }): Promise<{ creator: PublicKey; record: PublicKey; /** the account that prices the market: a FeedRelay cfg (class 1) or an OracleAdapter cfg (class 0) */ oracleCfg: PublicKey; oracleClass: number } | null> {
  const records = await recordsOf(conn, a.launcherProgram, a.market);
  if (!records.length) return null;
  const r = await readTogether(conn, [a.market, ...records]), m = checkedMarket(r.account(a.market), { market: a.market }, a);
  for (const record of records) {
    const row = r.account(record);
    if (!row || !row.owner.equals(a.launcherProgram)) continue;
    let rec: ReturnType<typeof parseMarketRecord>;
    try { rec = parseMarketRecord(row.data); } catch { continue; }
    if (rec.market.equals(a.market) && rec.marketId === m.marketId && a.launcherCfgs.some((c) => c.equals(rec.cfg))
      && m.rewardRecipient.equals(deriveSplitPda(a.launcherProgram, record)[0])) return { creator: rec.creator, record, oracleCfg: rec.adapterCfg, oracleClass: rec.oracleClass };
  }
  return null;
}

/**
 * The one cfg a client may trade on: the account at the PDA of market and creator, owned by the pinned RiskController and bound to the
 * pinned Core, dex, market and the market's number now. Null when the creator has not set one up for this market.
 */
export async function readRiskCfg(conn: Connection, a: CoreKeys & { riskProgram: PublicKey; market: PublicKey; creator: PublicKey }): Promise<{ address: PublicKey; cfg: RiskCfg } | null> {
  const [address] = deriveRiskCfg(a.riskProgram, a.market, a.creator);
  const r = await readTogether(conn, [address, a.market]), at = r.account(address), m = checkedMarket(r.account(a.market), { market: a.market }, a);
  // PrepareCfg leaves an empty account of this program before InitRisk
  if (!at || !at.owner.equals(a.riskProgram) || at.data.length < 4 || at.data.readUInt32LE(0) === 0) return null;
  const cfg = parseRiskCfg(at.data);
  if (cfg.marketId !== m.marketId) return null; // the cfg of a market that was closed; this address has been made again
  assertCfgBound(cfg, { percolator: a.core, dex: a.dex, market: a.market, marketId: m.marketId });
  return { address, cfg };
}

export type RiskPool = PoolKeys & { creator: PublicKey; record: PublicKey; riskCfg: RiskCfg };
/**
 * The pool of a Launcher market, from the market's address alone: every account that `riskExit.buildTrade`, `buildExit` and `priceGate` want, each checked
 * against the one that names it. Null when the market is not one of this Launcher's, or its creator has set up no pool. Throws when the market is closed (money
 * in a seat of its pool: `poolOrders.findSeats`). The addresses stay the same while the market lives, so keep them; `riskCfg` does not: the creator can change
 * what the pool asks, so read it again before you show a cost.
 */
export async function readRiskPool(conn: Connection, a: CoreKeys & { launcherProgram: PublicKey; launcherCfgs: readonly PublicKey[]; riskProgram: PublicKey; relayProgram: PublicKey; market: PublicKey }): Promise<RiskPool | null> {
  const by = await readMarketCreator(conn, a), at = by && (await readRiskCfg(conn, { ...a, creator: by.creator }));
  if (!by || !at) return null;
  const pool = { program: a.riskProgram, cfg: at.address, percolator: a.core, dex: a.dex, market: a.market, lpPortfolio: at.cfg.lpPortfolio, rcPda: deriveRcPda(a.riskProgram, at.address)[0], creator: by.creator, record: by.record, riskCfg: at.cfg };
  if (by.oracleClass !== 1) return pool; // no relay: the pool takes no openings there, only what it can close
  const r = await readTogether(conn, [by.oracleCfg, a.market]), relay = r.account(by.oracleCfg), m = checkedMarket(r.account(a.market), { market: a.market, marketId: at.cfg.marketId }, a);
  if (!relay || !relay.owner.equals(a.relayProgram) || relay.data.length !== RELAY_CFG_SIZE) return pool; // not set up yet
  let cfg: ReturnType<typeof parseRelayCfg>; try { cfg = parseRelayCfg(relay.data); } catch { return pool; } // its account is there, InitRelay is not
  if (!cfg.market.equals(a.market) || !m.oracleAuth.equals(deriveRelayPda(a.relayProgram, by.oracleCfg)[0])) throw new Error("the relay account of the market's record does not price this market");
  return { ...pool, feedProof: { relayCfg: by.oracleCfg, feed: cfg.sourceAccount } };
}
