// Integration: launcher + stake through @percolator/lean against a live local validator that runs Toly's deployed stack AND our launcher
// ELF (scripts/companions-capture/it-launcher.sh deploys both, then runs this file). Skipped unless LEAN_IT_RPC / LEAN_IT_MANIFEST /
// LEAN_IT_FUNDER / LEAN_IT_LAUNCHER are set. Flow, every instruction built by the package: InitLauncher (signed by the program's upgrade
// authority = the funder) -> LaunchMarket (Core CreateMarket by CPI) -> Toly's adapter init + IM InitPool -> Activate -> read the record back
// through CompanionClient (isOurMarket verdict) -> a staker deposits into the market's buffer pool and reads its position -> refusals decode.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import {
  LeanClient, CompanionClient, companions, deploymentFromManifest, companionDeploymentFromJson, sendIxs, customErrorCode, describeError, classifyCompanionInstruction,
  decodeCompanionAccount, deriveInsPool, deriveOracleAuth, adapterInit, parseMarket, parseInsPool, MARKET_SIZE, ADAPTER_CFG_SIZE,
} from "../../src/index.js";

const RPC = process.env.LEAN_IT_RPC, MANIFEST = process.env.LEAN_IT_MANIFEST, FUNDER = process.env.LEAN_IT_FUNDER, LAUNCHER = process.env.LEAN_IT_LAUNCHER;
const enabled = !!(RPC && MANIFEST && FUNDER && LAUNCHER);
const { launcher: L } = companions;
const BUF_COOLDOWN = 0n, BUF_DELAY = 300n;

