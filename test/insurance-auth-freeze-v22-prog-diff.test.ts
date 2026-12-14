/**
 * Differential: src/solana/insurance-auth-freeze-v22.ts vs the Rust it mirrors.
 *
 * Program reference: percolator-prog feat/v22-rc23-2026-10-22 c7442467 (src/v16_program.rs, src/insurance_auth_freeze_v22.rs).
 * Stake reference: percolator-stake feat/v22-insurance-auth-freeze-d5d3ee7 34462ea4 (src/state.rs).
 *
 * Every offset inside the header, config and asset slot is derived from the Rust structs, NOT from the SDK layout table,
 * so a drift in either side fails. The market-group length and slot stride come from the SDK rows (engine
 * `size_of::<MarketGroupV16HeaderAccount>()` / `size_of::<Market<..>>()`, v16_program.rs:762-763, are not re-derived
 * here); for variants C/D asset 0's p4 byte is also pinned to the stake program's own reader offset below.
 * - `AssetOracleProfileV16` (v16_program.rs:2910, #[repr(C)], Pod): u8 oracle_mode @0, u8 oracle_leg_count @1,
 *   u8 oracle_leg_flags @2, u8 invert @3, u32 unit_scale @4, u16 conf_filter_bps @8, four u16 backing fee fields
 *   @10/@12/@14/@16, u8 effective_price_provenance @18,
 *   [u8;5] _padding0 @19..24, [u8;32] insurance_authority @24, [u8;32] insurance_operator @56.
 *   `PROFILE_P4_FLAGS_IDX = 1` (v16_program.rs:871) -> p4_flags = _padding0[1] = profile byte 20.
 * - The profile is `market.wrapper[..ASSET_ORACLE_PROFILE_LEN]` (read/write_oracle_profile_to_view,
 *   v16_program.rs:15333-15375), i.e. wrapper-prefix offset 0 of each asset slot.
 * - `ASSET_CONTROL_SEQUENCES_OFF = ASSET_ORACLE_PROFILE_LEN = 512` (v16_program.rs:388, asserted :3287);
 *   `AssetControlSequencesV16` (v16_program.rs:3215): nine u64 then `authority_epoch` -> +72.
 * - `HEADER_LEN = 16`, `WRAPPER_CONFIG_LEN = 576` (v16_program.rs:149-150) -> group header at 592;
 *   `ASSET_ORACLE_WRAPPER_LEN = 1024` (v16_program.rs:381).
 * - `P4_FLAG_INSURANCE_AUTH_FROZEN = 0x10` (insurance_auth_freeze_v22.rs:27), `is_frozen` tests only that bit (:39).
 * - InitMarket: `init_market_insurance_birth` (v16_program.rs:17948) writes asset 0 ONLY:
 *   authority = operator = `birth(...)` key, `_padding0[PROFILE_P4_FLAGS_IDX] = p4 | 0x10` (insurance_auth_freeze_v22.rs:58).
 * - Tag 65 kinds 1/2 on asset 0 refused with 138 (v16_program.rs:28456 `refuses`, :28588 `rotate`).
 * - Module key: `PDA(["vault_auth", PDA(["stake_pool", market])])` under the stake program
 *   (`module_insurance_authority`, v16_program.rs:28628-28629; seeds v16_program.rs:1428/1430;
 *   stake state.rs:1809 `[b"stake_pool", slab]`, :1815 `[b"vault_auth", pool]`). Devnet pin
 *   `7JrgAUHi4PxaRv5JKHoGAxodDFbozYexpERei66Xgq4V` (v16_program.rs:1373).
 */
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import {
  LAYOUT_V21,
  LAYOUT_V22_ROWS,
  LAYOUTS_BY_VERSION,
  SAME_VERSION_MARKET_ROWS,
  resolveMarketGeometry,
  type LayoutTable,
} from "../src/abi/layout.js";
import { P4_FLAG_INSURANCE_AUTH_FROZEN_V22 } from "../src/abi/v22-wire.js";
import { isInsuranceAuthFrozenV22, readInsuranceAuthStateV22 } from "../src/solana/insurance-auth-freeze-v22.js";
import { STAKE_PROGRAM_IDS, deriveStakePool, deriveStakeVaultAuth } from "../src/solana/stake.js";
import { stampMarket } from "./helpers/stamp.js";

