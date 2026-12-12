/**
 * Differential: creator tier-config validation at market bind (tag 94 InitVaultLpV22Tiers) and the upgrade-authority setter (tag 93),
 * SDK `src/abi/growth-v19.ts` vs percolator-prog feat/v22-rc23-2026-10-22 c7442467 (read with `git show`, no cargo):
 *
 *   growth_v19.rs:1644  attested_max_tier_eff        -> attestedMaxTierEff     (growth-v19.ts:1164)
 *   growth_v19.rs:1792  tier_config_ok               -> tierConfigOk           (growth-v19.ts:1311)
 *   growth_v19.rs:1855  tier_config_merge_at_bind    -> mergeTierConfigAtBind  (growth-v19.ts:1356)
 *   growth_v19.rs:1871  attested_max_tier_ok         -> attestedMaxTierOk      (growth-v19.ts:1332)
 *   v16_program.rs:49346 init_vault_lp_apply_tier_block: merged = tier_config_merge_at_bind(stored, creator);
 *                        if !tier_config_ok(merged, g.l_launch_x100, g.l_tier_x100) -> 130 (reverts the bind)
 *   v16_program.rs:49276 init_vault_lp_growth_bind_view (called from handle_init_vault_lp :39837, runs first in tag 94 :17506): l in [100, l_tier] else GrowthInvalidConfig,
 *                        then tier_config_ok(STORED, new l_launch, l_tier) else 130
 *   v16_program.rs:25460 tag 93 setter: tier_config_ok(t, ..) && attested_max_tier_ok(a) else 130
 *
 * The Rust below is transcribed with the constants as literals (not imported from the SDK) so a drift in the SDK
 * constants also shows up as a mismatch. Rust integer domains: thresholds u32, leverage / l_launch / l_tier u16, attested u8.
 */
import { describe, it, expect } from "vitest";
import { writeFileSync } from "node:fs";
import {
  tierConfigOk, attestedMaxTierOk, attestedMaxTierEff, mergeTierConfigAtBind, validateTierConfig, encodeInitVaultLpV22Tiers,
  encodeSetAssetRiskLimitsV22Tiers,
} from "../src/abi/growth-v19.js";
import type { TierConfig } from "../src/abi/growth-v19.js";

type T3 = [number, number, number];

// ---- Rust port (c7442467) -------------------------------------------------------------------------------------------
const R_TIER_THRESHOLD_DEFAULT_USD: T3 = [25_000, 100_000, 500_000]; // growth_v19.rs:1137
const R_TIER_THRESHOLD_FLOOR_USD: T3 = [5_000, 20_000, 100_000]; // :1138
const R_TIER_LEVERAGE_DEFAULT_X100: T3 = [500, 1_000, 2_000]; // :1140
const R_ATTESTED_MAX_TIER_DEFAULT = 1; // :1142
const R_MAX_TIER = 3; // :1144
const R_LEVERAGE_X100_ONE = 100;

function rTierConfigOk(th: T3, lev: T3, lLaunch: number, lTier: number): boolean {
  if (!(th[0] === 0 && th[1] === 0 && th[2] === 0)) {
    const w = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      w[i] = th[i] === 0 ? R_TIER_THRESHOLD_DEFAULT_USD[i]! : th[i]!;
      if (w[i]! < R_TIER_THRESHOLD_FLOOR_USD[i]!) return false;
    }
    if (!(w[0]! < w[1]! && w[1]! < w[2]!)) return false;
  }
  if (!(lev[0] === 0 && lev[1] === 0 && lev[2] === 0)) {
    let prev = lLaunch;
    for (let i = 0; i < 3; i++) {
      let v: number;
      if (lev[i] === 0) {
        const d = R_TIER_LEVERAGE_DEFAULT_X100[i]!;
        v = d > lTier ? lTier : d;
      } else v = lev[i]!;
      if (v < prev || v > lTier) return false;
      prev = v;
    }
  }
  return true;
}

function rMerge(stored: TierConfig, creator: TierConfig): TierConfig {
  const th = [...stored.thresholdUsd] as T3;
  const lv = [...stored.leverageX100] as T3;
  for (let i = 0; i < 3; i++) {
    if (th[i] === 0) th[i] = creator.thresholdUsd[i]!;
    if (lv[i] === 0) lv[i] = creator.leverageX100[i]!;
  }
  return { thresholdUsd: th, leverageX100: lv };
}

