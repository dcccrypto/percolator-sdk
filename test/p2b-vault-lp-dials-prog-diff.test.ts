/**
 * Differential: the SDK's tag-99 dial checks vs a port of the program's accept/refuse predicate.
 *
 * Program pin: percolator-prog `feat/v22-rc23-2026-10-22` @ 6dc0c019801c254ef9ed387173c27d0216798676 (read with
 * `git show`, no cargo). Every bound below is quoted with its file:line at that commit (see PROG).
 *
 * Compared on a grid that hits every boundary -1/0/+1 of every dial, crossed with band (clamp) on/off, plus a
 * seeded random sweep:
 *  1. `assertVaultLpDialsP2b` (strict) vs `p2b_set_vault_lp_dials` (v16_program.rs:46133-46140).
 *  2. `encodeSetVaultLpRiskV19P2b` (clamps alpha) vs the same predicate on the bytes it writes, and the wire
 *     decode at v16_program.rs:11355-11377 (non-empty trailer at :11355, four u16 LE read at :11374-11377).
 *  3. `allocAlphaMaxBpsP2b` / `allocAlphaInForceBpsP2b` vs growth_v19.rs:975 / :997 for both F3 values.
 *  4. `decodeVaultLpExtV19` vs `validate_vault_lp_ext` (v16_program.rs:7663-7677) on the stored dials.
 *  5. `allocJuniorOkP2b` vs `alloc_junior_ok` + `bps_ceil` (vault_lp_v18.rs:777 / :55) at need -1/0/+1.
 * Only the setter predicate is ported: on an in-use beta market tag 99 also passes the state-dependent
 * `bg::vault_lp_risk_ok` (beta_gate_v22.rs:1351, called from v16_program.rs:56224), which is out of scope here.
 * Band on/off is degenerate while F3_PROVEN is false (both caps 5000, growth_v19.rs:979/:981); the constants test
 * fails first if F3 flips, and the band half then starts to differ.
 * Row and mismatch counts are in the test titles (vitest hides console output of passing tests).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import {
  ALLOC_ALPHA_DEFAULT_BPS_P2B, ALLOC_ALPHA_MAX_BAND_BPS_P2B, ALLOC_ALPHA_MAX_BPS_P2B, ALLOC_ALPHA_MAX_UNPROVEN_BPS_P2B,
  ALLOC_BUFFER_DEFAULT_BPS_P2B, ALLOC_BUFFER_MIN_BPS_P2B, ALLOC_MIN_JUNIOR_BPS_P2B, CUSHION_SHARE_DEFAULT_BPS_P2B,
  CUSHION_TARGET_DEFAULT_BPS_P2B, F3_PROVEN_P2B, VAULT_LP_EXT_FIELD_OFF_P2B,
  allocAlphaInForceBpsP2b, allocAlphaMaxBpsP2b, allocJuniorOkP2b, assertVaultLpDialsP2b, encodeSetVaultLpRiskV19P2b,
} from "../src/abi/p2b-earn.js";
import { decodeVaultLpExtV19 } from "../src/solana/p2b-earn.js";

/** Program commit and the file:line of every bound this test ports. */
const PROG = Object.freeze({
  repo: "percolator-prog",
  branch: "feat/v22-rc23-2026-10-22",
  sha: "6dc0c019801c254ef9ed387173c27d0216798676",
  setter: "src/v16_program.rs:46119 p2b_set_vault_lp_dials",
  alphaBound: "src/v16_program.rs:46133 alpha > growth_v19::alloc_alpha_max_bps(clamp)",
  bufferBound: "src/v16_program.rs:46134 !(vault_lp_v18::ALLOC_BUFFER_MIN_BPS..=10_000).contains(&buffer)",
  targetBound: "src/v16_program.rs:46135 target > 10_000",
  shareBound: "src/v16_program.rs:46136 share > 10_000",
  pairBound: "src/v16_program.rs:46137 (target == 0) != (share == 0)",
  refusal: "src/v16_program.rs:46139 Err(PercolatorError::InvalidInstruction)",
  clampInput: "src/v16_program.rs:46132 market_bound_asset_clamp_enforced (fn at :49210)",
  wireDecode: "src/v16_program.rs:11355 !rest.is_empty() selects the dials form; :11374-11377 four read_u16 after the 73-byte body",
  extValidator: "src/v16_program.rs:7663-7677 validate_vault_lp_ext",
  maxFor: "src/growth_v19.rs:975 alloc_alpha_max_bps_for",
  maxAtF3: "src/growth_v19.rs:988 alloc_alpha_max_bps",
  inForceFor: "src/growth_v19.rs:997 alloc_alpha_in_force_bps_for",
  bandMaxDevnet: "src/growth_v19.rs:957 ALLOC_ALPHA_MAX_BAND_BPS = 7_000 (cfg devnet; :959 mainnet 6_000)",
  f3Proven: "src/growth_v19.rs:966 F3_PROVEN = false",
  unprovenMax: "src/growth_v19.rs:968 ALLOC_ALPHA_MAX_UNPROVEN_BPS = 5_000",
  alphaDefault: "src/vault_lp_v18.rs:712 ALLOC_ALPHA_DEFAULT_BPS = 5_000",
  alphaMax: "src/vault_lp_v18.rs:714 ALLOC_ALPHA_MAX_BPS = 5_000",
  bufferDefault: "src/vault_lp_v18.rs:716 ALLOC_BUFFER_DEFAULT_BPS = 3_000",
  bufferMin: "src/vault_lp_v18.rs:717 ALLOC_BUFFER_MIN_BPS = 3_000",
  minJunior: "src/vault_lp_v18.rs:775 ALLOC_MIN_JUNIOR_BPS = 500 (alloc_junior_ok :777, bps_ceil :55)",
  cushionTargetDefault: "src/vault_lp_v18.rs:946 CUSHION_TARGET_DEFAULT_BPS = 2_000",
  cushionShareDefault: "src/vault_lp_v18.rs:947 CUSHION_SHARE_DEFAULT_BPS = 5_000",
});

