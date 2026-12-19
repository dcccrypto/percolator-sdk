/**
 * CompanionClient: the companion programs of one deployment, bound to their program ids, plus reads.
 * Builders come from the vendored clients (vendor/companions, byte-pinned to the companions repo); this class only fixes the
 * program id and knows the account scans. It never signs and never sends; instructions go through `sendIxs` (tx.ts).
 */
import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY, type AccountInfo } from "@solana/web3.js";
import bs58 from "bs58";
import type { LeanDeployment } from "../deployment.js";
import { bindProgram } from "./bind.js";
import type { CompanionDeployment } from "./deployment.js";
import { decodeCompanionAccount, COMPANION_LAYOUTS, type CompanionAccount } from "./decode.js";
import type { CompanionName } from "./ops.js";
import * as launcher from "../../vendor/companions/launcher.js";
import * as betaGate from "../../vendor/companions/betagate.js";
import * as feedRelay from "../../vendor/companions/feedrelay.js";
import * as custody from "../../vendor/companions/custody.js";
import * as risk from "../../vendor/companions/risk.js";
import * as earnTranche from "../../vendor/companions/earn-tranche.js";
import * as bufferTranche from "../../vendor/companions/buffer-tranche.js";
import * as longTailVault from "../../vendor/companions/long-tail-vault.js";
import * as stakeMod from "../../vendor/companions/stake.js";
import * as riskExit from "../../vendor/companions/risk-exit.js";
import * as riskKeeper from "../../vendor/companions/risk-keeper.js";
import { deriveRelayRoot } from "../../vendor/companions/feedrelay.js";

// Every name here must be an export of the vendored client whose FIRST parameter is the program id (checked by test/unit/companions-client.test.ts).
const LAUNCHER_FNS = ["initLauncher", "launchMarket", "distribute", "activate", "bindVault", "registerFeed", "retireFeed", "unverify", "refreshFeed", "unverifyMark", "unverifyMarkDeviation", "deriveSplitPda", "deriveProgramData"] as const;
const GATE_FNS = ["initGate", "grantPermit", "revokePermit", "setCaps", "setOpen", "renounce", "recordLaunch", "derivePermit"] as const;
const RELAY_FNS = ["initRelay", "push", "setHalt", "crank", "initRoot", "registerSource", "retireSource", "deriveRelayPda"] as const;
// verifyPosition / snapshotPosition / transferNow / transferPinnedNow take (conn, program, ...): they are CompanionClient methods below, not bound here.
const CUSTODY_FNS = ["open", "initConfig", "withdraw", "trade", "twm", "setMatcher", "transfer", "close", "deriveCustodyPda", "deriveCfgPda"] as const;
const RISK_FNS = ["initRisk", "trade", "crank", "report", "setDials", "lpWithdraw", "syncRec", "initRec", "initRx", "split", "drain", "deriveRcPda", "deriveTakerRec"] as const;
const EARN_FNS = ["initPins", "initTranche", "sync", "deposit", "requestExit", "completeExit", "cancelExit", "launchBatch", "closeBatch", "claimSettled", "sweep", "materialize", "deriveTranchePda", "derivePins"] as const;
// BufferTranche: initTranche / depositSenior / depositJunior / sync / requestExit / completeExit / juniorWithdraw (and stakerDeposit) carry the program id inside their env argument (TrEnv), so they stay unbound.
const BT_FNS = ["cancelExit", "juniorNotice", "closeReceipt", "initPins", "deriveTranchePda", "derivePinsPda"] as const;
const LTV_FNS = ["initRoot", "initVault", "depositSenior", "depositJunior", "requestRedeem", "cancelRedeem", "execRedeem", "withdrawJunior", "deriveLtvPda"] as const;
export const COMPANION_BOUND_FNS = { launcher: LAUNCHER_FNS, betaGate: GATE_FNS, feedRelay: RELAY_FNS, positionCustody: CUSTODY_FNS, riskController: RISK_FNS, earnTranche: EARN_FNS, bufferTranche: BT_FNS, longTailVault: LTV_FNS } as const;

/** `(conn, program, ...rest) => T` becomes `(...rest) => T` */
type DropConnProgram<F> = F extends (c: Connection, p: PublicKey, ...r: infer R) => infer T ? (...r: R) => T : never;

