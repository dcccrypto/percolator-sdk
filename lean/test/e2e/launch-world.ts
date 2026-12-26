/**
 * The World with the add-on programs that are launched: Launcher, FeedRelay, PushFeed, RiskController (LEAN_ADDON_ELF_DIR), and the
 * InsuranceModule for the buffer pools. A node's Clock (0.4 s a slot) and account owners in program scans.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { address, lamports } from "@solana/kit";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { World, haveElfs, elf, U, PRICE } from "./world.js";
import { DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, companions, createProgramAccount, depositCollateral, deriveDexVault, fundingCfg, insInitPool, type CompanionDeployment } from "../../src/index.js";
import { derivePushFeed, initRootIxs, registerSource, setControl, setPush } from "../../src/companions/feedrelay.js";
import { initLauncher, registerFeed } from "../../src/companions/launcher.js";
import { deriveClosedDex, makeDexIxs } from "../../src/companions/risk.js"; // an operator's: not offered by the package
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { DEFAULT_PARAMS, initRoot, initSet, policyTagOf, post } from "../../src/companions/pushfeed.js";

const DIR = process.env.LEAN_ADDON_ELF_DIR ?? "", SO = { launcher: "launcher", feedRelay: "feed_relay", pushFeed: "push_feed", riskController: "risk_controller" } as const;
const have = (dir: string) => dir !== "" && haveElfs && existsSync(elf("insurance_module")) && Object.values(SO).every((n) => existsSync(join(dir, `${n}.so`)));
export const haveAddons = have(DIR);
/** the add-on programs of pools that take signed orders (a RiskController that makes cfg version 8): their own folder, so both kinds are tested in one run */
export const ORDERS_DIR = process.env.LEAN_ORDERS_ELF_DIR ?? "";
export const haveOrders = have(ORDERS_DIR);
const L = companions.launcher, F = companions.feedRelay, P = companions.pushFeed, R = companions.riskController;
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"), COOL = 150n, DELAY = 4_500n;

export interface Launched {
  kind: "verified" | "user"; kp: Keypair; market: PublicKey; id: bigint; creator: Keypair; record: PublicKey;
  relayCfg: PublicKey; relayPda: PublicKey; source: PublicKey; feedId: Buffer;
  /** the RiskController pool (none when the launch stopped before the relay) */ keys: companions.riskExit.PoolKeys;
}

export class LaunchWorld extends World {
  readonly addons: Record<keyof typeof SO, PublicKey>;
  readonly registrar = Keypair.generate(); readonly protocol = Keypair.generate(); readonly feedAdmin = Keypair.generate(); readonly pushers = [0, 1, 2].map(() => Keypair.generate());
  lcfg = Keypair.generate(); readonly registry = Keypair.generate(); readonly set = Keypair.generate();
  private readonly pyth = Keypair.generate().publicKey; private readonly receiver = Keypair.generate().publicKey;
  private readonly policy = Buffer.alloc(32, 7); private sources = 0;

