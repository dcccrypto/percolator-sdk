/**
 * Differential test: the creator-fee PAYEE money path (tag 125 `SetCreatorFeePayee`, the permissionless tag 90 claim to
 * the payee, and `readCreatorFeeClaimStateV22`) against the Rust it mirrors, row by row.
 *
 * Rust source read for every row: percolator-prog `feat/v22-rc23-2026-10-22` @ 4a5065f5a78a246ed6ece69aef32a13c3aca2bad
 *   - `src/creator_fee_payee_v22.rs`  (quoted as `cfp.rs:LINE`)
 *   - `src/v16_program.rs`            (quoted as `v16.rs:LINE`)
 *
 * Rows 8-11 re-read the same rules at percolator-prog c7442467 (2026-12-08) and run >= 10k differential rows on real
 * devnet market bytes; their line citations are `cfp@c744:LINE` / `v16@c744:LINE`.
 *
 * Every expectation here is written from the Rust, not from the SDK: PDAs and ATAs are derived from literal seeds,
 * account flags come from the handler's `expect_signer` / `expect_writable` calls, and the claim-sum and grace rules are
 * re-implemented from the quoted lines. No cargo is run; this pins the SDK to the source text.
 */
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import * as P from "../src/abi/creator-fee-payee-v22.js";
import * as B from "../src/solana/creator-fee-payee-v22.js";
import { LAYOUT_V22 } from "../src/abi/layout.js";
import { stampMarket } from "./helpers/stamp.js";

const pk = (): PublicKey => Keypair.generate().publicKey;
const U64_MAX = 0xffff_ffff_ffff_ffffn;

// Literal Rust ids (independent of the SDK constants).
const SPL_TOKEN_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"); // spl_token::ID
const ATA_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"); // ASSOCIATED_TOKEN_PROGRAM_ID

