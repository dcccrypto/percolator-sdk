/** VERSION / discriminator guard, LAYOUT rows, and the exact-length portfolio createAccount. */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { Keypair, PublicKey, SystemInstruction, SystemProgram } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_KIND, LAYOUT_V21, LAYOUT_V22, LAYOUT_V22_ROWS, UnknownLayoutError, portfolioFilterForLayout, resolveLayout, resolveMarketGeometry, resolvePortfolioLayout,
} from "../src/abi/layout.js";
import {
  V17_EXPECTED_VERSION, V17_MARKET_ASSET_SLOT_LEN, V17_MARKET_GROUP_LEN, V17_MARKET_GROUP_OFF, V17_PORTFOLIO_ACCOUNT_LEN, V17_PORTFOLIO_LEG_SIZE, parseMarketGroupV17OI, parsePortfolioV17,
} from "../src/solana/slab.js";
import { decodeAssetGrowthV19 } from "../src/abi/growth-v19.js";
import { readAssetPricesP3 } from "../src/solana/p3-vault-lp.js";
import { parseBackingBucketsV17 } from "../src/solana/backing-bucket.js";
import { buildCreatePortfolioAccountIxV22, portfolioAccountLenV22 } from "../src/solana/v22.js";
import { stampHeader, stampMarket, stampPortfolio } from "./helpers/stamp.js";

const put128 = (d: Uint8Array, o: number, v: bigint) => { const x = new DataView(d.buffer); x.setBigUint64(o, v & ((1n << 64n) - 1n), true); x.setBigUint64(o + 8, v >> 64n, true); };
const code = (f: () => unknown): string | undefined => { try { f(); } catch (e) { return e instanceof UnknownLayoutError ? e.code : `other:${String(e)}`; } return undefined; };

describe("LAYOUT_V21 is frozen to the legacy constants", () => {
  it("equals every constant the v2.1 decoders use", () => {
    expect([LAYOUT_V21.version, LAYOUT_V21.marketGroupOff, LAYOUT_V21.marketGroupLen, LAYOUT_V21.assetSlotStride, LAYOUT_V21.portfolio.accountLen, LAYOUT_V21.portfolio.legStride])
      .toEqual([V17_EXPECTED_VERSION, V17_MARKET_GROUP_OFF, V17_MARKET_GROUP_LEN, V17_MARKET_ASSET_SLOT_LEN, V17_PORTFOLIO_ACCOUNT_LEN, V17_PORTFOLIO_LEG_SIZE]);
    expect(LAYOUT_V21.status).toBe("FROZEN");
  });
});

