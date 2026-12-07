// Mutation killers for parseMarketGroupV17OI (src/solana/slab.ts), the open-interest reader the app and keeper use
// for OI caps. v17-oi.test.ts lets 12 real mutants through (report J-20261124-SDK-REPORT-V17OICOLOCATEDMUT); each
// test below names the mutants it kills. Buffers are built byte by byte at hard-coded offsets (not read from the
// layout table), so a layout-table mutant cannot move the fixture and the reader together. No RPC.
import { describe, it, expect } from "vitest";
import { parseMarketGroupV17OI, V17_MAGIC, V17_KIND_MARKET } from "../slab.js";

// Ground truth, hard-coded on purpose.
const GROUP_OFF = 592; // wrapper header 16 + wrapper config 576
const WRAPPER_SLOT = 1024; // engine slot starts after the 1024-byte wrapper prefix
const OI_LONG = 289; // AssetStateV16Account.oi_eff_long_q (engine-slot relative)
const OI_SHORT = 305; // AssetStateV16Account.oi_eff_short_q
const U128_MAX = (1n << 128n) - 1n;

type Geo = { name: string; version: number; groupLen: number; stride: number; insurance: number };
// v2.1 (VERSION 18): 758-byte market group, 2325-byte slot, insurance at group+301.
const V18: Geo = { name: "v2.1 (VERSION 18)", version: 18, groupLen: 758, stride: 2325, insurance: 301 };
// v2.2 (VERSION 19) variant C (default, upstream 083a0d08): 790-byte group, insurance at group+333, 2661-byte slot.
const V19_C: Geo = { name: "v2.2 variant C (VERSION 19)", version: 19, groupLen: 790, stride: 2661, insurance: 333 };
// v2.2 (VERSION 19) variant B: 806-byte group, insurance at group+349, same slot.
const V19_B: Geo = { name: "v2.2 variant B (VERSION 19)", version: 19, groupLen: 806, stride: 2661, insurance: 349 };

function w128(v: DataView, off: number, x: bigint): void {
  v.setBigUint64(off, x & 0xffff_ffff_ffff_ffffn, true);
  v.setBigUint64(off + 8, x >> 64n, true);
}

/**
 * A market with whole slots `slots` ([long, short] OI each) plus, optionally, `tailBytes` of one cut-off slot whose OI
 * fields are written as `tailOi`.
 */
function market(
  g: Geo,
  slots: Array<[bigint, bigint]>,
  opts: { insurance?: bigint; tailBytes?: number; tailOi?: [bigint, bigint] } = {},
): Uint8Array {
  const base = GROUP_OFF + g.groupLen;
  const buf = new Uint8Array(base + slots.length * g.stride + (opts.tailBytes ?? 0));
  const v = new DataView(buf.buffer);
  v.setBigUint64(0, V17_MAGIC, true);
  v.setUint16(8, g.version, true);
  buf[10] = V17_KIND_MARKET;
  w128(v, GROUP_OFF + g.insurance, opts.insurance ?? 0n);
  const all = opts.tailOi ? [...slots, opts.tailOi] : slots;
  all.forEach(([l, s], i) => {
    const eo = base + i * g.stride + WRAPPER_SLOT;
    w128(v, eo + OI_LONG, l);
    w128(v, eo + OI_SHORT, s);
  });
  return buf;
}

describe("parseMarketGroupV17OI killers: assets[] keeps one-sided and 1-unit slots", () => {
  // Kills M09 (|| -> &&), M11 (long-only filter), M12 (short-only filter), M13 (sum > 1 drops 1-unit slots).
  it("long-only, short-only and 1-unit slots are all active; an all-zero slot is not", () => {
    const oi = parseMarketGroupV17OI(market(V18, [[700n, 0n], [0n, 300n], [1n, 0n], [0n, 0n], [0n, 1n]]));
    expect(oi.assets).toEqual([
      { assetIndex: 0, oiEffLongQ: 700n, oiEffShortQ: 0n },
      { assetIndex: 1, oiEffLongQ: 0n, oiEffShortQ: 300n },
      { assetIndex: 2, oiEffLongQ: 1n, oiEffShortQ: 0n },
      { assetIndex: 4, oiEffLongQ: 0n, oiEffShortQ: 1n },
    ]);
    expect(oi.totalLongOiQ).toBe(701n);
    expect(oi.totalShortOiQ).toBe(301n);
  });
});

