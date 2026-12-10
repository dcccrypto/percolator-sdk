/**
 * Differential: the LP vault allocation dials (how much Earn capital tag 103 lends to the vault LP, how much stays
 * liquid for redemptions) — SDK vs a line-by-line TS transcription of percolator-prog
 * origin/feat/v22-rc23-2026-10-22 @ c7442467 (read with `git show`, not built):
 *
 *   src/growth_v19.rs   ALLOC_ALPHA_MAX_BAND_BPS :956-959 (devnet 7000 / mainnet 6000), F3_PROVEN :966,
 *                       ALLOC_ALPHA_MAX_UNPROVEN_BPS :968, alloc_alpha_max_bps_for :975-983,
 *                       alloc_alpha_max_bps :988-990, alloc_alpha_in_force_bps_for :997-1003,
 *                       alloc_alpha_in_force_bps :1006-1008
 *   src/vault_lp_v18.rs ALLOC_ALPHA_DEFAULT_BPS :712, ALLOC_ALPHA_MAX_BPS :714, ALLOC_BUFFER_MIN_BPS :717,
 *                       CUSHION_TARGET/SHARE_DEFAULT_BPS :946-947
 *   src/v16_program.rs  p2b_set_vault_lp_dials :44431, clamp :44444, refusal :44445-44452, accounts [3]/[4]/[5] + UA
 *                       writable :44453-44456; validate_vault_lp_ext :7430-7445; tag-99 decode :11007-11037;
 *                       tag-103 decode :11063-11065; trailing-byte refusal :11185-11187; handle_vault_lp_allocate
 *                       accounts :43404-43424, bond tranche [9] :43467, lev guard [10] :43472; alpha in force
 *                       at the limit :41011; ext tails 78 [7] :36765, 97 [11] :40300, 98 [8] :40533;
 *                       load_or_create_vault_lp_ext (ext + registry writable) :40769-40809; legacy tag-99
 *                       guard :44387-44393, VAULT_LP_MAX_LEV_BPS :571
 *
 * Mismatch = a row where the SDK accepts what the program refuses or refuses what it accepts. The program as built
 * has F3_PROVEN = false; f3-on rows exercise the `_for` cores (pure, both values) and, for the F3-unaware SDK
 * validators, are counted separately and must only ever be STRICTER than an f3-on build (never looser).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import {
  allocAlphaMaxBpsP2b, allocAlphaInForceBpsP2b, assertVaultLpDialsP2b, encodeSetVaultLpRiskV19P2b,
  encodeVaultLpAllocateP2b, ACCOUNTS_VAULT_LP_ALLOCATE_P2B, ACCOUNTS_VAULT_LP_ALLOCATE_BOND_P2B,
  ACCOUNTS_SET_VAULT_LP_RISK_V19_P2B, VAULT_LP_EXT_TAIL_INDEX_P2B, F3_PROVEN_P2B, ALLOC_ALPHA_MAX_BAND_BPS_P2B,
  ALLOC_ALPHA_MAX_UNPROVEN_BPS_P2B, ALLOC_ALPHA_MAX_BPS_P2B, ALLOC_ALPHA_DEFAULT_BPS_P2B, ALLOC_BUFFER_MIN_BPS_P2B,
  ALLOC_BUFFER_DEFAULT_BPS_P2B, CUSHION_TARGET_DEFAULT_BPS_P2B, CUSHION_SHARE_DEFAULT_BPS_P2B, U128_MAX_P2B,
  VAULT_LP_EXT_FIELD_OFF_P2B,
} from "../src/abi/p2b-earn.js";
import type { VaultLpDialsP2b } from "../src/abi/p2b-earn.js";
import { decodeVaultLpExtV19, buildVaultLpAllocateIxP2b, buildSetVaultLpRiskV19IxP2b, deriveVaultLpExtP2b } from "../src/solana/p2b-earn.js";
import { NAV_FLOW_TAILS_V22 } from "../src/solana/v22-nav-flow.js";
import { deriveLpVaultRegistry } from "../src/solana/pda.js";
import { deriveBondTrancheV22 } from "../src/abi/v22-wire.js";

// ── Rust constants @ c7442467 ─────────────────────────────────────────────────────────────────────────────────────
const RS = {
  ALLOC_ALPHA_MAX_BAND_BPS: 7_000, // growth_v19.rs:957 (#[cfg(feature = "devnet")]; :959 mainnet 6_000)
  F3_PROVEN: false, // growth_v19.rs:966
  ALLOC_ALPHA_MAX_UNPROVEN_BPS: 5_000, // growth_v19.rs:968
  ALLOC_ALPHA_DEFAULT_BPS: 5_000, // vault_lp_v18.rs:712
  ALLOC_ALPHA_MAX_BPS: 5_000, // vault_lp_v18.rs:714
  ALLOC_BUFFER_DEFAULT_BPS: 3_000, // vault_lp_v18.rs:716
  ALLOC_BUFFER_MIN_BPS: 3_000, // vault_lp_v18.rs:717
  CUSHION_TARGET_DEFAULT_BPS: 2_000, // vault_lp_v18.rs:946
  CUSHION_SHARE_DEFAULT_BPS: 5_000, // vault_lp_v18.rs:947
  VAULT_LP_EXT_VERSION: 1,
  VAULT_LP_MAX_LEV_BPS: 50_000, // v16_program.rs:571
} as const;

// growth_v19.rs:975-983
function rs_alloc_alpha_max_bps_for(f3_proven: boolean, band_on: boolean): number {
  if (band_on && f3_proven) return RS.ALLOC_ALPHA_MAX_BAND_BPS;
  else if (band_on) return RS.ALLOC_ALPHA_MAX_UNPROVEN_BPS;
  else return RS.ALLOC_ALPHA_MAX_BPS;
}
// growth_v19.rs:988-990
const rs_alloc_alpha_max_bps = (band_on: boolean): number => rs_alloc_alpha_max_bps_for(RS.F3_PROVEN, band_on);
// growth_v19.rs:997-1003
function rs_alloc_alpha_in_force_bps_for(f3_proven: boolean, stored: number): number {
  return f3_proven || stored <= RS.ALLOC_ALPHA_MAX_UNPROVEN_BPS ? stored : RS.ALLOC_ALPHA_MAX_UNPROVEN_BPS;
}
// growth_v19.rs:1006-1008
const rs_alloc_alpha_in_force_bps = (stored: number): number => rs_alloc_alpha_in_force_bps_for(RS.F3_PROVEN, stored);

type Dials = [alpha: number, buffer: number, target: number, share: number]; // u16 each

/** v16_program.rs:44445-44452 (`p2b_set_vault_lp_dials`): true = Err(InvalidInstruction). `f3` selects the build. */
function rs_set_dials_refused(clamp: boolean, d: Dials, f3: boolean = RS.F3_PROVEN): boolean {
  const [alpha, buffer, target, share] = d;
  return alpha > rs_alloc_alpha_max_bps_for(f3, clamp)
    || !(buffer >= RS.ALLOC_BUFFER_MIN_BPS && buffer <= 10_000)
    || target > 10_000
    || share > 10_000
    || (target === 0) !== (share === 0);
}

