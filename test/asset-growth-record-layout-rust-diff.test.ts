/**
 * Byte-level differential: SDK `AssetGrowthV19` decoders (src/abi/growth-v19.ts) vs the Rust struct
 * `state::AssetGrowthV19` on percolator-prog feat/v22-rc23-2026-10-22 @ a436ab26.
 *
 * Every record here is built byte-by-byte from the Rust struct definition (src/v16_program.rs:8501-8586,
 * `#[repr(C)]`, bytemuck Pod), never from the SDK offset tables, so a drifted SDK offset shows up as a
 * mismatch instead of agreeing with itself. Rust read semantics mirrored:
 *   - `asset_growth_from_wrapper_bytes` v16_program.rs:8866-8885: version byte 0 -> Ok(None) with NO other read
 *     (junk allowed on this path); else read 120 B and `validate_asset_growth`.
 *   - `validate_asset_growth` :8822-8860: version != GROWTH_VERSION (growth_v19.rs:46, == 1) -> InvalidAccountData.
 *   - accessors :8622-8691: `vol_var_x100` / `rent_stamp64` read bytes 0..8 only with flags bit 0
 *     (GROWTH_FLAG_R3_LAYOUT, growth_v19.rs:2122), else 0; `vol_has_data` = flags bit 1 (:2124);
 *     `depth_tw` = 30..34 / 34..38 / 118..120.
 *   - constants :525-529 (ASSET_GROWTH_OFF 672, LEN 120, == RISK_LIMITS_OFF + 64, end == 792 ==
 *     MARKET_RESOLVED_RECEIPT_ONLY_OFF :509), ASSET_GROWTH_VERSION_FIELD_OFF :8590 (38).
 */
import { describe, it, expect } from "vitest";
import {
  decodeAssetGrowthRecordV19, decodeAssetGrowthFromSlotV19, decodeAssetGrowthV19, assetGrowthAccountOffsetV19,
  assetRiskLimitsAccountOffsetP1, collateralDecimalsOf,
  ASSET_GROWTH_SLOT_OFF, ASSET_GROWTH_LEN, ASSET_GROWTH_VERSION_FIELD_OFF, ASSET_GROWTH_FIELD_OFF,
  ASSET_GROWTH_LEGACY_FIELD_OFF, ASSET_GROWTH_DEPTH_FIELD_OFF, GROWTH_VERSION, ASSET_WRAPPER_SLOT_LEN,
} from "../src/index.js";
import type { AssetGrowthV19 } from "../src/index.js";
import { LAYOUT_V21, LAYOUT_V22_ROWS } from "../src/abi/layout.js";
import { stampMarket } from "./helpers/stamp.js";