describe("guard", () => {
  it("refuses unknown versions with a typed error (never by length)", () => {
    const m = stampMarket(new Uint8Array(1398 + 2661), 20);
    expect(code(() => parseMarketGroupV17OI(m))).toBe("UNKNOWN_VERSION");
    expect(code(() => resolveLayout(m, { parser: "t" }))).toBe("UNKNOWN_VERSION");
    const v17 = stampMarket(new Uint8Array(1350 + 2325), 17);
    expect(code(() => parseMarketGroupV17OI(v17))).toBe("UNKNOWN_VERSION");
  });
  it("wrong magic / kind / short", () => {
    expect(code(() => parseMarketGroupV17OI(new Uint8Array(4000)))).toBe("BAD_MAGIC");
    expect(code(() => parseMarketGroupV17OI(new Uint8Array(50)))).toBe("TOO_SHORT");
    expect(code(() => parseMarketGroupV17OI(stampHeader(new Uint8Array(4100), 2, 19)))).toBe("WRONG_KIND");
  });
  it("market stride is chosen by VERSION: the same bytes decode with the right OI for each row", () => {
    // VERSION 19 rows (B 4059, C 4043, D 4107) plus v2.1: picked by which one tiles the length.
    for (const L of [LAYOUT_V21, LAYOUT_V22_ROWS.variantB, LAYOUT_V22_ROWS.variantC, LAYOUT_V22_ROWS.variantD]) {
      const d = stampMarket(new Uint8Array(L.marketGroupOff + L.marketGroupLen + 2 * L.assetSlotStride), L.version);
      put128(d, L.marketGroupOff + L.group.insurance, 777n);
      put128(d, L.marketGroupOff + L.marketGroupLen + 1 * L.assetSlotStride + L.wrapperSlotLen + L.assetState.oiEffLongQ, 5n);
      const oi = parseMarketGroupV17OI(d);
      expect([oi.insuranceBalance, oi.totalLongOiQ, oi.assets.map((a) => a.assetIndex)]).toEqual([777n, 5n, [1]]);
    }
  });
  it("514e416d pin: the default v2.2 row is 790/2725/4107; 4059 (B) and 4043 (C) still decode by length", () => {
    const B = LAYOUT_V22_ROWS.variantB, C = LAYOUT_V22_ROWS.variantC, D = LAYOUT_V22_ROWS.variantD;
    expect(LAYOUT_V22).toBe(D);
    expect([D.marketGroupLen, D.assetSlotStride, D.engineSlotLen, D.assetStateLen]).toEqual([790, 2725, 1701, 659]);
    expect(D.marketGroupOff + D.marketGroupLen + D.assetSlotStride).toBe(4107);
    expect(B.marketGroupOff + B.marketGroupLen + B.assetSlotStride).toBe(4059);
    expect(C.marketGroupOff + C.marketGroupLen + C.assetSlotStride).toBe(4043);
    expect([D.group.vault, D.group.insurance, D.group.mode, D.bandRent?.configLen]).toEqual([317, 333, 658, 281]);
    expect([D.engineSlot.insuranceDomainBudgetLong, D.engineSlot.insuranceDomainSpentShort]).toEqual([659, 707]);
    expect(D.bandRent?.assetState.storedPosCountLong).toBe(353);
    for (const n of [1, 2, 7]) {
      const b = stampMarket(new Uint8Array(B.marketGroupOff + B.marketGroupLen + n * B.assetSlotStride), 19);
      const c = stampMarket(new Uint8Array(C.marketGroupOff + C.marketGroupLen + n * C.assetSlotStride), 19);
      const d = stampMarket(new Uint8Array(D.marketGroupOff + D.marketGroupLen + n * D.assetSlotStride), 19);
      expect(resolveMarketGeometry(b, { parser: "t" }).layout).toBe(B);
      expect(resolveMarketGeometry(c, { parser: "t" }).layout).toBe(C);
      expect(resolveMarketGeometry(d, { parser: "t" }).layout).toBe(D);
      expect(resolveMarketGeometry(d, { parser: "t" }).slotCount).toBe(n);
    }
    // A length no row tiles is still refused in strict mode.
    expect(code(() => resolveMarketGeometry(stampMarket(new Uint8Array(D.marketGroupOff + D.marketGroupLen + D.assetSlotStride + 5), 19), { parser: "t" }))).toBe("BAD_LENGTH");
    // NEGATIVE CONTROL: without the fallback (a registry holding only variant D) the same variant-B bytes are refused in
    // strict mode and misread in non-strict mode; with it they decode as B.
    const b = stampMarket(new Uint8Array(B.marketGroupOff + B.marketGroupLen + B.assetSlotStride), 19);
    put128(b, B.marketGroupOff + B.group.insurance, 777n);
    expect(parseMarketGroupV17OI(b).insuranceBalance).toBe(777n);
    const onlyD = new Map([[19, D]]);
    expect(code(() => resolveMarketGeometry(b, { parser: "t", registry: onlyD }))).toBe("BAD_LENGTH");
    const g = resolveMarketGeometry(b, { parser: "t", registry: onlyD, strictLength: false });
    expect(g.layout).toBe(D);
    expect(new DataView(b.buffer).getBigUint64(g.groupOff + g.layout.group.insurance, true)).not.toBe(777n);
  });
  it("a named row can be registered for a comparison run (stage A) without changing the default", () => {
    const reg = new Map([[19, LAYOUT_V22_ROWS.stageA]]);
    const a = LAYOUT_V22_ROWS.stageA;
    const d = stampMarket(new Uint8Array(a.marketGroupOff + a.marketGroupLen + a.assetSlotStride), 19);
    expect(resolveMarketGeometry(d, { parser: "t", registry: reg }).layout).toBe(a);
    expect(code(() => resolveMarketGeometry(d, { parser: "t" }))).toBe("BAD_LENGTH");
  });
  it("NEGATIVE CONTROL: v2.2 bytes read with the v2.1 stride would misread; the guard picks by VERSION so it does not", () => {
    const L = LAYOUT_V22;
    const d = stampMarket(new Uint8Array(L.marketGroupOff + L.marketGroupLen + 2 * L.assetSlotStride), L.version);
    put128(d, L.marketGroupOff + L.marketGroupLen + L.assetSlotStride + L.wrapperSlotLen + L.assetState.oiEffLongQ, 5n);
    const wrong = LAYOUT_V21.marketGroupOff + LAYOUT_V21.marketGroupLen + LAYOUT_V21.assetSlotStride + LAYOUT_V21.wrapperSlotLen + LAYOUT_V21.assetState.oiEffLongQ;
    expect(new DataView(d.buffer).getBigUint64(wrong, true)).not.toBe(5n);
    expect(parseMarketGroupV17OI(d).totalLongOiQ).toBe(5n);
  });
  it("strict length: a v2.2 market whose tail is not a whole number of strides is refused", () => {
    const L = LAYOUT_V22;
    const d = stampMarket(new Uint8Array(L.marketGroupOff + L.marketGroupLen + L.assetSlotStride + 5), L.version);
    expect(code(() => resolveMarketGeometry(d, { parser: "t" }))).toBe("BAD_LENGTH");
  });
  it("other market decoders are guarded too", () => {
    const bad = stampMarket(new Uint8Array(1398 + 2661), 20);
    expect(code(() => decodeAssetGrowthV19(bad, 0))).toBe("UNKNOWN_VERSION");
    expect(code(() => readAssetPricesP3(bad, 0))).toBe("UNKNOWN_VERSION");
    expect(code(() => parseBackingBucketsV17(bad))).toBe("UNKNOWN_VERSION");
  });
  it("v2.2 asset prices and growth are read from the v2.2 slot", () => {
    const L = LAYOUT_V22;
    const d = stampMarket(new Uint8Array(L.marketGroupOff + L.marketGroupLen + 2 * L.assetSlotStride), L.version);
    const v = new DataView(d.buffer);
    const e1 = L.marketGroupOff + L.marketGroupLen + L.assetSlotStride + L.wrapperSlotLen;
    v.setBigUint64(e1 + L.assetState.rawOracleTargetPrice, 777n, true); v.setBigUint64(e1 + L.assetState.effectivePrice, 555n, true);
    expect(readAssetPricesP3(d, 1)).toEqual({ rawOracleTargetPriceE6: 777n, effectivePriceE6: 555n });
  });
});