// ---- Program constants at PROG.sha (devnet build: the SDK targets devnet) ----
const P_ALLOC_ALPHA_MAX_BPS = 5_000; // vault_lp_v18.rs:714
const P_ALLOC_ALPHA_DEFAULT_BPS = 5_000; // vault_lp_v18.rs:712
const P_ALLOC_BUFFER_MIN_BPS = 3_000; // vault_lp_v18.rs:717
const P_ALLOC_BUFFER_DEFAULT_BPS = 3_000; // vault_lp_v18.rs:716
const P_ALLOC_MIN_JUNIOR_BPS = 500; // vault_lp_v18.rs:775
const P_CUSHION_TARGET_DEFAULT_BPS = 2_000; // vault_lp_v18.rs:946
const P_CUSHION_SHARE_DEFAULT_BPS = 5_000; // vault_lp_v18.rs:947
const P_ALLOC_ALPHA_MAX_BAND_BPS = 7_000; // growth_v19.rs:957 (devnet)
const P_F3_PROVEN = false; // growth_v19.rs:966
const P_ALLOC_ALPHA_MAX_UNPROVEN_BPS = 5_000; // growth_v19.rs:968
const BPS = 10_000n;

// ---- Ports ----
/** growth_v19.rs:975-983. */
function progAlphaMaxFor(f3Proven: boolean, bandOn: boolean): number {
  if (bandOn && f3Proven) return P_ALLOC_ALPHA_MAX_BAND_BPS;
  if (bandOn) return P_ALLOC_ALPHA_MAX_UNPROVEN_BPS;
  return P_ALLOC_ALPHA_MAX_BPS;
}
/** growth_v19.rs:997-1003. */
function progInForceFor(f3Proven: boolean, stored: number): number {
  return f3Proven || stored <= P_ALLOC_ALPHA_MAX_UNPROVEN_BPS ? stored : P_ALLOC_ALPHA_MAX_UNPROVEN_BPS;
}
/** v16_program.rs:46133-46140: true = accepted (inputs are u16 off the wire). */
function progDialsAccept(alpha: number, buffer: number, target: number, share: number, clamp: boolean): boolean {
  return !(
    alpha > progAlphaMaxFor(P_F3_PROVEN, clamp) ||
    !(buffer >= P_ALLOC_BUFFER_MIN_BPS && buffer <= 10_000) ||
    target > 10_000 ||
    share > 10_000 ||
    (target === 0) !== (share === 0)
  );
}
/** v16_program.rs:7663-7677 (dial terms only; version / market checked by the fixture). */
function progExtValid(alpha: number, buffer: number, target: number, share: number): boolean {
  return !(
    alpha > P_ALLOC_ALPHA_MAX_BAND_BPS ||
    buffer < P_ALLOC_BUFFER_MIN_BPS ||
    buffer > 10_000 ||
    target > 10_000 ||
    share > 10_000 ||
    (target === 0) !== (share === 0)
  );
}
/** vault_lp_v18.rs:55-62. */
function progBpsCeil(x: bigint, bps: number): bigint | null {
  const b = BigInt(bps);
  if (b > BPS) return null;
  const rem = (x % BPS) * b;
  return (x / BPS) * b + rem / BPS + (rem % BPS !== 0n ? 1n : 0n);
}
/** vault_lp_v18.rs:777-783. */
function progJuniorOk(vaultValue: bigint, cEff: bigint): boolean {
  const junior = vaultValue > cEff ? vaultValue - cEff : 0n;
  const need = progBpsCeil(cEff, P_ALLOC_MIN_JUNIOR_BPS);
  return need !== null && junior >= need;
}

