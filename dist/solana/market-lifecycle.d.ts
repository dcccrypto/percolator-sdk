/**
 * Market lifecycle helpers (additive, SDK 8.0.0):
 *   - {@link buildRebalanceReduceIx} / {@link planReduceOnlyExit}: tag 44 RebalanceReduce,
 *     the owner-signed exit that works while a side is in the engine's ADL reduce-only state.
 *   - {@link planCloseSlabAttempt} / {@link isClosedMarketTombstone}: the safe CloseSlab
 *     retirement sequence (tag 84 → [tag 41] → [tag 90 to a creator-fee payee] → tag 13).
 *
 * Wire + account orders verified against the deployed wrapper `6377376a`
 * (`src/v16_program.rs`: decode arms 13/41/44/84, `handle_close_slab`,
 * `handle_withdraw_insurance`, `handle_rebalance_reduce` → `with_one_portfolio_view`).
 *
 * @module market-lifecycle
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { AccountMeta } from "@solana/web3.js";
import type { AccountSpec } from "../abi/accounts.js";
import type { CreatorFeeClaimRouteV22 } from "../abi/creator-fee-payee-v22.js";
/**
 * RebalanceReduce (tag 44): 3 accounts, from `with_one_portfolio_view(owner_must_sign = true)`:
 *   [0] owner     signer (the portfolio owner)
 *   [1] market    writable
 *   [2] portfolio writable
 */
export declare const ACCOUNTS_REBALANCE_REDUCE: readonly AccountSpec[];
/** Inputs for {@link buildRebalanceReduceIx}. */
export interface RebalanceReduceIxArgs {
    programId: PublicKey;
    owner: PublicKey;
    market: PublicKey;
    portfolio: PublicKey;
    /** Live-read portfolio identity (PortfolioV17.portfolioId). */
    portfolioId: bigint;
    /** Live-read position epoch (PortfolioV17.matcherPositionEpoch). */
    positionEpoch: bigint;
    assetIndex: number;
    /** Quantity to reduce |position| by (u128, > 0). */
    reduceQ: bigint;
}
/**
 * Build a tag-44 RebalanceReduce instruction. The engine refuses `reduceQ == 0`
 * (InvalidInstruction) and, on a Live market, refuses once permissionless resolve
 * has matured (LockActive).
 *
 * @param a  Program id, accounts and CAS binding.
 * @returns TransactionInstruction signed by the portfolio owner.
 * @example
 * ```ts
 * const ix = buildRebalanceReduceIx({ programId, owner, market, portfolio, portfolioId, positionEpoch, assetIndex: 0, reduceQ });
 * ```
 */
export declare function buildRebalanceReduceIx(a: RebalanceReduceIxArgs): TransactionInstruction;
/**
 * Plan a full reduce-only exit of one leg from the portfolio's raw bytes: reads the
 * live portfolioId / position epoch and the leg's |basisPosQ|, and returns the tag-44
 * instruction reducing it to zero. Returns null if there is no active leg on that asset.
 *
 * @param programId      Wrapper program id.
 * @param owner          Portfolio owner (signer).
 * @param market         Market account.
 * @param portfolio      Portfolio account.
 * @param portfolioData  Raw portfolio account bytes (fetched just before).
 * @param assetIndex     Asset to exit (default 0).
 * @returns `{ ix, reduceQ, side }` or null.
 * @example
 * ```ts
 * const plan = planReduceOnlyExit(WRAPPER, owner, market, portfolio, info.data, 0);
 * if (plan) await sendTx([plan.ix]);
 * ```
 */
