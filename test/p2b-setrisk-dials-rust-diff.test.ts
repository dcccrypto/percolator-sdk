/**
 * Differential test: the tag 99 dials trailer accept/refuse rules in src/abi/p2b-earn.ts
 * (`assertVaultLpDialsP2b`, `encodeSetVaultLpRiskV19P2b`) against a hand port of the program's Rust.
 *
 * Reference: percolator-prog `feat/v22-rc23-2026-10-22` at 28470922
 * (`git show 28470922:src/v16_program.rs`, `src/growth_v19.rs`, `src/vault_lp_v18.rs`).
 *
 * v16_program.rs:42863 `fn p2b_set_vault_lp_dials`, reached from tag 99's trailing form
 * (decoder :10805-10838 reads the four dials as `u16`; dispatch :17235-17259; handler
 * `handle_set_vault_lp_risk` :42853-42856):
 *
 *   42876  let clamp = market_bound_asset_clamp_enforced(&mut market_ai.try_borrow_mut_data()?)?;
 *   42877  if alpha > growth_v19::alloc_alpha_max_bps(clamp)
 *   42878      || !(vault_lp_v18::ALLOC_BUFFER_MIN_BPS..=10_000).contains(&buffer)
 *   42879      || target > 10_000
 *   42880      || share > 10_000
 *   42881      || (target == 0) != (share == 0)
 *   42882  {
 *   42883      return Err(PercolatorError::InvalidInstruction.into());
 *
 * growth_v19.rs:957 `ALLOC_ALPHA_MAX_BAND_BPS = 7_000` (devnet feature), :966 `F3_PROVEN = false`,
 * :968 `ALLOC_ALPHA_MAX_UNPROVEN_BPS = 5_000`, :975-983 `alloc_alpha_max_bps_for`,
 * :988-990 `alloc_alpha_max_bps(band_on) = alloc_alpha_max_bps_for(F3_PROVEN, band_on)`.
 * vault_lp_v18.rs:714 `ALLOC_ALPHA_MAX_BPS = 5_000`, :717 `ALLOC_BUFFER_MIN_BPS = 3_000`.
 *
 * Only the dial checks are ported; the account / authority / registry checks around them are the
 * same for every dial set and are out of scope. Tests only: no cargo, no RPC.
 */
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import {
  ALLOC_ALPHA_MAX_BAND_BPS_P2B,
  ALLOC_ALPHA_MAX_BPS_P2B,
  ALLOC_ALPHA_MAX_UNPROVEN_BPS_P2B,
  ALLOC_BUFFER_MIN_BPS_P2B,
  F3_PROVEN_P2B,
  allocAlphaMaxBpsP2b,
  assertVaultLpDialsP2b,
  encodeSetVaultLpRiskV19P2b,
  type VaultLpDialsP2b,
} from "../src/abi/p2b-earn.js";

// ---------------------------------------------------------------------------------------------
// Rust constants (cited above)
// ---------------------------------------------------------------------------------------------
const R_ALLOC_ALPHA_MAX_BAND_BPS = 7_000; // growth_v19.rs:957 (devnet)
const R_F3_PROVEN = false; // growth_v19.rs:966
const R_ALLOC_ALPHA_MAX_UNPROVEN_BPS = 5_000; // growth_v19.rs:968
const R_ALLOC_ALPHA_MAX_BPS = 5_000; // vault_lp_v18.rs:714
const R_ALLOC_BUFFER_MIN_BPS = 3_000; // vault_lp_v18.rs:717
const U16_MAX = 65_535;

// growth_v19.rs:975-983
function rustAllocAlphaMaxBpsFor(f3Proven: boolean, bandOn: boolean): number {
  if (bandOn && f3Proven) return R_ALLOC_ALPHA_MAX_BAND_BPS;
  if (bandOn) return R_ALLOC_ALPHA_MAX_UNPROVEN_BPS;
  return R_ALLOC_ALPHA_MAX_BPS;
}