describe("portfolio guard + per-row geometry", () => {
  for (const L of [LAYOUT_V21, LAYOUT_V22_ROWS.variantB]) {
    it(`${L.name}: legs, source domains and matcher config come from the row`, () => {
      const d = stampPortfolio(new Uint8Array(L.portfolio.accountLen), L.version);
      const owner = Keypair.generate().publicKey;
      d.set(owner.toBytes(), 116);
      const g = L.portfolio;
      const leg = (i: number) => g.legsOff + i * g.legStride;
      d[leg(15) + g.leg.active] = 1;
      new DataView(d.buffer).setBigUint64(leg(15) + g.leg.marketId, 4242n, true);
      put128(d, leg(15) + g.leg.bRem, 99n);
      if (g.leg.rentCarry !== null) new DataView(d.buffer).setBigUint64(leg(15) + g.leg.rentCarry, 31n, true);
      new DataView(d.buffer).setUint32(g.sourceDomainsOff, 7, true);
      new DataView(d.buffer).setBigUint64(g.matcherConfigOff + 104, 888n, true); // portfolio_id
      const p = parsePortfolioV17(d);
      expect([p.legs[15].active, p.legs[15].marketId, p.legs[15].bRem, p.sourceDomains[0].domain, p.portfolioId]).toEqual([true, 4242n, 99n, 7, 888n]);
      expect(p.legs.length).toBe(16);
      if (g.leg.rentCarry !== null) expect(p.legs[15].rentCarry).toBe(31n);
      else expect(p.legs[15].rentCarry).toBeUndefined();
    });
  }
  it("engine discriminator mismatch is refused (VERSION bumped, layout not: the NFT finding)", () => {
    const d = stampPortfolio(new Uint8Array(LAYOUT_V22.portfolio.accountLen), 19);
    new DataView(d.buffer).setUint16(114, 18, true);
    expect(code(() => parsePortfolioV17(d))).toBe("DISCRIMINATOR_MISMATCH");
    const e = stampPortfolio(new Uint8Array(LAYOUT_V22.portfolio.accountLen), 19);
    new DataView(e.buffer).setUint16(112, 2, true);
    expect(code(() => resolvePortfolioLayout(e, { parser: "t" }))).toBe("PROVENANCE_VERSION");
    expect(code(() => resolvePortfolioLayout(stampPortfolio(new Uint8Array(120), 19).subarray(0, 115), { parser: "t" }))).toBe("TOO_SHORT");
    expect(code(() => resolvePortfolioLayout(stampPortfolio(new Uint8Array(LAYOUT_V22.portfolio.accountLen + 1), 19), { parser: "t", strictLength: true }))).toBe("BAD_LENGTH");
    expect(code(() => parsePortfolioV17(stampPortfolio(new Uint8Array(LAYOUT_V22.portfolio.accountLen), 20)))).toBe("UNKNOWN_VERSION");
  });
  it("engine #299: a VERSION-19 portfolio at discriminator 19 (pre-#299, 10,603 B) is refused; disc 20 at 10,607 B is the layout", () => {
    expect(LAYOUT_V22.engineDiscriminator).toBe(20);
    expect(LAYOUT_V22_ROWS.stageA.engineDiscriminator).toBe(19);
    const old = stampHeader(new Uint8Array(10_603), 2, 19, 19);
    expect(code(() => parsePortfolioV17(old))).toBe("DISCRIMINATOR_MISMATCH");
    expect(code(() => resolvePortfolioLayout(stampHeader(new Uint8Array(10_603), 2, 19, 20), { parser: "t", strictLength: true }))).toBe("BAD_LENGTH");
    const now = stampHeader(new Uint8Array(10_607), 2, 19, 20);
    expect(resolvePortfolioLayout(now, { parser: "t", strictLength: true }).portfolio.accountLen).toBe(10_607);
    // the wrapper trailer moved +4 with the engine tail; the resolved-payout receipt did not move
    expect(LAYOUT_V22.portfolio.matcherConfigOff).toBe(10_479);
    expect(LAYOUT_V22.portfolio.resolvedPayoutReceiptOff).toBe(10_409);
  });
  it("memcmp filter is VERSION-keyed", () => {
    const f = portfolioFilterForLayout(LAYOUT_V22);
    expect(f.dataSize).toBe(LAYOUT_V22.portfolio.accountLen);
    expect(f.versionMemcmp.offset).toBe(8);
    expect(f.versionMemcmp.bytes).not.toBe(portfolioFilterForLayout(LAYOUT_V21).versionMemcmp.bytes);
  });
});