// ---------------------------------------------------------------------------------------------------------------
// The Rust struct, field by field (name, offset, size, kind). Offsets are the `// a..b` comments + `offset_of!`
// asserts at v16_program.rs:8590-8616; `kind` is the Rust type: uN = native LE integer, bytesN = [u8; N] read LE
// by the accessor, arrN = [uN; 3].
// ---------------------------------------------------------------------------------------------------------------
type Kind = "u8" | "u16" | "u32" | "u64" | "bytes4" | "bytes2" | "arr_u32x3" | "arr_u16x3";
interface RustField { name: string; off: number; size: number; kind: Kind; line: number }
const RUST_FIELDS: readonly RustField[] = [
  { name: "vol_var_x100_le", off: 0, size: 4, kind: "bytes4", line: 8507 },
  { name: "rent_stamp64_le", off: 4, size: 4, kind: "bytes4", line: 8509 },
  { name: "ceil_slot", off: 8, size: 8, kind: "u64", line: 8511 },
  { name: "lambda_bps", off: 16, size: 4, kind: "u32", line: 8513 },
  { name: "l_launch_x100", off: 20, size: 2, kind: "u16", line: 8515 },
  { name: "l_tier_x100", off: 22, size: 2, kind: "u16", line: 8517 },
  { name: "ceil_x100", off: 24, size: 2, kind: "u16", line: 8519 },
  { name: "kink_bps", off: 26, size: 2, kind: "u16", line: 8521 },
  { name: "r_gap_bps", off: 28, size: 2, kind: "u16", line: 8523 },
  { name: "depth_tw_cur_le", off: 30, size: 4, kind: "bytes4", line: 8528 },
  { name: "depth_tw_prev_le", off: 34, size: 4, kind: "bytes4", line: 8530 },
  { name: "version", off: 38, size: 1, kind: "u8", line: 8532 },
  { name: "flags", off: 39, size: 1, kind: "u8", line: 8533 },
  { name: "util_fee_max_bps", off: 40, size: 2, kind: "u16", line: 8536 },
  { name: "rent_kink_bps", off: 42, size: 2, kind: "u16", line: 8540 },
  { name: "depth_source", off: 44, size: 1, kind: "u8", line: 8547 },
  { name: "attested_max_tier", off: 45, size: 1, kind: "u8", line: 8550 },
  { name: "collateral_decimals_p1", off: 46, size: 1, kind: "u8", line: 8554 },
  { name: "_reserved0", off: 47, size: 1, kind: "u8", line: 8555 },
  { name: "rent_n_cap_q", off: 48, size: 8, kind: "u64", line: 8560 },
  { name: "depth_e6", off: 56, size: 8, kind: "u64", line: 8562 },
  { name: "depth_slot", off: 64, size: 8, kind: "u64", line: 8564 },
  { name: "depth_prev_e6", off: 72, size: 8, kind: "u64", line: 8567 },
  { name: "depth_last_good_e6", off: 80, size: 8, kind: "u64", line: 8570 },
  { name: "depth_last_good_slot", off: 88, size: 8, kind: "u64", line: 8571 },
  { name: "tier_threshold_usd", off: 96, size: 12, kind: "arr_u32x3", line: 8574 },
  { name: "tier_leverage_x100", off: 108, size: 6, kind: "arr_u16x3", line: 8576 },
  { name: "depth_rise_slot64_le", off: 114, size: 4, kind: "bytes4", line: 8582 },
  { name: "depth_tw_bucket_le", off: 118, size: 2, kind: "bytes2", line: 8585 },
];
const RF = Object.fromEntries(RUST_FIELDS.map((f) => [f.name, f])) as Record<string, RustField>;

// Rust-side constants (a436ab26).
const RUST_ASSET_GROWTH_OFF = 672; // v16_program.rs:525
const RUST_ASSET_GROWTH_LEN = 120; // v16_program.rs:526 + size_of assert :8587-8588
const RUST_ASSET_RISK_LIMITS_OFF = 608; // :454 (608 on this tree: 512 control seq + 96)
const RUST_ASSET_RISK_LIMITS_LEN = 64; // :456
const RUST_MARKET_RESOLVED_RECEIPT_ONLY_OFF = 792; // :509
const RUST_VERSION_FIELD_OFF = 38; // :8590
const RUST_GROWTH_VERSION = 1; // growth_v19.rs:46
const RUST_FLAG_R3 = 0x01; // growth_v19.rs:2122
const RUST_FLAG_VOL = 0x02; // growth_v19.rs:2124
const RUST_DEPTH_SOURCE_MASK = 0x03; // growth_v19.rs:1093
const RUST_DEPTH_PREV_REAL = 0x04; // growth_v19.rs:1124
const RUST_DEPTH_DEX_PINNED = 0x40; // growth_v19.rs:1106
const RUST_DEPTH_EVER = 0x80; // growth_v19.rs:1097

// Seeded PRNG (xorshift32) so every run builds the same rows.
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
}
const u64From = (r: () => number): bigint => (BigInt(r()) << 32n) | BigInt(r());

/** A Rust-side record value: one entry per struct field (integers as bigint/number, arrays as tuples). */
type RustRec = Record<string, number | bigint | number[]>;

/** Serialise like `bytemuck::bytes_of(&AssetGrowthV19)`: each field LE at its Rust offset. */
function rustBytes(rec: RustRec): Uint8Array {
  const b = new Uint8Array(RUST_ASSET_GROWTH_LEN);
  const v = new DataView(b.buffer);
  for (const f of RUST_FIELDS) {
    const x = rec[f.name];
    switch (f.kind) {
      case "u8": b[f.off] = x as number; break;
      case "u16": v.setUint16(f.off, x as number, true); break;
      case "u32": v.setUint32(f.off, x as number, true); break;
      case "u64": v.setBigUint64(f.off, x as bigint, true); break;
      case "bytes4": v.setUint32(f.off, x as number, true); break; // `from_le_bytes` of a [u8; 4]
      case "bytes2": v.setUint16(f.off, x as number, true); break;
      case "arr_u32x3": (x as number[]).forEach((e, i) => v.setUint32(f.off + 4 * i, e, true)); break;
      case "arr_u16x3": (x as number[]).forEach((e, i) => v.setUint16(f.off + 2 * i, e, true)); break;
    }
  }
  return b;
}