/** v16_program.rs:7430-7445 (`validate_vault_lp_ext`): true = Err(InvalidAccountData). */
function rs_validate_vault_lp_ext_refused(version: number, marketGroupZero: boolean, d: Dials): boolean {
  const [alpha, buffer, target, share] = d;
  return version !== RS.VAULT_LP_EXT_VERSION || marketGroupZero
    || alpha > RS.ALLOC_ALPHA_MAX_BAND_BPS
    || buffer < RS.ALLOC_BUFFER_MIN_BPS || buffer > 10_000
    || target > 10_000 || share > 10_000
    || (target === 0) !== (share === 0);
}

// ── Rust instruction decoder (v16_program.rs:10288 decode; read_* :12428; trailing refusal :11185-11187) ──────────
class Rd {
  constructor(public b: Uint8Array, public o = 0) {}
  take(n: number): Uint8Array { if (this.b.length - this.o < n) throw new Error("InvalidInstructionData"); const s = this.b.subarray(this.o, this.o + n); this.o += n; return s; }
  uN(n: number): bigint { const s = this.take(n); let v = 0n; for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(s[i]); return v; }
  get empty(): boolean { return this.o === this.b.length; }
}
type RsIx =
  | { tag: 103; amount: bigint }
  | { tag: 99; v19: false; assetIndex: number; skewSlope: bigint; skewMax: bigint; levCapQ: bigint; levMaxImr: number; vlpMaxLev: number; matcher: Uint8Array }
  | { tag: 99; v19: true; assetIndex: number; skewSlope: bigint; skewMax: bigint; levCapQ: bigint; levMaxImr: number; vlpMaxLev: number; matcher: Uint8Array; dials: Dials };
