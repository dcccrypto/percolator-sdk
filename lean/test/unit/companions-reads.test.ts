import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { CompanionClient, companionDeploymentFromJson, companions } from "../../src/index.js";
import { fixtureIsStale, loadCompanionFixture, CompanionFixtureConnection } from "../helpers/companions.js";

const entries = (n: Parameters<typeof loadCompanionFixture>[0]) => { const fx = loadCompanionFixture(n); return { fx, rows: Object.entries(fx.accounts).map(([addr, a]) => ({ addr, owner: a.owner, b: Buffer.from(a.data, "base64") })) }; };

describe("CompanionClient reads (fixture-backed Connection, accounts captured from the e2e runs)", () => {
  // the isOurMarket r13 matrix is in companions-find-market.test.ts
  it.skipIf(fixtureIsStale("launcher"))("launcher: findMarketRecord returns the record of a market with the isOurMarket verdict against the canonical cfg", async () => {
    const { fx, rows } = entries("launcher");
    const lp = fx.programs.launcher;
    const rec = rows.find((r) => r.owner === lp && r.b.length === companions.launcher.MARKET_RECORD_SIZE && r.b[5] === 1)!; // verified record
    expect(rec).toBeDefined();
    const parsed = companions.launcher.parseMarketRecord(rec.b);
    const mk = (cfgs: string[]) => new CompanionClient(new CompanionFixtureConnection(fx).asConnection(), companionDeploymentFromJson({ launcher: lp, launcherCfgs: cfgs }));
    const ours = await mk([parsed.cfg.toBase58()]).findMarketRecord(parsed.market);
    expect(ours).toHaveLength(1);
    expect(ours[0].address.toBase58()).toBe(rec.addr);
    // v10 isOurMarket also needs the market, the oracle cfg, the live legs and the Clock. The fixture holds only companion-owned accounts: the launcher's FeedRegistry is in it, but the market, the oracle cfg (Toly's accounts) and the Clock sysvar are not, so the verdict fails closed with that reason
    // (the full matrix, with every input present, is companions-find-market.test.ts)
    expect(ours[0].verdict).toMatchObject({ launchedByUs: true, verified: true, ours: false, listable: false });
    expect(ours[0].verdict.why).toMatch(/registry or oracle cfg not supplied/);
    const foreign = await mk([PublicKey.default.toBase58()]).findMarketRecord(parsed.market);
    expect(foreign[0].verdict.ours).toBe(false);
    expect(foreign[0].verdict.launchedByUs).toBe(false);
    expect(foreign[0].verdict.why).toMatch(/canonical/);
    expect(await mk([]).findMarketRecord(PublicKey.default)).toEqual([]);
  });
  it("launcher: getLauncherCfg decodes the cfg and refuses an account of another kind", async () => {
    const { fx, rows } = entries("launcher");
    const lp = fx.programs.launcher;
    const cfg = rows.find((r) => r.owner === lp && r.b.length === companions.launcher.LAUNCHER_CFG_SIZE_V7)!, rec = rows.find((r) => r.owner === lp && r.b.length === companions.launcher.MARKET_RECORD_SIZE)!;
    const c = new CompanionClient(new CompanionFixtureConnection(fx).asConnection(), companionDeploymentFromJson({ launcher: lp }));
    const d = await c.getLauncherCfg(new PublicKey(cfg.addr));
    expect(d.version).toBe(companions.launcher.LAUNCHER_VERSION);
    expect(d.protocolBps + d.bufferBps + d.lpBps).toBeLessThanOrEqual(10_000n);
    await expect(c.getLauncherCfg(new PublicKey(rec.addr))).rejects.toThrow(/not a launcherCfg.*it is marketRecord/);
    await expect(c.getLauncherCfg(PublicKey.default)).rejects.toThrow(/not a launcherCfg/);
  });
  it("betaGate: getGateCfg + the creator permit PDA lookup", async () => {
    const { fx, rows } = entries("betagate");
    const gp = fx.programs.betagate;
    const cfg = rows.find((r) => r.owner === gp && r.b.length === 192)!, permit = rows.find((r) => r.owner === gp && r.b.length === 96)!;
    const pd = companions.betaGate.parsePermit(permit.b);
    const c = new CompanionClient(new CompanionFixtureConnection(fx).asConnection(), companionDeploymentFromJson({ betaGate: gp, gateCfg: cfg.addr }));
    const g = await c.getGateCfg();
    expect(g.caps.maxOiCap).toBeGreaterThan(0n);
    const got = await c.getPermit(pd.creator);
    expect(got.address.toBase58()).toBe(permit.addr);
    expect(got.permit?.creator.toBase58()).toBe(pd.creator.toBase58());
    expect((await c.getPermit(PublicKey.default)).permit).toBeNull();
  });
  it("positionCustody: findCustodyRecords by Core portfolio", async () => {
    const { fx, rows } = entries("custody");
    const cp = fx.programs.custody;
    const rec = rows.find((r) => r.owner === cp && r.b.length === 144 && r.b.subarray(0, 4).toString("latin1") === "PCUS")!;
    const parsed = companions.positionCustody.parseCustodyRec(rec.b);
    const c = new CompanionClient(new CompanionFixtureConnection(fx).asConnection(), companionDeploymentFromJson({ positionCustody: cp }));
    const hits = await c.findCustodyRecords(parsed.portfolio);
    expect(hits.map((h) => h.address.toBase58())).toContain(rec.addr);
    expect(await c.findCustodyRecords(PublicKey.default)).toEqual([]);
  });
  it("riskController / longTailVault / earnTranche / bufferTranche: typed cfg reads", async () => {
    for (const [fxName, key, size, getter] of [["risk", "riskController", companions.riskController.RC_CFG_SIZE, "getRiskCfg"], ["ltv", "longTailVault", 320, "getLtvCfg"], ["earn", "earnTranche", companions.earnTranche.TRANCHE_CFG_SIZE, "getEarnTrancheCfg"], ["btranche", "bufferTranche", companions.bufferTranche.BT_CFG_SIZE, "getBufferTrancheCfg"]] as const) {
      if (fixtureIsStale(fxName)) continue; // stale fixture: old cfg layout
      const { fx, rows } = entries(fxName);
      const prog = fx.programs[fxName === "earn" ? "tranche" : fxName]; const r = rows.find((x) => x.owner === prog && x.b.length === size)!;
      expect(r, fxName).toBeDefined();
      const c = new CompanionClient(new CompanionFixtureConnection(fx).asConnection(), companionDeploymentFromJson({ [key]: prog }));
      const d: any = await (c as any)[getter](new PublicKey(r.addr));
      expect(d.percolator ?? d.percProg, fxName).toBeInstanceOf(PublicKey);
    }
  });
});