function seededRustRec(r: () => number, version: number, flags: number): RustRec {
  return {
    vol_var_x100_le: r(), rent_stamp64_le: r(), ceil_slot: u64From(r), lambda_bps: r(),
    l_launch_x100: r() & 0xffff, l_tier_x100: r() & 0xffff, ceil_x100: r() & 0xffff, kink_bps: r() & 0xffff, r_gap_bps: r() & 0xffff,
    depth_tw_cur_le: r(), depth_tw_prev_le: r(), version, flags,
    util_fee_max_bps: r() & 0xffff, rent_kink_bps: r() & 0xffff, depth_source: r() & 0xff, attested_max_tier: r() & 0xff,
    collateral_decimals_p1: r() & 0xff, _reserved0: r() & 0xff, rent_n_cap_q: u64From(r), depth_e6: u64From(r),
    depth_slot: u64From(r), depth_prev_e6: u64From(r), depth_last_good_e6: u64From(r), depth_last_good_slot: u64From(r),
    tier_threshold_usd: [r(), r(), r()], tier_leverage_x100: [r() & 0xffff, r() & 0xffff, r() & 0xffff],
    depth_rise_slot64_le: r(), depth_tw_bucket_le: r() & 0xffff,
  };
}

/**
 * What the Rust struct + accessors say each SDK-decoded field is, for a record the read path accepts (version 1).
 * `cLaunchAtoms` is the retired u64 at 0..8 (struct doc :8502-8506) that Rust no longer reads; the SDK names it
 * on a flags-bit-0-clear record and returns 0 otherwise.
 */
function rustExpected(rec: RustRec, raw: Uint8Array): AssetGrowthV19 {
  const flags = rec.flags as number;
  const r3 = (flags & RUST_FLAG_R3) !== 0;
  const ds = rec.depth_source as number;
  return {
    cLaunchAtoms: r3 ? 0n : new DataView(raw.buffer, raw.byteOffset).getBigUint64(0, true),
    r3Layout: r3,
    volHasData: (flags & RUST_FLAG_VOL) !== 0,
    volVarX100: r3 ? (rec.vol_var_x100_le as number) : 0, // :8639-8645
    rentStamp64: r3 ? (rec.rent_stamp64_le as number) : 0, // :8653-8659
    depthTw: { curTokens: rec.depth_tw_cur_le as number, prevTokens: rec.depth_tw_prev_le as number, bucketP1: rec.depth_tw_bucket_le as number }, // :8686-8692
    rentKinkBps: rec.rent_kink_bps as number,
    rentNCapQ: rec.rent_n_cap_q as bigint,
    ceilSlot: rec.ceil_slot as bigint,
    lambdaBps: rec.lambda_bps as number,
    lLaunchX100: rec.l_launch_x100 as number,
    lTierX100: rec.l_tier_x100 as number,
    ceilX100: rec.ceil_x100 as number,
    kinkBps: rec.kink_bps as number,
    rGapBps: rec.r_gap_bps as number,
    version: rec.version as number,
    flags,
    utilFeeMaxBps: rec.util_fee_max_bps as number,
    depthSource: ds & RUST_DEPTH_SOURCE_MASK,
    depthEver: (ds & RUST_DEPTH_EVER) !== 0,
    depthPrevReal: (ds & RUST_DEPTH_PREV_REAL) !== 0,
    depthDexPinned: (ds & RUST_DEPTH_DEX_PINNED) !== 0,
    attestedMaxTier: rec.attested_max_tier as number,
    collateralDecimalsP1: rec.collateral_decimals_p1 as number,
    collateralDecimals: collateralDecimalsOf(rec.collateral_decimals_p1 as number),
    depthRiseSlot64: rec.depth_rise_slot64_le as number,
    depthE6: rec.depth_e6 as bigint,
    depthSlot: rec.depth_slot as bigint,
    depthPrevE6: rec.depth_prev_e6 as bigint,
    depthLastGoodE6: rec.depth_last_good_e6 as bigint,
    depthLastGoodSlot: rec.depth_last_good_slot as bigint,
    tierThresholdUsd: rec.tier_threshold_usd as unknown as AssetGrowthV19["tierThresholdUsd"],
    tierLeverageX100: rec.tier_leverage_x100 as unknown as AssetGrowthV19["tierLeverageX100"],
  };
}