function rs_decode(input: Uint8Array): RsIx {
  if (input.length === 0) throw new Error("InvalidInstructionData");
  const r = new Rd(input, 1);
  let ix: RsIx;
  switch (input[0]) {
    case 103: // :11063-11065
      ix = { tag: 103, amount: r.uN(16) };
      break;
    case 99: { // :11007-11037
      const base = {
        assetIndex: Number(r.uN(2)), skewSlope: r.uN(8), skewMax: r.uN(8), levCapQ: r.uN(16), levMaxImr: Number(r.uN(2)),
        vlpMaxLev: Number(r.uN(4)), matcher: r.take(32).slice(),
      };
      if (r.empty) ix = { tag: 99, v19: false, ...base };
      else ix = { tag: 99, v19: true, ...base, dials: [Number(r.uN(2)), Number(r.uN(2)), Number(r.uN(2)), Number(r.uN(2))] };
      break;
    }
    default: throw new Error("InvalidInstructionData");
  }
  if (!r.empty) throw new Error("InvalidInstructionData"); // :11185-11187
  return ix;
}

// ── seeded rows ───────────────────────────────────────────────────────────────────────────────────────────────────
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const EDGES = [0, 1, 2, 2_999, 3_000, 3_001, 4_999, 5_000, 5_001, 5_999, 6_000, 6_001, 6_999, 7_000, 7_001, 9_999, 10_000, 10_001, 65_535];
function u16(r: () => number): number {
  const p = r();
  if (p < 0.6) return EDGES[Math.floor(r() * EDGES.length)];
  if (p < 0.9) return Math.floor(r() * 10_002);
  return Math.floor(r() * 65_536);
}
const N = 24_000;
const ROWS: { d: Dials; band: boolean; f3: boolean }[] = [];
{
  const r = rng(0x0a11_0c99);
  // exhaustive edge grid on alpha x buffer x (target, share) corners first, then random
  for (const a of EDGES) for (const b of EDGES) for (const [t, s] of [[0, 0], [0, 1], [1, 0], [2_000, 5_000], [10_000, 10_000], [10_001, 1], [1, 10_001]] as const)
    for (const band of [false, true]) for (const f3 of [false, true]) ROWS.push({ d: [a, b, t, s], band, f3 });
  while (ROWS.length < N) {
    const t = u16(r);
    // half the rows pair target/share both-or-neither so the alpha/buffer predicates are reached
    const s = r() < 0.5 ? (t === 0 ? 0 : Math.max(1, u16(r))) : u16(r);
    ROWS.push({ d: [u16(r), u16(r), t, s], band: r() < 0.5, f3: r() < 0.5 });
  }
}

const sdkAccepts = (d: Dials): boolean => {
  try { assertVaultLpDialsP2b({ allocAlphaBps: d[0], allocBufferBps: d[1], cushionTargetBps: d[2], cushionShareBps: d[3] }); return true; } catch { return false; }
};
const LEGACY = {
  assetIndex: 3, skewSlopeE9: 7n, skewMaxE9: 9n, levCapQ: (1n << 100n) + 5n, levMaxImrBps: 2_500, vaultLpMaxLevBps: 50_000,
  approvedMatcherProgram: new PublicKey(new Uint8Array(32).fill(0x4d)),
};
const asArgs = (d: Dials): VaultLpDialsP2b => ({ allocAlphaBps: d[0], allocBufferBps: d[1], cushionTargetBps: d[2], cushionShareBps: d[3] });

