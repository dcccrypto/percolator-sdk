/** CompanionClient: what has to be read from the chain to say whether a market is one of this deployment's Launcher. It never signs and never sends. */
import { PublicKey, type Connection } from "@solana/web3.js";
import { ADAPTER_CFG_SIZE } from "../core2/constants.js";
import { readTogether, type CoreKeys, type ReadAccount } from "../core2/snapshot.js";
import type { CompanionDeployment } from "./programs.js";
import * as launcher from "./launcher.js";
import { RELAY_CFG_SIZE } from "./feedrelay.js";
import { recordsOf } from "./records.js";
import { readRiskPool, type RiskPool } from "./risk-read.js";
import { userMarketOf, type UserMarket } from "./user-market.js";

/** the data, when the account is the program's and has the size */
const of = (a: ReadAccount | null, program: PublicKey | undefined, size: number): Buffer | undefined =>
  a && program && a.owner.equals(program) && a.data.length === size ? a.data : undefined;

export interface MarketRecordRow {
  address: PublicKey;
  record: ReturnType<typeof launcher.parseMarketRecord>;
  /**
   * `verified`: launched by us on a Pyth feed, activated, and its price is alive and near its source now (`verdict.listable`). `user`: a market on any token,
   * launched by us on a feed of ours; nobody has verified it, and the page has to say so. null: neither, `why` says what failed.
   */
  kind: "verified" | "user" | null;
  why: string | null;
  /** of a user market: its relay and its feed. Whether it takes orders now: `riskExit.priceGate` */
  user: UserMarket | null;
  /** the check of a verified market */
  verdict: ReturnType<typeof launcher.isOurMarket>;
}

export class CompanionClient {
  constructor(readonly conn: Connection, readonly deployment: CompanionDeployment) {}
  get programs() { return this.deployment.programs; }

  /**
   * The Launcher's records of a Core market, each with the verdict whether the market is ours. What the verdict rests on comes out of one
   * read with the clock. An account that is missing, is another program's or changed its pointers meanwhile counts as not there, and the verdict
   * then says no.
   */
  async findMarketRecord(market: PublicKey): Promise<MarketRecordRow[]> {
    const lp = this.programs.launcher;
    if (!lp) throw new Error("the launcher is not part of this deployment");
    const out: MarketRecordRow[] = [];
    for (const address of await recordsOf(this.conn, lp, market)) {
      // the accounts name each other (record -> cfg -> registry, record -> oracle cfg -> feeds): follow the names first, then read all of it at once
      const names = async (keys: PublicKey[]) => {
        const r = await readTogether(this.conn, [...keys, address, market]), row = of(r.account(address), lp, launcher.MARKET_RECORD_SIZE);
        if (!row) return null;
        const record = launcher.parseMarketRecord(row), has = (k: PublicKey) => [...keys, address, market].some((x) => x.equals(k));
        const cfgData = has(record.cfg) ? of(r.account(record.cfg), lp, launcher.LAUNCHER_CFG_SIZE) : undefined;
        let cfg: ReturnType<typeof launcher.parseLauncherCfg> | undefined;
        try { cfg = cfgData && launcher.parseLauncherCfg(cfgData); } catch { /* not a cfg: nothing hangs on it */ }
        if (cfg && cfg.version !== launcher.LAUNCHER_VERSION) cfg = undefined; // the program refuses it too
        const relay = record.oracleClass === 1;
        const oracleCfgData = has(record.adapterCfg) ? of(r.account(record.adapterCfg), relay ? cfg?.feedRelay : cfg?.oracleAdapter, relay ? RELAY_CFG_SIZE : ADAPTER_CFG_SIZE) : undefined;
        const legs = oracleCfgData ? launcher.oracleLegKeys(record.oracleClass, oracleCfgData) : [];
        const next = [record.cfg, record.adapterCfg, ...(cfg ? [cfg.feedRegistry] : []), ...legs];
        return { r, row, record, cfg, cfgData, oracleCfgData, legs, next, complete: next.every(has), has };
      };
      let x = await names([]);
      for (let i = 0; x && !x.complete && i < 4; i++) x = await names(x.next);
      if (!x) continue; // closed meanwhile
      const { r, record, legs } = x, m = r.account(market), feeds = legs.map((k) => (x.has(k) ? r.account(k) : null));
      const verdict = launcher.isOurMarket({
        recordOwner: lp, recordData: x.row, market, launcherId: lp, canonicalCfgs: this.deployment.launcherCfgs,
        cfgData: x.cfg && x.cfgData, registryData: x.cfg && x.has(x.cfg.feedRegistry) ? of(r.account(x.cfg.feedRegistry), lp, launcher.FEED_REGISTRY_SIZE) : undefined,
        oracleCfgData: x.oracleCfgData, marketData: m?.data, marketOwner: m?.owner,
        feedAccounts: legs.length && feeds.every((f) => f !== null) ? feeds.map((f) => ({ key: f!.address, owner: f!.owner, data: f!.data })) : undefined,
        curSlot: r.slot, curTs: r.unixTime,
      });
      const u = verdict.verified ? null : userMarketOf({ address, record, launcher: lp, launcherCfgs: this.deployment.launcherCfgs, cfg: x.cfg, market: { address: market, account: m }, relay: x.has(record.adapterCfg) ? r.account(record.adapterCfg) : null, feed: feeds[0] ?? null });
      out.push({ address, record, verdict, kind: verdict.listable ? "verified" : u?.ok ? "user" : null, why: verdict.listable || u?.ok ? null : (u && !u.ok ? u.why : verdict.why) ?? null, user: u?.ok ? u.user : null });
    }
    return out;
  }
  /** The RiskController pool of a Launcher market with all accounts that an order names (`readRiskPool`); null when it has none. `core`: `LeanClient.coreKeys` */
  getRiskPool(market: PublicKey, core: CoreKeys): Promise<RiskPool | null> {
    const { launcher: launcherProgram, riskController: riskProgram, feedRelay: relayProgram } = this.programs;
    if (!launcherProgram || !riskProgram || !relayProgram) throw new Error("the launcher, the risk controller or the feed relay is not part of this deployment");
    return readRiskPool(this.conn, { ...core, launcherProgram, launcherCfgs: this.deployment.launcherCfgs, riskProgram, relayProgram, market });
  }
}