// Speed only: the same (address, program) pair is re-derived hundreds of times (the 256-byte p4 sweeps read one market
// 512x per row). Memoise the REAL derivations by input; every result is still the real findProgramAddressSync output
// and is still compared against the independent Rust-seed derivation in moduleKeyRust below.
vi.mock("../src/solana/stake.js", async (orig) => {
  const real = await orig<typeof import("../src/solana/stake.js")>();
  const memo = <F extends (a: PublicKey, b: PublicKey) => [PublicKey, number]>(f: F): F => {
    const m = new Map<string, [PublicKey, number]>();
    return ((a: PublicKey, b: PublicKey) => {
      const k = a.toBase58() + "|" + b.toBase58();
      let v = m.get(k);
      if (!v) { v = f(a, b); m.set(k, v); }
      return v;
    }) as F;
  };
  return { ...real, deriveStakePool: memo(real.deriveStakePool), deriveStakeVaultAuth: memo(real.deriveStakeVaultAuth) };
});

// ---- Rust-derived constants (see header for citations) ----
const RUST = Object.freeze({
  HEADER_LEN: 16,
  WRAPPER_CONFIG_LEN: 576,
  ASSET_ORACLE_WRAPPER_LEN: 1024,
  PROFILE_OFF_IN_WRAPPER: 0,
  PROFILE_P4_FLAGS: 19 + 1, // _padding0 @19, PROFILE_P4_FLAGS_IDX = 1
  PROFILE_INSURANCE_AUTHORITY: 24,
  PROFILE_INSURANCE_OPERATOR: 56,
  CONTROL_SEQ_OFF: 512,
  CONTROL_SEQ_AUTHORITY_EPOCH: 9 * 8,
  P4_FLAG_INSURANCE_AUTH_FROZEN: 0x10,
  STAKE_POOL_SEED: "stake_pool",
  STAKE_VAULT_AUTHORITY_SEED: "vault_auth",
  DEVNET_STAKE_PROGRAM_ID: "7JrgAUHi4PxaRv5JKHoGAxodDFbozYexpERei66Xgq4V",
});
const isFrozenRust = (p4: number): boolean => (p4 & RUST.P4_FLAG_INSURANCE_AUTH_FROZEN) !== 0;
/** insurance_auth_freeze_v22.rs:58 `birth`. */
function birthRust(creator: PublicKey, module: PublicKey | null, p4: number) {
  const key = module && !module.equals(PublicKey.default) ? module : creator;
  return { authority: key, operator: key, p4: p4 | RUST.P4_FLAG_INSURANCE_AUTH_FROZEN };
}
/** v16_program.rs:28628-28629 / stake state.rs:1809,1815 with literal seeds (independent of src/solana/stake.ts). */
function moduleKeyRust(market: PublicKey, stake: PublicKey): { pool: PublicKey; vaultAuth: PublicKey } {
  const enc = new TextEncoder();
  const [pool] = PublicKey.findProgramAddressSync([enc.encode(RUST.STAKE_POOL_SEED), market.toBytes()], stake);
  const [vaultAuth] = PublicKey.findProgramAddressSync([enc.encode(RUST.STAKE_VAULT_AUTHORITY_SEED), pool.toBytes()], stake);
  return { pool, vaultAuth };
}

// Deterministic keys.
let seed = 0x1f2e3d4c;
function rnd(): number {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed;
}
function key(): PublicKey {
  const b = new Uint8Array(32);
  for (let i = 0; i < 32; i++) b[i] = rnd() & 0xff;
  return new PublicKey(b);
}

/** Stake wrapper_layout.rs:130/136: ASSET0_P4_FLAGS_OFF = 16 + 576 + MARKET_GROUP_LEN 790 (:52) + 20 (:113). */
const STAKE_ASSET0_P4_FLAGS_OFF = 16 + 576 + 790 + 20;
const STAKE = new PublicKey(RUST.DEVNET_STAKE_PROGRAM_ID);
const STAKE_ALT = new PublicKey(STAKE_PROGRAM_IDS.mainnet);

/** Every market row resolveMarketGeometry can pick with the default registry (VERSION x header length). */
const SUPPORTED_ROWS: LayoutTable[] = [...LAYOUTS_BY_VERSION.values()].flatMap((t) => [t, ...(SAME_VERSION_MARKET_ROWS.get(t.version) ?? [])]);

/** Absolute offset of asset `i`'s wrapper prefix: Rust header + config, then the row's group length and stride. */
function rustSlotOff(t: LayoutTable, i: number): number {
  return RUST.HEADER_LEN + RUST.WRAPPER_CONFIG_LEN + t.marketGroupLen + i * t.assetSlotStride;
}
function buildMarket(t: LayoutTable, slots: number): Uint8Array {
  const d = new Uint8Array(rustSlotOff(t, slots));
  // Non-zero noise everywhere, so a reader at the wrong offset sees garbage, not zeros.
  for (let i = 16; i < d.length; i++) d[i] = rnd() & 0xff;
  return stampMarket(d, t.version);
}
function writeAsset(d: Uint8Array, t: LayoutTable, i: number, o: { auth?: PublicKey; op?: PublicKey; p4?: number; epoch?: bigint }): void {
  const prof = rustSlotOff(t, i) + RUST.PROFILE_OFF_IN_WRAPPER;
  if (o.auth) d.set(o.auth.toBytes(), prof + RUST.PROFILE_INSURANCE_AUTHORITY);
  if (o.op) d.set(o.op.toBytes(), prof + RUST.PROFILE_INSURANCE_OPERATOR);
  if (o.p4 !== undefined) d[prof + RUST.PROFILE_P4_FLAGS] = o.p4;
  if (o.epoch !== undefined) {
    new DataView(d.buffer, d.byteOffset).setBigUint64(rustSlotOff(t, i) + RUST.CONTROL_SEQ_OFF + RUST.CONTROL_SEQ_AUTHORITY_EPOCH, o.epoch, true);
  }
}

