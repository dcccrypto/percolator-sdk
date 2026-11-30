/**
 * Non-zero fixture killers for decodeStakePool and decodeDepositPda.
 *
 * test/account-decode.killers.test.ts decodes the captured 352-byte devnet pool, which is zero at
 * 176..208, 224..288 and from 288 on. A decoder that reads the wrong offset, or reads a u64 signed,
 * gets 0 there too and still passes. J-20261124-SDK-REPORT-STAKEPOOLDECODEKILLERSMUT found 27 such
 * survivors (P04 P05 P09 P12 P13 P16-P23 P26 P27 P28 P30-P32 P34-P36 P39-P41 D07 D15).
 *
 * Here every byte of the buffer starts non-zero (a pattern that does not repeat inside 251 bytes),
 * then each field is written with its own distinct value: every u64 is >= 2^63, every key is distinct,
 * and a second fixture sets every flag byte to a value >= 2. Offsets, discriminators and versions are
 * typed out here, not imported, so a constant mutant cannot hide.
 */
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";

import { decodeStakePool, decodeDepositPda } from "../src/solana/stake.js";

// "SPOOL_V1" and "SDEP_V1\0" in ASCII.
const SPOOL_V1 = [0x53, 0x50, 0x4f, 0x4f, 0x4c, 0x5f, 0x56, 0x31];
const SDEP_V1 = [0x53, 0x44, 0x45, 0x50, 0x5f, 0x56, 0x31, 0x00];
const TWO_63 = 1n << 63n;
const U64_MAX = (1n << 64n) - 1n;
/** 2^63 + k * 0x0101_0101_0101_0101: >= 2^63, distinct per k, and no zero byte. */
const u64 = (k: number) => TWO_63 + BigInt(k) * 0x0101_0101_0101_0101n;

const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const putU64 = (d: Uint8Array, off: number, v: bigint) => view(d).setBigUint64(off, v, true);
const putU16 = (d: Uint8Array, off: number, v: number) => view(d).setUint16(off, v, true);
const u64At = (d: Uint8Array, off: number) => view(d).getBigUint64(off, true);

/** Non-zero filler: byte i = ((i * 131 + 7) mod 251) + 1, so no two bytes within 251 of each other match. */
function filled(len: number): Uint8Array {
  const d = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) d[i] = ((i * 131 + 7) % 251) + 1;
  return d;
}

/** A 32-byte key whose bytes are all non-zero and differ from every other key's. */
function keyBytes(seed: number): Uint8Array {
  const k = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) k[i] = ((seed * 37 + i * 3) % 255) + 1;
  return k;
}

// ---------------------------------------------------------------------------
// StakePool
// ---------------------------------------------------------------------------

// u64 money fields, all >= 2^63, all distinct, no zero byte.
const POOL_U64 = {
  totalDeposited: u64(0x01),
  totalLpSupply: u64(0x02),
  cooldownSlots: u64(0x03),
  depositCap: u64(0x04),
  totalFlushed: u64(0x05),
  totalReturned: u64(0x06),
  totalWithdrawn: u64(0x07),
  totalFeesEarned: u64(0x08),
  lastFeeAccrualSlot: u64(0x09),
  lastVaultSnapshot: u64(0x0a),
} as const;
// Absolute offsets of the header fields, identical in v1..v5.
const POOL_U64_OFF: Record<keyof typeof POOL_U64, number> = {
  totalDeposited: 168,
  totalLpSupply: 176,
  cooldownSlots: 184,
  depositCap: 192,
  totalFlushed: 200,
  totalReturned: 208,
  totalWithdrawn: 216,
  totalFeesEarned: 256,
  lastFeeAccrualSlot: 264,
  lastVaultSnapshot: 272,
};
// _reserved fields, relative to the _reserved start R (288 on v1, 320 on v2+).
const RES_U64 = {
  // Byte 1 >= 0x80: it is the top byte of the aliased v1..v3 cooldown reads at R+10 / R+18, so those are >= 2^63 too.
  epochHighWaterTvl: { rel: 16, v: u64(0x0b) | 0x8000n },
  hwmLastEpoch: { rel: 24, v: u64(0x0c) | 0x8000n },
  juniorBalance: { rel: 33, v: u64(0x0d) },
  juniorTotalLp: { rel: 41, v: u64(0x0e) },
  realizedJuniorLoss: { rel: 51, v: u64(0x0f) },
} as const;
const TOTAL_RECOVERED = u64(0x10); // R + 64 on v3+
const V4_PENDING_COOLDOWN = U64_MAX - 0x11n; // abs 392 on v4+
const V4_COOLDOWN_PROPOSED = u64(0x12); // abs 400 on v4+
const HWM_FLOOR_BPS = 0x1d4c; // R + 11
const JUNIOR_FEE_MULT_BPS = 0x2b67; // R + 49
const FLOOR_FLAGS = 0x5a; // R + 61
const BUMP = 0xfd;
const VAULT_AUTH_BUMP = 0xfa;
const POOL_MODE = 0x03;
const KEYS = { slab: 8, admin: 40, collateralMint: 72, lpMint: 104, vault: 136, percolatorProgram: 224 } as const;
const KEY_SEED: Record<keyof typeof KEYS, number> = {
  slab: 1, admin: 2, collateralMint: 3, lpMint: 4, vault: 5, percolatorProgram: 6,
};
/** pending_admin with one zero byte in it (about 12% of real keys have one). */
const PENDING_ADMIN = (() => {
  const k = keyBytes(7);
  k[5] = 0;
  return k;
})();