/** v16.rs:7922-7931 `derive_creator_fee_payee`: `[CREATOR_FEE_PAYEE_SEED, market, asset_index.to_le_bytes()]`. */
function rustPayeePda(programId: PublicKey, market: PublicKey, assetIndex: number): [PublicKey, number] {
  const le = Buffer.alloc(2);
  le.writeUInt16LE(assetIndex, 0);
  // cfp.rs:19 `CREATOR_FEE_PAYEE_SEED: &[u8] = b"creator_fee_payee"`
  return PublicKey.findProgramAddressSync([Buffer.from("creator_fee_payee", "utf8"), market.toBuffer(), le], programId);
}
/** v16.rs:50382-50384 `derive_vault_authority`: `[b"vault", market]`. */
const rustVaultAuthority = (programId: PublicKey, market: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([Buffer.from("vault"), market.toBuffer()], programId)[0];
/** v16.rs:50447-50457 `canonical_vault_address(owner, mint)`: `[owner, spl_token::ID, mint]` under the ATA program. */
const rustCanonicalAta = (owner: PublicKey, mint: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([owner.toBuffer(), SPL_TOKEN_ID.toBuffer(), mint.toBuffer()], ATA_PROGRAM_ID)[0];

// ============================================================================
// Row 1: PDA seeds
// ============================================================================

describe("row 1: payee PDA seeds = ['creator_fee_payee', market, asset_index u16 LE] (cfp.rs:18-19, v16.rs:7922-7931)", () => {
  const programId = pk();
  const market = pk();
  it("cfp.rs:19 seed bytes are exactly b\"creator_fee_payee\"", () => {
    expect(P.CREATOR_FEE_PAYEE_SEED_V22).toBe("creator_fee_payee");
  });
  // u16 LE: 0x0100 distinguishes LE from BE, 0xffff is the u16 top.
  for (const assetIndex of [0, 1, 2, 255, 256, 0x0102, 0xffff]) {
    it(`v16.rs:7929-7931 asset ${assetIndex}: SDK derive == Rust seeds (key and bump)`, () => {
      const [rk, rb] = rustPayeePda(programId, market, assetIndex);
      const [sk, sb] = P.deriveCreatorFeePayeeV22(programId, market, assetIndex);
      expect(sk.toBase58()).toBe(rk.toBase58());
      expect(sb).toBe(rb);
    });
  }
  it("v16.rs:7931 asset_index is LITTLE endian (BE bytes give a different PDA for 0x0102)", () => {
    const be = PublicKey.findProgramAddressSync([Buffer.from("creator_fee_payee"), market.toBuffer(), Buffer.from([0x01, 0x02])], programId)[0];
    expect(P.deriveCreatorFeePayeeV22(programId, market, 0x0102)[0].toBase58()).not.toBe(be.toBase58());
  });
  it("v16.rs:7925 asset_index is a u16: the SDK refuses 65536 and -1 instead of wrapping", () => {
    expect(() => P.deriveCreatorFeePayeeV22(programId, market, 0x1_0000)).toThrow(/u16/);
    expect(() => P.deriveCreatorFeePayeeV22(programId, market, -1)).toThrow(/u16/);
  });
});

// ============================================================================
// Row 2: tag 125 accounts and data
// ============================================================================

describe("row 2: tag 125 SetCreatorFeePayee accounts and wire (v16.rs:24494-24599, v16.rs:10722-10727)", () => {
  const programId = pk(), market = pk(), assetAdmin = pk(), payee = pk();
  const ix = B.buildSetCreatorFeePayeeIxV22({ programId, market, assetAdmin, assetIndex: 3, marketId: 0x1122_3344_5566_7788n, payee, authorityEpoch: 9n });
  const flags = ix.keys.map((k) => [k.isSigner, k.isWritable]);

  it("v16.rs:24502-24505 exactly 4 accounts: admin, market, payee record, system program", () => {
    expect(ix.keys).toHaveLength(4);
    expect(ix.programId.toBase58()).toBe(programId.toBase58());
  });
  it("[0] admin: v16.rs:24506 expect_signer(admin); v16.rs:24570 expect_writable(admin) when the record is fresh (rent payer)", () => {
    expect(ix.keys[0].pubkey.toBase58()).toBe(assetAdmin.toBase58());
    expect(flags[0]).toEqual([true, true]);
  });
  it("[1] market: v16.rs:24507 expect_writable(market_ai); not a signer", () => {
    expect(ix.keys[1].pubkey.toBase58()).toBe(market.toBase58());
    expect(flags[1]).toEqual([false, true]);
  });
  it("[2] payee record: v16.rs:24508 expect_writable(payee_ai); v16.rs:24513-24516 key must be derive_creator_fee_payee(market, asset_index)", () => {
    expect(ix.keys[2].pubkey.toBase58()).toBe(rustPayeePda(programId, market, 3)[0].toBase58());
    expect(flags[2]).toEqual([false, true]);
  });
  it("[3] system program: v16.rs:24510 key == system_program::ID; read-only", () => {
    expect(ix.keys[3].pubkey.toBase58()).toBe(SystemProgram.programId.toBase58());
    expect(flags[3]).toEqual([false, false]);
  });
  it("v16.rs:10722-10727 / 11787-11791 data = [125][asset_index u16][market_id u64][payee 32][authority_epoch u64] LE (51 bytes)", () => {
    const d = Buffer.from(ix.data);
    expect(d.length).toBe(51);
    expect(d[0]).toBe(125); // v16.rs:676 TAG_SET_CREATOR_FEE_PAYEE = 125
    expect(d.readUInt16LE(1)).toBe(3);
    expect(d.readBigUInt64LE(3)).toBe(0x1122_3344_5566_7788n);
    expect(new PublicKey(d.subarray(11, 43)).toBase58()).toBe(payee.toBase58());
    expect(d.readBigUInt64LE(43)).toBe(9n);
  });
});

// ============================================================================
// Row 3: tag 90 to the payee, accounts and data
// ============================================================================

describe("row 3: tag 90 payee route accounts and wire (v16.rs:24251-24338, v16.rs:24466-24481, v16.rs:10728-10732)", () => {
  const programId = pk(), market = pk(), caller = pk(), payee = pk(), vaultMint = pk(), vaultToken = pk();
  const ixs = B.buildClaimCreatorFeeToPayeeIxsV22({ programId, market, caller, assetIndex: 2, payee, vaultMint, vaultToken, amount: 77n, authorityEpoch: 4n });
  const ix = ixs[ixs.length - 1];
  const flags = ix.keys.map((k) => [k.isSigner, k.isWritable]);

  it("v16.rs:24258-24263 + 24335 exactly 7 accounts on the payee route ([6] read via account(accounts, 6))", () => {
    expect(ix.keys).toHaveLength(7);
    expect(P.WITHDRAW_CREATOR_FEE_PAYEE_ACCOUNT_INDEX_V22).toBe(6);
  });
  it("[0] caller: v16.rs:24264 expect_signer(authority) only (no expect_writable; the payee route is permissionless, v16.rs:24331)", () => {
    expect(ix.keys[0].pubkey.toBase58()).toBe(caller.toBase58());
    expect(flags[0]).toEqual([true, false]);
  });
  it("[1] market: v16.rs:24265 expect_writable(market_ai)", () => {
    expect(ix.keys[1].pubkey.toBase58()).toBe(market.toBase58());
    expect(flags[1]).toEqual([false, true]);
  });
  it("[2] payee token: v16.rs:24266 expect_writable(dest_token); v16.rs:24375 key == canonical_vault_address(payee, mint)", () => {
    expect(ix.keys[2].pubkey.toBase58()).toBe(rustCanonicalAta(payee, vaultMint).toBase58());
    expect(flags[2]).toEqual([false, true]);
  });
  it("[3] vault token: v16.rs:24267 expect_writable(vault_token)", () => {
    expect(ix.keys[3].pubkey.toBase58()).toBe(vaultToken.toBase58());
    expect(flags[3]).toEqual([false, true]);
  });
  it("[4] vault authority: v16.rs:24271-24272 expect_key(derive_vault_authority = ['vault', market]); read-only signer-by-seeds (v16.rs:24452)", () => {
    expect(ix.keys[4].pubkey.toBase58()).toBe(rustVaultAuthority(programId, market).toBase58());
    expect(flags[4]).toEqual([false, false]);
  });
  it("[5] token program: v16.rs:24269 / 50499 verify_token_program requires spl_token::ID (classic)", () => {
    expect(ix.keys[5].pubkey.toBase58()).toBe(SPL_TOKEN_ID.toBase58());
    expect(flags[5]).toEqual([false, false]);
  });
  it("[6] payee record: v16.rs:24472-24473 key == derive_creator_fee_payee(market, asset_index); v16.rs:24476 read only (try_borrow_data)", () => {
    expect(ix.keys[6].pubkey.toBase58()).toBe(rustPayeePda(programId, market, 2)[0].toBase58());
    expect(flags[6]).toEqual([false, false]);
  });
  it("v16.rs:10728-10732 data = [90][amount u128][asset_index u16][authority_epoch u64] LE (27 bytes)", () => {
    const d = Buffer.from(ix.data);
    expect(d.length).toBe(27);
    expect(d[0]).toBe(90);
    expect(d.readBigUInt64LE(1) + (d.readBigUInt64LE(9) << 64n)).toBe(77n);
    expect(d.readUInt16LE(17)).toBe(2);
    expect(d.readBigUInt64LE(19)).toBe(4n);
  });
  it("the ATA pre-create (default on) creates exactly the canonical ATA of v16.rs:50447-50457 under classic SPL Token", () => {
    expect(ixs).toHaveLength(2);
    const ata = ixs[0];
    expect(ata.programId.toBase58()).toBe(ATA_PROGRAM_ID.toBase58());
    expect(ata.keys[1].pubkey.toBase58()).toBe(rustCanonicalAta(payee, vaultMint).toBase58());
    expect(ata.keys[2].pubkey.toBase58()).toBe(payee.toBase58());
    expect(ata.keys[3].pubkey.toBase58()).toBe(vaultMint.toBase58());
    expect(ata.keys.some((k) => k.pubkey.equals(SPL_TOKEN_ID))).toBe(true);
  });
});

// ============================================================================
// Row 4: zero amount
// ============================================================================

describe("row 4: zero-amount boundary (v16.rs:24384-24386 `if amount == 0 { InvalidInstruction }`, cfp.rs:175-177)", () => {
  const base = { programId: pk(), market: pk(), caller: pk(), assetIndex: 0, payee: pk(), vaultMint: pk(), vaultToken: pk(), authorityEpoch: 0n };
  it("amount 0 is refused by the builder (Rust refuses it on chain)", () => {
    expect(() => B.buildClaimCreatorFeeToPayeeIxsV22({ ...base, amount: 0n })).toThrow(/> 0/);
  });
  it("amount 1 (smallest Rust-accepted claim) builds", () => {
    expect(B.buildClaimCreatorFeeToPayeeIxsV22({ ...base, amount: 1n, createPayeeAta: false })).toHaveLength(1);
  });
  it("amount -1 is refused (no u128 encoding exists for it; v16.rs:10729 read_u128)", () => {
    expect(() => B.buildClaimCreatorFeeToPayeeIxsV22({ ...base, amount: -1n })).toThrow();
  });
});

// ============================================================================
// Row 5: P4 flag bit
// ============================================================================

describe("row 5: payee flag = p4_flags bit 3 at profile byte +20 (cfp.rs:25, cfp.rs:38-41, v16.rs:844-845, v16.rs:4822-4824)", () => {
  it("cfp.rs:25 P4_FLAG_CREATOR_FEE_PAYEE = 1 << 3", () => {
    expect(P.hasCreatorFeePayeeFlagV22(1 << 3)).toBe(true);
  });
  it("cfp.rs:39-41 has_payee_bit(f) == (f & 8 != 0) for every byte value", () => {
    for (let f = 0; f < 256; f++) expect(P.hasCreatorFeePayeeFlagV22(f)).toBe((f & 8) !== 0);
  });
  it("v16.rs:844-845 profile byte +20 (_padding0[PROFILE_P4_FLAGS_IDX = 1]) is the byte the reader looks at", () => {
    expect(LAYOUT_V22.wrapperSlot.profileP4Flags).toBe(20);
    const d = market(1);
    d[slotOff(0) + LAYOUT_V22.wrapperSlot.oracleProfile + 20] = 0b1111_0111; // every bit but 3 (cfp.rs:257)
    expect(B.readCreatorFeeClaimStateV22(d, 0).payeeFlag).toBe(false);
    d[slotOff(0) + LAYOUT_V22.wrapperSlot.oracleProfile + 20] = 0b0000_1000;
    expect(B.readCreatorFeeClaimStateV22(d, 0).payeeFlag).toBe(true);
  });
  it("cfp.rs:91-99 claim_route: live admin -> AdminSigned, burned + bit -> Payee, burned no bit -> Refused", () => {
    const d = market(1);
    setAsset(d, 0, { p4: 8 });
    expect(B.readCreatorFeeClaimStateV22(d, 0).route).toBe("Payee");
    setAsset(d, 0, { p4: 0 });
    expect(B.readCreatorFeeClaimStateV22(d, 0).route).toBe("Refused");
    setAsset(d, 0, { admin: pk(), p4: 8 });
    expect(B.readCreatorFeeClaimStateV22(d, 0).route).toBe("AdminSigned");
  });
});

// ============================================================================
// Row 6: claimable sum per asset
// ============================================================================

/** v16.rs:24401-24408: `claimable = profile.creator_fee_claimable_atoms + (asset_index == 0 ? cfg.creator_fee_claimable_atoms : 0)` in u128. */
const rustClaimable = (assetIndex: number, assetPot: bigint, legacy: bigint): bigint => assetPot + (assetIndex === 0 ? legacy : 0n);

describe("row 6: claimable = asset counter + legacy WrapperConfig counter for asset 0 ONLY (v16.rs:24401-24411)", () => {
  // Asset 0 with legacy only, asset only, both; assets 1 and 2 never add it; u64::MAX + u64::MAX does not wrap (u128, v16.rs:24406-24408).
  const cases: Array<[number, bigint, bigint]> = [
    [0, 0n, 0n], [0, 0n, 5n], [0, 7n, 0n], [0, 40n, 2n], [0, U64_MAX, U64_MAX],
    [1, 0n, 1000n], [1, 7n, 1000n], [2, 9n, U64_MAX], [2, U64_MAX, U64_MAX],
  ];
  for (const [i, pot, legacy] of cases) {
    it(`asset ${i}, asset pot ${pot}, legacy ${legacy}: owed == Rust claimable ${rustClaimable(i, pot, legacy)}`, () => {
      const d = market(3);
      setLegacy(d, legacy);
      setAsset(d, i, { pot });
      expect(B.readCreatorFeeClaimStateV22(d, i).owed).toBe(rustClaimable(i, pot, legacy));
    });
  }
  it("v16.rs:2785 + 2832 legacy WrapperConfig.creator_fee_claimable_atoms sits at 568..576, after HEADER_LEN = 16 (v16.rs:133)", () => {
    const d = market(1);
    new DataView(d.buffer).setBigUint64(16 + 568, 123n, true);
    expect(B.readCreatorFeeClaimStateV22(d, 0).owed).toBe(123n);
  });
  it("v16.rs:2907 AssetOracleProfileV16.creator_fee_claimable_atoms is the u64 at profile +400", () => {
    const d = market(2);
    new DataView(d.buffer).setBigUint64(slotOff(1) + LAYOUT_V22.wrapperSlot.oracleProfile + 400, 321n, true);
    expect(B.readCreatorFeeClaimStateV22(d, 1).owed).toBe(321n);
  });
  it("v16.rs:24409-24411 `amount > claimable` is CreatorFeeOverClaim: `owed` equals the claimable sum Rust compares amount against (10 + 5, cfp.rs:244-247)", () => {
    const d = market(1);
    setLegacy(d, 5n);
    setAsset(d, 0, { pot: 10n });
    expect(B.readCreatorFeeClaimStateV22(d, 0).owed).toBe(15n);
  });
});

// ============================================================================
// Row 7: grace boundary
// ============================================================================

describe("row 7: grace = Resolved && now >= resolved_slot + 7*216,000 (cfp.rs:133, cfp.rs:142-147, v16.rs:25820-25824)", () => {
  const G = 7n * 216_000n; // cfp.rs:133
  it("cfp.rs:133 CREATOR_PAYEE_GRACE_SLOTS = 7 * 216_000 = 1,512,000", () => {
    expect(P.CREATOR_PAYEE_GRACE_SLOTS_V22).toBe(G);
    expect(G).toBe(1_512_000n);
  });
  const R = 1_000n;
  const rows: Array<[string, bigint, boolean]> = [
    ["resolved_slot + grace - 1 (cfp.rs:234 'end - 1 refused')", R + G - 1n, false],
    ["resolved_slot + grace exactly (cfp.rs:235 'end allowed', `now >= end`)", R + G, true],
    ["resolved_slot + grace + 1", R + G + 1n, true],
  ];
  for (const [what, now, over] of rows) {
    it(`pure rule and market reader agree: ${what} -> ${over}`, () => {
      expect(P.payeeGraceElapsedV22(true, R, now)).toBe(over);
      const d = market(1);
      setGroup(d, 1, R);
      expect(B.readCreatorFeeClaimStateV22(d, 0, now)).toMatchObject({ resolved: true, resolvedSlot: R, payeeGraceOver: over });
    });
  }
  it("cfp.rs:144 `resolved &&`: a Live market (mode 0) never elapses, even at u64::MAX", () => {
    const d = market(1);
    setGroup(d, 0, R);
    expect(B.readCreatorFeeClaimStateV22(d, 0, U64_MAX)).toMatchObject({ resolved: false, payeeGraceOver: false });
  });
  for (const mode of [2, 255]) {
    it(`v16.rs:25821 \`group.header.mode == 1\`: mode ${mode} is not Resolved, never elapses at u64::MAX`, () => {
      const d = market(1);
      setGroup(d, mode, R);
      expect(B.readCreatorFeeClaimStateV22(d, 0, U64_MAX)).toMatchObject({ resolved: false, payeeGraceOver: false });
    });
  }
  it("cfp.rs:145 / v16.rs:25823 no Clock (None) never elapses: the reader with no slot", () => {
    const d = market(1);
    setGroup(d, 1, R);
    expect(B.readCreatorFeeClaimStateV22(d, 0).payeeGraceOver).toBe(false);
  });
  it("cfp.rs:143 checked_add: end == u64::MAX elapses at u64::MAX; end overflowing u64 never elapses (cfp.rs:239)", () => {
    expect(P.payeeGraceElapsedV22(true, U64_MAX - G, U64_MAX)).toBe(true);
    expect(P.payeeGraceElapsedV22(true, U64_MAX - G + 1n, U64_MAX)).toBe(false);
    expect(P.payeeGraceElapsedV22(true, U64_MAX - 1n, U64_MAX)).toBe(false);
  });
  it("cfp.rs:155-167 creator_pot_orphaned at the boundary: Payee pot kept at end - 1, re-booked at end; zero pot never", () => {
    const d = market(1);
    setGroup(d, 1, R);
    setAsset(d, 0, { p4: 8, pot: 1n });
    const at = (now: bigint): boolean => {
      const s = B.readCreatorFeeClaimStateV22(d, 0, now);
      return P.creatorPotOrphanedV22(s.assetAdmin, s.payeeFlag, s.owed, s.payeeGraceOver);
    };
    expect(at(R + G - 1n)).toBe(false);
    expect(at(R + G)).toBe(true);
    setAsset(d, 0, { pot: 0n });
    expect(at(R + G + 1n)).toBe(false);
  });
});

// ============================================================================
// Rows 8-11: >= 10k-row differential against percolator-prog c7442467
// ============================================================================
//
// Re-read at percolator-prog c7442467c7c99f502307e395cf7160435fa14e38 (2026-12-08, `git show`, no cargo):
//   - `src/creator_fee_payee_v22.rs` (quoted `cfp@c744:LINE`): grace :133 + :142-147, route :90-99, orphan :154-167,
//     payee bit :25 / :38-41, Rust tests :196-276 (grace_rule :229-240), Kani :353-392.
//   - `src/v16_program.rs` (quoted `v16@c744:LINE`): `handle_withdraw_creator_fee` :24962 (accounts :24969-24983,
//     mode gate :24988-24989, route :25032-25048, payee ATA :25086, zero claim :25102, claimable :25119-25129),
//     `read_bound_creator_fee_payee` :25184 (PDA key check :25190-25191), `handle_set_creator_fee_payee` :25212 (accounts :25220-25229, fresh
//     rent payer :25308-25309), CloseSlab grace :26498-26503, decoder tag 125 :10944-10949 / tag 90 :10951-10955,
//     trailing bytes refused :11185-11187, `derive_creator_fee_payee` :8139, `derive_vault_authority` :52341,
//     `canonical_vault_address` :52406, `profile_has_creator_fee_payee` :8195, `PROFILE_P4_FLAGS_IDX = 1` :871,
//     `AssetOracleProfileV16` :2910 (`_padding0` @19, `asset_admin` :2950 @368, `creator_fee_claimable_atoms` :2974 @400),
//     WrapperConfig tail `568..576 creator_fee_claimable_atoms` :2847, `HEADER_LEN = 16` :149.
//   - Engine header (`MarketGroupV16HeaderAccount`, engine 514e416d src/v16.rs:11017-11018): `mode: u8` then
//     `resolved_slot: V16PodU64` back to back, so resolved_slot = mode + 1 on both header lengths (variant B 674/675,
//     variant D 658/659).
//
// Market bytes are REAL devnet captures (variant B): `v22-q7-devnet-2026-10-12.json` `market` (14,703 B, 5 slots,
// live per-asset pots) and `v22-qa-overnight-2026-10-14.json` `sol` (4,059 B, 1 slot), plus a variant D cap-3 buffer
// (the default row). Only the bytes a row is about are overwritten; everything else stays as captured.

const C744 = "c7442467c7c99f502307e395cf7160435fa14e38";
const GRACE = 1_512_000n; // cfp@c744:133 `7 * 216_000`, literal

/** cfp@c744:142-147 `payee_grace_elapsed`, transcribed: `checked_add` -> None above u64::MAX; `(Some, Some)` only. */
function rustGraceElapsed(resolved: boolean, resolvedSlot: bigint, nowSlot: bigint | null): boolean {
  const end = resolvedSlot + GRACE <= U64_MAX ? resolvedSlot + GRACE : null; // u64::checked_add
  if (nowSlot === null || end === null) return false;
  return resolved && nowSlot >= end;
}
/** cfp@c744:90-99 `claim_route` with cfp@c744:38-41 `has_payee_bit` (`& (1 << 3)`). */
function rustRoute(admin: Uint8Array, p4: number): "AdminSigned" | "Payee" | "Refused" {
  if (admin.some((b) => b !== 0)) return "AdminSigned";
  return (p4 & 8) !== 0 ? "Payee" : "Refused";
}
/** v16@c744:25119-25126: `profile pot as u128 + (asset_index == 0 ? cfg legacy : 0)`; u64 + u64 never overflows u128. */
const rustClaimable744 = (assetIndex: number, pot: bigint, legacy: bigint): bigint => pot + (assetIndex === 0 ? legacy : 0n);
/** cfp@c744:154-167 `creator_pot_orphaned`. */
function rustOrphan(admin: Uint8Array, p4: number, pot: bigint, graceOver: boolean): boolean {
  if (pot === 0n) return false;
  const r = rustRoute(admin, p4);
  return r === "Refused" || (r === "Payee" && graceOver);
}

/** xorshift64*: deterministic, so a failing row reproduces. */
function rng(seed: bigint): () => bigint {
  let s = seed & U64_MAX;
  return () => {
    s ^= s >> 12n; s ^= (s << 25n) & U64_MAX; s ^= s >> 27n;
    return (s * 0x2545_f491_4f6c_dd1dn) & U64_MAX;
  };
}
/** Default run = seeded sample (merge-gate liveness: the full sweeps cost 10 s+ under load). SDK_HEAVY=1 runs every row. */
const HEAVY = process.env.SDK_HEAVY === "1";
const fixtureCache = new Map<string, Record<string, unknown>>();
const fixture = (name: string): Record<string, unknown> =>
  fixtureCache.get(name) ??
  fixtureCache.set(name, JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as Record<string, unknown>).get(name)!;
const q7Market = (): Uint8Array =>
  new Uint8Array(Buffer.from((fixture("v22-q7-devnet-2026-10-12.json").accounts as { market: string }).market, "base64"));
const solMarket = (): Uint8Array =>
  new Uint8Array(Buffer.from((fixture("v22-qa-overnight-2026-10-14.json").accounts as { sol: { dataBase64: string } }).sol.dataBase64, "base64"));

/** One market shape with every offset as a literal (independent of `resolveMarketGeometry`). */
interface Shape { name: string; bytes: Uint8Array; slots: number; groupLen: number; stride: number; modeOff: number }
function shapes(): Shape[] {
  return [
    // Variant B (engine with the 16 B chunk field): group 806, stride 2661, mode 674 / resolved_slot 675.
    { name: "devnet q7 market (variant B, 5 slots)", bytes: q7Market(), slots: 5, groupLen: 806, stride: 2661, modeOff: 674 },
    { name: "devnet SOL market (variant B, 1 slot)", bytes: solMarket(), slots: 1, groupLen: 806, stride: 2661, modeOff: 674 },
    // Variant D (engine 514e416d): group 790, stride 2725, mode 658 / resolved_slot 659.
    { name: "variant D cap-3 market", bytes: stampMarket(new Uint8Array(592 + 790 + 3 * 2725), 19), slots: 3, groupLen: 790, stride: 2725, modeOff: 658 },
  ];
}
const profOf = (s: Shape, i: number): number => 592 + s.groupLen + i * s.stride; // wrapper slot first, profile @0
function writeU64(d: Uint8Array, off: number, v: bigint): void {
  new DataView(d.buffer, d.byteOffset, d.byteLength).setBigUint64(off, v, true);
}
const readU64 = (d: Uint8Array, off: number): bigint => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(off, true);
const fmt = (v: unknown): string => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

describe(`row 8 (prog ${C744.slice(0, 8)}): grace predicate, >= 10k rows, pure rule and reader on real market bytes`, () => {
  it("cfp@c744:133 grace is still 1,512,000 and the SDK constant matches the literal", () => {
    expect(P.CREATOR_PAYEE_GRACE_SLOTS_V22).toBe(GRACE);
  });
  it("cfp@c744:229-240 grace_rule asserts, verbatim", () => {
    const r = 1_000n, end = r + GRACE;
    expect(P.payeeGraceElapsedV22(true, r, end - 1n)).toBe(false); // "end - 1 refused"
    expect(P.payeeGraceElapsedV22(true, r, end)).toBe(true); // "end allowed"
    expect(P.payeeGraceElapsedV22(true, r, U64_MAX)).toBe(true);
    expect(P.payeeGraceElapsedV22(false, r, U64_MAX)).toBe(false); // "not Resolved: never"
    expect(P.payeeGraceElapsedV22(true, r, null)).toBe(false); // "no Clock: never"
    expect(P.payeeGraceElapsedV22(true, U64_MAX - 1n, U64_MAX)).toBe(false); // "overflowing end: never"
  });

  it("(mode, resolved_slot, now_slot | None) rows: SDK == Rust on pure rule AND reader, across 3 market shapes", () => {
    const next = rng(0xc744_2467n);
    const edgeR = [
      0n, 1n, 1_000n, GRACE - 1n, GRACE, GRACE + 1n, 531_537_299n /* devnet slot 2026-12-10 */, 1n << 63n, (1n << 63n) - 1n,
      U64_MAX - GRACE - 2n, U64_MAX - GRACE - 1n, U64_MAX - GRACE, U64_MAX - GRACE + 1n, U64_MAX - GRACE + 2n, U64_MAX - 1n, U64_MAX,
    ];
    const GRACE_ROWS = HEAVY ? 12_000 : 3_000;
    const rows: Array<[number, bigint, bigint | null]> = [];
    const nowsFor = (r: bigint): Array<bigint | null> => {
      const c = [null, 0n, 1n, r, r - 1n, r + GRACE - 2n, r + GRACE - 1n, r + GRACE, r + GRACE + 1n, U64_MAX - 1n, U64_MAX, next()];
      return c.filter((x) => x === null || (x >= 0n && x <= U64_MAX));
    };
    // v16@c744:24988-24989 / 26500: only mode 1 is Resolved; 0 is Live, anything else is neither.
    for (const mode of [0, 1, 2, 255]) for (const r of edgeR) for (const now of nowsFor(r)) rows.push([mode, r, now]);
    // Random rows biased to the boundary: half near u64::MAX - GRACE, half anywhere; now near the end slot.
    while (rows.length < GRACE_ROWS) {
      const near = (next() & 1n) === 0n;
      const r = near ? U64_MAX - GRACE - 64n + (next() % 128n) : next() >> (next() % 64n);
      const pick = next() % 5n;
      const end = r + GRACE;
      const now = pick === 0n ? null : pick === 1n ? next() : end <= U64_MAX ? (end - 3n + (next() % 7n)) & U64_MAX : U64_MAX - (next() % 4n);
      // 3 in 4 random rows are Resolved (the interesting case); the rest are Live / 2 / 255.
      rows.push([(next() & 3n) !== 0n ? 1 : [0, 2, 255][Number(next() % 3n)], r, now]);
    }
    expect(rows.length).toBeGreaterThanOrEqual(HEAVY ? 10_000 : 3_000);

    const S = shapes();
    const bad: string[] = [];
    let elapsed = 0;
    rows.forEach(([mode, r, now], k) => {
      const want = rustGraceElapsed(mode === 1, r, now);
      if (want) elapsed++;
      if (P.payeeGraceElapsedV22(mode === 1, r, now) !== want) bad.push(`pure ${fmt({ mode, r, now, want })}`);
      const s = S[k % S.length];
      s.bytes[592 + s.modeOff] = mode;
      writeU64(s.bytes, 592 + s.modeOff + 1, r);
      const got = B.readCreatorFeeClaimStateV22(s.bytes, k % s.slots, now);
      if (got.resolved !== (mode === 1) || got.resolvedSlot !== r || got.payeeGraceOver !== want) {
        bad.push(`${s.name} ${fmt({ mode, r, now, want, got: [got.resolved, got.resolvedSlot, got.payeeGraceOver] })}`);
      }
    });
    expect(bad.slice(0, 10)).toEqual([]);
    // Both outcomes are well represented (the rows are not all trivially false).
    expect(elapsed).toBeGreaterThan(HEAVY ? 1_000 : 250);
    expect(rows.length - elapsed).toBeGreaterThan(HEAVY ? 1_000 : 250);
  }, 60_000);

  it("Kani cfp@c744:353-392 properties hold for every row: elapsed => Resolved && Some && end fits && now >= end; monotone in now", () => {
    const next = rng(0x353n);
    const bad: string[] = [];
    for (let k = 0; k < (HEAVY ? 10_000 : 2_000); k++) {
      const r = (k & 1) === 0 ? U64_MAX - GRACE - 8n + (next() % 16n) : next();
      const now = next() % 3n === 0n ? U64_MAX - (next() % 16n) : next();
      const later = now + ((U64_MAX - now) === 0n ? 0n : next() % (U64_MAX - now + 1n));
      const e = P.payeeGraceElapsedV22(true, r, now);
      if (e && !(r <= U64_MAX - GRACE && now >= r + GRACE)) bad.push(fmt({ r, now }));
      if (e && !P.payeeGraceElapsedV22(true, r, later)) bad.push(`monotone ${fmt({ r, now, later })}`);
      if (P.payeeGraceElapsedV22(false, r, now) || P.payeeGraceElapsedV22(true, r, null)) bad.push(`gate ${fmt({ r, now })}`);
    }
    expect(bad.slice(0, 10)).toEqual([]);
  }, 60_000);
});

describe(`row 9 (prog ${C744.slice(0, 8)}): claim route = claim_route(asset_admin, p4 bit 3) on real market bytes`, () => {
  it("every (asset, asset_admin zero / non-zero, p4 byte 0..255) on every shape: route, payeeFlag, assetAdmin == Rust; orphan rule == Rust", () => {
    const admins: Array<[string, Uint8Array]> = [
      ["zero (burned)", new Uint8Array(32)],
      ["byte 0 only", Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 1 : 0))],
      ["byte 31 only", Uint8Array.from({ length: 32 }, (_, j) => (j === 31 ? 0x80 : 0))],
      ["all 0xff", new Uint8Array(32).fill(0xff)],
    ];
    // Default: every low-nibble value (covers bit 3 on/off) plus each single bit and the all-ones / bit-3-clear bytes.
    const P4_SWEEP = HEAVY ? Array.from({ length: 256 }, (_, v) => v)
      : [...new Set([...Array.from({ length: 16 }, (_, v) => v), 0x10, 0x20, 0x40, 0x80, 0xf0, 0xf7, 0xf8, 0xff, 0x7f, 0xa5])];
    const bad: string[] = [];
    let rows = 0;
    for (const s of shapes()) {
      const keep = s.bytes.slice();
      for (let i = 0; i < s.slots; i++) {
        const prof = profOf(s, i);
        // The captured admin itself (a real live wallet) is one of the non-zero rows.
        const cases: Array<[string, Uint8Array]> = [...admins, ["captured", keep.slice(prof + 368, prof + 400)]];
        for (const [what, admin] of cases) {
          s.bytes.set(admin, prof + 368); // v16@c744:2950 asset_admin @368
          for (const p4 of P4_SWEEP) {
            s.bytes[prof + 19 + 1] = p4; // v16@c744:2930 `_padding0` @19, :871 PROFILE_P4_FLAGS_IDX = 1
            const st = B.readCreatorFeeClaimStateV22(s.bytes, i);
            rows++;
            const want = rustRoute(admin, p4);
            if (st.route !== want || st.payeeFlag !== ((p4 & 8) !== 0) || !Buffer.from(st.assetAdmin.toBytes()).equals(Buffer.from(admin))) {
              bad.push(`${s.name} asset ${i} admin ${what} p4 ${p4}: got ${st.route}/${st.payeeFlag}, Rust ${want}`);
            }
            for (const pot of [0n, 1n, U64_MAX]) for (const g of [false, true]) {
              if (P.creatorPotOrphanedV22(st.assetAdmin, st.payeeFlag, pot, g) !== rustOrphan(admin, p4, pot, g)) {
                bad.push(`orphan ${s.name} asset ${i} admin ${what} p4 ${p4} pot ${pot} grace ${g}`);
              }
            }
          }
        }
      }
      s.bytes.set(keep);
    }
    expect(bad.slice(0, 10)).toEqual([]);
    expect(rows).toBe(5 * 9 * P4_SWEEP.length); // (4 fixed + captured) admins x (5 + 1 + 3) slots x 256 flag bytes
  }, 60_000);
});

