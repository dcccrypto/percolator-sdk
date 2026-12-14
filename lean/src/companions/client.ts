/**
 * CompanionClient: the companion programs of one deployment, bound to their program ids, plus reads.
 * Builders come from the vendored clients (vendor/companions, byte-pinned to the companions repo); this class only fixes the
 * program id and knows the account scans. It never signs and never sends; instructions go through `sendIxs` (tx.ts).
 */
import { Connection, PublicKey, type AccountInfo } from "@solana/web3.js";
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

const LAUNCHER_FNS = ["initLauncher", "launchMarket", "distribute", "activate", "bindVault", "deriveSplitPda", "deriveProgramData"] as const;
const GATE_FNS = ["initGate", "grantPermit", "revokePermit", "setCaps", "setOpen", "renounce", "recordLaunch", "derivePermit"] as const;
const RELAY_FNS = ["initRelay", "push", "setHalt", "crank", "deriveRelayPda"] as const;
const CUSTODY_FNS = ["open", "initConfig", "withdraw", "trade", "twm", "setMatcher", "transfer", "close", "deriveCustodyPda", "deriveCfgPda", "verifyPosition"] as const;
const RISK_FNS = ["initRisk", "trade", "crank", "report", "setDials", "lpWithdraw", "deriveRcPda"] as const;
const EARN_FNS = ["initTranche", "sync", "deposit", "requestExit", "completeExit", "cancelExit", "deriveTranchePda"] as const;
// BufferTranche: initTranche / depositSenior / depositJunior / sync / requestExit / completeExit / juniorRequest / juniorComplete carry the program id inside their env argument (TrEnv), so they stay unbound.
const BT_FNS = ["cancelExit", "juniorCancel", "closeReceipt", "initPins", "deriveTranchePda", "derivePinsPda"] as const;
const LTV_FNS = ["initVault", "depositSenior", "depositJunior", "requestRedeem", "cancelRedeem", "execRedeem", "withdrawJunior", "deriveLtvPda"] as const;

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

  /** The creator permit of `creator` under a GateCfg (a PDA: no scan). */
  async getPermit(creator: PublicKey, gateCfg: PublicKey | null = this.deployment.gateCfg) {
    if (!gateCfg) throw new Error("no gateCfg in the deployment");
    const [permit] = betaGate.derivePermit(need(this.programs.betaGate, "betaGate"), gateCfg, creator);
    return { address: permit, permit: await this.read(permit).then((a) => (a && a.kind === "creatorPermit" ? a.data : null)) };
  }

  /** The launcher MarketRecord of a Core market, with the `isOurMarket` verdict (owner, size, canonical cfg, market match). */
  async findMarketRecord(market: PublicKey) {
    const lp = need(this.programs.launcher, "launcher");
    const hits = [...await scan(this.conn, lp, launcher.MARKET_RECORD_SIZE, magicOf("marketRecord"), { offset: 40, bytes: market }), ...await scan(this.conn, lp, launcher.MARKET_RECORD_SIZE_V3, magicOf("marketRecord"), { offset: 40, bytes: market })];
    return hits.map((h) => ({
      address: h.pubkey, record: launcher.parseMarketRecord(h.account.data),
      verdict: launcher.isOurMarket({ recordOwner: h.account.owner, recordData: h.account.data, market, launcherId: lp, canonicalCfgs: this.deployment.launcherCfgs }),
    }));
  }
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
