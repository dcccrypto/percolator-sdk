import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, type Connection } from "@solana/web3.js";
import { CompanionClient, companionDeploymentFromJson, companions } from "../../src/index.js";
import { CompanionFixtureConnection } from "../helpers/companions.js";

/**
 * findMarketRecord against synthetic accounts for the v10 r13 isOurMarket: one happy world, then one mutation per fail-closed clause.
 * Account layouts are written at the offsets the vendored launcher.ts reads (record, cfg, FeedRegistry, adapter cfg, Core market, Pyth V2 leg, Clock).
 */
const k = () => Keypair.generate().publicKey;
const { launcher } = companions;
type Acct = { owner: PublicKey; data: Buffer };

const NOW_TS = 1_700_000_000n, SLOT = 5_000_000n;

function world() {
  const lp = k(), percolator = k(), dex = k(), oracleAdapter = k(), pythOwner = k(), market = k(), feed = k();
  const cfg = k(), registry = k(), adapterCfg = k(), record = k();
  // adapter bump: the first bump for which PDA["orac", adapterCfg, bump] of the adapter program exists
  let oracleBump = 255, oracleAuth: PublicKey | null = null;
  for (; oracleBump >= 0; oracleBump--) { try { oracleAuth = PublicKey.createProgramAddressSync([Buffer.from("orac"), adapterCfg.toBuffer(), Buffer.from([oracleBump])], oracleAdapter); break; } catch { /* next */ } }
  const cfgData = Buffer.alloc(launcher.LAUNCHER_CFG_SIZE_V7); cfgData.writeUInt32LE(0x46434c50, 0); cfgData[4] = launcher.LAUNCHER_VERSION;
  percolator.toBuffer().copy(cfgData, 8); dex.toBuffer().copy(cfgData, 40); oracleAdapter.toBuffer().copy(cfgData, 168); registry.toBuffer().copy(cfgData, 472);
  const rec = Buffer.alloc(launcher.MARKET_RECORD_SIZE); rec.writeUInt32LE(0x524d4c50, 0); rec[5] = 1; rec[6] = 0; rec[7] = oracleBump;
  cfg.toBuffer().copy(rec, 8); market.toBuffer().copy(rec, 40); rec.writeBigUInt64LE(42n, 104); adapterCfg.toBuffer().copy(rec, 176);
  const reg = Buffer.alloc(launcher.FEED_REGISTRY_SIZE); reg.writeUInt32LE(0x52464c50, 0); reg[4] = 1; reg.writeBigUInt64LE(1n, 8); cfg.toBuffer().copy(reg, 16);
  feed.toBuffer().copy(reg, 64); pythOwner.toBuffer().copy(reg, 96); reg[64 + 160] = launcher.FEED_TYPE.pyth; reg[64 + 161] = 1;
  const oc = Buffer.alloc(312); oc[5] = launcher.FEED_TYPE.pyth; oc[7] = 0; feed.toBuffer().copy(oc, 72); oc.writeBigUInt64LE(60n, 104); oc.writeBigUInt64LE(200n, 112); pythOwner.toBuffer().copy(oc, 128);
  const mk = Buffer.alloc(464); mk.writeUInt32LE(0x50544b4d, 0); mk[4] = 0; mk.writeBigUInt64LE(42n, 8); dex.toBuffer().copy(mk, 16); oracleAuth!.toBuffer().copy(mk, 48);
  mk.writeBigUInt64LE(1_000_000n, 80); mk.writeBigUInt64LE(SLOT - 10n, 88); mk.writeBigUInt64LE(100n, 160);
  const f = Buffer.alloc(134); f.writeBigUInt64LE(0xcdf47e9d6323f122n, 0); f[40] = 1; f.writeBigInt64LE(100_000_000n, 73); f.writeBigUInt64LE(10_000n, 81); f.writeInt32LE(-8, 89);
  f.writeBigInt64LE(NOW_TS - 5n, 93); f.writeBigUInt64LE(SLOT - 1n, 125);          // price 1.000000 (E6), conf 0.0001, published 5 s ago
  const clock = Buffer.alloc(40); clock.writeBigUInt64LE(SLOT, 0); clock.writeBigInt64LE(NOW_TS, 32);
  const accounts: Record<string, Acct> = {
    [record.toBase58()]: { owner: lp, data: rec }, [cfg.toBase58()]: { owner: lp, data: cfgData }, [registry.toBase58()]: { owner: lp, data: reg },
    [adapterCfg.toBase58()]: { owner: oracleAdapter, data: oc }, [market.toBase58()]: { owner: percolator, data: mk },
    [feed.toBase58()]: { owner: pythOwner, data: f }, [SYSVAR_CLOCK_PUBKEY.toBase58()]: { owner: k(), data: clock },
  };
  return { lp, percolator, dex, oracleAdapter, pythOwner, market, feed, cfg, registry, adapterCfg, record, accounts, rec, cfgData, reg, oc, mk, f, clock };
}
type World = ReturnType<typeof world>;