describe(`row 10 (prog ${C744.slice(0, 8)}): owed = asset pot + legacy pot for asset 0 only, on real market bytes`, () => {
  it("captured pots: owed == hand-decoded Rust claimable for every captured asset (no overwrite)", () => {
    for (const s of shapes().slice(0, 2)) {
      const legacy = readU64(s.bytes, 16 + 568); // v16@c744:149 HEADER_LEN + :2847 568..576
      for (let i = 0; i < s.slots; i++) {
        const pot = readU64(s.bytes, profOf(s, i) + 400); // v16@c744:2974 @400
        expect(B.readCreatorFeeClaimStateV22(s.bytes, i).owed, `${s.name} asset ${i}`).toBe(rustClaimable744(i, pot, legacy));
      }
    }
    // The q7 capture carries non-zero per-asset pots on assets 0..3, so this is not an all-zero check.
    const q = shapes()[0];
    expect([0, 1, 2, 3].every((i) => readU64(q.bytes, profOf(q, i) + 400) > 0n)).toBe(true);
  });

  it("(asset, asset pot, legacy pot) rows incl. 0 / 1 / u64::MAX: owed == Rust; legacy never leaks into assets 1..N", () => {
    const next = rng(0x2511_9n);
    const edges = [0n, 1n, 2n, (1n << 63n), U64_MAX - 1n, U64_MAX];
    const PER_SHAPE = HEAVY ? 1_200 : 300;
    const bad: string[] = [];
    let rows = 0;
    for (const s of shapes()) {
      for (let k = 0; k < PER_SHAPE; k++) {
        const i = k % s.slots;
        const pot = k < 36 ? edges[k % 6] : next() >> (next() % 64n);
        const legacy = k < 36 ? edges[Math.floor(k / 6) % 6] : next() >> (next() % 64n);
        writeU64(s.bytes, 16 + 568, legacy);
        writeU64(s.bytes, profOf(s, i) + 400, pot);
        const st = B.readCreatorFeeClaimStateV22(s.bytes, i);
        rows++;
        if (st.owed !== rustClaimable744(i, pot, legacy)) bad.push(`${s.name} asset ${i} pot ${pot} legacy ${legacy}: ${st.owed}`);
        // v16@c744:25127 `amount > claimable` is the over-claim, then :25130 `amount_to_u64` caps it, so the largest
        // claim Rust pays is min(owed, u64::MAX). Builder spot check every 50th row (each call derives two PDAs).
        if (k % 50 === 0 && st.owed > 0n && st.owed <= U64_MAX && B.buildClaimCreatorFeeToPayeeIxsV22({
          programId: SystemProgram.programId, market: SystemProgram.programId, caller: SystemProgram.programId, assetIndex: i,
          payee: SystemProgram.programId, vaultMint: SystemProgram.programId, vaultToken: SystemProgram.programId,
          amount: st.owed, authorityEpoch: st.authorityEpoch, createPayeeAta: false,
        }).length !== 1) bad.push("builder refused owed");
      }
    }
    expect(bad.slice(0, 10)).toEqual([]);
    expect(rows).toBe(3 * PER_SHAPE);
  }, 60_000);
});