describe("parseMarketGroupV17OI killers: assetIndex is the slot index", () => {
  // Kills M14 (assetIndex = position in assets[]).
  it("an empty slot 0 leaves the active slot at assetIndex 1", () => {
    const oi = parseMarketGroupV17OI(market(V18, [[0n, 0n], [5n, 6n]]));
    expect(oi.assets).toEqual([{ assetIndex: 1, oiEffLongQ: 5n, oiEffShortQ: 6n }]);
    expect(oi.totalLongOiQ).toBe(5n);
    expect(oi.totalShortOiQ).toBe(6n);
  });
});

describe("parseMarketGroupV17OI killers: u128 fields are unsigned at bit 127", () => {
  // Kills M36 / M37 / M38 (long OI, short OI, insurance read as signed i128).
  it("OI and insurance with the top bit set read as large positive values", () => {
    const top = (1n << 127n) + 9n;
    const oi = parseMarketGroupV17OI(market(V18, [[top, U128_MAX]], { insurance: U128_MAX }));
    expect(oi.insuranceBalance).toBe(U128_MAX);
    expect(oi.totalLongOiQ).toBe(top);
    expect(oi.totalShortOiQ).toBe(U128_MAX);
    expect(oi.assets).toEqual([{ assetIndex: 0, oiEffLongQ: top, oiEffShortQ: U128_MAX }]);
  });
});

describe("parseMarketGroupV17OI killers: a partial trailing slot is not counted", () => {
  // Kills M20 (i <= slotCount) and M31 (slotCount = ceil). Depends on today's non-strict length handling
  // (strictLength: false); if the reader starts rejecting a partial tail, this case should become a throw test.
  it("OI bytes in a cut-off slot after the last whole slot are ignored", () => {
    // The tail holds slot 1's OI fields (wrapper + 305 + 16 = 1345 bytes) but is shorter than a whole slot.
    // The tail must reach at least slot 1's shortOff + 16 (and stay under one stride): shorter tails trip the reader's
    // truncation break, so M20/M31 would never read them (market() itself throws first when tailOi is set).
    // Pinned here so a refactor of market() cannot move it.
    const buf = market(V18, [[10n, 20n]], { tailBytes: WRAPPER_SLOT + OI_SHORT + 16, tailOi: [999n, 888n] });
    expect(buf.length).toBe(GROUP_OFF + V18.groupLen + V18.stride + WRAPPER_SLOT + OI_SHORT + 16);
    const oi = parseMarketGroupV17OI(buf);
    expect(oi.totalLongOiQ).toBe(10n);
    expect(oi.totalShortOiQ).toBe(20n);
    expect(oi.assets).toEqual([{ assetIndex: 0, oiEffLongQ: 10n, oiEffShortQ: 20n }]);
  });
});

describe("parseMarketGroupV17OI killers: v2.2 (VERSION 19) markets", () => {
  // Kills M27 (v2.2 oi_eff_long_q 289 -> 273) and M28 (v2.2 oi_eff_short_q 305 -> 321): v17-oi.test.ts only builds
  // VERSION 18 markets, so nothing else pins the v2.2 OI offsets.
  for (const g of [V19_C, V19_B]) {
    it(`${g.name}: reads OI at engine slot +289/+305 and insurance at group+${g.insurance}`, () => {
      const oi = parseMarketGroupV17OI(market(g, [[11n, 22n], [0n, 0n], [33n, 44n]], { insurance: 555n }));
      expect(oi.insuranceBalance).toBe(555n);
      expect(oi.totalLongOiQ).toBe(44n);
      expect(oi.totalShortOiQ).toBe(66n);
      expect(oi.assets).toEqual([
        { assetIndex: 0, oiEffLongQ: 11n, oiEffShortQ: 22n },
        { assetIndex: 2, oiEffLongQ: 33n, oiEffShortQ: 44n },
      ]);
    });
  }
});