const rAttestedOk = (v: number): boolean => v <= R_MAX_TIER; // u8 domain
const rAttestedEff = (s: number): number => (s === 0 ? R_ATTESTED_MAX_TIER_DEFAULT : s > R_MAX_TIER ? R_MAX_TIER : s);

/** Whole tag 94 bind outcome: handle_init_vault_lp (V19 l bounds + stored preset vs new l_launch), then the merged block. */
function rBind(stored: TierConfig, creator: TierConfig, lLaunch: number, lTier: number): { ok: boolean; err: null | "invalid" | 130; merged: TierConfig } {
  const merged = rMerge(stored, creator);
  if (lLaunch < R_LEVERAGE_X100_ONE || lLaunch > lTier) return { ok: false, err: "invalid", merged };
  if (!rTierConfigOk(stored.thresholdUsd as T3, stored.leverageX100 as T3, lLaunch, lTier)) return { ok: false, err: 130, merged };
  if (!rTierConfigOk(merged.thresholdUsd as T3, merged.leverageX100 as T3, lLaunch, lTier)) return { ok: false, err: 130, merged };
  return { ok: true, err: null, merged };
}

// ---- seeded generator -----------------------------------------------------------------------------------------------
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const U32 = 0xffff_ffff, U16 = 0xffff;