  /** `start`: the slot and the unix second it begins at. `dir`: the folder with the add-on programs */
  constructor(private readonly start = { slot: 1_000n, time: 1_750_000_000n }, private readonly dir = DIR) {
    super();
    this.clock(start.slot);
    this.addons = Object.fromEntries(Object.entries(SO).map(([k, file]) => [k, this.load(join(dir, `${file}.so`))])) as Record<keyof typeof SO, PublicKey>;
    const { feedRelay, pushFeed } = this.addons, admin = this.admin.publicKey;
    for (const k of [this.registrar, this.protocol, this.feedAdmin, ...this.pushers]) this.fund(k.publicKey);
    this.send(initRootIxs(feedRelay, { authority: admin, registrar: this.registrar.publicKey, pythPushProg: this.pyth, ownerPyth: this.receiver }), [this.admin]).must();
    this.launcherCfg(this.registry);
    this.send([initRoot(pushFeed, { authority: admin, admin: this.feedAdmin.publicKey, guardian: this.feedAdmin.publicKey, pauser0: this.feedAdmin.publicKey, pauser1: this.protocol.publicKey, addDelaySlots: 216_000n })], [this.admin]).must();
    this.send([this.fresh(this.set, pushFeed, P.SET_SIZE), initSet(pushFeed, { set: this.set.publicKey, admin: this.feedAdmin.publicKey, params: DEFAULT_PARAMS, keys: this.pushers.map((k) => k.publicKey) })], [this.set, this.feedAdmin]).must();
    this.send([setPush(feedRelay, { registrar: this.registrar.publicKey, pushProg: pushFeed, pushSet: this.set.publicKey })], [this.registrar]).must();
    this.control();
  }
  /** FeedRelay c40 wants to know our RiskController, once; one from before has no such instruction */
  control() { return this.send([setControl(this.addons.feedRelay, { registrar: this.registrar.publicKey, control: this.addons.riskController })], [this.registrar]); }
  private launcherCfg(registry: Keypair, four = false) {
    const { launcher, feedRelay } = this.addons;
    this.send([this.fresh(this.lcfg, launcher, L.LAUNCHER_CFG_SIZE), this.fresh(registry, launcher, L.FEED_REGISTRY_SIZE), initLauncher(launcher, {
      cfg: this.lcfg.publicKey, percolator: this.programs.percolator, dex: this.dex.publicKey, protocolOwner: this.protocol.publicKey, insuranceModule: this.programs.insuranceModule,
      oracleAdapter: this.programs.oracleAdapter, protocolBps: 2000n, bufferBps: four ? 1600n : 1200n, ...(four && { liquidity: { bps: 4800n, riskController: this.addons.riskController } }), minTradeFeeBps: 10n, bufCooldown: COOL, bufDelay: DELAY, feedOwners: [this.receiver], authority: this.admin.publicKey, registry: registry.publicKey, feedRelay, pythPushProg: this.pyth,
    })], [this.lcfg, registry, this.admin]).must();
  }
  /** From here on the world's dex is the closed one, with a launcher cfg of its own: pools of users' markets that take signed orders are only allowed there. */
  private close() {
    const controller = this.addons.riskController, percolator = this.programs.percolator, mint = this.mint.publicKey, dex = deriveClosedDex(controller, percolator, mint);
    if (this.dex.publicKey.equals(dex)) return;
    this.send(makeDexIxs(controller, { percolator, mint, payer: this.payer.publicKey, tokenProgram: TOKEN_PROGRAM_ID, lamports: this.rent(DEX_SIZE) })).must();
    this.dex = { publicKey: dex }; this.vault = deriveDexVault(percolator, dex)[0]; this.lcfg = Keypair.generate(); this.launcherCfg(Keypair.generate());
  }
  /** launches from here on are under a config that splits the fee in four parts (Launcher of percolator-lean#101); records of before keep their three */
  fourParts() { this.close(); this.lcfg = Keypair.generate(); this.launcherCfg(Keypair.generate(), true); }
  /** an upgradeable program whose upgrade authority is `admin` */
  load(file: string) {
    const id = Keypair.generate().publicKey, at = (k: PublicKey) => address(k.toBase58());
    this.svm.addProgramFromFile(at(id), file);
    const pd = PublicKey.findProgramAddressSync([id.toBuffer()], LOADER)[0], d = this.data(pd);
    d[12] = 1; this.admin.publicKey.toBuffer().copy(d, 13);
    this.svm.setAccount({ address: at(pd), programAddress: at(LOADER), data: d, executable: false, lamports: lamports(this.lamportsOf(pd)), space: BigInt(d.length) });
    return id;
  }
  private clock(slot: bigint) { const c = this.svm.getClock(); c.slot = slot; c.unixTimestamp = this.start.time + ((slot - this.start.slot) * 2n) / 5n; this.svm.setClock(c); }
  override warp(slots: bigint) { this.clock(this.slot + slots); }
  get time() { return this.svm.getClock().unixTimestamp; }
  rent(n: number) { return Number(this.svm.minimumBalanceForRentExemption(BigInt(n))); }
  fresh(k: Keypair, programId: PublicKey, space: number) { return createProgramAccount({ payer: this.payer.publicKey, account: k.publicKey, programId, space, lamports: this.rent(space) }); }
  override connection(): Connection {
    const c = super.connection(), info = c.getAccountInfo, many = async (keys: PublicKey[]) => Promise.all(keys.map(async (k) => {
      if (!k.equals(SYSVAR_CLOCK_PUBKEY)) return info(k);
      const data = Buffer.alloc(40); data.writeBigUInt64LE(this.slot, 0); data.writeBigInt64LE(this.time, 32);
      return { data, owner: PublicKey.default, lamports: 1, executable: false };
    }));
    const scan = c.getProgramAccounts as unknown as (p: PublicKey, o: unknown) => Promise<{ pubkey: PublicKey; account: object }[]>;
    return Object.assign(c, {
      getAccountInfo: async (k: PublicKey) => (await many([k]))[0], getMultipleAccountsInfo: many,
      getProgramAccounts: async (p: PublicKey, o: unknown) => (await scan(p, o)).map((r) => ({ ...r, account: { ...r.account, owner: p } })),
    });
  }
  /** the program that owns the Pyth price accounts here */
  get sourceOwner() { return this.receiver; }
  launchDeployment(): CompanionDeployment { return { programs: this.addons, launcherCfgs: [this.lcfg.publicKey] }; }

