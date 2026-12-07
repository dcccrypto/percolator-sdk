/**
 * prog #816 (merged 6814fad9, sync-1ec11db F1): CloseSlab closes the market's aux PDAs and refuses with
 * `CloseSlabAuxRentOpen` (Custom 137) while one that the market recorded is still open and was not passed.
 *
 * The record is the "aux-rent marker" in ASSET 0's `AssetOracleProfileV16._padding2` (profile bytes 488..496):
 *   - byte 0 bit 0: an InsuranceUnits PDA `["ins_units", market]` exists (tag 116);
 *   - byte 0 bit 1: an LP-vault registry PDA `["lp_vault", market]` exists (tag 74; tag 80 clears it when it gets the
 *     market writable);
 *   - bytes 1..5: u32 LE count of CreatorFeePayee PDAs `["creator_fee_payee", market, u16 LE asset]` (tag 125);
 *   - bytes 5..8: zero.
 *
 * Account order (`handle_close_slab`): the six fixed accounts, then the POSITIONAL optionals (secondary vault + dest at
 * [6], [7] when the market has a secondary mint; then the primary mint and, for a native mint, the residue escheat
 * destination at [6]/[7] or [8]/[9] when unbudgeted residue is retired), and only then the aux tail. The aux loop
 * itself accepts its accounts in any order after [6], but the positional reads come first, so the tail must go last.
 *
 * Rules mirrored from `close_slab_close_aux_pdas` (v16_program.rs, 6814fad9):
 *   - InsuranceUnits / registry are matched by their DERIVED address. A program-owned account is drained to the closer;
 *     an address the program does not own (never created, or closed by tag 80 with a read-only market) counts as
 *     closed. Either way the ADDRESS must be in the tail while the marker bit is set.
 *   - A stake-bound market keeps its InsuranceUnits ledger (the stake program reads it after CloseSlab); the program
 *     ignores the bit there, so passing the address is harmless.
 *   - Each CreatorFeePayee is a program-owned, funded, kind-19 record for this market; passing a missing one is
 *     ignored, so the helper passes only the ones that exist, to keep the transaction small.
 *   - Every aux account is writable (the drain moves lamports and zeroes data).
 *
 * @module close-slab-aux-v22
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { AccountInfo, AccountMeta, Commitment, Connection } from "@solana/web3.js";
/** Byte offset of `_padding2` (the aux-rent marker) inside `AssetOracleProfileV16`. */
export declare const AUX_RENT_MARKER_PROFILE_OFF_V22 = 488;
/** `_padding2[0]` bit: an InsuranceUnits PDA is open. */
export declare const AUX_RENT_INS_UNITS_BIT_V22: number;
/** `_padding2[0]` bit: an LP-vault registry PDA is open. */
export declare const AUX_RENT_LP_VAULT_REGISTRY_BIT_V22: number;
/** Wrapper error raised while a recorded aux PDA is open and was not passed to CloseSlab. */
export declare const CLOSE_SLAB_AUX_RENT_OPEN_ERROR_V22 = 137;
/** The decoded aux-rent marker (prog `state::AuxRentMarker`). */
export interface AuxRentMarkerV22 {
    insUnitsOpen: boolean;
    lpVaultRegistryOpen: boolean;
    /** CreatorFeePayee PDAs created and not yet closed. */
    creatorFeePayeeOpen: number;
}
/**
 * Decode the 8 marker bytes (`_padding2`). Mirrors `state::aux_rent_marker`; reserved bits are not validated here
 * (the program validates them on every profile write).
 *
 * @param b  The 8 bytes of `_padding2`.
 * @returns The marker.
 * @throws If `b` is not 8 bytes.
 * @example
 * ```ts
 * decodeAuxRentMarkerV22(new Uint8Array([3, 2, 0, 0, 0, 0, 0, 0])); // { insUnitsOpen: true, lpVaultRegistryOpen: true, creatorFeePayeeOpen: 2 }
 * ```
 */
export declare function decodeAuxRentMarkerV22(b: Uint8Array): AuxRentMarkerV22;
/**
 * True when the marker records nothing open (fresh market without aux PDAs, or any pre-#816 market).
 *
 * @param m  The marker.
 * @returns `true` if CloseSlab needs no aux tail.
 * @example
 * ```ts
 * if (isAuxRentMarkerEmptyV22(readAuxRentMarkerV22(data))) { ... }
 * ```
 */
export declare function isAuxRentMarkerEmptyV22(m: AuxRentMarkerV22): boolean;
/**
 * Read the aux-rent marker from a market account (asset 0's profile; other assets' copies are never read).
 *
 * @param marketData  Raw market account bytes.
 * @returns The marker.
 * @throws UnknownLayoutError if the account is not a known market layout, or Error if it has no asset slot.
 * @example
 * ```ts
 * const m = readAuxRentMarkerV22(info.data);
 * ```
 */