describe("portfolio createAccount at EXACTLY PORTFOLIO_ACCOUNT_LEN (the program cannot realloc past 10,240 B)", () => {
  const pk = () => Keypair.generate().publicKey;
  it("is pinned per layout row", () => {
    expect(LAYOUT_V22_ROWS.variantB.portfolio.accountLen).toBe(10_607);
    expect(LAYOUT_V22_ROWS.stageA.portfolio.accountLen).toBe(10_091);
    expect(LAYOUT_V21.portfolio.accountLen).toBe(9_563);
    expect(portfolioAccountLenV22()).toBe(10_607);
    for (const [L, want] of [[LAYOUT_V22_ROWS.variantB, 10_607], [LAYOUT_V22_ROWS.stageA, 10_091]] as const) {
      const ix = buildCreatePortfolioAccountIxV22(pk(), pk(), 1, pk(), L);
      expect(ix.programId.equals(SystemProgram.programId)).toBe(true);
      const dec = SystemInstruction.decodeCreateAccount(ix);
      expect(dec.space).toBe(want);
    }
  });
  it("NEGATIVE CONTROL: the stage-A length is wrong for the default (variant B) row", () => {
    const ix = buildCreatePortfolioAccountIxV22(pk(), pk(), 1, pk());
    expect(SystemInstruction.decodeCreateAccount(ix).space).not.toBe(10_091);
    expect(SystemInstruction.decodeCreateAccount(ix).space).not.toBe(10_603); // pre-#299 length: the program refuses it
    expect(SystemInstruction.decodeCreateAccount(ix).space).toBeLessThan(0 + 10_608);
  });
});

describe("layout-v22.json from the combination (when present)", () => {
  const path = `${homedir()}/percolator-ops/artifacts/v22-combination-2026-10-08/layout-v22.json`;
  it.skipIf(!existsSync(path))("every number in the file matches the pre-083a0d08 variant-B row", () => {
    const j = JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
    const flat = JSON.stringify(j);
    // The 2026-10-08 artifact predates engine #299 (+4 B loss_provenance on every portfolio): compare its portfolio length -4.
    // It also predates the 083a0d08 port and the 514e416d slot growth: compare the variant-B header and stride.
    const B = LAYOUT_V22_ROWS.variantB;
    for (const n of [B.assetSlotStride, LAYOUT_V22.portfolio.accountLen - 4, LAYOUT_V22.portfolio.legStride, B.marketGroupLen]) expect(flat).toContain(String(n));
  });
  it("ACCOUNT_KIND carries the new PDA kinds", () => {
    expect([ACCOUNT_KIND.BondTranche, ACCOUNT_KIND.BondPosition, ACCOUNT_KIND.InsuranceUnits, ACCOUNT_KIND.G9FeedAllowlist]).toEqual([11, 12, 13, 15]);
    void PublicKey;
  });
});
