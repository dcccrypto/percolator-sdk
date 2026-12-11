/**
 * Differential test: creator-fee claim (tag 90, payee route) and set-payee (tag 125) ACCOUNT wire, SDK builders vs
 * the program handlers, table-driven.
 *
 * Program source (read with git show only, no cargo):
 *   percolator-prog feat/v22-rc23-2026-10-22 @ a901ab01f1b01c4dacc0483d3628f3d7ca812c16, src/v16_program.rs (`v16:LINE`)
 *
 * Program table, written from the handler text:
 *
 * tag 125 SetCreatorFeePayee, handle_set_creator_fee_payee (v16:26194)
 *   [0] asset_admin    signer (v16:26206); writable when the record is created (v16:26291, create_pda_account payer
 *                      v16:47514-47523)
 *   [1] market         writable (v16:26207), owner == program (v16:26209)
 *   [2] payee record   writable (v16:26208); key == find_program_address(["creator_fee_payee", market,
 *                      asset_index u16 LE], program) (v16:26213-26216, seeds v16:8365-8378; create seeds v16:26294-26299)
 *   [3] system program key == system_program::ID (v16:26210-26212)
 *   data [125][asset_index u16][market_id u64][payee 32][authority_epoch u64] (decoder v16:11277-11282)
 *
 * tag 90 WithdrawCreatorFee, handle_withdraw_creator_fee (v16:25944), payee route (asset_admin burned + p4 bit 3)
 *   [0] caller         signer (v16:25957); not required writable
 *   [1] market         writable (v16:25958), owner == program (v16:25961)
 *   [2] dest token     writable (v16:25959); key == canonical_vault_address(payee, dest.mint) = ATA program PDA of
 *                      [payee, spl_token::ID, mint] (v16:26068, v16:56214-56224)
 *   [3] vault token    writable (v16:25960); key == canonical_vault_address(vault_authority, mint) (v16:56525)
 *   [4] vault authority key == find_program_address(["vault", market], program) (v16:25964-25965, v16:54394-54396);
 *                      signs the transfer CPI with the same seeds + bump (v16:26151-26152)
 *   [5] token program  key == spl_token::ID (v16:25962, v16:56269-56274)
 *   [6] payee record   read only; same PDA as tag 125 [2], owned by the program (v16:26028, v16:26172-26173)
 *   data [90][amount u128][asset_index u16][authority_epoch u64] (decoder v16:11284-11288)
 *
 * The optional ATA create ahead of tag 90 (createPayeeAta, default true) must create exactly account [2]. Token
 * program choice is out of scope (sdk #817 / SDK-BUG-CREATORFEECLAIMTOKEN2022); this file pins classic SPL Token,
 * which is what v16:56269-56274 accepts at this SHA.
 *
 * Result at SDK d74de219 / 7b18ba6f: 0 mismatches.
 */
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  buildClaimCreatorFeeToPayeeIxsV22,
  buildSetCreatorFeePayeeIxV22,
} from "../src/solana/creator-fee-payee-v22.js";

const PROG_SHA = "a901ab01f1b01c4dacc0483d3628f3d7ca812c16";

// Literal ids from the program text, not from SDK constants.
const SYSTEM_PROGRAM_ID = new PublicKey("11111111111111111111111111111111"); // system_program::ID
const SPL_TOKEN_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"); // spl_token::ID
const ATA_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"); // v16:56206-56207

const key = (n: number): PublicKey => Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;

/** v16:8365-8378 */
function progPayeeRecord(programId: PublicKey, market: PublicKey, assetIndex: number): [PublicKey, number] {
  const le = Buffer.alloc(2);
  le.writeUInt16LE(assetIndex, 0);
  return PublicKey.findProgramAddressSync([Buffer.from("creator_fee_payee"), market.toBuffer(), le], programId);
}
/** v16:54394-54396 */
const progVaultAuthority = (programId: PublicKey, market: PublicKey): [PublicKey, number] =>
  PublicKey.findProgramAddressSync([Buffer.from("vault"), market.toBuffer()], programId);
