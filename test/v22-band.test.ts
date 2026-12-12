/** Band / rent decoders, lot helpers, version-keyed discovery and the "no bare VERSION 18" source scan. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import * as Band from "../src/abi/v22-band.js";
import * as Lot from "../src/abi/v22-lot.js";
import { LAYOUT_V21, LAYOUT_V22, LAYOUT_V22_VARIANT_C, LAYOUT_V22_VARIANT_D, UnknownLayoutError } from "../src/abi/layout.js";
import { getMarketsByAddress } from "../src/solana/discovery.js";
import { isV17Account, isV17MarketAccount, knownWrapperVersions, parseLpRedemption, parseLpVaultRegistry, parsePortfolioV17, unknownMarketVersion } from "../src/solana/slab.js";
import { stampHeader, stampMarket, stampPortfolio } from "./helpers/stamp.js";

const FX = JSON.parse(readFileSync(new URL("./fixtures/v22-band-parity.json", import.meta.url), "utf8")) as {
  config: Record<string, number>; assetState: Record<string, number>; growth: Record<string, number>; vaultLp: Record<string, number>; configLen: number; assetStateLen: number;
  rows: { fn: string; in: string[]; out: string[] }[];
  prog: string; occConsts: Record<string, string>; occRows: { fn: string; in: string[]; out: string[] }[];
  rentRatesView: { in: { rentMax: string; version: number; bound: boolean; nCap: string; kink: number; oiLong: string; oiShort: string; lpNet: string; nLong: string; nShort: string; bandBps: number; cap: string }; out: string[] }[];
};
const put = (d: Uint8Array, o: number, v: bigint, bytes = 8) => { for (let i = 0; i < bytes; i++) d[o + i] = Number((v >> BigInt(8 * i)) & 0xffn); };

describe("band / rent offsets == the real crate", () => {
  it("layout row", () => {
    // The band crate dump is the 083a0d08 / variant-C header (assetState 627). Variant D keeps the
    // same config/growth/vaultLp offsets; AssetState fields after oi_eff move +32 (raw_basis_sum).
    const C = LAYOUT_V22_VARIANT_C.bandRent!;
    expect(C.configLen).toBe(FX.configLen);
    expect(LAYOUT_V22_VARIANT_C.assetStateLen).toBe(FX.assetStateLen);
    expect(C.config).toEqual(FX.config);
    expect(C.assetState).toEqual(FX.assetState);
    expect(C.growth).toEqual(FX.growth);
    expect(C.vaultLp).toEqual(FX.vaultLp);
    expect(LAYOUT_V22_VARIANT_C.group.assetSlotCapacity - LAYOUT_V22_VARIANT_C.group.config).toBe(FX.configLen);
    expect(LAYOUT_V21.bandRent).toBeNull();
    const D = LAYOUT_V22.bandRent!;
    expect(LAYOUT_V22).toBe(LAYOUT_V22_VARIANT_D);
    expect(LAYOUT_V22.assetStateLen).toBe(659);
    expect(D.config).toEqual(FX.config);
    expect(D.growth).toEqual(FX.growth);
    expect(D.vaultLp).toEqual(FX.vaultLp);
    expect(D.assetState.storedPosCountLong).toBe(353);
    expect(D.assetState.bandAnchorPrice).toBe(547);
  });
  it("NEGATIVE CONTROL: a moved offset would not match", () => {
    expect({ ...LAYOUT_V22.bandRent!.config, bandBps: 250 }).not.toEqual(FX.config);
  });
  it("rent / users-side / width rows", () => {
    for (const r of FX.rows) {
      const I = r.in.map((x) => x);
      if (r.fn === "rentRate") {
        const [u, n, k, m] = [BigInt(I[0]), BigInt(I[1]), Number(I[2]), BigInt(I[3])];
        const a = Band.rentRateE9V22(u, n, k, m);
        expect([a === null ? null : a.toString(), Band.rentRateE9FailClosedV22(u, n, k, m).toString()], `rentRate ${I}`).toEqual(r.out);
      } else if (r.fn === "usersSide") {
        expect([Band.usersSideOiQV22(BigInt(I[0]), BigInt(I[1]), I[2] === "true").toString()]).toEqual(r.out);
      } else if (r.fn === "widthOk") {
        const w = Band.assetPriceLaggedV22; void w;
        expect([String(Band.bandFloorStuckV22({ bandBps: Number(I[1]), effectivePrice: BigInt(I[0]), targetPrice: 0n, oiEffLongQ: 1n, oiEffShortQ: 0n, maxPriceMoveBpsPerSlot: 1n, maxAccrualDtSlots: 1_000_000n, pinSinceSlot: 1n }))]).toEqual([String(r.out[0] === "false")]);
      }
    }
    expect(FX.rows.length).toBeGreaterThan(500);
  });
});

function market(opts: { bandBps?: number; rentMax?: bigint; mark?: bigint; target?: bigint; oiLong?: bigint; pin?: bigint; move?: bigint; dt?: bigint; bound?: boolean; nCap?: bigint; kink?: number; lpNet?: bigint; growthVersion?: number; nLong?: bigint; nShort?: bigint; oiShort?: bigint; cap?: bigint }): Uint8Array {
  const L = LAYOUT_V22, B = L.bandRent!;
  const d = stampMarket(new Uint8Array(L.marketGroupOff + L.marketGroupLen + L.assetSlotStride), 19);
  const cfg = L.marketGroupOff + L.group.config;
  put(d, cfg + B.config.bandBps, BigInt(opts.bandBps ?? 0)); put(d, cfg + B.config.bandMaxEpochSlots, 600n); put(d, cfg + B.config.bandMaxPinSlots, 9000n);
  put(d, cfg + B.config.rentMaxE9PerSlot, opts.rentMax ?? 0n); put(d, cfg + B.config.maxPriceMoveBpsPerSlot, opts.move ?? 4n); put(d, cfg + B.config.maxAccrualDtSlots, opts.dt ?? 100n);
  put(d, cfg + B.config.bandMaxPositionsPerSide, opts.cap ?? 256n); put(d, cfg + B.config.bandMinLegNotional, 100_000_000n);
  const e = L.marketGroupOff + L.marketGroupLen + L.wrapperSlotLen;
  put(d, e + L.assetState.effectivePrice, opts.mark ?? 1_000_000n); put(d, e + L.assetState.rawOracleTargetPrice, opts.target ?? opts.mark ?? 1_000_000n);
  put(d, e + L.assetState.oiEffLongQ, opts.oiLong ?? 0n, 16);
  put(d, e + B.assetState.bandPinSinceSlot, opts.pin ?? 0n);
  put(d, e + L.assetState.oiEffShortQ, opts.oiShort ?? 0n, 16);
  put(d, e + B.assetState.storedPosCountLong, opts.nLong ?? 0n); put(d, e + B.assetState.storedPosCountShort, opts.nShort ?? 0n);
  const s = L.marketGroupOff + L.marketGroupLen;
  put(d, s + L.wrapperSlot.growth + B.growth.rentKinkBps, BigInt(opts.kink ?? 0), 2); put(d, s + L.wrapperSlot.growth + B.growth.rentNCapQ, opts.nCap ?? 0n);
  d[s + L.wrapperSlot.growth + B.growth.version] = opts.growthVersion ?? 1;
  d[s + L.wrapperSlot.vaultLp + B.vaultLp.flags] = opts.bound ? 1 : 0;
  put(d, s + L.wrapperSlot.vaultLp + B.vaultLp.lpNetQ, (opts.lpNet ?? 0n) & ((1n << 128n) - 1n), 16);
  return d;
}

describe("decoders and the wrapper's favourable-close rule", () => {
  it("decode round-trip through the layout row", () => {
    const d = market({ bandBps: 130, rentMax: 4321n, mark: 900n, target: 1000n, oiLong: 7n, pin: 55n, bound: true, nCap: 1000n, kink: 5000, lpNet: -3n });
    expect(Band.decodeBandConfigV22(d)).toMatchObject({ bandBps: 130, rentMaxE9PerSlot: 4321n, bandMaxEpochSlots: 600n, bandMaxPositionsPerSide: 256n, bandMinLegNotional: 100_000_000n });
    expect(Band.decodeAssetBandStateV22(d)).toMatchObject({ effectivePrice: 900n, rawOracleTargetPrice: 1000n, oiEffLongQ: 7n, bandPinSinceSlot: 55n });
    expect(Band.decodeAssetRentStateV22(d)).toEqual({ growthOn: true, rentKinkBps: 5000, rentNCapQ: 1000n, vaultLpNetQ: -3n, vaultLpBound: true });
  });
  it("v2.1 / unknown VERSION is a typed error, never a misread", () => {
    expect(() => Band.decodeBandConfigV22(stampMarket(new Uint8Array(1350 + 2325), 18))).toThrow(UnknownLayoutError);
    expect(() => Band.decodeBandConfigV22(stampMarket(new Uint8Array(1398 + 2661), 20))).toThrow(UnknownLayoutError);
    expect(Band.tryReadBandRentViewV22(stampMarket(new Uint8Array(1350 + 2325), 18))).toBeNull();
    expect(Band.readBandRentViewV22(market({}))).toBeNull();
  });
  it("lag needs EXPOSURE: an unexposed asset is never lagged", () => {
    expect(Band.readBandRentViewV22(market({ bandBps: 130, mark: 900n, target: 1000n, oiLong: 0n }))!.price.lagging).toBe(false);
    expect(Band.readBandRentViewV22(market({ bandBps: 130, mark: 900n, target: 1000n, oiLong: 1n }))!.price.lagging).toBe(true);
  });
  it("favourable side: mark above target (price fell) refuses longs; below target refuses shorts (v16_program.rs reject_band_favourable_close_view)", () => {
    const base = { bandBps: 130, mark: 1_000_000n, oiLong: 1n };
    expect(Band.readBandRentViewV22(market({ ...base, target: 900_000n }))!.price.favourableCloseSide).toBe("long");
    expect(Band.readBandRentViewV22(market({ ...base, target: 1_100_000n }))!.price.favourableCloseSide).toBe("short");
    expect(Band.readBandRentViewV22(market({ ...base, target: 1_000_000n }))!.price.favourableCloseSide).toBeNull();
    const a = { bandBps: 130, effectivePrice: 1_000_000n, targetPrice: 900_000n, oiEffLongQ: 1n, oiEffShortQ: 0n, maxPriceMoveBpsPerSlot: 4n, maxAccrualDtSlots: 100n, pinSinceSlot: 0n };
    expect(Band.favourableCloseRefusedV22(a, 5n, -5n)).toBe(true); // long closing above the target: refused
    expect(Band.favourableCloseRefusedV22(a, -5n, 5n)).toBe(false); // short buying at the stale high price: the worse side, allowed
    expect(Band.favourableCloseRefusedV22(a, 5n, 3n)).toBe(false); // increasing, not reducing
    expect(Band.favourableCloseRefusedV22(a, 5n, -7n)).toBe(true); // flip: the closing part counts
    expect(Band.favourableCloseRefusedV22(a, 0n, 5n)).toBe(false); // opening
    expect(Band.favourableCloseRefusedV22({ ...a, bandBps: 0 }, 5n, -5n)).toBe(false); // off-band
  });
  it("floor-stuck exemption: dead zone (max step 0) or pinned on a narrow band lifts the refusal", () => {
    const a = { bandBps: 130, effectivePrice: 50n, targetPrice: 40n, oiEffLongQ: 1n, oiEffShortQ: 0n, maxPriceMoveBpsPerSlot: 4n, maxAccrualDtSlots: 100n, pinSinceSlot: 0n };
    // 50 * 4 * 100 / 10000 = 2 > 0: not a dead zone; width at 50 is < 32 ticks but the pin clock is not running -> NOT stuck
    expect(Band.bandFloorStuckV22(a)).toBe(false);
    expect(Band.favourableCloseRefusedV22(a, 5n, -5n)).toBe(true);
    expect(Band.bandFloorStuckV22({ ...a, pinSinceSlot: 9n })).toBe(true);
    expect(Band.favourableCloseRefusedV22({ ...a, pinSinceSlot: 9n }, 5n, -5n)).toBe(false);
    expect(Band.bandFloorStuckV22({ ...a, effectivePrice: 1_000_000n, maxPriceMoveBpsPerSlot: 0n })).toBe(true);
    expect(Band.bandFloorStuckV22({ ...a, bandBps: 0 })).toBe(false);
  });
  it("rent rates need a rent ceiling, a bound vault and a measured N_cap; users side excludes the LP leg", () => {
    const v = Band.readBandRentViewV22(market({ rentMax: 100n, bound: true, nCap: 1000n, kink: 5000, oiLong: 900n, lpNet: 0n }))!;
    expect(v.rentRates).toEqual({ enabled: true, long: 80n, short: 0n });
    expect(Band.readBandRentViewV22(market({ rentMax: 100n, bound: false, nCap: 1000n, kink: 5000, oiLong: 900n }))!.rentRates.long).toBe(0n);
    expect(Band.readBandRentViewV22(market({ rentMax: 100n, bound: true, nCap: 1000n, kink: 5000, oiLong: 900n, lpNet: 400n }))!.rentRates.long).toBe(0n);
    expect(Band.rentPercentPerDayV22(100n)).toBeGreaterThan(0);
  });
});

describe("prog#572 per notional: rate = max(utilisation, occupancy) == the real crate @ 178fedc4", () => {
  // Re-cut on prog 9a0ff591 (rc23, descends from 178fedc4) for the 790-byte header: only the config offsets moved.
  it("fixture is from the merged program", () => { expect(FX.prog).toBe("9a0ff591b1d0894fa665e94b45e18c2804eef201"); });
  it("constants", () => {
    expect(String(Band.RENT_OCC_KNEE_BPS_V22)).toBe(FX.occConsts.RENT_OCC_KNEE_BPS);
    expect(Band.RENT_OCC_CAP_DOMAIN_V22.toString()).toBe(FX.occConsts.RENT_OCC_CAP_DOMAIN);
  });
  it("rent_occupancy_rate_e9 and rent_side_rate_e9 rows", () => {
    const n: Record<string, number> = {};
    const bad: string[] = [];
    for (const r of FX.occRows) {
      const I = r.in.map((x) => BigInt(x));
      const got = (r.fn === "rentOcc" ? Band.rentOccupancyRateE9V22(I[0], I[1], I[2]) : Band.rentSideRateE9V22(I[0], I[1], Number(I[2]), I[3], I[4], I[5])).toString();
      if (r.out.length !== 1 || got !== r.out[0]) bad.push(`${r.fn}(${r.in}) got ${got} want ${r.out}`);
      n[r.fn] = (n[r.fn] ?? 0) + 1;
    }
    console.log(`compared occRows: ${FX.occRows.length} (rentOcc ${n.rentOcc}, rentSide ${n.rentSide})`);
    expect(bad.length, `${bad.length} mismatches, first 10:\n${bad.slice(0, 10).join("\n")}`).toBe(0);
    expect(n.rentOcc).toBeGreaterThan(900);
    expect(n.rentSide).toBe(6000);
  });
  it("rent_rates_view (gates and inputs on the real fns) through the decoders", () => {
    const bad: string[] = [];
    for (const { in: i, out } of FX.rentRatesView) {
      const bytes = market({ bandBps: i.bandBps, rentMax: BigInt(i.rentMax), growthVersion: i.version, bound: i.bound, nCap: BigInt(i.nCap), kink: i.kink, oiLong: BigInt(i.oiLong), oiShort: BigInt(i.oiShort), lpNet: BigInt(i.lpNet), nLong: BigInt(i.nLong), nShort: BigInt(i.nShort), cap: BigInt(i.cap) });
      const r = Band.rentRatesFromStateV22(Band.decodeBandConfigV22(bytes), Band.decodeAssetBandStateV22(bytes), Band.decodeAssetRentStateV22(bytes));
      const l = r.long.toString(), sh = r.short.toString();
      if (out.length !== 2 || l !== out[0] || sh !== out[1]) bad.push(`${JSON.stringify(i)} got [${l},${sh}] want [${out}]`);
    }
    console.log(`compared rentRatesView: ${FX.rentRatesView.length}`);
    expect(bad.length, `${bad.length} mismatches, first 10:\n${bad.slice(0, 10).join("\n")}`).toBe(0);
    expect(FX.rentRatesView.length).toBe(2160);
  });
  it("a held full side pays the ceiling whatever the LP's size; below the knee nothing changes; per-slot exports are gone", () => {
    const base = { bandBps: 130, rentMax: 100n, bound: true, nCap: 1_000_000n, kink: 5000, oiLong: 10n };
    expect(Band.readBandRentViewV22(market({ ...base, nLong: 256n }))!.rentRates.long).toBe(100n);
    expect(Band.readBandRentViewV22(market({ ...base, nLong: 217n }))!.rentRates.long).toBe(0n);
    expect(Band.readBandRentViewV22(market({ ...base, nLong: 256n, growthVersion: 0 }))!.rentRates.long).toBe(0n);
    expect(Band.readBandRentViewV22(market({ ...base, nLong: 256n, nCap: 0n }))!.rentRates.long).toBe(0n);
    for (const gone of ["occRampV22", "occChargeStepV22", "decodeOccupancyStateV22", "occupancyDueV22", "decodeOccupancyCheckpointV22", "occupancyRatesFromStateV22"]) expect(gone in Band).toBe(false);
    expect("occupancy" in Band.readBandRentViewV22(market({ ...base }))!).toBe(false);
  });
  it("parsePortfolioV17 no longer reports an occupancy checkpoint", () => {
    const d = stampPortfolio(new Uint8Array(LAYOUT_V22.portfolio.accountLen), 19);
    expect("occupancyCheckpoint" in parsePortfolioV17(d)).toBe(false);
  });
});

describe("lot helpers: one conversion, sizes never round up", () => {
  it("conversions", () => {
    expect(Lot.lotPriceToTokenE6V22(40_000_000n, 5)).toBe(400n);
    expect(Lot.tokenPriceToLotE6V22(400n, 5)).toBe(40_000_000n);
    expect(Lot.lotsToTokensV22(7n, 3)).toBe(7000n);
    expect(Lot.qToTokenQV22(3_000_000n, 2)).toBe(300_000_000n);
    expect(Lot.tokenQToQV22(1_234_567n, 3)).toEqual({ q: 1_234n, remainderTokenQ: 567n });
    expect(Lot.tokenQToQV22(-1_234_567n, 3)).toEqual({ q: -1_234n, remainderTokenQ: -567n });
    expect(Lot.quantizeQToLotsV22(2_999_999n)).toEqual({ q: 2_000_000n, remainderQ: 999_999n });
    expect(Lot.quantizeQToLotsV22(-2_999_999n)).toEqual({ q: -2_000_000n, remainderQ: -999_999n });
    expect(() => Lot.lotsToTokensV22(1n, 16)).toThrow();
  });
  it("property: converting a size to lots and back never exceeds the input", () => {
    for (let lotExp = 0; lotExp <= 15; lotExp += 3) for (const t of [0n, 1n, 9n, 10n ** 6n - 1n, 123_456_789_012n, -999n, -1_000_000_000n]) {
      const { q } = Lot.tokenQToQV22(t, lotExp);
      const back = Lot.qToTokenQV22(q, lotExp);
      expect((back < 0n ? -back : back) <= (t < 0n ? -t : t)).toBe(true);
      const qq = Lot.quantizeQToLotsV22(t).q;
      expect((qq < 0n ? -qq : qq) <= (t < 0n ? -t : t)).toBe(true);
    }
  });
  it("lot exponent is read VERSION-keyed", () => {
    const d = stampMarket(new Uint8Array(LAYOUT_V22.marketGroupOff + LAYOUT_V22.marketGroupLen + LAYOUT_V22.assetSlotStride), 19);
    d[LAYOUT_V22.marketGroupOff + LAYOUT_V22.marketGroupLen + LAYOUT_V22.wrapperSlot.profileLotExp] = 4;
    expect(Lot.lotExpOfMarketV22(d)).toBe(4);
    expect(Lot.lotExpOfMarketV22(stampMarket(new Uint8Array(1350 + 2325), 18))).toBe(0);
    expect(() => Lot.lotExpOfMarketV22(stampMarket(new Uint8Array(1398 + 2661), 20))).toThrow(UnknownLayoutError);
    d[LAYOUT_V22.marketGroupOff + LAYOUT_V22.marketGroupLen + LAYOUT_V22.wrapperSlot.profileLotExp] = 16;
    expect(() => Lot.lotExpOfMarketV22(d)).toThrow(RangeError);
  });
});

describe("version-keyed predicates and discovery", () => {
  const v19 = () => stampMarket(new Uint8Array(1398 + 2661), 19);
  it("predicates accept every known VERSION, refuse the rest", () => {
    expect(knownWrapperVersions()).toEqual([18, 19]);
    for (const v of [18, 19]) { expect(isV17Account(stampMarket(new Uint8Array(1500), v))).toBe(true); expect(isV17MarketAccount(stampMarket(new Uint8Array(1500), v))).toBe(true); }
    expect(isV17MarketAccount(stampMarket(new Uint8Array(1500), 20))).toBe(false);
    expect(unknownMarketVersion(stampMarket(new Uint8Array(1500), 20))).toBe(20);
    expect(unknownMarketVersion(v19())).toBeNull();
  });
  it("registry / redemption parsers accept v2.2 headers", () => {
    expect(() => parseLpVaultRegistry(stampHeader(new Uint8Array(176), 5, 19))).not.toThrow();
    expect(() => parseLpRedemption(stampHeader(new Uint8Array(128), 6, 19))).not.toThrow();
    expect(() => parseLpVaultRegistry(stampHeader(new Uint8Array(176), 5, 20))).toThrow(UnknownLayoutError);
  });
  it("getMarketsByAddress discovers v2.2, skips an unknown VERSION loudly, and does not fail the batch", async () => {
    // fixed keys: no ed25519 keygen (the test needs distinct addresses, not valid curve points)
    const key = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
    const prog = key(1);
    const [a, b, c] = [key(2), key(3), key(4)];
    const mk = (d: Uint8Array) => ({ data: Buffer.from(d), owner: prog, executable: false, lamports: 1 });
    const conn = { getMultipleAccountsInfo: async () => [mk(stampMarket(new Uint8Array(1500), 18)), mk(v19()), mk(stampMarket(new Uint8Array(1500), 20))] };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const out = await getMarketsByAddress(conn as never, prog, [a, b, c]);
    expect(out.map((m) => [m.slabAddress.toBase58(), m.wrapperVersion])).toEqual([[a.toBase58(), 18], [b.toBase58(), 19]]);
    expect(warn.mock.calls.some((x) => String(x[0]).includes("VERSION 20"))).toBe(true);
    warn.mockRestore();
  });
});

describe("source scan: no bare VERSION 18 assertion", () => {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => { const p = join(dir, e.name); return e.isDirectory() ? (e.name === "__tests__" ? [] : walk(p)) : p.endsWith(".ts") ? [p] : []; });
  it("no `=== 18` / `!== 18` / `=== V17_EXPECTED_VERSION` comparison in src", () => {
    const bad: string[] = [];
    for (const f of walk(new URL("../src", import.meta.url).pathname)) {
      const text = readFileSync(f, "utf8");
      if (!text.includes("18") && !text.includes("V17_EXPECTED_VERSION")) continue; // every pattern below needs one of these literals
      text.split("\n").forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, "").replace(/\/\*.*?\*\//g, "");
        if (/(===|!==|==|!=)\s*18\b/.test(code) || /\b18\s*(===|!==|==|!=)/.test(code) || /(===|!==)\s*V17_EXPECTED_VERSION\b/.test(code) || /V17_EXPECTED_VERSION\s*(===|!==)/.test(code)) bad.push(`${f.split("/src/")[1]}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });
  it("NEGATIVE CONTROL: the scanner would catch one", () => {
    const re = (l: string) => /(===|!==|==|!=)\s*18\b/.test(l);
    expect(re("if (version !== 18) throw")).toBe(true);
    expect(re("const x = 184;")).toBe(false);
  });
});