  // ------------------------------------------------------------ prices
  /** the source gets a price now (Pyth account, or all three pushers) */
  post(x: Pick<Launched, "kind" | "source" | "feedId">, price: bigint) {
    if (x.kind === "verified") {
      const b = Buffer.alloc(134); b.writeBigUInt64LE(0xcdf47e9d6323f122n, 0); b[40] = 1; x.feedId.copy(b, 41);
      b.writeBigInt64LE(price, 73); b.writeInt32LE(-6, 89); b.writeBigInt64LE(this.time, 93); b.writeBigUInt64LE(this.slot, 125);
      return this.setData(x.source, this.receiver, b);
    }
    this.send(this.pushers.map((k, i) => post(this.addons.pushFeed, { pusher: k.publicKey, set: this.set.publicKey, keyIdx: i, entries: [{ feed: x.source, price, conf: 0n, pubTime: this.time, policyTag: policyTagOf(this.policy) }] })), this.pushers).must();
  }
  crankIx(x: Launched): TransactionInstruction { return F.crank(this.addons.feedRelay, { cfg: x.relayCfg, market: x.market, source: x.source, relayPda: x.relayPda, percolator: this.programs.percolator, pool: x.keys }); }
  crank(x: Launched) { return this.send([this.crankIx(x)]); }
  /** `slots` pass, the source posts, somebody cranks */
  tick(x: Launched, price: bigint, slots = 2n) { this.warp(slots); this.post(x, price); this.crank(x).must(); }
  mark(x: Launched) { return this.market(x.market).markPrice; }