export declare function planReduceOnlyExit(programId: PublicKey, owner: PublicKey, market: PublicKey, portfolio: PublicKey, portfolioData: Uint8Array, assetIndex?: number): {
    ix: TransactionInstruction;
    reduceQ: bigint;
    side: "long" | "short";
} | null;
/** Header kind written by `write_closed_market_tombstone` (`KIND_CLOSED_MARKET`). */
export declare const V17_KIND_CLOSED_MARKET = 8;
/**
 * True if a market account is a retired-market tombstone: CloseSlab shrinks the
 * account to the 16-byte header with kind {@link V17_KIND_CLOSED_MARKET} and keeps it
 * rent-exempt forever (anti address-reuse). A CloseSlab that returned Ok while the
 * account still has its full market layout did NOT retire it (windowed scan in progress
 * or budget re-credited) — retry with {@link planCloseSlabAttempt}.
 *
 * @param data  Raw market account bytes, or null if the account no longer exists.
 * @returns Whether the market is retired.
 * @example
 * ```ts
 * if (!isClosedMarketTombstone(info?.data ?? null)) { // retry }
 * ```
 */
export declare function isClosedMarketTombstone(data: Uint8Array | null): boolean;
/** Inputs for one CloseSlab attempt. */
export interface CloseSlabAttemptArgs {
    programId: PublicKey;
    market: PublicKey;
    /** Market collateral vault token account (owned by the vault-authority PDA). */
    vaultToken: PublicKey;
    /** CloseSlab signer (`dest`, must be the live marketauth) and its collateral ATA. */
    closer: PublicKey;
    closerDestToken: PublicKey;
    /** Live CAS value for tag 13 (asset-0 authority_epoch, current — not +1). */
    closeAuthorityEpoch: bigint;
    /**
     * Protocol leg (tag 84, amount 0 = all). Include whenever
     * protocol_fee_accrued − protocol_fee_withdrawn > 0 (tag 84 refuses when nothing is owed). The planner skips it when
     * {@link CloseSlabAttemptArgs.feeBackingAtoms} is 0n (tag 84 would refuse and the fee no longer blocks CloseSlab).
     * On P1, CloseSlab only retires if the protocol fee was claimed between attempts.
     */
    protocolFee?: {
        authority: PublicKey;
        destToken: PublicKey;
        authorityEpoch: bigint;
        owed: bigint;
    };
    /**
     * Insurance budget re-credited by a previous CloseSlab that returned Ok without
     * closing (tag 41, Resolved only, amount must be > 0, signed by the domain's
     * insurance_authority). On a stake-bound market that authority is the stake vault_auth
     * PDA, so this leg must go through the stake program's AdminWithdrawInsurance instead
     * — pass `amount: 0n` / omit and send that separately first.
     */
    insuranceRecredit?: {
        authority: PublicKey;
        destToken: PublicKey;
        amount: bigint;
        ledger?: PublicKey;
    };
    /**
     * The market has an Earn LP vault registry. CloseSlab can NEVER retire such a market:
     * the LP-vault dead-share floor (LP_VAULT_MINIMUM_LIQUIDITY) blocks the terminal scan by
     * design, so its slab rent is permanently unrecoverable. The planner throws.
     */
    hasLpVault: boolean;
    /** Classic SPL Token program only (default); anything else (e.g. Token-2022) throws. */
    tokenProgram?: PublicKey;
    /**
     * prog#587 (#644): every asset's creator-fee pot, as read by `readCreatorFeeClaimStateV22`. CloseSlab re-books a pot
     * only when it has NO claim path (burned admin, no payee); a pot with a recorded payee stays owed and CloseSlab
     * refuses (71) until tag 90 pays it. For each leg with `owed > 0`:
     *   - route "Payee", grace NOT over: the planner adds the permissionless claim (idempotent payee-ATA create + tag 90,
     *     signed by `closer`) BEFORE CloseSlab; `payee` and `vaultMint` are required;
     *   - route "Payee", `payeeGraceOver` (prog #651: 7 x 216,000 slots after `resolved_slot`): NO tag 90 (it may not land,
     *     e.g. a payee ATA with a delegate, and would sink the tx); this CloseSlab re-books the pot to the protocol leg and
     *     returns Ok WITHOUT closing; the next attempt claims it with tag 84 and closes ({@link planPayeeGraceCloseSequenceV22});
     *   - route "AdminSigned": the planner THROWS (only the live asset_admin can claim; CloseSlab would refuse 71), unless
     *     `feeBackingAtoms` is set and the protocol and payee claims (planned first, in any leg order) use it all up;
     *   - route "Refused": nothing to plan (CloseSlab re-books it to the protocol leg).
     * Omit to keep the pre-#587 plan (no creator-leg handling).
     */
    creatorFees?: readonly CloseSlabCreatorFeeLegV22[];
    /**
     * Market has a secondary collateral mint (`UpdateBaseUnitMints`, tag 60). `handle_close_slab` then reads two more
     * writable accounts (indices 6, 7: secondary vault token + the closer's secondary-mint ATA) and fails
     * NotEnoughAccountKeys without them (#381). Omit on single-collateral markets.
     */
    secondaryCollateral?: {
        vault: PublicKey;
        destAta: PublicKey;
    };
    /**
     * The primary collateral mint, appended after the secondary pair (index 8, else 6). The handler requires it
     * (writable) only when CloseSlab burns/escheats unbudgeted insurance residue; surplus accounts are ignored, so pass it
     * whenever residue may exist.
     */
    residueMint?: PublicKey;
    /**
     * Wrapped-SOL (native) primary mint only: native residue cannot be burned, so the handler escheats it to the asset-0
     * insurance authority's ATA, read at `residueMint` index + 1 (:26352, writable, must equal that canonical ATA).
     * Requires `residueMint`.
     */
    residueEscheatDest?: PublicKey;
    /** prog #651: the payee grace is over (`readCreatorFeeClaimStateV22(data, i, nowSlot).payeeGraceOver`). Default false. */
    payeeGraceOver?: boolean;
    /**
     * The unbudgeted insurance pool that backs the fee legs, as CloseSlab computes it:
     * `insurance − source_insurance_credit_reserved_total − insurance_domain_budget_remaining_total − rent_unrouted`
     * (saturating). When it is `0n`, CloseSlab no longer refuses for owed fees (`min(outstanding, pool) > 0` is false), but
     * tag 84 (transfer 0 → EngineLockActive) and tag 90 (no surplus) both refuse, and in the same transaction they would
     * sink the close. So at `0n` the planner adds no tag 84 / tag 90 and does not throw for an AdminSigned pot.
     * Both claims spend this pool in plan order (tag 84 takes `min(owed, pool)`, tag 90 is an exact debit), so the planner
     * spends it as a budget: tag 84 first, then each payee claim takes exactly min(owed, what is left); once nothing is left the remaining
     * legs are treated as at `0n`. Omit to keep the previous behaviour (every owed leg planned, no cap).
     */
    feeBackingAtoms?: bigint;
    /**
     * prog #816: the aux-PDA tail ({@link fetchCloseSlabAuxTailV22}`(...).metas`). Appended LAST, after the secondary pair
     * and the residue accounts, every entry writable. Required whenever the market's aux-rent marker records an open
     * InsuranceUnits / LP-vault registry / CreatorFeePayee PDA; without it CloseSlab refuses 137 (CloseSlabAuxRentOpen).
     * Omit (or pass []) on markets with an empty marker.
     */
    auxAccounts?: readonly (AccountMeta | PublicKey)[];
    /**
     * The wrapper is a `devnet,beta-gate` build: append `["beta_market", market]` (read-only) as the LAST CloseSlab
     * account, after the aux tail. The wrapper pops it off the end and refuses Custom(145) without it (152 while the
     * creation bond is unsettled: send BetaGateRelease first). Default false.
     */
    betaGate?: boolean;
}
/** One asset's creator-fee leg for {@link planCloseSlabAttempt}. */
export interface CloseSlabCreatorFeeLegV22 {
    assetIndex: number;
    route: CreatorFeeClaimRouteV22;
    /** Owed atoms (asset 0 includes the legacy market-wide counter). */
    owed: bigint;
    /** Current `authority_epoch` of this asset (tag 90 checks it). */
    authorityEpoch: bigint;
    /** The recorded payee wallet (route "Payee"). */
    payee?: PublicKey;
    /** The market's collateral mint (route "Payee"). */
    vaultMint?: PublicKey;
    /**
     * Atoms to claim; default `owed`. Lower it only when the insurance surplus no longer backs the whole pot (tag 90
     * refuses an amount above it; CloseSlab then treats the unbacked remainder as unpayable). With
     * {@link CloseSlabAttemptArgs.feeBackingAtoms} set it is ignored (still validated): the planner claims exactly
     * `min(owed, backing left after tag 84 and earlier payee claims)`, since any less leaves backed atoms owed and CloseSlab
     * refuses 71.
     */
    amount?: bigint;
}
/**
 * Plan ONE CloseSlab attempt as an ordered instruction list for a single transaction:
 *   1. tag 84 WithdrawProtocolFee(amount 0) — if a protocol fee is owed;
 *   2. tag 41 WithdrawInsurance(amount) — if a prior attempt re-credited the insurance budget;
 *   3. per creator-fee leg routed to a payee with a non-zero pot: create the payee ATA (idempotent) + tag 90 to it;
 *   4. tag 13 CloseSlab(authority_epoch), with the aux tail ({@link CloseSlabAttemptArgs.auxAccounts}) last, and on a
 *      beta-gate wrapper ({@link CloseSlabAttemptArgs.betaGate}) `["beta_market", market]` after it.
 * After sending, check {@link isClosedMarketTombstone}; if it is false, re-read the owed
 * protocol fee and the re-credited insurance budget and plan the next attempt.
 *
 * @param a  Attempt inputs (live-read CAS values and owed amounts).
 * After the payee grace (prog #651) a payee pot is NOT claimed here: this attempt's CloseSlab re-books it (Ok, not closed);
 * use {@link planPayeeGraceCloseSequenceV22} for the whole re-book → tag 84 → close sequence.
 *
 * @returns Ordered instructions (CloseSlab last).
 * @throws If `hasLpVault` is true (not retirable), a creator-fee leg is owed under a LIVE asset_admin (only that key can
 *   claim it; not thrown when `feeBackingAtoms` is 0n or the other claims use it all up), `feeBackingAtoms` is negative, a payee leg lacks `payee` / `vaultMint`, or a claim amount is non-positive or above `owed`.
 * @example
 * ```ts
 * const ixs = planCloseSlabAttempt({ programId, market, vaultToken, closer, closerDestToken, closeAuthorityEpoch,
 *   protocolFee: { authority, destToken, authorityEpoch, owed }, hasLpVault: false });
 * ```
 */