describe("AssetGrowthV19 layout vs Rust struct (a436ab26 v16_program.rs:8501)", () => {
  it("Rust struct tiles 0..120 with no padding (repr(C) Pod)", () => {
    let at = 0;
    for (const f of RUST_FIELDS) { expect(f.off, f.name).toBe(at); at += f.size; }
    expect(at).toBe(RUST_ASSET_GROWTH_LEN);
  });

  it("every SDK offset constant matches the Rust field offset (per-field report)", () => {
    const F = ASSET_GROWTH_FIELD_OFF; const D = ASSET_GROWTH_DEPTH_FIELD_OFF; const L = ASSET_GROWTH_LEGACY_FIELD_OFF;
    // [SDK name, SDK offset, Rust field]
    const pairs: [string, number, string][] = [
      ["volVarX100", F.volVarX100, "vol_var_x100_le"], ["rentStamp64", F.rentStamp64, "rent_stamp64_le"],
      ["ceilSlot", F.ceilSlot, "ceil_slot"], ["lambdaBps", F.lambdaBps, "lambda_bps"], ["lLaunchX100", F.lLaunchX100, "l_launch_x100"],
      ["lTierX100", F.lTierX100, "l_tier_x100"], ["ceilX100", F.ceilX100, "ceil_x100"], ["kinkBps", F.kinkBps, "kink_bps"],
      ["rGapBps", F.rGapBps, "r_gap_bps"], ["depthTwCur", F.depthTwCur, "depth_tw_cur_le"], ["depthTwPrev", F.depthTwPrev, "depth_tw_prev_le"],
      ["version", F.version, "version"], ["flags", F.flags, "flags"], ["utilFeeMaxBps", F.utilFeeMaxBps, "util_fee_max_bps"],
      ["reserved(=rent_kink start)", F.reserved, "rent_kink_bps"],
      ["depthSource", D.depthSource, "depth_source"], ["attestedMaxTier", D.attestedMaxTier, "attested_max_tier"],
      ["collateralDecimalsP1", D.collateralDecimalsP1, "collateral_decimals_p1"], ["depthE6", D.depthE6, "depth_e6"],
      ["depthSlot", D.depthSlot, "depth_slot"], ["depthPrevE6", D.depthPrevE6, "depth_prev_e6"],
      ["depthLastGoodE6", D.depthLastGoodE6, "depth_last_good_e6"], ["depthLastGoodSlot", D.depthLastGoodSlot, "depth_last_good_slot"],
      ["tierThresholdUsd", D.tierThresholdUsd, "tier_threshold_usd"], ["tierLeverageX100", D.tierLeverageX100, "tier_leverage_x100"],
      ["depthRiseSlot64", D.depthRiseSlot64, "depth_rise_slot64_le"], ["depthTwBucket", D.depthTwBucket, "depth_tw_bucket_le"],
      ["legacy cLaunchAtoms", L.cLaunchAtoms, "vol_var_x100_le"], // retired u64 0..8 (doc :8502-8506)
      ["legacy allocAlphaBps", L.allocAlphaBps, "depth_tw_cur_le"], ["legacy cushionTargetBps", L.cushionTargetBps, "depth_tw_prev_le"],
    ];
    const report = pairs.map(([sdk, off, rust]) => `${sdk}@${off} vs ${rust}@${RF[rust]!.off} (:${RF[rust]!.line}) ${off === RF[rust]!.off ? "match" : "MISMATCH"}`);
    expect(report.filter((l) => l.endsWith("MISMATCH"))).toEqual([]);
    // legacy dials 32 / 36 sit inside the 4-byte window words (2 bytes in), as the pre-round-3 u16 dials did
    expect([L.allocBufferBps, L.cushionShareBps]).toEqual([RF.depth_tw_cur_le!.off + 2, RF.depth_tw_prev_le!.off + 2]);
    expect(ASSET_GROWTH_VERSION_FIELD_OFF).toBe(RUST_VERSION_FIELD_OFF);
    expect(ASSET_GROWTH_SLOT_OFF).toBe(RUST_ASSET_GROWTH_OFF);
    expect(ASSET_GROWTH_LEN).toBe(RUST_ASSET_GROWTH_LEN);
    expect(GROWTH_VERSION).toBe(RUST_GROWTH_VERSION);
    expect(ASSET_WRAPPER_SLOT_LEN).toBe(1024); // ASSET_ORACLE_WRAPPER_LEN :381
    // :527-529 slot packing
    expect(RUST_ASSET_GROWTH_OFF).toBe(RUST_ASSET_RISK_LIMITS_OFF + RUST_ASSET_RISK_LIMITS_LEN);
    expect(ASSET_GROWTH_SLOT_OFF + ASSET_GROWTH_LEN).toBe(RUST_MARKET_RESOLVED_RECEIPT_ONLY_OFF);
  });

  it("round-trips 4,000 seeded Rust-built records (all flag bytes incl. unknown bits), every decoded field", () => {
    const r = rng(0xa436ab26);
    let rows = 0;
    for (let i = 0; i < 4_000; i++) {
      const flags = i < 256 ? i : r() & 0xff; // first 256 rows sweep every flags byte (legacy 0, R3, VOL, LEV_GUARD, junk)
      const rec = seededRustRec(r, RUST_GROWTH_VERSION, flags);
      const raw = rustBytes(rec);
      const got = decodeAssetGrowthRecordV19(raw);
      expect(got, `row ${i}`).toEqual(rustExpected(rec, raw));
      // and from a full 1024-byte wrapper slot at +672, junk around it
      if (i % 50 === 0) {
        const slot = new Uint8Array(ASSET_WRAPPER_SLOT_LEN).fill(0xa5);
        slot.set(raw, RUST_ASSET_GROWTH_OFF);
        expect(decodeAssetGrowthFromSlotV19(slot)).toEqual(got);
      }
      rows++;
    }
    expect(rows).toBe(4_000);
  }, 30_000); // ~1 s idle; 5 s default times out at load 35

  it("single-field probes: a value written only into one Rust field moves only the mapped SDK field", () => {
    // all-zero version-1 base, flags R3 so bytes 0..8 are live
    const base: RustRec = seededRustRec(() => 0, RUST_GROWTH_VERSION, RUST_FLAG_R3);
    const baseRaw = rustBytes(base);
    const baseDec = decodeAssetGrowthRecordV19(baseRaw) as AssetGrowthV19;
    for (const f of RUST_FIELDS) {
      if (f.name === "version" || f.name === "flags") continue;
      const rec = { ...base };
      const big = f.kind === "u64";
      const arr = f.kind.startsWith("arr");
      rec[f.name] = arr ? (f.kind === "arr_u32x3" ? [0x01020304, 0x05060708, 0x090a0b0c] : [0x0102, 0x0304, 0x0506]) : big ? 0x0102030405060708n : (f.size === 1 ? 0x81 : f.size === 2 ? 0x0102 : 0x01020304);
      const raw = rustBytes(rec);
      const dec = decodeAssetGrowthRecordV19(raw) as AssetGrowthV19;
      expect(dec, f.name).toEqual(rustExpected(rec, raw));
      if (f.name === "_reserved0") expect(dec).toEqual(baseDec); // not surfaced by the SDK (Rust validates it 0)
      else expect(dec, `${f.name} must change some SDK field`).not.toEqual(baseDec);
    }
  });

  it("legacy record (flags bit 0 clear): 0..8 is the retired c_launch u64; Rust reads vol / rent stamp as 0", () => {
    const r = rng(7);
    for (const flags of [0x00, 0x04]) { // pre-round-3, and LEV_GUARD-only (passes growth_flags_ok growth_v19.rs:2132; migrations always add bit 0, :8674)
      const rec = seededRustRec(r, 1, flags);
      const raw = rustBytes(rec);
      const g = decodeAssetGrowthRecordV19(raw) as AssetGrowthV19;
      expect([g.r3Layout, g.volVarX100, g.rentStamp64]).toEqual([false, 0, 0]);
      expect(g.cLaunchAtoms).toBe((BigInt(rec.rent_stamp64_le as number) << 32n) | BigInt(rec.vol_var_x100_le as number));
    }
  });
});