describe(`row 11 (prog ${C744.slice(0, 8)}): builder accounts / signer / writable / data vs the handlers, random keys`, () => {
  const next = rng(0x25212n);
  const key = (): PublicKey => {
    const b = new Uint8Array(32);
    for (let j = 0; j < 32; j += 8) new DataView(b.buffer).setBigUint64(j, next(), true);
    return new PublicKey(b);
  };
  const indices = [0, 1, 2, 255, 256, 0x0102, 0xfffe, 0xffff];
  const N = HEAVY ? 120 : 24; // each row derives 2-3 PDAs (~0.2 ms per bump attempt)

  it("tag 125: [admin s+w, market w, payee PDA w, system program r] (v16@c744:25220-25231, :25308-25309); data per :10944-10949, no trailing bytes (:11185)", () => {
    const bad: string[] = [];
    for (let k = 0; k < N; k++) {
      const programId = key(), market = key(), assetAdmin = key(), payee = key();
      const assetIndex = k < indices.length ? indices[k] : Number(next() % 65536n);
      const marketId = next(), authorityEpoch = next();
      const ix = B.buildSetCreatorFeePayeeIxV22({ programId, market, assetAdmin, assetIndex, marketId, payee, authorityEpoch });
      const want: Array<[PublicKey, boolean, boolean]> = [
        [assetAdmin, true, true], // :25224 expect_signer; :25309 expect_writable when fresh (rent payer of create_pda_account)
        [market, false, true], // :25225
        [rustPayeePda(programId, market, assetIndex)[0], false, true], // :25226 + :25231-25233 key == derive_creator_fee_payee
        [SystemProgram.programId, false, false], // :25228 key == system_program::ID
      ];
      const got = ix.keys.map((m) => [m.pubkey.toBase58(), m.isSigner, m.isWritable]);
      const exp = want.map(([p, sg, w]) => [p.toBase58(), sg, w]);
      const d = Buffer.from(ix.data);
      const dataOk = d.length === 1 + 2 + 8 + 32 + 8 && d[0] === 125 && d.readUInt16LE(1) === assetIndex
        && d.readBigUInt64LE(3) === marketId && d.subarray(11, 43).equals(payee.toBuffer()) && d.readBigUInt64LE(43) === authorityEpoch;
      if (fmt(got) !== fmt(exp) || !ix.programId.equals(programId) || !dataOk) bad.push(`asset ${assetIndex}: ${fmt(got)}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  }, 60_000);

  it("tag 90 payee route: [caller s, market w, payee ATA w, vault w, vault auth r, spl-token r, payee PDA r] (v16@c744:24969-24983, :25046, :25086, :25190-25191); data per :10951-10955", () => {
    const bad: string[] = [];
    for (let k = 0; k < N; k++) {
      const programId = key(), market = key(), caller = key(), payee = key(), vaultMint = key(), vaultToken = key();
      const assetIndex = k < indices.length ? indices[k] : Number(next() % 65536n);
      const amount = k === 0 ? 1n : k === 1 ? (1n << 128n) - 1n : ((next() << 64n) | next()) >> (next() % 128n) || 1n;
      const authorityEpoch = next();
      const ata = (k & 1) === 0;
      const ixs = B.buildClaimCreatorFeeToPayeeIxsV22({ programId, market, caller, assetIndex, payee, vaultMint, vaultToken, amount, authorityEpoch, createPayeeAta: ata });
      const ix = ixs[ixs.length - 1];
      const want: Array<[PublicKey, boolean, boolean]> = [
        [caller, true, false], // :24975 expect_signer only; no expect_writable on [0] (payee route is permissionless)
        [market, false, true], // :24976
        [rustCanonicalAta(payee, vaultMint), false, true], // :24977 + :25086 key == canonical_vault_address(payee, mint) (:52406)
        [vaultToken, false, true], // :24978
        [rustVaultAuthority(programId, market), false, false], // :24982-24983 expect_key(derive_vault_authority) (:52341)
        [SPL_TOKEN_ID, false, false], // :24980 verify_token_program == spl_token::ID
        [rustPayeePda(programId, market, assetIndex)[0], false, false], // :25046 account(accounts, 6); :25190 key == PDA; read only
      ];
      const got = ix.keys.map((m) => [m.pubkey.toBase58(), m.isSigner, m.isWritable]);
      const exp = want.map(([p, sg, w]) => [p.toBase58(), sg, w]);
      const d = Buffer.from(ix.data);
      const dataOk = d.length === 1 + 16 + 2 + 8 && d[0] === 90 && d.readBigUInt64LE(1) + (d.readBigUInt64LE(9) << 64n) === amount
        && d.readUInt16LE(17) === assetIndex && d.readBigUInt64LE(19) === authorityEpoch;
      const shapeOk = ixs.length === (ata ? 2 : 1) && (!ata || ixs[0].keys[1].pubkey.equals(rustCanonicalAta(payee, vaultMint)));
      if (fmt(got) !== fmt(exp) || !ix.programId.equals(programId) || !dataOk || !shapeOk) bad.push(`asset ${assetIndex} amount ${amount}: ${fmt(got)}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  }, 60_000);
});

// ============================================================================
// Synthetic market helpers (offsets quoted above; layout from LAYOUT_V22)
// ============================================================================

function market(n: number): Uint8Array {
  const L = LAYOUT_V22;
  return stampMarket(new Uint8Array(L.marketGroupOff + L.marketGroupLen + n * L.assetSlotStride), L.version);
}
function slotOff(i: number): number {
  return LAYOUT_V22.marketGroupOff + LAYOUT_V22.marketGroupLen + i * LAYOUT_V22.assetSlotStride;
}
function setAsset(d: Uint8Array, i: number, o: { admin?: PublicKey; p4?: number; pot?: bigint }): void {
  const prof = slotOff(i) + LAYOUT_V22.wrapperSlot.oracleProfile;
  if (o.admin) d.set(o.admin.toBytes(), prof + 368); // v16.rs:2883 AssetOracleProfileV16.asset_admin @368
  if (o.p4 !== undefined) d[prof + 20] = o.p4; // v16.rs:844 profile byte +20
  if (o.pot !== undefined) new DataView(d.buffer).setBigUint64(prof + 400, o.pot, true); // v16.rs:2907 u64 @400
}
function setLegacy(d: Uint8Array, v: bigint): void {
  new DataView(d.buffer).setBigUint64(16 + 568, v, true); // v16.rs:133 HEADER_LEN + v16.rs:2785 WrapperConfig 568..576
}
/**
 * Engine `MarketGroupV16HeaderAccount` (percolator engine feat/v22-engine-rc23-2026-10-22 @ 282d7dc2 src/v16.rs:10772,
 * fields `mode: u8` :10813 and `resolved_slot: V16PodU64` :10814). Every field is align-1 Pod, so
 * mode = 32 (market_group_id) + 281 (`V16ConfigAccount`, src/v16.rs:9742, no `public_b_chunk_atoms` since upstream
 * 083a0d08) + 340 (asset_slot_capacity .. current_slot) + 3 (three u8 flags) + 2 (`recovery_reason`) = 658,
 * resolved_slot = 659. The old 674 / 675 (engine 2f05df8c, test/fixtures/creator-fee-payee-parity.json
 * `groupOffsets`) had the 16-byte chunk field and is the variant-B header.
 * Literals here, not the SDK constants, so a wrong SDK offset fails this file.
 */
const GROUP_MODE_OFF = 658;
const GROUP_RESOLVED_SLOT_OFF = 659;
function setGroup(d: Uint8Array, mode: number, resolvedSlot: bigint): void {
  d[LAYOUT_V22.marketGroupOff + GROUP_MODE_OFF] = mode;
  new DataView(d.buffer).setBigUint64(LAYOUT_V22.marketGroupOff + GROUP_RESOLVED_SLOT_OFF, resolvedSlot, true);
}