/** a Connection over `accounts` that counts getAccountInfo calls per address */
function connOf(accounts: Record<string, Acct>) {
  const calls: string[] = [];
  const fx = { accounts: Object.fromEntries(Object.entries(accounts).map(([a, v]) => [a, { owner: v.owner.toBase58(), data: v.data.toString("base64") }])) } as never;
  const base = new CompanionFixtureConnection(fx);
  const conn = Object.assign(Object.create(base), { async getAccountInfo(a: PublicKey) { calls.push(a.toBase58()); return base.getAccountInfo(a); } }) as Connection;
  return { conn, calls };
}
const run = async (w: World, mutate: (a: Record<string, Acct>, w: World) => void = () => {}, cfgs: PublicKey[] = [w.cfg]) => {
  const accounts = Object.fromEntries(Object.entries(w.accounts).map(([a, v]) => [a, { owner: v.owner, data: Buffer.from(v.data) }]));
  mutate(accounts, w);
  const { conn, calls } = connOf(accounts);
  const client = new CompanionClient(conn, companionDeploymentFromJson({ launcher: w.lp.toBase58(), launcherCfgs: cfgs.map((c) => c.toBase58()) }));
  const hits = await client.findMarketRecord(w.market);
  return { hits, calls };
};
const key = (x: PublicKey) => x.toBase58();