describe("refusal cases (Rust read path asset_growth_from_wrapper_bytes :8866)", () => {
  it("version 0: OFF -> null even with every other byte junk (Rust reads only byte 38, :8873-8879)", () => {
    const junk = new Uint8Array(120).fill(0xff); junk[38] = 0;
    expect(decodeAssetGrowthRecordV19(junk)).toBeNull();
    const r = rng(11);
    for (let i = 0; i < 200; i++) {
      const raw = rustBytes(seededRustRec(r, 0, r() & 0xff));
      expect(decodeAssetGrowthRecordV19(raw)).toBeNull();
    }
  });

  it("wrong version 2..255: Rust validate_asset_growth refuses (:8833 InvalidAccountData), SDK must not decode it", () => {
    const r = rng(13);
    for (let ver = 2; ver <= 255; ver++) {
      const raw = rustBytes(seededRustRec(r, ver, RUST_FLAG_R3));
      expect(() => decodeAssetGrowthRecordV19(raw), `version ${ver}`).toThrow(/version/);
      const slot = new Uint8Array(1024); slot.set(raw, 672);
      expect(() => decodeAssetGrowthFromSlotV19(slot)).toThrow(/version/);
    }
  });

  it("all-0xFF record (version 255): refused like Rust", () => {
    expect(() => decodeAssetGrowthRecordV19(new Uint8Array(120).fill(0xff))).toThrow(/version/);
    expect(() => decodeAssetGrowthFromSlotV19(new Uint8Array(1024).fill(0xff))).toThrow(/version/);
  });

  it("truncated / oversized record and short slot throw (Rust `.get(off..off+120)` -> InvalidAccountLen)", () => {
    const good = rustBytes(seededRustRec(rng(17), 1, 1));
    for (let n = 0; n < 120; n++) expect(() => decodeAssetGrowthRecordV19(good.subarray(0, n)), `len ${n}`).toThrow(/120 bytes/);
    const over = new Uint8Array(121); over.set(good);
    expect(() => decodeAssetGrowthRecordV19(over)).toThrow(/120 bytes/);
    for (const n of [0, 672, 710, 711, 791]) expect(() => decodeAssetGrowthFromSlotV19(new Uint8Array(n)), `slot ${n}`).toThrow(/too short/);
    expect(decodeAssetGrowthFromSlotV19(new Uint8Array(792))).toBeNull();
  });
});