export declare function planCloseSlabAttempt(a: CloseSlabAttemptArgs): TransactionInstruction[];
/**
 * prog #651: the close sequence once the creator-fee payee grace is over and a payee pot is still unpaid. Two transactions,
 * sent in order (each one is atomic; check {@link isClosedMarketTombstone} after each):
 *   1. `planCloseSlabAttempt(a)` with `payeeGraceOver: true`: [tag 84 if a protocol fee is already owed] [tag 41] CloseSlab, which
 *      re-books the unpaid payee pot (and any other orphaned leg) to the protocol leg and returns Ok WITHOUT closing;
 *   2. tag 84 `WithdrawProtocolFee(amount 0 = all)` for the re-booked atoms, then CloseSlab, which closes.
 * If transaction 1 already closed the market (someone paid the payee in between, so nothing was re-booked), skip 2.
 * Tag 84 is signed by the protocol fee authority, so `a.protocolFee` (authority, destToken, authorityEpoch) is required;
 * `authorityEpoch` is the market-wide protocol-fee lane, which neither CloseSlab nor tag 84 advances.
 *
 * @param a  The attempt inputs; `payeeGraceOver` is forced true.
 * @returns `[tx1, tx2]` instruction lists.
 * @throws If `a.protocolFee` is missing, or anything {@link planCloseSlabAttempt} throws.
 * @example
 * ```ts
 * const [rebook, close] = planPayeeGraceCloseSequenceV22({ ...args, protocolFee: { authority, destToken, authorityEpoch, owed } });
 * ```
 */
export declare function planPayeeGraceCloseSequenceV22(a: CloseSlabAttemptArgs): [TransactionInstruction[], TransactionInstruction[]];