type Version = 1 | 2 | 3 | 4 | 5;
const LEN: Record<Version, number> = { 1: 352, 2: 384, 3: 392, 4: 408, 5: 480 };
const resStart = (v: Version) => (v === 1 ? 288 : 320);

/**
 * A pool of the given version with every field set to its own non-zero value. `flag` is written to
 * every bool byte (1 -> all true; anything else -> all false).
 */
function richPool(v: Version, flag: number | number[] = 1): Uint8Array {
  const d = filled(LEN[v]);
  const flags = Array.isArray(flag) ? flag : Array(7).fill(flag);
  const R = resStart(v);
  d[0] = flags[0]; // is_initialized
  d[1] = BUMP;
  d[2] = VAULT_AUTH_BUMP;
  d[3] = flags[1]; // admin_transferred
  for (const [name, off] of Object.entries(KEYS)) d.set(keyBytes(KEY_SEED[name as keyof typeof KEYS]), off);
  for (const [name, off] of Object.entries(POOL_U64_OFF)) putU64(d, off, POOL_U64[name as keyof typeof POOL_U64]);
  d[280] = POOL_MODE;
  if (v >= 2) d.set(PENDING_ADMIN, 288);
  d.set(SPOOL_V1, R);
  d[R + 8] = v;
  d[R + 9] = flags[2]; // market_resolved
  d[R + 10] = flags[3]; // hwm_enabled
  putU16(d, R + 11, HWM_FLOOR_BPS);
  for (const { rel, v: val } of Object.values(RES_U64)) putU64(d, R + rel, val);
  d[R + 32] = flags[4]; // tranche_enabled
  putU16(d, R + 49, JUNIOR_FEE_MULT_BPS);
  d[R + 59] = flags[5]; // asset_admin_burned
  d[R + 60] = flags[6]; // fee_attribution_armed
  d[R + 61] = FLOOR_FLAGS;
  if (v >= 3) putU64(d, R + 64, TOTAL_RECOVERED);
  if (v >= 4) {
    putU64(d, 392, V4_PENDING_COOLDOWN);
    putU64(d, 400, V4_COOLDOWN_PROPOSED);
  }
  if (v === 5) d[408] = 1; // risk_mode FIRST_LOSS
  return d;
}