// ---- Grid ----
const U16_MAX = 0xffff;
const around = (...xs: number[]): number[] => xs.flatMap((x) => [x - 1, x, x + 1]);
const uniq = (xs: number[]): number[] => [...new Set(xs.filter((x) => x >= 0 && x <= U16_MAX))].sort((a, b) => a - b);
/** Every bound -1/0/+1: 0, the 50% cap, the 60%/70% band maxima, the 30% buffer floor, 100%, u16::MAX. */
const ALPHA_EDGES = uniq([...around(0, P_ALLOC_ALPHA_MAX_BPS, 6_000, P_ALLOC_ALPHA_MAX_BAND_BPS, 10_000), U16_MAX - 1, U16_MAX]);
const BUFFER_EDGES = uniq([...around(0, P_ALLOC_BUFFER_MIN_BPS, 10_000), U16_MAX - 1, U16_MAX]);
const CUSHION_EDGES = uniq([...around(0, 10_000), P_CUSHION_TARGET_DEFAULT_BPS, P_CUSHION_SHARE_DEFAULT_BPS, U16_MAX - 1, U16_MAX]);

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SEED = 0x0d1a15;
const RANDOM_ROWS = 4_000;

interface Row { alpha: number; buffer: number; target: number; share: number; clamp: boolean }
function buildRows(): Row[] {
  const rows: Row[] = [];
  for (const clamp of [false, true]) {
    for (const alpha of ALPHA_EDGES) for (const buffer of BUFFER_EDGES) for (const target of CUSHION_EDGES) for (const share of CUSHION_EDGES) {
      rows.push({ alpha, buffer, target, share, clamp });
    }
  }
  // Seeded sweep: half in the 0..=10_001 band (where the bounds live), half full u16.
  const r = mulberry32(SEED);
  const pick = (wide: boolean): number => Math.floor(r() * (wide ? U16_MAX + 1 : 10_002));
  for (let i = 0; i < RANDOM_ROWS; i++) {
    const wide = i % 2 === 1;
    rows.push({ alpha: pick(wide), buffer: pick(wide), target: pick(wide), share: pick(wide), clamp: r() < 0.5 });
  }
  return rows;
}
const ROWS = buildRows();

const sdkAccepts = (d: Omit<Row, "clamp">): boolean => {
  try {
    assertVaultLpDialsP2b({ allocAlphaBps: d.alpha, allocBufferBps: d.buffer, cushionTargetBps: d.target, cushionShareBps: d.share });
    return true;
  } catch {
    return false;
  }
};

const BASE = {
  assetIndex: 0, skewSlopeE9: 0n, skewMaxE9: 0n, levCapQ: 0n, levMaxImrBps: 0, vaultLpMaxLevBps: 0,
  approvedMatcherProgram: PublicKey.default,
};
/** v16_program.rs:11374-11377: the trailer after the 73-byte body is four u16 LE. */
function wireDials(data: Uint8Array): [number, number, number, number] {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return [v.getUint16(73, true), v.getUint16(75, true), v.getUint16(77, true), v.getUint16(79, true)];
}