describe.skipIf(!enabled)("integration: launcher + stake through @percolator/lean (local surfpool, d8dee78 stack + our launcher ELF)", () => {
  let conn: Connection, lean: LeanClient, cc: CompanionClient, funder: Keypair;
  const creator = Keypair.generate(), protocolOwner = Keypair.generate(), staker = Keypair.generate();
  const cfg = Keypair.generate(), rec = Keypair.generate(), mkt = Keypair.generate(), adp = Keypair.generate();
  let lp: PublicKey, dex: PublicKey, mint: PublicKey, tolyAdapterCfg: PublicKey, feed: PublicKey, feedOwner: PublicKey, feedType: number, feedId: Buffer;
  const send = (ixs: TransactionInstruction[], extra: Keypair[] = []) => sendIxs(conn, funder, ixs, extra);
  const refusedWith = async (ixs: TransactionInstruction[], extra: Keypair[] = []) => { try { await send(ixs, extra); } catch (e) { return customErrorCode(e); } return "landed" as const; };
  const newAcct = async (kp: Keypair, size: number, owner: PublicKey, payer: PublicKey = funder.publicKey) =>
    SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(size), space: size, programId: owner });

  beforeAll(async () => {
    conn = new Connection(RPC!, "confirmed");
    funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(FUNDER!, "utf8"))));
    const man = JSON.parse(readFileSync(MANIFEST!, "utf8"));
    lean = new LeanClient(conn, deploymentFromManifest(man));
    lp = new PublicKey(LAUNCHER!);
    cc = new CompanionClient(conn, companionDeploymentFromJson({ launcher: LAUNCHER!, launcherCfgs: [cfg.publicKey.toBase58()] }));
    dex = lean.deployment.dex; mint = lean.deployment.quoteMint;
    tolyAdapterCfg = lean.deployment.markets.BTC.adapterCfg;
    const tb = Buffer.from((await conn.getAccountInfo(tolyAdapterCfg, "confirmed"))!.data); // the feed Toly's own BTC market uses
    feedType = tb[5]; feed = new PublicKey(tb.subarray(72, 104)); feedOwner = new PublicKey(tb.subarray(128, 160)); feedId = Buffer.from(tb.subarray(160, 192));
    await send([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: staker.publicKey, lamports: LAMPORTS_PER_SOL / 2 })]);
  });

  it("the deployed launcher program is the one the test was given and is not Toly's", () => {
    expect(lp.equals(lean.programs.percolator)).toBe(false);
    expect(cc.programs.launcher!.equals(lp)).toBe(true);
  });

  it("InitLauncher (upgrade authority signs): cfg decodes through decodeCompanionAccount with the owner check", async () => {
    const ix = cc.launcher.initLauncher({
      cfg: cfg.publicKey, percolator: lean.programs.percolator, dex, protocolOwner: protocolOwner.publicKey, insuranceModule: lean.programs.insuranceModule,
      oracleAdapter: lean.programs.oracleAdapter, percolatorVault: lean.programs.percolatorVault, protocolBps: 2000n, bufferBps: 1200n, lpBps: 3200n,
      minTradeFeeBps: 5n, bufCooldown: BUF_COOLDOWN, bufDelay: BUF_DELAY, feedOwners: [feedOwner], authority: funder.publicKey, minLpLockup: 150n,
    });
    expect(classifyCompanionInstruction(ix, cc.programs)).toEqual({ companion: "launcher", op: 0, name: "InitLauncher" });
    await send([await newAcct(cfg, L.LAUNCHER_CFG_SIZE, lp), ix], [cfg]);
    const info = (await conn.getAccountInfo(cfg.publicKey, "confirmed"))!;
    const d = decodeCompanionAccount(info.data, { owner: info.owner, programs: cc.programs });
    expect(d?.kind).toBe("launcherCfg");
    const c = await cc.getLauncherCfg(cfg.publicKey);
    expect(c).toMatchObject({ version: 5, protocolBps: 2000n, bufferBps: 1200n, lpBps: 3200n, minLpLockup: 150n });
    expect(c.protocolOwner.equals(protocolOwner.publicKey)).toBe(true);
  });

  it("a stranger cannot create a launcher cfg: refused 919 (notAuthorized), named by describeError", async () => {
    const bad = Keypair.generate();
    const ix = cc.launcher.initLauncher({
      cfg: bad.publicKey, percolator: lean.programs.percolator, dex, protocolOwner: Keypair.generate().publicKey, insuranceModule: lean.programs.insuranceModule,
      oracleAdapter: lean.programs.oracleAdapter, percolatorVault: lean.programs.percolatorVault, protocolBps: 2000n, bufferBps: 1200n, lpBps: 3200n,
      minTradeFeeBps: 5n, bufCooldown: BUF_COOLDOWN, bufDelay: BUF_DELAY, feedOwners: [feedOwner], authority: staker.publicKey, minLpLockup: 150n,
    });
    const code = await refusedWith([await newAcct(bad, L.LAUNCHER_CFG_SIZE, lp), ix], [bad, staker]); // a stranger signs as the authority; the funder only pays
    expect(code).toBe(L.LERR.notAuthorized);
    expect(describeError(code as number)).toBe("launcher.notAuthorized");
  });

  it("LaunchMarket -> adapter init + IM InitPool -> Activate: the record is verified and isOurMarket agrees", async () => {
    const [split, bump] = L.deriveSplitPda(lp, rec.publicKey);
    const [bufPool, bufBump] = deriveInsPool(lean.programs.insuranceModule, mkt.publicKey, BUF_COOLDOWN, BUF_DELAY, 1);
    const [oracleAuth, oracleBump] = deriveOracleAuth(lean.programs.oracleAdapter, adp.publicKey);
    const launch = cc.launcher.launchMarket({
      cfg: cfg.publicKey, record: rec.publicKey, creator: creator.publicKey, percolator: lean.programs.percolator, dex, market: mkt.publicKey, mint, oracleAuth, splitPda: split,
      bump, bufBump, oracleCfg: adp.publicKey, oracleBump, oracleClass: 0,
      params: { initPrice: 100_000_000n, imBps: 1000n, mmBps: 500n, liqFeeBps: 50n, tradeFeeBps: 10n, maxMoveBps: 50n, maxOi: 10_000_000_000n, maxStaleness: 9000n, minMm: 1000n, bufferAuth: bufPool },
    });
    await send([await newAcct(rec, L.MARKET_RECORD_SIZE, lp), await newAcct(mkt, MARKET_SIZE, lean.programs.percolator), launch], [rec, mkt, creator]);
    const m = parseMarket(Buffer.from((await conn.getAccountInfo(mkt.publicKey, "confirmed"))!.data));
    expect(m.rewardRecipient.equals(split)).toBe(true);
    expect(m.bufferAuth!.equals(bufPool)).toBe(true);
    expect(m.oracleAuth.equals(oracleAuth)).toBe(true);
    // the record exists but is NOT verified until Activate
    const before = await cc.findMarketRecord(mkt.publicKey);
    expect(before).toHaveLength(1);
    expect(before[0].record.verified).toBe(0);
    expect(before[0].verdict).toEqual({ ours: true, verified: false });

    const adapter = [await newAcct(adp, ADAPTER_CFG_SIZE, lean.programs.oracleAdapter),
      adapterInit(lean.programs.oracleAdapter, { cfg: adp.publicKey, payer: funder.publicKey, percolator: lean.programs.percolator, market: mkt.publicKey, feed, feedType, maxFeedAge: 9000n, maxConfBps: 500n, fundingBpsPerStep: 0n, feedId })];
    await send(adapter, [adp]);
    const sc = cc.stakeCfg(lean.deployment, await lean.vaultAccounts(), { cooldown: BUF_COOLDOWN, delay: BUF_DELAY });
    await send([companions.stake.stakeInitPool(sc, { payer: funder.publicKey, market: mkt.publicKey })]);
    expect(parseInsPool(Buffer.from((await conn.getAccountInfo(bufPool, "confirmed"))!.data)).poolKind).toBe(1);

    const act = cc.launcher.activate({ cfg: cfg.publicKey, record: rec.publicKey, market: mkt.publicKey, adapterCfg: adp.publicKey, bufPool });
    await send([act]);
    const [after] = await cc.findMarketRecord(mkt.publicKey);
    expect(after.record.verified).toBe(1);
    expect(after.record.creator.equals(creator.publicKey)).toBe(true);
    expect(after.verdict).toEqual({ ours: true, verified: true });
    expect((await cc.getLauncherCfg(cfg.publicKey)).marketCount).toBe(1n);
    // a second Activate is refused with the named launcher error
    const again = await refusedWith([act]);
    expect(again).toBe(L.LERR.alreadyActive);
    expect(describeError(again as number)).toBe("launcher.alreadyActive");
    // the same record judged against a different canonical-cfg list is NOT ours
    const other = new CompanionClient(conn, companionDeploymentFromJson({ launcher: LAUNCHER!, launcherCfgs: [Keypair.generate().publicKey.toBase58()] }));
    expect((await other.findMarketRecord(mkt.publicKey))[0].verdict.ours).toBe(false);
  });

  it("stake: deposit into the launcher market's buffer pool (Toly's IM, unmodified), read the staker view, request + cancel an exit", async () => {
    const sc = cc.stakeCfg(lean.deployment, await lean.vaultAccounts(), { cooldown: BUF_COOLDOWN, delay: BUF_DELAY });
    const ata = (await getOrCreateAssociatedTokenAccount(conn, funder, mint, staker.publicKey)).address;
    await mintTo(conn, funder, mint, ata, funder, 60_000_000n);
    const receipt = Keypair.generate();
    const dep = companions.stake.stake(sc, { market: mkt.publicKey, receipt: receipt.publicKey, owner: staker.publicKey, sourceToken: ata, amount: 50_000_000n, freshReceipt: true });
    await sendIxs(conn, staker, [await newAcct(receipt, 136, lean.programs.insuranceModule, staker.publicKey), dep], [receipt]);
    const view = await cc.readStake(sc, mkt.publicKey, receipt.publicKey);
    expect(view.buffer).toBe(50_000_000n);
    expect(view.cash).toBeGreaterThan(49_000_000n);   // minus the pool's dead shares
    expect(view.cash).toBeLessThanOrEqual(50_000_000n);
    expect(view.queuedPayout).toBeNull();
    const req = companions.stake.requestUnstake(sc, { market: mkt.publicKey, receipt: receipt.publicKey, owner: staker.publicKey, shares: view.receipt.shares / 2n });
    await sendIxs(conn, staker, [req]);
    const queued = await cc.readStake(sc, mkt.publicKey, receipt.publicKey);
    expect(queued.queuedPayout).not.toBeNull();
    // the exit delay (300 slots) has not elapsed: Withdraw is refused by Toly's module (code in his table)
    const code = await (async () => { try { await sendIxs(conn, staker, [companions.stake.unstake(sc, { market: mkt.publicKey, receipt: receipt.publicKey, owner: staker.publicKey, destToken: ata, burnShares: queued.receipt.pendingWithdrawShares })]); return "landed" as const; } catch (e) { return customErrorCode(e); } })();
    expect(code).not.toBe("landed");
    expect(typeof code).toBe("number");
    expect(describeError(code as number)).not.toMatch(/^custom:/);
    await sendIxs(conn, staker, [companions.stake.cancelUnstake(sc, { receipt: receipt.publicKey, owner: staker.publicKey })]);
    expect((await cc.readStake(sc, mkt.publicKey, receipt.publicKey)).queuedPayout).toBeNull();
  });
});