const magicOf = (kind: CompanionAccount["kind"]): number => COMPANION_LAYOUTS.find((l) => l.kind === kind)!.magic;
const need = (id: PublicKey | undefined, name: CompanionName): PublicKey => {
  if (!id) throw new Error(`companion "${name}" is not part of this deployment`);
  return id;
};
/** getProgramAccounts by exact size + 4-byte magic (so never-initialized, zeroed accounts of the program are not returned) + optional key at an offset */
const scan = async (conn: Connection, program: PublicKey, size: number | number[], magic: number, memcmp?: { offset: number; bytes: PublicKey }) => {
  const sizes = Array.isArray(size) ? size : [size];
  const out: { pubkey: PublicKey; account: AccountInfo<Buffer> }[] = [];
  const tag = Buffer.alloc(4); tag.writeUInt32LE(magic);
  for (const s of sizes) {
    const filters: any[] = [{ dataSize: s }, { memcmp: { offset: 0, bytes: bs58.encode(tag) } }];
    if (memcmp) filters.push({ memcmp: { offset: memcmp.offset, bytes: memcmp.bytes.toBase58() } });
    out.push(...(await conn.getProgramAccounts(program, { commitment: "confirmed", filters })));
  }
  return out;
};

export class CompanionClient {
  constructor(readonly conn: Connection, readonly deployment: CompanionDeployment) {}
  get programs() { return this.deployment.programs; }

  /** Builders with the program id fixed. Throws on first use when the companion is not part of the deployment. */
  get launcher() { return bindProgram(launcher, need(this.programs.launcher, "launcher"), LAUNCHER_FNS); }
  get betaGate() { return bindProgram(betaGate, need(this.programs.betaGate, "betaGate"), GATE_FNS); }
  get feedRelay() { return bindProgram(feedRelay, need(this.programs.feedRelay, "feedRelay"), RELAY_FNS); }
  get positionCustody() { return bindProgram(custody, need(this.programs.positionCustody, "positionCustody"), CUSTODY_FNS); }
  get riskController() { return bindProgram(risk, need(this.programs.riskController, "riskController"), RISK_FNS); }
  get earnTranche() { return bindProgram(earnTranche, need(this.programs.earnTranche, "earnTranche"), EARN_FNS); }
  get bufferTranche() { return bindProgram(bufferTranche, need(this.programs.bufferTranche, "bufferTranche"), BT_FNS); }
  get longTailVault() { return bindProgram(longTailVault, need(this.programs.longTailVault, "longTailVault"), LTV_FNS); }

  /** Staking is Toly's InsuranceModule (kind-1 buffer pool): config for the vendored `stake` helpers. `v` = { dex, mint, vault } (LeanClient.vaultAccounts()). */
  stakeCfg(lean: LeanDeployment, v: stakeMod.StakeCfg["v"], pool: { cooldown?: bigint; delay?: bigint } = {}): stakeMod.StakeCfg {
    return { im: lean.programs.insuranceModule, percolator: lean.programs.percolator, v,
      cooldown: pool.cooldown ?? stakeMod.STAKE_DEFAULT_COOLDOWN, delay: pool.delay ?? stakeMod.STAKE_DEFAULT_DELAY };
  }