// ---- Collect-time comparison (so counts land in the test titles) ----
interface Mismatch { row: Row; what: string }
const assertMismatches: Mismatch[] = [];
const encodeMismatches: Mismatch[] = [];
let accepted = 0;
let encodeClamped = 0;
for (const row of ROWS) {
  const prog = progDialsAccept(row.alpha, row.buffer, row.target, row.share, row.clamp);
  const sdk = sdkAccepts(row);
  if (prog) accepted++;
  if (prog !== sdk) assertMismatches.push({ row, what: `assert sdk=${sdk} prog=${prog}` });

  let bytes: Uint8Array | null = null;
  try {
    bytes = encodeSetVaultLpRiskV19P2b({
      ...BASE, allocAlphaBps: row.alpha, allocBufferBps: row.buffer, cushionTargetBps: row.target, cushionShareBps: row.share,
    });
  } catch {
    bytes = null;
  }
  if (bytes === null) {
    // Encoder refusal must never block a dial set the program accepts.
    if (prog) encodeMismatches.push({ row, what: "encoder throws, program accepts" });
    continue;
  }
  if (bytes.length !== 81) encodeMismatches.push({ row, what: `len ${bytes.length}` });
  const [a, b, t, s] = wireDials(bytes);
  // Whatever the encoder writes, the program must accept (no failing tx signed).
  if (!progDialsAccept(a, b, t, s, row.clamp)) encodeMismatches.push({ row, what: `encoded ${[a, b, t, s]} refused` });
  if (prog && (a !== row.alpha || b !== row.buffer || t !== row.target || s !== row.share)) {
    encodeMismatches.push({ row, what: `accepted dials rewritten to ${[a, b, t, s]}` });
  }
  if (!prog) {
    // The only documented rewrite: alpha above the cap is clamped to it; other dials pass through unchanged.
    if (a === row.alpha || a !== progAlphaMaxFor(P_F3_PROVEN, true) || b !== row.buffer || t !== row.target || s !== row.share) {
      encodeMismatches.push({ row, what: `refused row encoded as ${[a, b, t, s]}` });
    } else encodeClamped++;
  }
}