describe("account offset + decodeAssetGrowthV19 (Rust asset_growth_range :3713)", () => {
  it("offset = slot base + stride*i + 672 on v2.1 and every v2.2 row", () => {
    for (const layout of [LAYOUT_V21, ...Object.values(LAYOUT_V22_ROWS)]) {
      for (const i of [0, 1, 2, 5, 31]) {
        const want = layout.marketGroupOff + layout.marketGroupLen + layout.assetSlotStride * i + RUST_ASSET_GROWTH_OFF;
        expect(assetGrowthAccountOffsetV19(i, layout), `${layout.name} ${i}`).toBe(want);
        expect(assetGrowthAccountOffsetV19(i, layout)).toBe(assetRiskLimitsAccountOffsetP1(i, layout) - RUST_ASSET_RISK_LIMITS_OFF + RUST_ASSET_GROWTH_OFF);
      }
    }
    for (const bad of [-1, 1.5, Number.NaN]) expect(() => assetGrowthAccountOffsetV19(bad)).toThrow(/assetIndex/);
  });

  it("decodes a Rust-built record from a synthetic market account; refuses wrong version and truncation", () => {
    const off1 = assetGrowthAccountOffsetV19(1);
    const mkt = new Uint8Array(off1 + 120 + 8); stampMarket(mkt);
    const rec = seededRustRec(rng(19), 1, RUST_FLAG_R3 | RUST_FLAG_VOL);
    const raw = rustBytes(rec);
    mkt.set(raw, off1);
    expect(decodeAssetGrowthV19(mkt, 1)).toEqual(rustExpected(rec, raw));
    expect(decodeAssetGrowthV19(mkt, 0)).toBeNull();
    mkt[off1 + 38] = 2;
    expect(() => decodeAssetGrowthV19(mkt, 1)).toThrow(/version/);
    expect(() => decodeAssetGrowthV19(mkt.subarray(0, off1 + 119), 1)).toThrow(/too short/);
  });
});