function makeGen(seed: number) {
  const r = rng(seed);
  const int = (lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
  const pick = <X>(xs: readonly X[]): X => xs[Math.floor(r() * xs.length)]!;
  const near = (v: number, max: number): number => Math.min(max, Math.max(0, v + int(-2, 2)));
  const lTier = (): number => pick([0, 1, 99, 100, 101, 200, 300, 499, 500, 501, 999, 1_000, 1_001, 1_999, 2_000, 2_001, 3_333, 5_000, 10_000, U16 - 1, U16, int(0, U16), int(100, 2_500)]);
  const lLaunch = (lt: number): number => pick([0, 1, 99, 100, 101, 300, 500, 700, lt, Math.max(0, lt - 1), Math.min(U16, lt + 1), int(0, U16), int(100, Math.max(100, lt))]);
  const thr = (): T3 => {
    const fl = R_TIER_THRESHOLD_FLOOR_USD, df = R_TIER_THRESHOLD_DEFAULT_USD;
    switch (int(0, 9)) {
      case 0: return [0, 0, 0];
      case 1: { const v = pick([0, int(1, U32), ...fl, ...df, U32]); return [v, v, v]; } // equal
      case 2: { const a = int(100_000, U32); const b = int(20_000, a); return [a, b, int(5_000, b)]; } // descending
      case 3: return [near(fl[0], U32), near(fl[1], U32), near(fl[2], U32)]; // floors +-2
      case 4: return [near(df[0], U32), near(df[1], U32), near(df[2], U32)]; // defaults +-2
      case 5: { const t: T3 = [pick([0, int(1, U32)]), pick([0, int(1, U32)]), pick([0, int(1, U32)])]; return t; }
      case 6: { const t: T3 = [pick([0, near(df[0], U32), near(fl[0], U32), int(1, 30_000)]), pick([0, near(df[1], U32), near(fl[1], U32), int(1, 200_000)]), pick([0, near(df[2], U32), near(fl[2], U32), int(1, 1_000_000)])]; return t; }
      case 7: { const a = int(5_000, 1_000_000); const b = a + int(0, 2); return [a, b, b + int(0, 2)]; } // ascending, step 0..2
      case 8: return [pick([0, U32 - 2, U32 - 1, U32]), pick([0, U32 - 1, U32]), pick([0, U32])];
      default: { const a = int(5_000, 200_000); const b = int(a + 1, a + 500_000); return [a, b, int(b + 1, b + 5_000_000)]; } // valid ascending
    }
  };
  const lev = (lL: number, lT: number): T3 => {
    const df = R_TIER_LEVERAGE_DEFAULT_X100;
    const edge = (): number => pick([0, Math.max(0, lL - 1), lL, Math.min(U16, lL + 1), Math.max(0, lT - 1), lT, Math.min(U16, lT + 1), df[0], df[1], df[2], int(0, U16), U16]);
    switch (int(0, 7)) {
      case 0: return [0, 0, 0];
      case 1: return [edge(), edge(), edge()];
      case 2: { const a = int(0, U16); const b = int(0, a); return [a, b, int(0, b)]; } // descending / non-monotone
      case 3: { const a = int(lL, Math.max(lL, lT)); const b = int(a, Math.max(a, lT)); return [a, b, int(b, Math.max(b, lT))]; } // monotone in range
      case 4: return [Math.max(0, lL - int(1, 50)), 0, 0]; // below launch
      case 5: return [0, 0, Math.min(U16, lT + int(1, 50))]; // above the cap
      case 6: { const t: T3 = [pick([0, edge()]), pick([0, edge()]), pick([0, edge()])]; return t; }
      default: { const a = int(0, U16), b = int(0, U16), c = int(0, U16); return [a, b, c]; }
    }
  };
  const partial = (t: TierConfig): TierConfig => {
    // zero some fields (creator partial / preset partial)
    const th = t.thresholdUsd.map((v) => (r() < 0.4 ? 0 : v)) as T3;
    const lv = t.leverageX100.map((v) => (r() < 0.4 ? 0 : v)) as T3;
    return { thresholdUsd: th, leverageX100: lv };
  };
  const row = () => {
    const lT = lTier();
    const lL = lLaunch(lT);
    const creatorFull: TierConfig = { thresholdUsd: thr(), leverageX100: lev(lL, lT) };
    const creator: TierConfig = r() < 0.15 ? { thresholdUsd: [0, 0, 0], leverageX100: [0, 0, 0] } : r() < 0.5 ? partial(creatorFull) : creatorFull;
    const mode = r();
    const stored: TierConfig = mode < 0.5 ? { thresholdUsd: [0, 0, 0], leverageX100: [0, 0, 0] } : partial({ thresholdUsd: thr(), leverageX100: lev(lL, lT) });
    return { lT, lL, creator, stored, attested: int(0, 255) };
  };
  return { row };
}

// Default: a seeded 6k-row sample (same generator, same row classes, ~0.5 s). TIER_BIND_FULL=1 runs the 60k-row sweep (~6 s idle, 30 s+ under load).
// The Rust is transcribed in this file and the SDK is imported, so there is no per-case git show / source parsing to hoist.
const FULL = process.env.TIER_BIND_FULL === "1";
const N = FULL ? 60_000 : 6_000;
const ENC_EVERY = 2; // the encoders re-run validateTierConfig; every 2nd row
const SEED = 0x7c0f_1209;

const eqTC = (a: TierConfig, b: TierConfig): boolean =>
  a.thresholdUsd.every((v, i) => v === b.thresholdUsd[i]) && a.leverageX100.every((v, i) => v === b.leverageX100[i]);
const isZero = (t: TierConfig): boolean => t.thresholdUsd.every((v) => v === 0) && t.leverageX100.every((v) => v === 0);

describe("tier config at bind: SDK vs prog c7442467 (growth_v19.rs :1644/:1792/:1855/:1871, v16_program.rs :49346)", () => {
  it("attested_max_tier_ok / _eff: every u8 0..=255", () => {
    const bad: number[] = [];
    for (let v = 0; v <= 255; v++) {
      if (attestedMaxTierOk(v) !== rAttestedOk(v) || attestedMaxTierEff(v) !== rAttestedEff(v)) bad.push(v);
      expect(validateTierConfig({ lLaunchX100: 500, lTierX100: 2_000, attestedMaxTier: v }).ok).toBe(rAttestedOk(v));
    }
    expect(bad).toEqual([]);
  });

  it(`${N} seeded bind rows: accept/refuse and merged table agree (tierConfigOk, validateTierConfig, mergeTierConfigAtBind, encoders)`, () => {
    const g = makeGen(SEED);
    const c = {
      rows: 0, okCreator: { tsAcc_rRef: 0, tsRef_rAcc: 0 }, okMerged: { tsAcc_rRef: 0, tsRef_rAcc: 0 }, validate: { tsAcc_rRef: 0, tsRef_rAcc: 0 },
      validateAttested: 0, mergeDiff: 0, encInit: 0, encInitBytes: 0, encSet: 0,
      rustMergedAcc: 0, rustMergedRef: 0, creatorZeroKeepStored: 0, creatorPartial: 0, storedPreset: 0,
      // tag 94 as a whole when an upgrade-authority preset exists (informational; no SDK function models the composition)
      bindPresetRows: 0, bindPresetEncoderVsBind: { encAcc_bindInvalid: 0, encAcc_bind130: 0, encRef_bindAcc: 0 },
    };
    const samples: unknown[] = [];
    for (let k = 0; k < N; k++) {
      const { lT, lL, creator, stored, attested } = g.row();
      c.rows++;
      const nz = [...creator.thresholdUsd, ...creator.leverageX100].filter((v) => v !== 0).length;
      if (nz === 0 && !isZero(stored)) c.creatorZeroKeepStored++;
      if (nz > 0 && nz < 6) c.creatorPartial++;
      if (!isZero(stored)) c.storedPreset++;

      // tier_config_ok on the creator's block alone (= the merged table on a fresh record)
      const rc = rTierConfigOk(creator.thresholdUsd as T3, creator.leverageX100 as T3, lL, lT);
      const tc = tierConfigOk(creator.thresholdUsd, creator.leverageX100, lL, lT);
      if (tc && !rc) c.okCreator.tsAcc_rRef++;
      if (!tc && rc) c.okCreator.tsRef_rAcc++;

      // tier_config_merge_at_bind
      const rm = rMerge(stored, creator);
      const tm = mergeTierConfigAtBind(stored, creator);
      if (!eqTC(rm, tm)) { c.mergeDiff++; if (samples.length < 5) samples.push({ k, stored, creator, rm, tm }); }
      if (isZero(creator) && !eqTC(tm, stored)) c.mergeDiff++; // all-zero creator keeps stored
      if (isZero(stored) && !eqTC(tm, creator)) c.mergeDiff++;

      // tier_config_ok on the merged table (init_vault_lp_apply_tier_block)
      const rmo = rTierConfigOk(rm.thresholdUsd as T3, rm.leverageX100 as T3, lL, lT);
      const tmo = tierConfigOk(tm.thresholdUsd, tm.leverageX100, lL, lT);
      if (rmo) c.rustMergedAcc++; else c.rustMergedRef++;
      if (tmo && !rmo) { c.okMerged.tsAcc_rRef++; if (samples.length < 5) samples.push({ k, lL, lT, tm }); }
      if (!tmo && rmo) { c.okMerged.tsRef_rAcc++; if (samples.length < 5) samples.push({ k, lL, lT, tm }); }

      // validateTierConfig (what the app runs) on the merged table
      const v = validateTierConfig({ thresholdsUsd: tm.thresholdUsd, leverageX100: tm.leverageX100, lLaunchX100: lL, lTierX100: lT });
      if (v.ok && !rmo) c.validate.tsAcc_rRef++;
      if (!v.ok && rmo) c.validate.tsRef_rAcc++;
      const va = validateTierConfig({ thresholdsUsd: tm.thresholdUsd, leverageX100: tm.leverageX100, lLaunchX100: lL, lTierX100: lT, attestedMaxTier: attested });
      if (va.ok !== (rmo && rAttestedOk(attested))) c.validateAttested++;

      // tag 94 encoder with lTier: throws iff the creator block is refused (l_launch 0 is refused by its own u16nz check)
      if (lL !== 0 && k % ENC_EVERY === 0) {
        let threw = false; let bytes: Uint8Array | null = null;
        try { bytes = encodeInitVaultLpV22Tiers(2_000, lL, creator, lT); } catch { threw = true; }
        if (threw === rc) c.encInit++;
        if (bytes !== null) {
          const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          const back: TierConfig = { thresholdUsd: [dv.getUint32(5, true), dv.getUint32(9, true), dv.getUint32(13, true)], leverageX100: [dv.getUint16(17, true), dv.getUint16(19, true), dv.getUint16(21, true)] };
          if (bytes.length !== 23 || bytes[0] !== 94 || dv.getUint16(3, true) !== lL || !eqTC(back, creator)) c.encInitBytes++;
        }
      }
      // tag 93 encoder with check: throws iff tier_config_ok && attested_max_tier_ok refuses (u8 domain)
      if (k % ENC_EVERY === 0) {
        let threw = false;
        try { encodeSetAssetRiskLimitsV22Tiers(0, 10_000, 5_000, creator, attested, 0, { lLaunchX100: lL, lTierX100: lT }); } catch { threw = true; }
        if (threw === (rc && rAttestedOk(attested))) c.encSet++;
      }

      // whole tag 94 with a preset on the record (informational)
      if (!isZero(stored) && lL !== 0 && k % ENC_EVERY === 0) {
        c.bindPresetRows++;
        const b = rBind(stored, creator, lL, lT);
        let encOk = true;
        try { encodeInitVaultLpV22Tiers(2_000, lL, creator, lT); } catch { encOk = false; }
        if (encOk && b.err === "invalid") c.bindPresetEncoderVsBind.encAcc_bindInvalid++;
        if (encOk && b.err === 130) c.bindPresetEncoderVsBind.encAcc_bind130++;
        if (!encOk && b.ok) c.bindPresetEncoderVsBind.encRef_bindAcc++;
      }
    }
    if (FULL) writeFileSync("/tmp/tier-config-bind-rust-diff.json", JSON.stringify({ seed: SEED, ...c, samples }, null, 2));

    expect(samples).toEqual([]);
    expect(c.okCreator).toEqual({ tsAcc_rRef: 0, tsRef_rAcc: 0 });
    expect(c.okMerged).toEqual({ tsAcc_rRef: 0, tsRef_rAcc: 0 });
    expect(c.validate).toEqual({ tsAcc_rRef: 0, tsRef_rAcc: 0 });
    expect(c.mergeDiff).toBe(0);
    expect(c.validateAttested).toBe(0);
    expect(c.encInit).toBe(0);
    expect(c.encInitBytes).toBe(0);
    expect(c.encSet).toBe(0);
    // the generator really hits both verdicts and both creator shapes
    expect(c.rustMergedAcc).toBeGreaterThan(N / 20);
    expect(c.rustMergedRef).toBeGreaterThan(N / 20);
    expect(c.creatorZeroKeepStored).toBeGreaterThan(N / 20);
    expect(c.creatorPartial).toBeGreaterThan(N / 3);
    expect(c.storedPreset).toBeGreaterThan(N / 4);
  }, 240_000);

  it("pinned boundary rows from the Rust unit test r2_tier_table_and_bounds (growth_v19.rs:3785-3796) and the edges", () => {
    const rows: Array<[T3, T3, number, number]> = [
      [[0, 0, 0], [0, 0, 0], 500, 500],
      [[5_000, 20_000, 100_000], [500, 1_000, 2_000], 500, 2_000],
      [[4_999, 20_000, 100_000], [0, 0, 0], 500, 2_000],
      [[5_000, 19_999, 100_000], [0, 0, 0], 500, 2_000],
      [[5_000, 20_000, 99_999], [0, 0, 0], 500, 2_000],
      [[30_000, 30_000, 500_000], [0, 0, 0], 500, 2_000],
      [[0, 600_000, 0], [0, 0, 0], 500, 2_000],
      [[0, 0, 0], [400, 0, 0], 500, 2_000],
      [[0, 0, 0], [1_000, 900, 2_000], 500, 2_000],
      [[0, 0, 0], [0, 0, 2_001], 500, 2_000],
      [[0, 0, 0], [600, 0, 0], 700, 2_000],
      [[0, 0, 0], [700, 0, 0], 700, 2_000],
      // defaults clamp to L_tier: L_tier 300 < default 5x, explicit L1 = launch
      [[0, 0, 0], [300, 0, 0], 300, 300],
      // equal thresholds and equal leverage at the cap
      [[U32, U32, U32], [0, 0, 0], 500, 2_000],
      [[0, 0, 0], [2_000, 2_000, 2_000], 2_000, 2_000],
      // launch above L_tier with all-zero leverage group: tier_config_ok accepts (the bind's own l check refuses)
      [[0, 0, 0], [0, 0, 0], 3_000, 2_000],
    ];
    const want = [true, true, false, false, false, false, false, false, false, false, false, true, true, false, true, true];
    expect(rows.map(([t, l, a, b]) => rTierConfigOk(t, l, a, b))).toEqual(want);
    expect(rows.map(([t, l, a, b]) => tierConfigOk(t, l, a, b))).toEqual(want);
    expect(rows.map(([t, l, a, b]) => validateTierConfig({ thresholdsUsd: t, leverageX100: l, lLaunchX100: a, lTierX100: b }).ok)).toEqual(want);
  });

  it("tag 94 with an upgrade-authority preset: the bind also checks the STORED table first (v16_program.rs:49276 init_vault_lp_growth_bind_view), which no SDK helper models", () => {
    // stored L2 preset 800 with L1 0 (default 5x) and the creator launching at 6x: the V19 bind refuses the stored table (L1 500 < 600)
    // before the creator's L1 700 is merged, although the merged table alone is in bounds.
    const stored: TierConfig = { thresholdUsd: [0, 0, 0], leverageX100: [0, 800, 0] };
    const creator: TierConfig = { thresholdUsd: [0, 0, 0], leverageX100: [700, 0, 0] };
    const m = mergeTierConfigAtBind(stored, creator);
    expect(m).toEqual({ thresholdUsd: [0, 0, 0], leverageX100: [700, 800, 0] });
    expect(tierConfigOk(m.thresholdUsd, m.leverageX100, 600, 2_000)).toBe(true);
    expect(rBind(stored, creator, 600, 2_000)).toMatchObject({ ok: false, err: 130 });
  });
});