describe(`tag-99 dials vs ${PROG.repo} ${PROG.sha.slice(0, 8)} p2b_set_vault_lp_dials`, () => {
  it("SDK constants equal the program's at the pinned commit", () => {
    expect({
      ALLOC_ALPHA_MAX_BPS_P2B, ALLOC_ALPHA_DEFAULT_BPS_P2B, ALLOC_BUFFER_MIN_BPS_P2B, ALLOC_BUFFER_DEFAULT_BPS_P2B, ALLOC_MIN_JUNIOR_BPS_P2B,
      CUSHION_TARGET_DEFAULT_BPS_P2B, CUSHION_SHARE_DEFAULT_BPS_P2B, ALLOC_ALPHA_MAX_BAND_BPS_P2B, F3_PROVEN_P2B, ALLOC_ALPHA_MAX_UNPROVEN_BPS_P2B,
    }).toEqual({
      ALLOC_ALPHA_MAX_BPS_P2B: P_ALLOC_ALPHA_MAX_BPS, ALLOC_ALPHA_DEFAULT_BPS_P2B: P_ALLOC_ALPHA_DEFAULT_BPS,
      ALLOC_BUFFER_MIN_BPS_P2B: P_ALLOC_BUFFER_MIN_BPS, ALLOC_BUFFER_DEFAULT_BPS_P2B: P_ALLOC_BUFFER_DEFAULT_BPS,
      ALLOC_MIN_JUNIOR_BPS_P2B: P_ALLOC_MIN_JUNIOR_BPS, CUSHION_TARGET_DEFAULT_BPS_P2B: P_CUSHION_TARGET_DEFAULT_BPS,
      CUSHION_SHARE_DEFAULT_BPS_P2B: P_CUSHION_SHARE_DEFAULT_BPS, ALLOC_ALPHA_MAX_BAND_BPS_P2B: P_ALLOC_ALPHA_MAX_BAND_BPS,
      F3_PROVEN_P2B: P_F3_PROVEN, ALLOC_ALPHA_MAX_UNPROVEN_BPS_P2B: P_ALLOC_ALPHA_MAX_UNPROVEN_BPS,
    });
    // The program's default ext (both cushion dials non-zero, vault_lp_v18.rs:949) passes its own setter.
    expect(progDialsAccept(P_ALLOC_ALPHA_DEFAULT_BPS, P_ALLOC_BUFFER_DEFAULT_BPS, P_CUSHION_TARGET_DEFAULT_BPS, P_CUSHION_SHARE_DEFAULT_BPS, false)).toBe(true);
  });

  it("grid hits every bound -1/0/+1 of every dial, band on and off", () => {
    for (const x of around(0, 5_000, 6_000, 7_000, 10_000).filter((v) => v >= 0)) expect(ALPHA_EDGES).toContain(x);
    for (const x of around(0, 3_000, 10_000).filter((v) => v >= 0)) expect(BUFFER_EDGES).toContain(x);
    for (const x of around(0, 10_000).filter((v) => v >= 0)) expect(CUSHION_EDGES).toContain(x);
    const has = (p: (r: Row) => boolean): boolean => ROWS.some(p);
    // Each refusal term fires alone (all other terms pass), on both band values.
    for (const clamp of [false, true]) {
      expect(has((r) => r.clamp === clamp && r.alpha === 5_001 && r.buffer === 3_000 && r.target === 1 && r.share === 1)).toBe(true);
      expect(has((r) => r.clamp === clamp && r.alpha === 5_000 && r.buffer === 2_999 && r.target === 0 && r.share === 0)).toBe(true);
      expect(has((r) => r.clamp === clamp && r.alpha === 0 && r.buffer === 10_001 && r.target === 10_000 && r.share === 10_000)).toBe(true);
      expect(has((r) => r.clamp === clamp && r.alpha === 0 && r.buffer === 3_000 && r.target === 10_001 && r.share === 1)).toBe(true);
      expect(has((r) => r.clamp === clamp && r.alpha === 0 && r.buffer === 3_000 && r.target === 1 && r.share === 10_001)).toBe(true);
      expect(has((r) => r.clamp === clamp && r.alpha === 0 && r.buffer === 3_000 && r.target === 0 && r.share === 1)).toBe(true);
    }
    expect(accepted).toBeGreaterThan(0);
    expect(accepted).toBeLessThan(ROWS.length);
  });

  it(`assertVaultLpDialsP2b vs port: ${ROWS.length} rows (${accepted} accepted), ${assertMismatches.length} mismatches`, () => {
    expect(assertMismatches.slice(0, 10)).toEqual([]);
  });

  it(`encodeSetVaultLpRiskV19P2b vs port on the wire: ${ROWS.length} rows, ${encodeClamped} alpha-clamped, ${encodeMismatches.length} mismatches`, () => {
    expect(encodeMismatches.slice(0, 10)).toEqual([]);
    expect(encodeClamped).toBeGreaterThan(0);
  });

  it("assert refuses what the u16 wire cannot carry (non-integer, negative)", () => {
    for (const bad of [-1, 0.5, 4_999.5, Number.NaN, Infinity]) {
      expect(sdkAccepts({ alpha: bad, buffer: 3_000, target: 0, share: 0 })).toBe(false);
      expect(sdkAccepts({ alpha: 0, buffer: bad, target: 0, share: 0 })).toBe(false);
      expect(sdkAccepts({ alpha: 0, buffer: 3_000, target: bad, share: 1 })).toBe(false);
      expect(sdkAccepts({ alpha: 0, buffer: 3_000, target: 1, share: bad })).toBe(false);
    }
  });

  it("allocAlphaMaxBpsP2b vs alloc_alpha_max_bps_for: band x F3, plus the default F3", () => {
    for (const band of [false, true]) {
      for (const f3 of [false, true]) expect([band, f3, allocAlphaMaxBpsP2b(band, f3)]).toEqual([band, f3, progAlphaMaxFor(f3, band)]);
      expect(allocAlphaMaxBpsP2b(band)).toBe(progAlphaMaxFor(P_F3_PROVEN, band));
    }
  });

  const STORED = [...Array.from({ length: P_ALLOC_ALPHA_MAX_BAND_BPS + 2 }, (_, i) => i), 10_000, U16_MAX];
  let inForceMismatches = 0;
  for (const s of STORED) {
    for (const f3 of [false, true]) if (allocAlphaInForceBpsP2b(s, f3) !== progInForceFor(f3, s)) inForceMismatches++;
    if (allocAlphaInForceBpsP2b(s) !== progInForceFor(P_F3_PROVEN, s)) inForceMismatches++;
  }
  it(`allocAlphaInForceBpsP2b vs alloc_alpha_in_force_bps_for: ${STORED.length * 3} rows, ${inForceMismatches} mismatches`, () => {
    expect(inForceMismatches).toBe(0);
    expect([4_999, 5_000, 5_001, 7_000].map((s) => allocAlphaInForceBpsP2b(s))).toEqual([4_999, 5_000, 5_000, 5_000]);
  });

  // validate_vault_lp_ext on the stored dials: a pre-round-3 band record (alpha 5001..=7000) stays readable.
  const FX = JSON.parse(readFileSync(new URL("./fixtures/p2b-parity.json", import.meta.url), "utf8")) as { vaultLpExt: { default: { hex: string } } };
  const extBase = new Uint8Array(Buffer.from(FX.vaultLpExt.default.hex, "hex"));
  const F = VAULT_LP_EXT_FIELD_OFF_P2B;
  let extRows = 0;
  const extMismatches: string[] = [];
  for (const alpha of ALPHA_EDGES) for (const buffer of BUFFER_EDGES) for (const target of CUSHION_EDGES) for (const share of CUSHION_EDGES) {
    const d = extBase.slice();
    const v = new DataView(d.buffer);
    v.setUint16(16 + F.allocAlphaBps, alpha, true);
    v.setUint16(16 + F.allocBufferBps, buffer, true);
    v.setUint16(16 + F.cushionTargetBps, target, true);
    v.setUint16(16 + F.cushionShareBps, share, true);
    let sdk = true;
    let inForce = -1;
    try {
      inForce = decodeVaultLpExtV19(d).allocAlphaInForceBps;
    } catch {
      sdk = false;
    }
    const prog = progExtValid(alpha, buffer, target, share);
    extRows++;
    if (sdk !== prog) extMismatches.push(`${[alpha, buffer, target, share]} sdk=${sdk} prog=${prog}`);
    else if (sdk && inForce !== progInForceFor(P_F3_PROVEN, alpha)) extMismatches.push(`${[alpha, buffer, target, share]} inForce ${inForce}`);
  }
  it(`decodeVaultLpExtV19 vs validate_vault_lp_ext: ${extRows} rows, ${extMismatches.length} mismatches`, () => {
    expect(extMismatches.slice(0, 10)).toEqual([]);
  });

  // L-3 junior floor at need -1/0/+1 over cEff edges (rounding at x % 10_000 and the u128 top).
  const U128 = (1n << 128n) - 1n;
  const CEFFS = [0n, 1n, 19n, 20n, 21n, 9_999n, 10_000n, 10_001n, 123_456_789n, 10n ** 18n + 7n, U128 / 2n, (U128 * 95n) / 100n];
  let juniorRows = 0;
  let juniorMismatches = 0;
  for (const cEff of CEFFS) {
    const need = progBpsCeil(cEff, P_ALLOC_MIN_JUNIOR_BPS)!;
    for (const j of [need - 1n, need, need + 1n]) {
      if (j < 0n) continue;
      const vaultValue = cEff + j;
      if (vaultValue > U128) continue;
      juniorRows++;
      if (allocJuniorOkP2b(vaultValue, cEff) !== progJuniorOk(vaultValue, cEff)) juniorMismatches++;
    }
    juniorRows++;
    if (allocJuniorOkP2b(cEff / 2n, cEff) !== progJuniorOk(cEff / 2n, cEff)) juniorMismatches++; // V < C_eff saturates
  }
  it(`allocJuniorOkP2b vs alloc_junior_ok: ${juniorRows} rows, ${juniorMismatches} mismatches`, () => {
    expect(juniorMismatches).toBe(0);
    expect([allocJuniorOkP2b(1_049n, 1_000n), allocJuniorOkP2b(1_050n, 1_000n)]).toEqual([false, true]);
  });
});