  // ------------------------------------------------------------ markets
  /** a market on a Pyth feed: launched, relayed, activated, with its creator's pool */
  verified(money = 50_000n * U): Launched {
    const feedId = createHash("sha256").update(`feed ${this.sources}`).digest(), [source, bump] = derivePushFeed(this.pyth, 0, feedId), idx = this.sources++;
    this.post({ kind: "verified", source, feedId }, PRICE);
    this.send([registerSource(this.addons.feedRelay, { registrar: this.registrar.publicKey, source, sourceType: F.SOURCE_PYTH_V2, shard: 0, bump })], [this.registrar]).must();
    this.send([registerFeed(this.addons.launcher, { cfg: this.lcfg.publicKey, registry: this.registry.publicKey, protocolOwner: this.protocol.publicKey, feed: source, feedType: 1, shard: 0, bump })], [this.protocol]).must();
    const x = this.launch("verified", source, feedId, { imBps: 1000n, mmBps: 500n, maxMoveBps: 6n, maxStaleness: 600n, maxOi: 1_000_000n * U, fundingCfg: fundingCfg(5n) },
      { sourceType: F.SOURCE_PYTH_V2, mode: 1, maxSourceAge: 60n, maxConfBps: 200n, feedId, ewmaAlphaBps: 5000n, ewmaMaxDevBps: 200n, multBps: 10_000n, minFundDt: 10n, rootIdx: idx });
    this.send([L.activate(this.addons.launcher, { cfg: this.lcfg.publicKey, record: x.record, market: x.market, adapterCfg: x.relayCfg, bufPool: L.deriveBufferPool(this.programs.insuranceModule, x.market, COOL, DELAY)[0], registry: this.registry.publicKey, legs: [{ feed: source, idx: this.registryIdx(source) }] })]).must();
    return this.pool(x, money, { spreadBps: 20n, lLaunch: 300n, lev: [500n, 700n, 1000n] });
  }
  /** a market on a PushFeed feed, with its creator's pool. `relay: false`: stopped after LaunchMarket */
  userMarket(o: { money?: bigint; capUsd?: bigint; relay?: boolean } = {}): Launched {
    if (this.dir === ORDERS_DIR) this.close();
    const feed = Keypair.generate(), capUsd = o.capUsd ?? 1_000_000n * U, pf = this.addons.pushFeed, set = this.set.publicKey;
    this.send([this.fresh(feed, pf, P.FEED_SIZE), P.initFeed(pf, { feed: feed.publicKey, set, admin: this.feedAdmin.publicKey, unitExp: 0, policyHash: this.policy, capUsd })], [feed, this.feedAdmin]).must();
    this.warp(1n); this.post({ kind: "user", source: feed.publicKey, feedId: set.toBuffer() }, PRICE);
    const x = this.launch("user", feed.publicKey, set.toBuffer(), { imBps: 2000n, mmBps: 1000n, maxMoveBps: 90n, maxStaleness: 4500n, maxOi: F.userMaxOi(capUsd, PRICE) },
      o.relay === false ? null : { ...F.USER_MARKET.relay, feedId: set.toBuffer(), multBps: 10_000n, minFundDt: 25n, rootIdx: 0 });
    return o.relay === false ? x : this.pool(x, o.money ?? 50_000n * U, { spreadBps: 100n, lLaunch: 200n, lev: [300n, 400n, 500n] });
  }
  private registryIdx(source: PublicKey) { return L.registryIndex(this.data(this.registry.publicKey), source); }
  private launch(kind: Launched["kind"], source: PublicKey, feedId: Buffer, terms: Pick<companions.launcher.LaunchParams, "imBps" | "mmBps" | "maxMoveBps" | "maxStaleness" | "maxOi" | "fundingCfg">, relay: companions.feedRelay.InitRelayParams | null): Launched {
    const [kp, record, rcfg, creator] = [0, 1, 2, 3].map(() => Keypair.generate()), { launcher, feedRelay } = this.addons, percolator = this.programs.percolator, market = kp.publicKey;
    this.fund(creator.publicKey);
    const [relayPda, oracleBump] = F.deriveRelayPda(feedRelay, rcfg.publicKey), [splitPda, bump] = L.deriveSplitPda(launcher, record.publicKey), [bufPool, bufBump] = L.deriveBufferPool(this.programs.insuranceModule, market, COOL, DELAY);
    this.send([this.fresh(record, launcher, L.MARKET_RECORD_SIZE), this.fresh(kp, percolator, MARKET_SIZE), L.launchMarket(launcher, {
      cfg: this.lcfg.publicKey, record: record.publicKey, creator: creator.publicKey, percolator, dex: this.dex.publicKey, market, mint: this.mint.publicKey, oracleAuth: relayPda, splitPda, bump, bufBump,
      oracleCfg: rcfg.publicKey, oracleBump, oracleClass: 1, params: { ...terms, liqFeeBps: 50n, tradeFeeBps: 10n, minMm: 1000n, bufferAuth: bufPool },
    })], [record, kp, creator]).must();
    const x = { kind, kp, market, id: this.market(market).marketId, creator, record: record.publicKey, relayCfg: rcfg.publicKey, relayPda, source, feedId, keys: undefined as never };
    if (!relay) return x;
    this.send([
      insInitPool(this.programs.insuranceModule, { payer: this.payer.publicKey, market, dex: this.dex.publicKey, quoteMint: this.mint.publicKey, percolatorProgram: percolator, cooldownSlots: COOL, withdrawDelaySlots: DELAY, poolKind: 1 }),
      this.fresh(rcfg, feedRelay, F.RELAY_CFG_SIZE), F.initRelay(feedRelay, { cfg: rcfg.publicKey, percolator, source, guardian: (kind === "user" ? this.registrar : this.protocol).publicKey, feedOrMarket: market, params: relay }),
    ], [rcfg]).must();
    this.tick(x, PRICE);
    return x;
  }
  private pool(x: Launched, money: bigint, d: Pick<companions.riskController.Dials, "spreadBps" | "lLaunch" | "lev">): Launched {
    const program = this.addons.riskController, percolator = this.programs.percolator, creator = x.creator.publicKey, lp = Keypair.generate();
    const [cfg] = R.deriveRiskCfg(program, x.market, creator), [rcPda, bump] = R.deriveRcPda(program, cfg);
    const dials = { ...d, lambdaBps: 10_000n, kinkBps: 5000n, utilMaxBps: 100n, thr: [5000n * U, 20_000n * U, 100_000n * U] as [bigint, bigint, bigint], epochSlots: 100n, minAgeSlots: 0n, reportTtl: 216_000n, nFloorAtoms: 200n * U, venueMode: 0, attMaxTier: 1, riskAuth: creator, lpAuth: creator, riskKey: creator };
    this.send([
      ...R.prepareCfgIxs(program, { market: x.market, creator, payer: this.payer.publicKey, lamports: this.rent(R.RC_CFG_SIZE) }),
      this.fresh(lp, percolator, PORTFOLIO_SIZE), R.initRisk(program, { cfg, payer: creator, percolator, dex: this.dex.publicKey, market: x.market, lpPortfolio: lp.publicKey, rcPda, bump, dials, launcherRecord: x.record }),
    ], [x.creator, lp]).must();
    if (money > 0n) this.send([depositCollateral(percolator, { dex: this.dex.publicKey, mint: this.mint.publicKey, vault: this.vault, portfolio: lp.publicKey, depositor: creator, sourceToken: this.tokenAccount(creator, money), amount: money })], [x.creator]).must();
    return { ...x, keys: { program, cfg, percolator, dex: this.dex.publicKey, market: x.market, lpPortfolio: lp.publicKey, rcPda, feedProof: { relayCfg: x.relayCfg, feed: x.source } } };
  }
}
