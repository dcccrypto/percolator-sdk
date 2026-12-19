import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { COMPANION_LAYOUTS, decodeCompanionAccount, companionLayoutOf, companions, type CompanionAccountKind } from "../../src/index.js";

/**
 * Every layout of the re-vendored clients decodes from a synthetic buffer built with the client's OWN size constants. The magic of
 * each row is checked against the client: its parser re-checks magic and size itself, so a wrong magic in COMPANION_LAYOUTS
 * would make the parser throw "not a ..." here.
 */
const { launcher, feedRelay, riskController: risk, longTailVault: ltv, earnTranche: earn, bufferTranche: bt, positionCustody: custody, betaGate } = companions;
const buf = (size: number, magic: number) => { const b = Buffer.alloc(size); b.writeUInt32LE(magic, 0); return b; };
const k = () => Keypair.generate().publicKey;
const rowOf = (kind: CompanionAccountKind) => COMPANION_LAYOUTS.find((l) => l.kind === kind)!;

/** kind -> sizes the client constants define for it */
const SIZES: Record<CompanionAccountKind, number[]> = {
  launcherCfg: [launcher.LAUNCHER_CFG_SIZE_V6, launcher.LAUNCHER_CFG_SIZE_V7],
  marketRecord: [launcher.MARKET_RECORD_SIZE_V3, launcher.MARKET_RECORD_SIZE_V5, launcher.MARKET_RECORD_SIZE],
  feedRegistry: [launcher.FEED_REGISTRY_SIZE],
  gateCfg: [betaGate.GATE_CFG_SIZE], creatorPermit: [betaGate.PERMIT_SIZE],
  relayCfg: [feedRelay.RELAY_CFG_SIZE], relayRoot: [feedRelay.ROOT_SIZE],
  custodyCfg: [custody.CUSTODY_CFG_SIZE], custodyRecord: [custody.CUSTODY_REC_SIZE],
  riskCfg: [536, risk.RC_CFG_SIZE], takerRec: [risk.REC_SIZE],
  ltvCfg: [ltv.LTV_CFG_SIZE], ltvShare: [ltv.SHARE_SIZE], ltvRoot: [ltv.ROOT_SIZE],
  bufferTrancheCfg: [bt.BT_CFG_SIZE], bufferTrancheReceipt: [bt.BT_REC_SIZE], bufferTranchePins: [bt.BT_PINS_SIZE],
  earnTrancheCfg: [earn.TRANCHE_CFG_SIZE], earnTrancheTicket: [earn.TICKET_SIZE], earnTranchePins: [earn.PINS_SIZE],
};

