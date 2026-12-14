/**
 * Mutation killers for src/abi/risk-limits-p1.ts (J-20261214 hand-mutation report, 41 mutants).
 *
 * Survivor R05: the high u64 of a u128 field read big-endian
 * (`v.getBigUint64(o + 8, false)`). Every existing fixture has a u128 high half of all-zero
 * (or all-0xff) bytes, which read the same either way.
 *
 * Program layout (percolator-prog feat/v22-rc23-2026-10-22 @ 37045813, src/v16_program.rs):
 *   :3631 #[repr(C)] ... bytemuck::Pod
 *   :3633 pub struct AssetRiskLimitsV17 {
 *   :3635     pub side_oi_cap_q: u128,      // record bytes 0..16
 *   :3638     pub lp_floor_atoms: u128,     // record bytes 16..32
 *   :3849 let limits: AssetRiskLimitsV17 = bytemuck::pod_read_unaligned(bytes);  // native = little-endian on SBF
 * lp_floor_atoms has no handler bound (any u128 is accepted by tag 93), so a non-zero,
 * non-palindromic high half is a reachable on-chain value. side_oi_cap_q is capped at 1e14
 * (< 2^64) by the handler, but the record decoder must still read all 16 bytes as LE.
 */
import { describe, it, expect } from "vitest";
import {
  decodeAssetRiskLimitsRecordP1,
  decodeAssetRiskLimitsP1,
  assetRiskLimitsAccountOffsetP1,
  encodeSetAssetRiskLimitsP1,
  ASSET_RISK_LIMITS_LEN_P1,
  ASSET_RISK_LIMITS_FIELD_OFF_P1,
} from "../src/abi/risk-limits-p1.js";
import { V17_MARKET_GROUP_OFF, V17_MARKET_GROUP_LEN, V17_MARKET_ASSET_SLOT_LEN } from "../src/solana/slab.js";
import { stampMarket } from "./helpers/stamp.js";

/** Rust `u128::to_le_bytes`. */
function le128(x: bigint): Uint8Array {
  const b = new Uint8Array(16);
  for (let i = 0; i < 16; i++) b[i] = Number((x >> BigInt(8 * i)) & 0xffn);
  return b;
}

const FLOOR = 0x0102030405060708_1112131415161718n; // distinct bytes in both halves
const CAP = 0x00a1b2c3d4e5f607_0f1e2d3c4b5a6978n;

function record(): Uint8Array {
  const r = new Uint8Array(ASSET_RISK_LIMITS_LEN_P1);
  r.set(le128(CAP), ASSET_RISK_LIMITS_FIELD_OFF_P1.sideOiCapQ);
  r.set(le128(FLOOR), ASSET_RISK_LIMITS_FIELD_OFF_P1.lpFloorAtoms);
  return r;
}

describe("u128 fields are little-endian in both halves (kills R05)", () => {
  it("record decoder reads side_oi_cap_q / lp_floor_atoms as u128::from_le_bytes", () => {
    const d = decodeAssetRiskLimitsRecordP1(record());
    expect(d.sideOiCapQ).toBe(CAP);
    expect(d.lpFloorAtoms).toBe(FLOOR);
  });

  it("account decoder at a non-zero slot offset returns the same u128s", () => {
    const m = new Uint8Array(V17_MARKET_GROUP_OFF + V17_MARKET_GROUP_LEN + 2 * V17_MARKET_ASSET_SLOT_LEN);
    stampMarket(m);
    m.set(record(), assetRiskLimitsAccountOffsetP1(1));
    const d = decodeAssetRiskLimitsP1(m, 1);
    expect(d.lpFloorAtoms).toBe(FLOOR);
    expect(d.sideOiCapQ).toBe(CAP);
  });

  it("tag 93 lp_floor_atoms bytes (any u128, written into the record by the handler) decode back to the same value", () => {
    const wire = encodeSetAssetRiskLimitsP1({ assetIndex: 0, execBandBps: 0, lpExposureKBps: 0, lpFloorAtoms: FLOOR, sideOiCapQ: 0n });
    // wire: [93, asset u16, band u16, k u32] = 9 bytes, then lp_floor_atoms u128 LE
    const floorBytes = wire.subarray(9, 25);
    const r = new Uint8Array(ASSET_RISK_LIMITS_LEN_P1);
    r.set(floorBytes, ASSET_RISK_LIMITS_FIELD_OFF_P1.lpFloorAtoms);
    expect(decodeAssetRiskLimitsRecordP1(r).lpFloorAtoms).toBe(FLOOR);
  });
});