// default ext the program itself wrote (fixture), re-stamped with each row's dials
const FX = JSON.parse(readFileSync(new URL("./fixtures/p2b-parity.json", import.meta.url), "utf8")) as { vaultLpExt: { default: { hex: string } } };
const EXT_TEMPLATE = new Uint8Array(Buffer.from(FX.vaultLpExt.default.hex, "hex"));
function extWith(d: Dials): Uint8Array {
  const b = EXT_TEMPLATE.slice();
  const v = new DataView(b.buffer);
  const F = VAULT_LP_EXT_FIELD_OFF_P2B;
  v.setUint16(16 + F.allocAlphaBps, d[0], true); v.setUint16(16 + F.allocBufferBps, d[1], true);
  v.setUint16(16 + F.cushionTargetBps, d[2], true); v.setUint16(16 + F.cushionShareBps, d[3], true);
  return b;
}

describe("LP vault allocation dials: SDK vs percolator-prog c7442467 (growth_v19.rs / v16_program.rs)", () => {
  it("constants equal the Rust (devnet build)", () => {
    expect(F3_PROVEN_P2B).toBe(RS.F3_PROVEN);
    expect([ALLOC_ALPHA_MAX_BAND_BPS_P2B, ALLOC_ALPHA_MAX_UNPROVEN_BPS_P2B, ALLOC_ALPHA_MAX_BPS_P2B, ALLOC_ALPHA_DEFAULT_BPS_P2B])
      .toEqual([RS.ALLOC_ALPHA_MAX_BAND_BPS, RS.ALLOC_ALPHA_MAX_UNPROVEN_BPS, RS.ALLOC_ALPHA_MAX_BPS, RS.ALLOC_ALPHA_DEFAULT_BPS]);
    expect([ALLOC_BUFFER_MIN_BPS_P2B, ALLOC_BUFFER_DEFAULT_BPS_P2B, CUSHION_TARGET_DEFAULT_BPS_P2B, CUSHION_SHARE_DEFAULT_BPS_P2B])
      .toEqual([RS.ALLOC_BUFFER_MIN_BPS, RS.ALLOC_BUFFER_DEFAULT_BPS, RS.CUSHION_TARGET_DEFAULT_BPS, RS.CUSHION_SHARE_DEFAULT_BPS]);
  });

  it(`>= 20k seeded rows: alpha max / alpha in force / tag-99 refusal / encoder clamp / ext validator — 0 mismatches`, () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(20_000);
    const mm: string[] = [];
    let f3OnStricter = 0, clamped = 0, extRefused = 0, refusedAt99 = 0;
    for (const { d, band, f3 } of ROWS) {
      const tag = `d=${d.join("/")} band=${band} f3=${f3}`;
      // 1. alpha ceiling (pure core, both F3 values) and the as-built wrapper
      if (allocAlphaMaxBpsP2b(band, f3) !== rs_alloc_alpha_max_bps_for(f3, band)) mm.push(`alphaMax ${tag}`);
      if (allocAlphaMaxBpsP2b(band) !== rs_alloc_alpha_max_bps(band)) mm.push(`alphaMax(default f3) ${tag}`);
      // 2. alpha in force (tag 103 allocates with this, v16_program.rs:41011)
      if (allocAlphaInForceBpsP2b(d[0], f3) !== rs_alloc_alpha_in_force_bps_for(f3, d[0])) mm.push(`inForce ${tag}`);
      if (allocAlphaInForceBpsP2b(d[0]) !== rs_alloc_alpha_in_force_bps(d[0])) mm.push(`inForce(default f3) ${tag}`);
      // 3. tag-99 refusal vs assertVaultLpDialsP2b (as built: F3_PROVEN = false), on this row's band
      const rsRefused = rs_set_dials_refused(band, d);
      if (rsRefused) refusedAt99++;
      const sdkOk = sdkAccepts(d);
      if (sdkOk === rsRefused) mm.push(`tag99 sdk=${sdkOk ? "accept" : "refuse"} rust=${rsRefused ? "refuse" : "accept"} ${tag}`);
      if (f3) {
        // hypothetical F3-proven build: the F3-unaware SDK validator may only be stricter, never looser
        const rsF3Refused = rs_set_dials_refused(band, d, true);
        if (sdkOk && rsF3Refused) mm.push(`tag99(f3 build) SDK looser ${tag}`);
        if (!sdkOk && !rsF3Refused) f3OnStricter++;
      }
      // 4. encoder: never emits a trailer the program refuses; never alters a trailer the program accepts
      let bytes: Uint8Array | null = null;
      try { bytes = encodeSetVaultLpRiskV19P2b({ ...LEGACY, ...asArgs(d) }); } catch { bytes = null; }
      if (bytes === null) {
        if (!rsRefused) mm.push(`encoder throws on accepted ${tag}`);
      } else {
        const ix = rs_decode(bytes);
        if (ix.tag !== 99 || !ix.v19) { mm.push(`encoder not v19 ${tag}`); continue; }
        if (rs_set_dials_refused(band, ix.dials)) mm.push(`encoder emits refused ${ix.dials.join("/")} ${tag}`);
        if (!rsRefused && ix.dials.join() !== d.join()) mm.push(`encoder altered accepted ${tag}`);
        if (ix.dials[0] !== d[0]) {
          clamped++;
          // the only change: alpha in (cap, 10000] -> cap; everything else verbatim
          if (!(d[0] > RS.ALLOC_ALPHA_MAX_UNPROVEN_BPS && d[0] <= 10_000 && ix.dials[0] === rs_alloc_alpha_max_bps(true)
            && ix.dials.slice(1).join() === d.slice(1).join())) mm.push(`encoder clamp shape ${tag}`);
        }
      }
      // 5. ext record validator (v16_program.rs:7430) vs decodeVaultLpExtV19, and alpha in force on decode
      const rsExtRefused = rs_validate_vault_lp_ext_refused(1, false, d);
      if (rsExtRefused) extRefused++;
      let x: ReturnType<typeof decodeVaultLpExtV19> | null = null;
      try { x = decodeVaultLpExtV19(extWith(d)); } catch { x = null; }
      if ((x === null) !== rsExtRefused) mm.push(`ext sdk=${x ? "accept" : "refuse"} rust=${rsExtRefused ? "refuse" : "accept"} ${tag}`);
      if (x && x.allocAlphaInForceBps !== rs_alloc_alpha_in_force_bps(d[0])) mm.push(`ext inForce ${tag}`);
    }
    process.stdout.write(`[vault-lp-dials-rust-diff] rows=${ROWS.length} mismatches=${mm.length} refusedAt99=${refusedAt99} extRefused=${extRefused} encoderClamped=${clamped} f3BuildSdkStricter=${f3OnStricter}\n`);
    if (mm.length) console.log(mm.slice(0, 20).join("\n"));
    expect(mm).toEqual([]);
    // the sample actually hits both sides of every predicate
    expect(refusedAt99).toBeGreaterThan(1_000);
    expect(ROWS.length - refusedAt99).toBeGreaterThan(1_000);
    expect(clamped).toBeGreaterThan(100);
    expect(ROWS.length - extRefused).toBeGreaterThan(1_000);
    expect(f3OnStricter).toBeGreaterThan(0); // the f3-build branch stays live
  }, 120_000);

  it("ext validator: version and zero market_group refuse in both (v16_program.rs:7431-7432)", () => {
    const ok: Dials = [5_000, 3_000, 2_000, 5_000];
    expect(rs_validate_vault_lp_ext_refused(1, false, ok)).toBe(false);
    expect(() => decodeVaultLpExtV19(extWith(ok))).not.toThrow();
    const ver = extWith(ok); ver[16 + VAULT_LP_EXT_FIELD_OFF_P2B.version] = 2;
    expect(rs_validate_vault_lp_ext_refused(2, false, ok)).toBe(true);
    expect(() => decodeVaultLpExtV19(ver)).toThrow(/invalid record/);
    const mg = extWith(ok); mg.fill(0, 16, 48);
    expect(rs_validate_vault_lp_ext_refused(1, true, ok)).toBe(true);
    expect(() => decodeVaultLpExtV19(mg)).toThrow(/invalid record/);
  });

  it("tag 103 bytes: SDK encoder round-trips through the Rust decoder (17 bytes, u128 LE, no trailer)", () => {
    const r = rng(0x103);
    const amounts = [0n, 1n, 255n, 256n, (1n << 64n) - 1n, 1n << 64n, (1n << 127n), U128_MAX_P2B - 1n, U128_MAX_P2B];
    for (let i = 0; i < 2_000; i++) { let v = 0n; for (let k = 0; k < 4; k++) v = (v << 32n) | BigInt(Math.floor(r() * 2 ** 32)); amounts.push(v); }
    for (const a of amounts) {
      const b = encodeVaultLpAllocateP2b(a);
      expect(b.length).toBe(17);
      expect(rs_decode(b)).toEqual({ tag: 103, amount: a });
    }
    expect(Array.from(encodeVaultLpAllocateP2b(U128_MAX_P2B))).toEqual([103, ...new Array(16).fill(0xff)]);
    expect(() => encodeVaultLpAllocateP2b(U128_MAX_P2B + 1n)).toThrow();
    expect(() => encodeVaultLpAllocateP2b(-1n)).toThrow();
    // the Rust decoder refuses a short or over-long body
    expect(() => rs_decode(encodeVaultLpAllocateP2b(5n).subarray(0, 16))).toThrow();
    expect(() => rs_decode(new Uint8Array([...encodeVaultLpAllocateP2b(5n), 0]))).toThrow();
  });

  it("tag 99 bytes: every field lands where the Rust decoder reads it (81 bytes, v19 form); partial trailers fail", () => {
    const d: Dials = [4_321, 3_500, 1_000, 5_000];
    const b = encodeSetVaultLpRiskV19P2b({ ...LEGACY, ...asArgs(d) });
    expect(b.length).toBe(81);
    const ix = rs_decode(b);
    expect(ix).toEqual({
      tag: 99, v19: true, assetIndex: LEGACY.assetIndex, skewSlope: LEGACY.skewSlopeE9, skewMax: LEGACY.skewMaxE9, levCapQ: LEGACY.levCapQ,
      levMaxImr: LEGACY.levMaxImrBps, vlpMaxLev: LEGACY.vaultLpMaxLevBps, matcher: LEGACY.approvedMatcherProgram.toBytes(), dials: d,
    });
    // the 73-byte prefix is the legacy form; 74..80 bytes (a partial trailer) is InvalidInstructionData
    expect(rs_decode(b.subarray(0, 73))).toMatchObject({ tag: 99, v19: false });
    for (let n = 74; n < 81; n++) expect(() => rs_decode(b.subarray(0, n))).toThrow();
    expect(() => rs_decode(new Uint8Array([...b, 0]))).toThrow();
    // legacy-field bounds the encoder shares with the program (:44387-44393)
    expect(() => encodeSetVaultLpRiskV19P2b({ ...LEGACY, ...asArgs(d), levMaxImrBps: 10_001 })).toThrow();
    expect(() => encodeSetVaultLpRiskV19P2b({ ...LEGACY, ...asArgs(d), vaultLpMaxLevBps: RS.VAULT_LP_MAX_LEV_BPS + 1 })).toThrow();
  });

  it("tag 103 accounts match handle_vault_lp_allocate (:43404-43424, bond [9] :43467, guard [10] :43472)", () => {
    // [name, signer, writable] as the handler requires them. registry [2] must be writable when the first call
    // creates the ext (load_or_create_vault_lp_ext :40790 expect_writable(registry_ai)); ext [7] always (:40778).
    const rust: [string, boolean, boolean][] = [
      ["cranker", true, true], ["market", false, true], ["registry", false, true], ["vaultLpState", false, true],
      ["lpPortfolio", false, true], ["ledger", false, true], ["siblingLedger", false, true], ["vaultLpExt", false, true],
      ["systemProgram", false, false],
    ];
    expect(ACCOUNTS_VAULT_LP_ALLOCATE_P2B.map((a) => [a.name, a.signer, a.writable])).toEqual(rust);
    // bond tranche: load_bond_tranche never calls expect_writable -> read-only is enough
    expect(ACCOUNTS_VAULT_LP_ALLOCATE_BOND_P2B.map((a) => [a.name, a.signer, a.writable])).toEqual([...rust, ["bondTranche", false, false]]);
    // the #636 flow tail the SDK appends elsewhere puts the lev guard at [10] and the ext at [7]
    expect(NAV_FLOW_TAILS_V22[103]).toMatchObject({ base: 9, ext: 7, bondSlot: 9, guard: 10 });
    // the builder fills the PDAs the handler key-checks
    const P = new PublicKey(new Uint8Array(32).fill(7)), M = new PublicKey(new Uint8Array(32).fill(8));
    const m = { programId: P, market: M, registryDomain: 0, lpPortfolio: new PublicKey(new Uint8Array(32).fill(9)) };
    const cr = new PublicKey(new Uint8Array(32).fill(1));
    const ix = buildVaultLpAllocateIxP2b(m, cr, 5n, { bondTranche: true });
    expect(ix.keys).toHaveLength(10);
    expect(ix.keys.map((k) => [k.isSigner, k.isWritable])).toEqual([...rust, ["bondTranche", false, false]].map(([, s, w]) => [s, w]));
    expect(ix.keys[2].pubkey.equals(deriveLpVaultRegistry(P, M)[0])).toBe(true);
    expect(ix.keys[7].pubkey.equals(deriveVaultLpExtP2b(P, M)[0])).toBe(true);
    expect(ix.keys[8].pubkey.equals(SystemProgram.programId)).toBe(true);
    expect(ix.keys[9].pubkey.equals(deriveBondTrancheV22(P, M)[0])).toBe(true);
    expect(rs_decode(new Uint8Array(ix.data))).toEqual({ tag: 103, amount: 5n });
    expect(buildVaultLpAllocateIxP2b(m, cr).keys).toHaveLength(9);
  });

  it("tag 99 dials-form accounts match handle_set_vault_lp_risk (:44375-44377) + p2b_set_vault_lp_dials (:44453-44456)", () => {
    expect(ACCOUNTS_SET_VAULT_LP_RISK_V19_P2B.map((a) => [a.name, a.signer, a.writable])).toEqual([
      ["upgradeAuthority", true, true], // signer :44378, writable :44456 (pays ext rent)
      ["programData", false, false], // key-checked only :44382
      ["market", false, true], // :44379
      ["registry", false, true], // [3] :44453, written on ext creation :40809
      ["vaultLpExt", false, true], // [4] :44454
      ["systemProgram", false, false], // [5] :44455
    ]);
    const P = new PublicKey(new Uint8Array(32).fill(7)), M = new PublicKey(new Uint8Array(32).fill(8));
    const ix = buildSetVaultLpRiskV19IxP2b(P, M, new PublicKey(new Uint8Array(32).fill(2)), { ...LEGACY, ...asArgs([5_000, 3_000, 0, 0]) });
    expect(ix.keys[3].pubkey.equals(deriveLpVaultRegistry(P, M)[0])).toBe(true);
    expect(ix.keys[4].pubkey.equals(deriveVaultLpExtP2b(P, M)[0])).toBe(true);
    expect(ix.keys[5].pubkey.equals(SystemProgram.programId)).toBe(true);
  });

  it("ext tail index matches load_vault_lp_ext_if_flagged callers (78 [7] :36765, 97 [11] :40300, 98 [8] :40533)", () => {
    expect(VAULT_LP_EXT_TAIL_INDEX_P2B).toEqual({ 78: 7, 97: 11, 98: 8 });
  });
});