describe("stake pool decode: every field non-zero and distinct", () => {
  it("the fixture really is non-zero and distinct where the captured pool was zero", () => {
    const d = richPool(4);
    // Every byte that is not part of a key with a planted zero is non-zero.
    const zeros = [...d].map((b, i) => (b === 0 ? i : -1)).filter((i) => i >= 0);
    expect(zeros).toEqual([288 + 5]); // only pending_admin's planted zero byte
    const u64s = [...Object.values(POOL_U64), ...Object.values(RES_U64).map((x) => x.v), TOTAL_RECOVERED,
      V4_PENDING_COOLDOWN, V4_COOLDOWN_PROPOSED];
    expect(new Set(u64s).size).toBe(u64s.length);
    for (const x of u64s) expect(x >= TWO_63).toBe(true);
  });

  for (const v of [1, 2, 3, 4, 5] as Version[]) {
    it(`v${v} (${LEN[v]} B, exact size) decodes every field at its own offset, unsigned`, () => {
      const d = richPool(v);
      const R = resStart(v);
      const p = decodeStakePool(d);

      expect(p.version).toBe(v);
      expect(p.isInitialized).toBe(true);
      expect(p.bump).toBe(BUMP);
      expect(p.vaultAuthorityBump).toBe(VAULT_AUTH_BUMP);
      expect(p.adminTransferred).toBe(true);
      expect(p.marketResolved).toBe(true);
      expect(p.slab.toBase58()).toBe(new PublicKey(keyBytes(1)).toBase58());
      expect(p.admin.toBase58()).toBe(new PublicKey(keyBytes(2)).toBase58());
      expect(p.collateralMint.toBase58()).toBe(new PublicKey(keyBytes(3)).toBase58());
      expect(p.lpMint.toBase58()).toBe(new PublicKey(keyBytes(4)).toBase58());
      expect(p.vault.toBase58()).toBe(new PublicKey(keyBytes(5)).toBase58());
      expect(p.percolatorProgram.toBase58()).toBe(new PublicKey(keyBytes(6)).toBase58());

      expect(p.totalDeposited).toBe(POOL_U64.totalDeposited);
      expect(p.totalLpSupply).toBe(POOL_U64.totalLpSupply);
      expect(p.cooldownSlots).toBe(POOL_U64.cooldownSlots);
      expect(p.depositCap).toBe(POOL_U64.depositCap);
      expect(p.totalFlushed).toBe(POOL_U64.totalFlushed);
      expect(p.totalReturned).toBe(POOL_U64.totalReturned);
      expect(p.totalWithdrawn).toBe(POOL_U64.totalWithdrawn);
      expect(p.totalFeesEarned).toBe(POOL_U64.totalFeesEarned);
      expect(p.lastFeeAccrualSlot).toBe(POOL_U64.lastFeeAccrualSlot);
      expect(p.lastVaultSnapshot).toBe(POOL_U64.lastVaultSnapshot);
      expect(p.mode0FeesAttributed).toBe(POOL_U64.lastVaultSnapshot);
      expect(p.poolMode).toBe(POOL_MODE);

      if (v === 1) expect(p.pendingAdmin).toBeNull();
      else expect(p.pendingAdmin?.toBase58()).toBe(new PublicKey(PENDING_ADMIN).toBase58());

      expect(p.hwmEnabled).toBe(true);
      expect(p.hwmFloorBps).toBe(HWM_FLOOR_BPS);
      expect(p.epochHighWaterTvl).toBe(RES_U64.epochHighWaterTvl.v);
      expect(p.hwmLastEpoch).toBe(RES_U64.hwmLastEpoch.v);
      expect(p.trancheEnabled).toBe(true);
      expect(p.juniorBalance).toBe(RES_U64.juniorBalance.v);
      expect(p.juniorTotalLp).toBe(RES_U64.juniorTotalLp.v);
      expect(p.juniorFeeMultBps).toBe(JUNIOR_FEE_MULT_BPS);
      expect(p.realizedJuniorLoss).toBe(RES_U64.realizedJuniorLoss.v);
      expect(p.assetAdminBurned).toBe(true);
      expect(p.feeAttributionArmed).toBe(true);
      expect(p.floorFlags).toBe(FLOOR_FLAGS);

      if (v >= 4) {
        expect(p.pendingCooldownSlots).toBe(V4_PENDING_COOLDOWN);
        expect(p.cooldownProposedAtSlot).toBe(V4_COOLDOWN_PROPOSED);
      } else {
        // v1..v3 pack the timelock into _reserved[10..18] and [18..26], aliased with the HWM state.
        const pending = u64At(d, R + 10);
        const proposed = u64At(d, R + 18);
        expect(pending).not.toBe(proposed);
        expect(pending >= TWO_63 && proposed >= TWO_63).toBe(true);
        expect(p.pendingCooldownSlots).toBe(pending);
        expect(p.cooldownProposedAtSlot).toBe(proposed);
      }
      expect(p.totalRecoveredFromWrapper).toBe(v >= 3 ? TOTAL_RECOVERED : null);
      if (v === 5) expect(p.riskMode).toBe(1);
      else expect(p).not.toHaveProperty("riskMode");
    });
  }

  it("treats only a flag byte of exactly 1 as true (even and odd bytes >= 2 all decode false)", () => {
    // Even bytes catch a `!== 0` read; odd bytes catch a low-bit `& 1` read.
    for (const flags of [[2, 4, 6, 8, 10, 12, 0xfe], [3, 5, 7, 9, 11, 13, 0xff]]) {
      for (const v of [1, 2, 3, 4, 5] as Version[]) {
        const p = decodeStakePool(richPool(v, flags));
        const at = `v${v} flags ${flags[0]}`;
        expect(p.isInitialized, `${at} isInitialized`).toBe(false);
        expect(p.adminTransferred, `${at} adminTransferred`).toBe(false);
        expect(p.marketResolved, `${at} marketResolved`).toBe(false);
        expect(p.hwmEnabled, `${at} hwmEnabled`).toBe(false);
        expect(p.trancheEnabled, `${at} trancheEnabled`).toBe(false);
        expect(p.assetAdminBurned, `${at} assetAdminBurned`).toBe(false);
        expect(p.feeAttributionArmed, `${at} feeAttributionArmed`).toBe(false);
      }
    }
  });

  it("an all-zero pending_admin decodes as null; one zero byte does not", () => {
    const d = richPool(2);
    expect(decodeStakePool(d).pendingAdmin).not.toBeNull();
    d.fill(0, 288, 320);
    expect(decodeStakePool(d).pendingAdmin).toBeNull();
  });

  it("refuses version 5 on any buffer shorter than 480 bytes", () => {
    for (const v of [2, 3, 4] as Version[]) {
      const d = richPool(v);
      d[resStart(v) + 8] = 5;
      expect(() => decodeStakePool(d), `${LEN[v]} B`).toThrow(/StakePool unsupported version: 5/);
    }
    const d479 = filled(479);
    d479.set(richPool(4), 0);
    d479[320 + 8] = 5;
    expect(() => decodeStakePool(d479), "479 B").toThrow(/StakePool unsupported version: 5/);
  });

  it("refuses a v1 pool one byte short, and a v1 pool whose discriminator sits at 320", () => {
    expect(() => decodeStakePool(richPool(1).subarray(0, 351))).toThrow(/StakePool data too short/);
    const d = richPool(1);
    d.set(keyBytes(9).subarray(0, 8), 288);
    d.set(SPOOL_V1, 320);
    expect(() => decodeStakePool(d)).toThrow(/StakePool invalid discriminator/);
  });
});