export declare function readAuxRentMarkerV22(marketData: Uint8Array): AuxRentMarkerV22;
/**
 * Every DERIVED address CloseSlab may close, in `state::close_slab_aux_accounts` order: InsuranceUnits, LP-vault
 * registry, then the CreatorFeePayee PDA of each configured asset (index 0..slots). Safe to pass all of them (missing
 * ones are ignored on chain), but large markets should use {@link selectCloseSlabAuxTailV22} instead.
 *
 * @param programId   Wrapper program id.
 * @param market      Market account.
 * @param marketData  Raw market account bytes (for the configured slot count).
 * @returns Ordered addresses.
 * @example
 * ```ts
 * const all = closeSlabAuxAccountsV22(programId, market, info.data);
 * ```
 */
export declare function closeSlabAuxAccountsV22(programId: PublicKey, market: PublicKey, marketData: Uint8Array): PublicKey[];
/** Result of {@link selectCloseSlabAuxTailV22}. */
export interface CloseSlabAuxTailV22 {
    /** Writable metas to append AFTER every positional CloseSlab account. */
    metas: AccountMeta[];
    marker: AuxRentMarkerV22;
    /**
     * Recorded CreatorFeePayee PDAs that were not found live (marker count minus found). Non-zero means CloseSlab will
     * refuse 137; it should not happen on a market created by #816 or later.
     */
    missingCreatorFeePayees: number;
}
/** Minimal view of an account for {@link selectCloseSlabAuxTailV22} (null = does not exist). */
export type AuxAccountViewV22 = Pick<AccountInfo<Uint8Array>, "owner" | "lamports"> | null;
/**
 * Pick the aux tail for one CloseSlab from the marker and the live CreatorFeePayee accounts.
 *   - InsuranceUnits / registry: included whenever the marker bit is set (the address is required even if the account
 *     is gone or foreign-owned: the program then counts it as closed).
 *   - CreatorFeePayee: included only when it exists, is owned by `programId` and has lamports.
 *
 * @param a.programId   Wrapper program id.
 * @param a.market      Market account.
 * @param a.marketData  Raw market account bytes.
 * @param a.creatorFeePayees  Live accounts at `deriveCreatorFeePayeeV22(programId, market, i)` for i = 0..slots (same
 *   order as {@link closeSlabAuxAccountsV22}`.slice(2)`); may be shorter (missing entries count as absent).
 * @returns The tail, the marker and how many recorded payees were not found.
 * @example
 * ```ts
 * const tail = selectCloseSlabAuxTailV22({ programId, market, marketData, creatorFeePayees: infos });
 * ```
 */
export declare function selectCloseSlabAuxTailV22(a: {
    programId: PublicKey;
    market: PublicKey;
    marketData: Uint8Array;
    creatorFeePayees: readonly AuxAccountViewV22[];
}): CloseSlabAuxTailV22;
/**
 * Fetch and pick the CloseSlab aux tail: reads the market (unless `marketData` is given), and only when the marker
 * records CreatorFeePayee PDAs, fetches them in one `getMultipleAccountsInfo` per 100 addresses.
 *
 * @param connection  RPC connection.
 * @param programId   Wrapper program id.
 * @param market      Market account.
 * @param opts.marketData  Pre-fetched market bytes (must be current).
 * @param opts.commitment  RPC commitment.
 * @returns See {@link selectCloseSlabAuxTailV22}.
 * @throws If the market account does not exist.
 * @example
 * ```ts
 * const { metas } = await fetchCloseSlabAuxTailV22(connection, programId, market);
 * const ixs = planCloseSlabAttempt({ ...args, auxAccounts: metas });
 * ```
 */
export declare function fetchCloseSlabAuxTailV22(connection: Pick<Connection, "getAccountInfo" | "getMultipleAccountsInfo">, programId: PublicKey, market: PublicKey, opts?: {
    marketData?: Uint8Array;
    commitment?: Commitment;
}): Promise<CloseSlabAuxTailV22>;
/**
 * Build tag 80 CloseLpVault with the market WRITABLE, so the program also clears asset 0's registry bit (prog #816)
 * and CloseSlab no longer needs the registry address.
 *
 * @param a.programId  Wrapper program id.
 * @param a.admin      Live marketauth (signer; receives the registry rent).
 * @param a.market     Market account.
 * @param a.lpMint     The registry's LP share mint (supply must be 0).
 * @returns The instruction (4 accounts, 1 data byte).
 * @example
 * ```ts
 * const ix = buildCloseLpVaultIxV22({ programId, admin: wallet, market, lpMint });
 * ```
 */
export declare function buildCloseLpVaultIxV22(a: {
    programId: PublicKey;
    admin: PublicKey;
    market: PublicKey;
    lpMint: PublicKey;
}): TransactionInstruction;