describe("authfreeze prog-diff: constants and layout rows vs Rust", () => {
  it("frozen bit = 0x10 (insurance_auth_freeze_v22.rs:27)", () => {
    expect(P4_FLAG_INSURANCE_AUTH_FROZEN_V22).toBe(RUST.P4_FLAG_INSURANCE_AUTH_FROZEN);
  });
  it("supported rows: V21, variants D, B, C; each row's header/config/wrapper/profile offsets equal the Rust ones", () => {
    expect(SUPPORTED_ROWS.map((t) => t.name)).toEqual([
      LAYOUT_V21.name,
      LAYOUT_V22_ROWS.variantD.name,
      LAYOUT_V22_ROWS.variantB.name,
      LAYOUT_V22_ROWS.variantC.name,
    ]);
    for (const t of SUPPORTED_ROWS) {
      expect(t.headerLen, t.name).toBe(RUST.HEADER_LEN);
      expect(t.marketGroupOff, t.name).toBe(RUST.HEADER_LEN + RUST.WRAPPER_CONFIG_LEN);
      expect(t.wrapperSlotLen, t.name).toBe(RUST.ASSET_ORACLE_WRAPPER_LEN);
      expect(t.wrapperSlot.oracleProfile, t.name).toBe(RUST.PROFILE_OFF_IN_WRAPPER);
      expect(t.wrapperSlot.profileP4Flags, t.name).toBe(RUST.PROFILE_P4_FLAGS);
      expect(t.wrapperSlot.controlSequences, t.name).toBe(RUST.CONTROL_SEQ_OFF);
    }
  });
  it("variants C/D: asset 0's p4 byte is the stake program's ASSET0_P4_FLAGS_OFF (1402)", () => {
    for (const t of [LAYOUT_V22_ROWS.variantC, LAYOUT_V22_ROWS.variantD]) {
      const g = resolveMarketGeometry(buildMarket(t, 1), { parser: "t" });
      expect(g.slotOff(0) + t.wrapperSlot.oracleProfile + t.wrapperSlot.profileP4Flags, t.name).toBe(STAKE_ASSET0_P4_FLAGS_OFF);
    }
  });
});

describe("authfreeze prog-diff: reader vs Rust bytes, every supported row and slot count", () => {
  for (const t of SUPPORTED_ROWS) {
    for (const slots of [1, 2, 3, 8]) {
      it(`${t.name} (VERSION ${t.version}, group ${t.marketGroupLen}, stride ${t.assetSlotStride}), ${slots} slot(s)`, () => {
        const d = buildMarket(t, slots);
        // The geometry picks this row (otherwise asset 0 would be read at another row's offset).
        expect(resolveMarketGeometry(d, { parser: "t", strictLength: false }).layout.name).toBe(t.name);
        const mkt = key();
        const creator = key();
        const { vaultAuth } = moduleKeyRust(mkt, STAKE);
        let mismatches = 0;
        // null / zero key: a build with no pinned stake program births the creator (insurance_auth_freeze_v22.rs:60).
        for (const [module, label] of [[vaultAuth, "module"], [null, "wallet"], [PublicKey.default, "wallet"]] as const) {
          for (const p4In of [0, 0b100, 0b1101, 0b1110_1111]) {
            const b = birthRust(creator, module, p4In);
            const epoch = BigInt(rnd()) * 3n + 1n;
            writeAsset(d, t, 0, { auth: b.authority, op: b.operator, p4: b.p4, epoch });
            const s = readInsuranceAuthStateV22(d, mkt, STAKE);
            if (!s.frozen || s.mode !== label || !s.insuranceAuthority.equals(b.authority) || !s.insuranceOperator.equals(b.operator)
              || !s.stakeVaultAuth.equals(vaultAuth) || s.authorityEpoch !== epoch) mismatches++;
          }
        }
        // A pre-freeze market (InitMarket before authfreeze): bit 4 clear, whatever the keys.
        for (const keys of [[vaultAuth, vaultAuth], [creator, creator], [vaultAuth, creator]] as const) {
          writeAsset(d, t, 0, { auth: keys[0], op: keys[1], p4: 0b0110_1111 });
          const s = readInsuranceAuthStateV22(d, mkt, STAKE);
          if (s.frozen || s.mode !== "unfrozen") mismatches++;
        }
        expect(mismatches).toBe(0);
      });
    }
  }
});