// ---------------------------------------------------------------------------
// StakeDeposit
// ---------------------------------------------------------------------------

const DEP_SLOT = U64_MAX - 0x21n;
const DEP_LP = u64(0x22);

function richDeposit(flag = 1): Uint8Array {
  const d = filled(152);
  d[0] = flag;
  d[1] = 0xfe;
  d.set(keyBytes(11), 8);
  d.set(keyBytes(12), 40);
  putU64(d, 72, DEP_SLOT);
  putU64(d, 80, DEP_LP);
  d.set(SDEP_V1, 88);
  return d;
}

describe("stake deposit decode: every field non-zero and distinct", () => {
  it("decodes every field at its own offset, both u64s unsigned", () => {
    const s = decodeDepositPda(richDeposit());
    expect(s.isInitialized).toBe(true);
    expect(s.bump).toBe(0xfe);
    expect(s.pool.toBase58()).toBe(new PublicKey(keyBytes(11)).toBase58());
    expect(s.user.toBase58()).toBe(new PublicKey(keyBytes(12)).toBase58());
    expect(s.lastDepositSlot).toBe(DEP_SLOT);
    expect(s.lpAmount).toBe(DEP_LP);
  });

  it("treats only is_initialized == 1 as initialized (2, 3, 0xff decode false)", () => {
    for (const f of [2, 3, 0xff]) expect(decodeDepositPda(richDeposit(f)).isInitialized, `byte ${f}`).toBe(false);
  });
});