/** v16_program.rs:42876-42884. `true` = accepted (falls through to the account checks). */
function rustDialsOk(d: VaultLpDialsP2b, clamp: boolean, f3Proven = R_F3_PROVEN): boolean {
  const { allocAlphaBps: alpha, allocBufferBps: buffer, cushionTargetBps: target, cushionShareBps: share } = d;
  for (const v of [alpha, buffer, target, share]) {
    // Decoder :10833-10836 `read_u16`: only u16 values reach the handler.
    if (!Number.isInteger(v) || v < 0 || v > U16_MAX) throw new Error(`not a u16: ${v}`);
  }
  if (
    alpha > rustAllocAlphaMaxBpsFor(f3Proven, clamp) ||
    !(buffer >= R_ALLOC_BUFFER_MIN_BPS && buffer <= 10_000) ||
    target > 10_000 ||
    share > 10_000 ||
    (target === 0) !== (share === 0)
  ) {
    return false;
  }
  return true;
}

function sdkAccepts(d: VaultLpDialsP2b): boolean {
  try {
    assertVaultLpDialsP2b(d);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Grid: every bound -1 / 0 / +1, zero dials, u16 max
// ---------------------------------------------------------------------------------------------
const ALPHAS = [0, 1, 4_999, 5_000, 5_001, 5_999, 6_000, 6_001, 6_999, 7_000, 7_001, 9_999, 10_000, 10_001, U16_MAX];
const BUFFERS = [0, 1, 2_999, 3_000, 3_001, 5_000, 9_999, 10_000, 10_001, U16_MAX];
const CUSHIONS = [0, 1, 2_000, 9_999, 10_000, 10_001, U16_MAX];

function grid(): VaultLpDialsP2b[] {
  const out: VaultLpDialsP2b[] = [];
  for (const allocAlphaBps of ALPHAS)
    for (const allocBufferBps of BUFFERS)
      for (const cushionTargetBps of CUSHIONS)
        for (const cushionShareBps of CUSHIONS) out.push({ allocAlphaBps, allocBufferBps, cushionTargetBps, cushionShareBps });
  return out;
}

const LEGACY = {
  assetIndex: 0,
  skewSlopeE9: 0n,
  skewMaxE9: 0n,
  levCapQ: 0n,
  levMaxImrBps: 0,
  vaultLpMaxLevBps: 0,
  approvedMatcherProgram: new PublicKey(new Uint8Array(32).fill(7)),
};

/** The four trailer u16s the encoder wrote (bytes 73..81), or null if it threw. */
function encodedDials(d: VaultLpDialsP2b): VaultLpDialsP2b | null {
  let data: Uint8Array;
  try {
    data = encodeSetVaultLpRiskV19P2b({ ...LEGACY, ...d });
  } catch {
    return null;
  }
  expect(data.length).toBe(81);
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    allocAlphaBps: v.getUint16(73, true),
    allocBufferBps: v.getUint16(75, true),
    cushionTargetBps: v.getUint16(77, true),
    cushionShareBps: v.getUint16(79, true),
  };
}

describe("tag 99 dials: SDK vs Rust p2b_set_vault_lp_dials (28470922)", () => {
  it("SDK constants equal the Rust constants", () => {
    expect(ALLOC_ALPHA_MAX_BAND_BPS_P2B).toBe(R_ALLOC_ALPHA_MAX_BAND_BPS);
    expect(F3_PROVEN_P2B).toBe(R_F3_PROVEN);
    expect(ALLOC_ALPHA_MAX_UNPROVEN_BPS_P2B).toBe(R_ALLOC_ALPHA_MAX_UNPROVEN_BPS);
    expect(ALLOC_ALPHA_MAX_BPS_P2B).toBe(R_ALLOC_ALPHA_MAX_BPS);
    expect(ALLOC_BUFFER_MIN_BPS_P2B).toBe(R_ALLOC_BUFFER_MIN_BPS);
    for (const f3 of [false, true])
      for (const band of [false, true]) expect(allocAlphaMaxBpsP2b(band, f3)).toBe(rustAllocAlphaMaxBpsFor(f3, band));
  });

  it("assertVaultLpDialsP2b accept/refuse equals Rust on the boundary grid, band on and off", () => {
    const rows = grid();
    let compared = 0;
    let accepted = 0;
    const mismatches: string[] = [];
    for (const clamp of [false, true]) {
      for (const d of rows) {
        const sdk = sdkAccepts(d);
        const rust = rustDialsOk(d, clamp);
        compared++;
        if (rust) accepted++;
        if (sdk !== rust) mismatches.push(`clamp=${clamp} ${JSON.stringify(d)} sdk=${sdk} rust=${rust}`);
      }
    }
    expect(compared).toBeGreaterThanOrEqual(2_000);
    expect(accepted).toBeGreaterThan(0);
    expect(mismatches.slice(0, 10)).toEqual([]);
  });

  it("named boundary rows", () => {
    const ok: VaultLpDialsP2b = { allocAlphaBps: 5_000, allocBufferBps: 3_000, cushionTargetBps: 0, cushionShareBps: 0 };
    const rows: Array<[Partial<VaultLpDialsP2b>, boolean]> = [
      [{}, true],
      [{ allocAlphaBps: 0 }, true], // zero alpha (no allocation) is allowed
      [{ allocAlphaBps: 5_001 }, false], // :42877, both band states while F3 is unproven
      [{ allocAlphaBps: 7_000 }, false],
      [{ allocBufferBps: 2_999 }, false], // :42878
      [{ allocBufferBps: 10_000 }, true],
      [{ allocBufferBps: 10_001 }, false],
      [{ allocBufferBps: 0 }, false],
      [{ cushionTargetBps: 2_000, cushionShareBps: 0 }, false], // :42881 share 0 with target set
      [{ cushionTargetBps: 0, cushionShareBps: 5_000 }, false],
      [{ cushionTargetBps: 10_000, cushionShareBps: 10_000 }, true],
      [{ cushionTargetBps: 10_001, cushionShareBps: 1 }, false], // :42879
      [{ cushionTargetBps: 1, cushionShareBps: 10_001 }, false], // :42880
    ];
    for (const [patch, want] of rows) {
      const d = { ...ok, ...patch };
      for (const clamp of [false, true]) expect(rustDialsOk(d, clamp)).toBe(want);
      expect(sdkAccepts(d)).toBe(want);
    }
  });

  it("encodeSetVaultLpRiskV19P2b never emits a trailer the program refuses, and only clamps alpha", () => {
    let compared = 0;
    let clamped = 0;
    let refused = 0;
    for (const d of grid()) {
      const wire = encodedDials(d);
      const rustOnAsked = rustDialsOk(d, false) && rustDialsOk(d, true);
      if (wire === null) {
        // Encoder refused: the program refuses the asked set on both band states. (alpha > 10000 throws
        // rather than clamps, so a refusal here is not always explained by buffer / cushion.)
        expect(rustDialsOk(d, false) || rustDialsOk(d, true)).toBe(false);
        refused++;
      } else {
        for (const clamp of [false, true]) expect(rustDialsOk(wire, clamp)).toBe(true);
        expect(wire.allocBufferBps).toBe(d.allocBufferBps);
        expect(wire.cushionTargetBps).toBe(d.cushionTargetBps);
        expect(wire.cushionShareBps).toBe(d.cushionShareBps);
        if (wire.allocAlphaBps !== d.allocAlphaBps) {
          clamped++;
          // Documented clamp (p2b-earn.ts:235): 5001..=10000 is written as 5000.
          expect(d.allocAlphaBps).toBeGreaterThan(R_ALLOC_ALPHA_MAX_UNPROVEN_BPS);
          expect(d.allocAlphaBps).toBeLessThanOrEqual(10_000);
          expect(wire.allocAlphaBps).toBe(R_ALLOC_ALPHA_MAX_UNPROVEN_BPS);
          expect(rustOnAsked).toBe(false);
        } else {
          expect(rustOnAsked).toBe(true);
        }
      }
      compared++;
    }
    expect(compared).toBeGreaterThanOrEqual(2_000);
    expect(clamped).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });

  it("seeded random u16 dial sets (10,000) agree", () => {
    let s = 0x9e3779b9;
    const rnd = (): number => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return s >>> 0;
    };
    const pick = (): number => {
      const r = rnd() % 4;
      if (r === 0) return 0;
      if (r === 1) return rnd() % 10_002;
      if (r === 2) return 2_990 + (rnd() % 20);
      return rnd() % (U16_MAX + 1);
    };
    for (let i = 0; i < 10_000; i++) {
      const d = { allocAlphaBps: pick(), allocBufferBps: pick(), cushionTargetBps: pick(), cushionShareBps: pick() };
      const clamp = (rnd() & 1) === 1;
      expect(sdkAccepts(d), JSON.stringify({ d, clamp })).toBe(rustDialsOk(d, clamp));
    }
  });
});