/** v16:56214-56224 */
const progCanonicalAta = (owner: PublicKey, mint: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([owner.toBuffer(), SPL_TOKEN_ID.toBuffer(), mint.toBuffer()], ATA_PROGRAM_ID)[0];

interface Ctx {
  programId: PublicKey;
  market: PublicKey;
  admin: PublicKey;
  caller: PublicKey;
  payee: PublicKey;
  mint: PublicKey;
  vaultToken: PublicKey;
  assetIndex: number;
}

/** One program account row: index, name, how the program pins the key, signer / writable it requires, source line. */
interface Row {
  i: number;
  name: string;
  key: (c: Ctx) => PublicKey;
  signer: boolean;
  /** true = program requires writable; "fresh" = writable needed only when the record is created (SDK must set it). */
  writable: boolean | "fresh";
  line: string;
}

const TAG125: Row[] = [
  { i: 0, name: "asset_admin", key: (c) => c.admin, signer: true, writable: "fresh", line: "v16:26202,26206,26291" },
  { i: 1, name: "market", key: (c) => c.market, signer: false, writable: true, line: "v16:26203,26207" },
  { i: 2, name: "payee_record", key: (c) => progPayeeRecord(c.programId, c.market, c.assetIndex)[0], signer: false, writable: true, line: "v16:26204,26208,26213-26216" },
  { i: 3, name: "system_program", key: () => SYSTEM_PROGRAM_ID, signer: false, writable: false, line: "v16:26205,26210" },
];

const TAG90_PAYEE: Row[] = [
  { i: 0, name: "caller", key: (c) => c.caller, signer: true, writable: false, line: "v16:25951,25957" },
  { i: 1, name: "market", key: (c) => c.market, signer: false, writable: true, line: "v16:25952,25958" },
  { i: 2, name: "dest_token", key: (c) => progCanonicalAta(c.payee, c.mint), signer: false, writable: true, line: "v16:25953,25959,26068" },
  { i: 3, name: "vault_token", key: (c) => c.vaultToken, signer: false, writable: true, line: "v16:25954,25960" },
  { i: 4, name: "vault_authority", key: (c) => progVaultAuthority(c.programId, c.market)[0], signer: false, writable: false, line: "v16:25955,25964-25965" },
  { i: 5, name: "token_program", key: () => SPL_TOKEN_ID, signer: false, writable: false, line: "v16:25956,25962" },
  { i: 6, name: "payee_record", key: (c) => progPayeeRecord(c.programId, c.market, c.assetIndex)[0], signer: false, writable: false, line: "v16:26028,26172-26173" },
];

function ctx(assetIndex: number, seed: number): Ctx {
  const programId = key(seed + 1);
  const market = key(seed + 2);
  const mint = key(seed + 6);
  return {
    programId,
    market,
    admin: key(seed + 3),
    caller: key(seed + 4),
    payee: key(seed + 5),
    mint,
    // A real vault is canonical_vault_address(vault_authority, mint) (v16:56525); the builder takes it as input.
    vaultToken: progCanonicalAta(progVaultAuthority(programId, market)[0], mint),
    assetIndex,
  };
}

const ASSETS = [0, 1, 7, 255, 256, 0xffff];

function diffRows(ix: TransactionInstruction, rows: Row[], c: Ctx): string[] {
  const out: string[] = [];
  if (ix.keys.length !== rows.length) out.push(`account count sdk=${ix.keys.length} prog=${rows.length}`);
  for (const r of rows) {
    const m = ix.keys[r.i];
    if (!m) { out.push(`[${r.i}] ${r.name} missing (${r.line})`); continue; }
    if (!m.pubkey.equals(r.key(c))) out.push(`[${r.i}] ${r.name} key (${r.line})`);
    if (r.signer && !m.isSigner) out.push(`[${r.i}] ${r.name} not signer (${r.line})`);
    if (r.writable !== false && !m.isWritable) out.push(`[${r.i}] ${r.name} not writable (${r.line})`);
    // Exact pin: no extra writable lock the handler does not need (it widens the tx's write set).
    if (r.writable === false && m.isWritable) out.push(`[${r.i}] ${r.name} writable but program never writes it (${r.line})`);
    // Over-marking a program-signed PDA or a program id as signer would make the tx unsignable.
    if (!r.signer && m.isSigner) out.push(`[${r.i}] ${r.name} marked signer but program does not sign it (${r.line})`);
  }
  return out;
}

describe(`creator-fee ix accounts vs prog ${PROG_SHA.slice(0, 8)}`, () => {
  it("pins the program SHA", () => {
    expect(PROG_SHA).toMatch(/^[0-9a-f]{40}$/);
  });

  describe("tag 125 SetCreatorFeePayee", () => {
    for (const assetIndex of ASSETS) {
      it(`asset ${assetIndex}: accounts, flags, PDA and data match the handler`, () => {
        const c = ctx(assetIndex, assetIndex % 200);
        const marketId = 0x0102_0304_0506_0708n + BigInt(assetIndex);
        const authorityEpoch = 0xfeed_0000_0000_0000n + BigInt(assetIndex);
        const ix = buildSetCreatorFeePayeeIxV22({
          programId: c.programId, market: c.market, assetAdmin: c.admin, assetIndex, marketId, payee: c.payee, authorityEpoch,
        });
        expect(ix.programId.equals(c.programId)).toBe(true);
        expect(diffRows(ix, TAG125, c)).toEqual([]);
        // decoder v16:11277-11282
        const d = Buffer.from(ix.data);
        expect(d.length).toBe(1 + 2 + 8 + 32 + 8);
        expect(d[0]).toBe(125);
        expect(d.readUInt16LE(1)).toBe(assetIndex);
        expect(d.readBigUInt64LE(3)).toBe(marketId);
        expect(d.subarray(11, 43).equals(c.payee.toBuffer())).toBe(true);
        expect(d.readBigUInt64LE(43)).toBe(authorityEpoch);
      });
    }
  });

  describe("tag 90 payee route", () => {
    for (const createPayeeAta of [true, false, undefined] as const) {
      for (const assetIndex of ASSETS) {
        it(`createPayeeAta=${String(createPayeeAta)} asset ${assetIndex}: accounts, flags, PDAs and data match the handler`, () => {
          const c = ctx(assetIndex, (assetIndex % 200) + 30);
          const amount = (1n << 100n) + BigInt(assetIndex);
          const authorityEpoch = 0xabcd_0000_0000_0001n + BigInt(assetIndex);
          const ixs = buildClaimCreatorFeeToPayeeIxsV22({
            programId: c.programId, market: c.market, caller: c.caller, assetIndex, payee: c.payee,
            vaultMint: c.mint, vaultToken: c.vaultToken, amount, authorityEpoch,
            ...(createPayeeAta === undefined ? {} : { createPayeeAta }),
          });
          const withAta = createPayeeAta ?? true;
          expect(ixs.length).toBe(withAta ? 2 : 1);
          const claim = ixs[ixs.length - 1];
          expect(claim.programId.equals(c.programId)).toBe(true);
          expect(diffRows(claim, TAG90_PAYEE, c)).toEqual([]);
          // decoder v16:11284-11288
          const d = Buffer.from(claim.data);
          expect(d.length).toBe(1 + 16 + 2 + 8);
          expect(d[0]).toBe(90);
          expect(d.readBigUInt64LE(1) | (d.readBigUInt64LE(9) << 64n)).toBe(amount);
          expect(d.readUInt16LE(17)).toBe(assetIndex);
          expect(d.readBigUInt64LE(19)).toBe(authorityEpoch);

          if (withAta) {
            // Idempotent ATA create (ATA program, data [1]) must make exactly the account tag 90 checks at [2].
            const ata = ixs[0];
            expect(ata.programId.equals(ATA_PROGRAM_ID)).toBe(true);
            expect(Buffer.from(ata.data)).toEqual(Buffer.from([1]));
            const want = [
              [c.caller, true, true],
              [progCanonicalAta(c.payee, c.mint), false, true],
              [c.payee, false, false],
              [c.mint, false, false],
              [SYSTEM_PROGRAM_ID, false, false],
              [SPL_TOKEN_ID, false, false],
            ] as const;
            expect(ata.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]))
              .toEqual(want.map(([k, s, w]) => [k.toBase58(), s, w]));
            expect(ata.keys[1].pubkey.equals(claim.keys[2].pubkey)).toBe(true);
          }
        });
      }
    }

    it("createPayeeAta=false yields the same tag 90 instruction as the default path, minus the ATA create", () => {
      const c = ctx(3, 90);
      const base = {
        programId: c.programId, market: c.market, caller: c.caller, assetIndex: 3, payee: c.payee,
        vaultMint: c.mint, vaultToken: c.vaultToken, amount: 5n, authorityEpoch: 9n,
      };
      const on = buildClaimCreatorFeeToPayeeIxsV22(base);
      const off = buildClaimCreatorFeeToPayeeIxsV22({ ...base, createPayeeAta: false });
      expect(off).toHaveLength(1);
      expect(off[0]).toEqual(on[1]);
    });

    it("vault-authority PDA bump is the one the transfer CPI signs with (v16:26151-26152)", () => {
      const c = ctx(0, 120);
      const [va, bump] = progVaultAuthority(c.programId, c.market);
      expect(PublicKey.createProgramAddressSync([Buffer.from("vault"), c.market.toBuffer(), Buffer.from([bump])], c.programId).equals(va)).toBe(true);
      const ix = buildClaimCreatorFeeToPayeeIxsV22({
        programId: c.programId, market: c.market, caller: c.caller, assetIndex: 0, payee: c.payee,
        vaultMint: c.mint, vaultToken: c.vaultToken, amount: 1n, authorityEpoch: 0n, createPayeeAta: false,
      })[0];
      expect(ix.keys[4].pubkey.equals(va)).toBe(true);
    });
  });

  describe("NEGATIVE CONTROLS: the table catches a wrong wire", () => {
    const c = ctx(1, 150);
    const claim = (): TransactionInstruction => buildClaimCreatorFeeToPayeeIxsV22({
      programId: c.programId, market: c.market, caller: c.caller, assetIndex: 1, payee: c.payee,
      vaultMint: c.mint, vaultToken: c.vaultToken, amount: 1n, authorityEpoch: 0n, createPayeeAta: false,
    })[0];

    it("swapped [4]/[5]", () => {
      const ix = claim();
      [ix.keys[4], ix.keys[5]] = [ix.keys[5], ix.keys[4]];
      expect(diffRows(ix, TAG90_PAYEE, c).length).toBeGreaterThan(0);
    });
    it("payee record for another asset index", () => {
      const ix = claim();
      ix.keys[6] = { ...ix.keys[6], pubkey: progPayeeRecord(c.programId, c.market, 2)[0] };
      expect(diffRows(ix, TAG90_PAYEE, c)).toEqual([expect.stringContaining("[6] payee_record key")]);
    });
    it("big-endian asset index in the PDA seed", () => {
      const ix = claim();
      const be = Buffer.alloc(2);
      be.writeUInt16BE(1, 0);
      ix.keys[6] = {
        ...ix.keys[6],
        pubkey: PublicKey.findProgramAddressSync([Buffer.from("creator_fee_payee"), c.market.toBuffer(), be], c.programId)[0],
      };
      expect(diffRows(ix, TAG90_PAYEE, c).length).toBe(1);
    });
    it("dest not writable / record missing", () => {
      const ix = claim();
      ix.keys[2] = { ...ix.keys[2], isWritable: false };
      expect(diffRows(ix, TAG90_PAYEE, c)).toEqual([expect.stringContaining("[2] dest_token not writable")]);
      ix.keys.pop();
      expect(diffRows(ix, TAG90_PAYEE, c)).toContainEqual(expect.stringContaining("account count"));
    });
    it("tag 125 admin not signer", () => {
      const ix = buildSetCreatorFeePayeeIxV22({
        programId: c.programId, market: c.market, assetAdmin: c.admin, assetIndex: 1, marketId: 1n, payee: c.payee, authorityEpoch: 0n,
      });
      ix.keys[0] = { ...ix.keys[0], isSigner: false };
      expect(diffRows(ix, TAG125, c)).toEqual([expect.stringContaining("[0] asset_admin not signer")]);
    });
  });
});