describe("companion layouts (synthetic buffers from the client constants)", () => {
  it("the size table above covers every layout row, and the rows' sizes are exactly these", () => {
    expect(COMPANION_LAYOUTS.map((l) => l.kind).sort()).toEqual(Object.keys(SIZES).sort());
    for (const l of COMPANION_LAYOUTS) expect([...l.sizes].sort((a, b) => a - b), l.kind).toEqual([...new Set(SIZES[l.kind])].sort((a, b) => a - b));
  });
  it("the client constants are the ones the worklist names (guards a silent client change)", () => {
    expect([launcher.LAUNCHER_CFG_SIZE_V6, launcher.LAUNCHER_CFG_SIZE_V7, launcher.MARKET_RECORD_SIZE_V3, launcher.MARKET_RECORD_SIZE_V5, launcher.MARKET_RECORD_SIZE, launcher.FEED_REGISTRY_SIZE])
      .toEqual([480, 544, 256, 264, 272, 11_328]);
    expect([feedRelay.ROOT_SIZE, risk.RC_CFG_SIZE, risk.REC_SIZE, earn.PINS_SIZE, ltv.ROOT_SIZE, earn.TRANCHE_CFG_SIZE]).toEqual([10_048, 552, 80, 72, 312, 768]);
  });
  const rows = COMPANION_LAYOUTS.flatMap((l) => l.sizes.map((s) => [l.kind, s] as const));
  it.each(rows)("%s decodes at %i bytes (owner-checked) and is refused by size +/- 1, wrong magic, another owner", (kind, size) => {
    const l = rowOf(kind), owner = k();
    const b = buf(size, l.magic);
    if (kind === "earnTrancheTicket" || kind === "earnTranchePins") { /* these parsers return null for a zeroed body; fine: set nothing else */ }
    const d = decodeCompanionAccount(b, { owner, programs: { [l.companion]: owner } });
    expect(d?.kind, `${kind}/${size}`).toBe(kind);
    expect(companionLayoutOf(b)?.kind).toBe(kind);
    expect(decodeCompanionAccount(b, { owner: k(), programs: { [l.companion]: owner } })).toBeNull();
    expect(decodeCompanionAccount(b, { owner, programs: {} })).toBeNull();
    expect(decodeCompanionAccount(buf(size + 1, l.magic))).toBeNull();
    expect(decodeCompanionAccount(buf(size - 1, l.magic))).toBeNull();
    expect(decodeCompanionAccount(buf(size, l.magic ^ 0x01010101))).toBeNull();
  });
  it("the new layouts expose their fields: feedRegistry entries, relayRoot, takerRec, ltvRoot, earn pins", () => {
    const cfg = k(), feed = k(), owner = k();
    const reg = buf(launcher.FEED_REGISTRY_SIZE, rowOf("feedRegistry").magic);
    reg[4] = 1; reg.writeBigUInt64LE(1n, 8); cfg.toBuffer().copy(reg, 16);
    feed.toBuffer().copy(reg, 64); owner.toBuffer().copy(reg, 96); reg[64 + 160] = launcher.FEED_TYPE.pyth; reg[64 + 161] = 1;
    const r = decodeCompanionAccount(reg);
    expect(r?.kind).toBe("feedRegistry");
    const d = r!.data as ReturnType<typeof launcher.parseFeedRegistry>;
    expect(d.count).toBe(1); expect(d.cfg.equals(cfg)).toBe(true);
    expect(d.entries[0].feed.equals(feed)).toBe(true); expect(d.entries[0].owner.equals(owner)).toBe(true);
    expect(d.entries[0].feedType).toBe(launcher.FEED_TYPE.pyth); expect(d.entries[0].status).toBe(1);
    expect(launcher.registryIndex(reg, feed)).toBe(0);

    expect(decodeCompanionAccount(buf(feedRelay.ROOT_SIZE, rowOf("relayRoot").magic))?.kind).toBe("relayRoot");

    const tr = buf(risk.REC_SIZE, rowOf("takerRec").magic), pfl = k(), c2 = k();
    tr[4] = 254; tr[5] = 1; tr[6] = 2; tr.writeBigUInt64LE(5n, 8); c2.toBuffer().copy(tr, 16); pfl.toBuffer().copy(tr, 48);
    const t = decodeCompanionAccount(tr)!.data as ReturnType<typeof risk.parseTakerRec>;
    expect(t.bump).toBe(254); expect(t.mag).toBe(5n); expect(t.isLong).toBe(true); expect(t.version).toBe(2);
    expect(t.cfg.equals(c2)).toBe(true); expect(t.portfolio.equals(pfl)).toBe(true);

    const lr = decodeCompanionAccount(buf(ltv.ROOT_SIZE, rowOf("ltvRoot").magic))!;
    expect(lr.kind).toBe("ltvRoot");
    expect(Object.keys(lr.data)).toEqual(expect.arrayContaining(["oracleGuardian", "dialAuth", "feedOwners"]));

    const pins = decodeCompanionAccount(buf(earn.PINS_SIZE, rowOf("earnTranchePins").magic))!;
    expect(pins.kind).toBe("earnTranchePins");
  });
  it("RiskCfg: the v5 (536 B) and v6 (552 B) forms both decode, the 464 B form (ltv-rc3 / v1.1) is not a RiskCfg of this client", () => {
    expect(decodeCompanionAccount(buf(536, rowOf("riskCfg").magic))?.kind).toBe("riskCfg");
    expect(decodeCompanionAccount(buf(552, rowOf("riskCfg").magic))?.kind).toBe("riskCfg");
    expect(decodeCompanionAccount(buf(464, rowOf("riskCfg").magic))).toBeNull();
  });
  it("LauncherCfg v6 (480 B) has no registry; v7 (544 B) reads feedRegistry and pythPushProg; MarketRecord v3/v5/v6 default the newer fields to 0", () => {
    const v6 = launcher.parseLauncherCfg(buf(480, rowOf("launcherCfg").magic)), v7b = buf(544, rowOf("launcherCfg").magic), reg = k(), push = k();
    reg.toBuffer().copy(v7b, 472); push.toBuffer().copy(v7b, 504);
    const v7 = launcher.parseLauncherCfg(v7b);
    expect(v6.feedRegistry.equals(PublicKey.default)).toBe(true);
    expect(v7.feedRegistry.equals(reg)).toBe(true); expect(v7.pythPushProg.equals(push)).toBe(true);
    const m3 = launcher.parseMarketRecord(buf(256, rowOf("marketRecord").magic)), m5 = launcher.parseMarketRecord(buf(264, rowOf("marketRecord").magic)), m6 = buf(272, rowOf("marketRecord").magic);
    m6.writeBigUInt64LE(77n, 264); m6[7] = 9;
    expect([m3.heldLp, m3.lastLpSlot, m5.lastLpSlot]).toEqual([0n, 0n, 0n]);
    const p6 = launcher.parseMarketRecord(m6); expect(p6.lastLpSlot).toBe(77n); expect(p6.oracleBump).toBe(9);
  });
});