describe("authfreeze prog-diff: only p4 bit 4 of asset 0 counts", () => {
  it("isInsuranceAuthFrozenV22 == Rust is_frozen for all 256 p4 bytes", () => {
    let mismatches = 0;
    for (let p4 = 0; p4 < 256; p4++) if (isInsuranceAuthFrozenV22(p4) !== isFrozenRust(p4)) mismatches++;
    expect(mismatches).toBe(0);
  });
  for (const t of SUPPORTED_ROWS) {
    it(`${t.name}: all 256 p4 bytes, neighbour bytes saturated, asset 1 opposite`, () => {
      const d = buildMarket(t, 2);
      const mkt = key();
      const { vaultAuth } = moduleKeyRust(mkt, STAKE);
      writeAsset(d, t, 0, { auth: vaultAuth, op: vaultAuth });
      const prof0 = rustSlotOff(t, 0) + RUST.PROFILE_OFF_IN_WRAPPER;
      let mismatches = 0;
      for (const neighbour of [0xff, 0xef]) {
        // profile bytes 16..23 other than p4_flags: fee share short hi byte, provenance @18, lot_exp @19, _padding0[2..5].
        for (const off of [17, 18, 19, 21, 22, 23]) d[prof0 + off] = neighbour;
        for (let p4 = 0; p4 < 256; p4++) {
          d[prof0 + RUST.PROFILE_P4_FLAGS] = p4;
          // Asset 1's p4_flags carries the opposite bit 4 (Rust births asset 0 only, v16_program.rs:17948).
          writeAsset(d, t, 1, { p4: p4 ^ RUST.P4_FLAG_INSURANCE_AUTH_FROZEN });
          const s = readInsuranceAuthStateV22(d, mkt, STAKE);
          const want = isFrozenRust(p4);
          if (s.frozen !== want || s.mode !== (want ? "module" : "unfrozen")) mismatches++;
        }
      }
      expect(mismatches).toBe(0);
    }, 60_000); // 512 reads, each derives two PDAs
  }
  it("each single bit 0-3, 5-7 alone is unfrozen; bit 4 alone is frozen (variant D)", () => {
    const t = LAYOUT_V22_ROWS.variantD;
    const d = buildMarket(t, 1);
    const mkt = key();
    for (let bit = 0; bit < 8; bit++) {
      writeAsset(d, t, 0, { p4: 1 << bit });
      expect(readInsuranceAuthStateV22(d, mkt, STAKE).frozen, `bit ${bit}`).toBe(bit === 4);
    }
  });
});

describe("authfreeze prog-diff: stake PDA seeds", () => {
  it("SDK devnet stake id is the program's devnet pin (v16_program.rs:1373)", () => {
    expect(STAKE_PROGRAM_IDS.devnet).toBe(RUST.DEVNET_STAKE_PROGRAM_ID);
  });
  it("deriveStakePool / deriveStakeVaultAuth == Rust seeds for 64 markets x 2 stake ids; reader's stakeVaultAuth matches", { timeout: 60_000 }, () => {
    let mismatches = 0;
    const t = LAYOUT_V22_ROWS.variantD;
    const d = buildMarket(t, 1);
    for (const stake of [STAKE, STAKE_ALT]) {
      for (let i = 0; i < 64; i++) {
        const mkt = key();
        const want = moduleKeyRust(mkt, stake);
        const [pool] = deriveStakePool(mkt, stake);
        const [va] = deriveStakeVaultAuth(pool, stake);
        if (!pool.equals(want.pool) || !va.equals(want.vaultAuth)) mismatches++;
        if (!readInsuranceAuthStateV22(d, mkt, stake).stakeVaultAuth.equals(want.vaultAuth)) mismatches++;
      }
    }
    expect(mismatches).toBe(0);
  });
  it("a module key for another stake program or another market reads as wallet, not module", () => {
    const t = LAYOUT_V22_ROWS.variantD;
    const d = buildMarket(t, 1);
    const mkt = key();
    const other = moduleKeyRust(mkt, STAKE_ALT).vaultAuth;
    writeAsset(d, t, 0, { auth: other, op: other, p4: 0x14 });
    expect(readInsuranceAuthStateV22(d, mkt, STAKE).mode).toBe("wallet");
    const otherMkt = moduleKeyRust(key(), STAKE).vaultAuth;
    writeAsset(d, t, 0, { auth: otherMkt, op: otherMkt });
    expect(readInsuranceAuthStateV22(d, mkt, STAKE).mode).toBe("wallet");
  });
});