  /** Fetch + decode one account; null when absent, not owned by a companion of this deployment, or not a companion layout. */
  async read(address: PublicKey): Promise<CompanionAccount | null> {
    const i = await this.conn.getAccountInfo(address, "confirmed");
    return i ? decodeCompanionAccount(i.data, { owner: i.owner, programs: this.programs }) : null;
  }
  private async readKind<K extends CompanionAccount["kind"]>(address: PublicKey, kind: K): Promise<Extract<CompanionAccount, { kind: K }>["data"]> {
    const a = await this.read(address);
    if (!a || a.kind !== kind) throw new Error(`${address.toBase58()}: not a ${kind} of this deployment${a ? ` (it is ${a.kind})` : ""}`);
    return a.data as any;
  }
  getLauncherCfg(a: PublicKey) { return this.readKind(a, "launcherCfg"); }
  getGateCfg(a: PublicKey = this.deployment.gateCfg ?? PublicKey.default) { return this.readKind(a, "gateCfg"); }
  getRelayCfg(a: PublicKey) { return this.readKind(a, "relayCfg"); }
  getRiskCfg(a: PublicKey) { return this.readKind(a, "riskCfg"); }
  getLtvCfg(a: PublicKey) { return this.readKind(a, "ltvCfg"); }
  getLtvShare(a: PublicKey) { return this.readKind(a, "ltvShare"); }
  getEarnTrancheCfg(a: PublicKey) { return this.readKind(a, "earnTrancheCfg"); }
  getBufferTrancheCfg(a: PublicKey) { return this.readKind(a, "bufferTrancheCfg"); }
  /** the launcher's FeedRegistry (`cfg.feedRegistry` of a v7 LauncherCfg) */
  getFeedRegistry(a: PublicKey) { return this.readKind(a, "feedRegistry"); }
  /** the FeedRelay root (canonical PDA ["frrt"] of the relay program unless given) */
  getRelayRoot(a: PublicKey = deriveRelayRoot(need(this.programs.feedRelay, "feedRelay"))[0]) { return this.readKind(a, "relayRoot"); }
  /** an RC TakerRec; `address` = `riskController.deriveTakerRec(cfg, takerPortfolio)[0]` */
  getTakerRec(a: PublicKey) { return this.readKind(a, "takerRec"); }
  /** the EarnTranche pins singleton (PDA ["etpn"] of the earn program unless given) */
  getEarnTranchePins(a: PublicKey = earnTranche.derivePins(need(this.programs.earnTranche, "earnTranche"))[0]) { return this.readKind(a, "earnTranchePins"); }
  /** the BufferTranche pins singleton (derivePinsPda of the buffer-tranche program unless given) */
  getBufferTranchePins(a: PublicKey = bufferTranche.derivePinsPda(need(this.programs.bufferTranche, "bufferTranche"))[0]) { return this.readKind(a, "bufferTranchePins"); }
  /** an LtvRoot (a fresh account the LTV program owns, not a PDA: see `deployment.ltvRoots`) */
  getLtvRoot(a: PublicKey = this.deployment.ltvRoots?.[0] ?? PublicKey.default) { return this.readKind(a, "ltvRoot"); }

  /** The creator permit of `creator` under a GateCfg (a PDA: no scan). */
  async getPermit(creator: PublicKey, gateCfg: PublicKey | null = this.deployment.gateCfg) {
    if (!gateCfg) throw new Error("no gateCfg in the deployment");
    const [permit] = betaGate.derivePermit(need(this.programs.betaGate, "betaGate"), gateCfg, creator);
    return { address: permit, permit: await this.read(permit).then((a) => (a && a.kind === "creatorPermit" ? a.data : null)) };
  }