describe("findMarketRecord (launcher v10 r13 isOurMarket)", () => {
  it("a verified record whose cfg, registry, oracle cfg, market, leg and clock all check out is ours / listable", async () => {
    const w = world();
    const { hits } = await run(w);
    expect(hits).toHaveLength(1);
    expect(hits[0].address.toBase58()).toBe(w.record.toBase58());
    expect(hits[0].record.marketId).toBe(42n);
    expect(hits[0].verdict).toEqual({ ours: true, launchedByUs: true, verified: true, listable: true });
  });
  it("the Core market is read with ONE getAccountInfo (data and owner of the same response)", async () => {
    const w = world();
    const { calls } = await run(w);
    expect(calls.filter((c) => c === key(w.market))).toHaveLength(1);
  });
  it("no record for another market -> []", async () => {
    const w = world();
    const { conn } = connOf(w.accounts);
    const c = new CompanionClient(conn, companionDeploymentFromJson({ launcher: w.lp.toBase58(), launcherCfgs: [w.cfg.toBase58()] }));
    expect(await c.findMarketRecord(k())).toEqual([]);
  });
  const why = async (mutate: (a: Record<string, Acct>, w: World) => void, cfgs?: (w: World) => PublicKey[]) => {
    const w = world(); const { hits } = await run(w, mutate, cfgs?.(w)); expect(hits).toHaveLength(1);
    expect(hits[0].verdict.ours).toBe(false); expect(hits[0].verdict.listable).toBe(false); return hits[0].verdict.why ?? "";
  };
  it("fail closed: cfg is not a canonical launcher cfg", async () => { expect(await why(() => {}, () => [k()])).toMatch(/not a canonical launcher cfg/); });
  it("fail closed: the record is not verified", async () => { expect(await why((a, w) => { a[key(w.record)].data[5] = 0; })).toMatch(/verified is not 1 or 2/); });
  it("fail closed: the cfg account is absent -> registry not supplied", async () => { expect(await why((a, w) => { delete a[key(w.cfg)]; })).toMatch(/registry or oracle cfg not supplied/); });
  it("fail closed: the oracle cfg is absent", async () => { expect(await why((a, w) => { delete a[key(w.adapterCfg)]; })).toMatch(/registry or oracle cfg not supplied/); });
  it("fail closed: a leg is retired in the registry", async () => { expect(await why((a, w) => { a[key(w.registry)].data[64 + 161] = 0; })).toMatch(/not a live Pyth entry/); });
  it("fail closed: the registry belongs to another cfg", async () => { expect(await why((a, w) => { k().toBuffer().copy(a[key(w.registry)].data, 16); })).toMatch(/registry belongs to another cfg/); });
  it("fail closed: the market account is absent (no marketData, no marketOwner)", async () => { expect(await why((a, w) => { delete a[key(w.market)]; })).toMatch(/market data not supplied/); });
  it("fail closed: the market is owned by a program that is not cfg.percolator", async () => { expect(await why((a, w) => { a[key(w.market)].owner = k(); })).toMatch(/owner differs from cfg.percolator/); });
  it("fail closed: the market carries another marketId", async () => { expect(await why((a, w) => { a[key(w.market)].data.writeBigUInt64LE(43n, 8); })).toMatch(/marketId 43 differs from the recorded 42/); });
  it("fail closed: the market is on another dex", async () => { expect(await why((a, w) => { k().toBuffer().copy(a[key(w.market)].data, 16); })).toMatch(/another dex/); });
  it("fail closed: the market oracleAuth is not the PDA of the recorded oracleBump", async () => { expect(await why((a, w) => { k().toBuffer().copy(a[key(w.market)].data, 48); })).toMatch(/oracleAuth is not PDA/); });
  it("fail closed: stale mark (age above the class limit)", async () => { expect(await why((a, w) => { a[key(w.market)].data.writeBigUInt64LE(SLOT - 1000n, 88); })).toMatch(/mark age 1000 slots exceeds/); });
  it("fail closed: Core market is not ACTIVE", async () => { expect(await why((a, w) => { a[key(w.market)].data[4] = 2; })).toMatch(/status 2 is not ACTIVE/); });
  it("fail closed: the Clock sysvar is absent -> no current slot", async () => { expect(await why((a) => { delete a[key(SYSVAR_CLOCK_PUBKEY)]; })).toMatch(/current slot not supplied/); });
  it("fail closed: the live leg account is absent -> distance to the source not checked", async () => { expect(await why((a, w) => { delete a[key(w.feed)]; })).toMatch(/live feed accounts .* not supplied/); });
  it("fail closed: the leg is owned by another program than the pinned owner", async () => { expect(await why((a, w) => { a[key(w.feed)].owner = k(); })).toMatch(/owner .* is not the pinned owner/); });
  it("fail closed: the leg price is stale (published 100 s ago, max age 60 s)", async () => { expect(await why((a, w) => { a[key(w.feed)].data.writeBigInt64LE(NOW_TS - 100n, 93); })).toMatch(/freshness clause/); });
  it("fail closed: >2% from the source price (mark 1.00 vs source 1.05)", async () => { expect(await why((a, w) => { a[key(w.feed)].data.writeBigInt64LE(105_000_000n, 73); })).toMatch(/fail markBandOk/); });
  it("within the band (1.5%) the market stays ours", async () => {
    const w = world(); const { hits } = await run(w, (a) => { a[key(w.feed)].data.writeBigInt64LE(101_500_000n, 73); });
    expect(hits[0].verdict.ours).toBe(true);
  });
  it("a v6 launcher cfg (480 B, no registry) can never be ours: no registry is fetched", async () => {
    const w = world();
    const { hits } = await run(w, (a) => { a[key(w.cfg)].data = a[key(w.cfg)].data.subarray(0, 480); });
    expect(hits[0].verdict.ours).toBe(false); expect(hits[0].verdict.why).toMatch(/registry or oracle cfg not supplied/);
  });
});