  /**
   * The launcher MarketRecord of a Core market with the `isOurMarket` verdict (v10 r13). Everything the verdict reads is fetched here:
   * the record's cfg (dex/Core/oracle ids), the cfg's FeedRegistry, the record's oracle cfg, the Core market account in ONE
   * `getAccountInfo` (data and owner of the same slot), the oracle's live leg accounts ({key, owner, data}), and the Clock sysvar
   * (its slot = curSlot, its unix_timestamp = curTs). An account that is missing is passed as absent, so `isOurMarket` fails closed
   * with the clause naming what was not supplied; nothing is defaulted.
   */
  async findMarketRecord(market: PublicKey) {
    const lp = need(this.programs.launcher, "launcher");
    const hits: Awaited<ReturnType<typeof scan>> = [];
    for (const size of [launcher.MARKET_RECORD_SIZE, launcher.MARKET_RECORD_SIZE_V5, launcher.MARKET_RECORD_SIZE_V3]) hits.push(...await scan(this.conn, lp, size, magicOf("marketRecord"), { offset: 40, bytes: market }));
    const out = [];
    for (const h of hits) {
      const record = launcher.parseMarketRecord(h.account.data);
      const marketInfo = await this.conn.getAccountInfo(market, "confirmed");
      const [cfgInfo, oracleCfgInfo, clockInfo] = await this.conn.getMultipleAccountsInfo([record.cfg, record.adapterCfg, SYSVAR_CLOCK_PUBKEY], "confirmed");
      let registryData: Buffer | undefined;
      if (cfgInfo && (cfgInfo.data.length === launcher.LAUNCHER_CFG_SIZE_V7)) {
        const regKey = launcher.parseLauncherCfg(cfgInfo.data).feedRegistry;
        registryData = (await this.conn.getAccountInfo(regKey, "confirmed"))?.data;
      }
      let feedAccounts: launcher.FeedAccount[] | undefined;
      if (oracleCfgInfo && oracleCfgInfo.data.length >= 200) {
        const keys = launcher.oracleLegKeys(record.oracleClass, oracleCfgInfo.data);
        const infos = await this.conn.getMultipleAccountsInfo(keys, "confirmed");
        if (infos.every((i) => i !== null)) feedAccounts = infos.map((i, n) => ({ key: keys[n], owner: i!.owner, data: i!.data }));
      }
      const dv = clockInfo && clockInfo.data.length >= 40 ? new DataView(clockInfo.data.buffer, clockInfo.data.byteOffset, clockInfo.data.byteLength) : null;   // Clock: slot u64 @0, unix_timestamp i64 @32
      const clock = dv ? { slot: dv.getBigUint64(0, true), ts: dv.getBigInt64(32, true) } : null;
      out.push({
        address: h.pubkey, record,
        verdict: launcher.isOurMarket({
          recordOwner: h.account.owner, recordData: h.account.data, market, launcherId: lp, canonicalCfgs: this.deployment.launcherCfgs,
          cfgData: cfgInfo?.data, registryData, oracleCfgData: oracleCfgInfo?.data,
          marketData: marketInfo?.data, marketOwner: marketInfo?.owner, feedAccounts, curSlot: clock?.slot, curTs: clock?.ts,
        }),
      });
    }
    return out;
  }
  /** `positionCustody.snapshotPosition(conn, program, rec)` for this deployment: the position's pinned snapshot + legs. */
  snapshotPosition(...a: Parameters<DropConnProgram<typeof custody.snapshotPosition>>) { return custody.snapshotPosition(this.conn, need(this.programs.positionCustody, "positionCustody"), ...a); }
  /** `positionCustody.verifyPosition(conn, program, rec, ...)` for this deployment (what a buyer checks before paying). */
  verifyPosition(...a: Parameters<DropConnProgram<typeof custody.verifyPosition>>) { return custody.verifyPosition(this.conn, need(this.programs.positionCustody, "positionCustody"), ...a); }
  /** `positionCustody.transferNow` / `transferPinnedNow` for this deployment. */
  transferNow(...a: Parameters<DropConnProgram<typeof custody.transferNow>>) { return custody.transferNow(this.conn, need(this.programs.positionCustody, "positionCustody"), ...a); }
  transferPinnedNow(...a: Parameters<DropConnProgram<typeof custody.transferPinnedNow>>) { return custody.transferPinnedNow(this.conn, need(this.programs.positionCustody, "positionCustody"), ...a); }
  /** `bufferTranche.verifyTranche` / `quoteStakerDeposit` for this deployment (problems list / staker quote). */
  verifyBufferTranche(...a: Parameters<DropConnProgram<typeof bufferTranche.verifyTranche>>) { return bufferTranche.verifyTranche(this.conn, need(this.programs.bufferTranche, "bufferTranche"), ...a); }
  quoteStakerDeposit(...a: Parameters<DropConnProgram<typeof bufferTranche.quoteStakerDeposit>>) { return bufferTranche.quoteStakerDeposit(this.conn, need(this.programs.bufferTranche, "bufferTranche"), ...a); }
  /** RC v8 exit / keeper helpers with the connection fixed: `riskExit.buildExit` etc. take `ctx.program` themselves. */
  buildRiskExit(a: Parameters<typeof riskExit.buildExit>[1], qty?: bigint) { return riskExit.buildExit(this.conn, a, qty); }
  buildRiskFullExit(a: Parameters<typeof riskExit.buildFullExit>[1]) { return riskExit.buildFullExit(this.conn, a); }
  buildRiskSplit(a: Parameters<typeof riskExit.buildSplit>[1]) { return riskExit.buildSplit(this.conn, a); }
  riskKeeperTick(k: Parameters<typeof riskKeeper.keeperTick>[1]) { return riskKeeper.keeperTick(this.conn, k); }
  /** Position-custody records whose Core portfolio is `portfolio` (offset 72). */
  async findCustodyRecords(portfolio: PublicKey) {
    const hits = await scan(this.conn, need(this.programs.positionCustody, "positionCustody"), custody.CUSTODY_REC_SIZE, magicOf("custodyRecord"), { offset: 72, bytes: portfolio });
    return hits.map((h) => ({ address: h.pubkey, record: custody.parseCustodyRec(h.account.data) }));
  }
  /** Buffer-tranche live view (cfg + NAV read from IM and Core) and whether the books are in sync. */
  readBufferTranche(cfg: PublicKey) { return bufferTranche.readTranche(this.conn, cfg); }
  /** Staker view of Toly's IM buffer pool (what Withdraw would pay now, what is queued). */
  readStake(c: stakeMod.StakeCfg, market: PublicKey, receipt: PublicKey) { return stakeMod.readStake(this.conn, c, market, receipt); }
}
