## 9.0.0-candidate: v2.2 builder account lists vs prog d27f3d73 (tags 112, 123, 102 Resolved) - BREAKING (two builders now throw)

- **Changed (BREAKING):** `buildClearDepthSourceIxV22` (tag 123 op 0) throws without `pinnedPool`. The program reads the pinned pool's claim at `[5]` whenever a pin is active (`v16_program.rs:40729-40730`), so the 5-account default could only fail on chain with NotEnoughAccountKeys.
- **Changed (BREAKING):** `buildRescueDepositIxV22` (tag 112) throws when `m.lpPortfolio` is missing, instead of quietly building 11 accounts. A bound registry needs `[11]` vault_lp_state and `[12]` LP (`:41640-41649`). For a registry with no bound vault LP, pass the new trailing `opts.unbound: true`.
- **Added:** `planResolvedVaultLpExitP3` `junior.bondTranche: true` appends the read-only bond tranche at `[11]`, which a bond market requires on the Resolved junior release (`:42556` -> `:43109`).
- **Docs:** `buildVaultLpReleaseSurplusIxP3` (Live) and `buildVaultLpAllocateIxP2b` now say they emit the pre-#640/#641 forms without the lev guard, and point at `buildVaultLpReleaseSurplusLiveIxV22` / `buildVaultLpAllocateIxV22`. Their output is unchanged.
- **Tests:** `test/ix-accounts-vs-prog.test.ts` (3 cases fail on c6037802, 7/7 pass here); `v22-depth-source`, `v22-f3-dex-pin` and `v22-builders` updated to the new call shapes.

## 9.0.0-candidate: tag 130 CloseRecoveryLegAtMark (K3'', percolator-prog #818)

- **Added:** `IX_TAG.CloseRecoveryLegAtMark = 130`, `encodeCloseRecoveryLegAtMark({ assetIndex: u16, nowSlot: u64 })` (11 B: `[130, asset_index, now_slot]`) and `ACCOUNTS_CLOSE_RECOVERY_LEG_AT_MARK` (`[cranker (s), market (w), portfolio (w)]`): the permissionless single-leg close of a Recovery asset's leg at the frozen mark after `max(force_close_delay_slots, 10)` slots. A gain is kept; a loss is paid by the holder.
- **Added:** `REDUCE_REASON_V22.CLOSE_RECOVERY_LEG = 9`. `decodeWrapperEventV22` decodes tag 130's REDUCE event (zero counterparty) instead of skipping it as `unknown-reduce-reason`.
- **Specs:** `specs/wrapper-tags.json` regenerated from `percolator-prog` `src/bin/sdk_parity_fixtures.rs` at 9c19be41 (engine 3b26c0cc); it had stopped at tag 105. `specs/wrapper-tags-v22.json` gains 126 `MigrateMarketLayout` and 130. The hand-pinned decode table in `test/wrapper-tags-v22-prog-diff.test.ts` is re-pinned to 9c19be41. `specs/WIRE_SIZES_V22.md` gains the 130 row and lists 126 as having no SDK encoder (on purpose: no migration code for 4059 B markets).

## 9.0.0-candidate: oracle readers match percolator-prog rc23 (prices the program refuses are refused) - BREAKING (stricter)

- **Changed (BREAKING, stricter):** `pythPriceToLotE6V22` returns 0 (= the program refuses) when the leg or the per-lot price is outside the program's range: `|expo| > 18`, E12 value 0, or above `MAX_ORACLE_PRICE` (1e12 e6). A $0.20 token at lot 7 ($2,000,000 per lot) now returns 0, not 2e12.
- **Changed (BREAKING, stricter):** `parseChainlinkPrice` / `isValidChainlinkOracle` apply the program's `read_chainlink_price_e12` header checks (discriminator, version != 0, latest_round_id != 0, live_length == 1, transmission slot != 0, publish time > 0 even without a staleness bound) and the `scale_decimal_to_e12` range (E12 non-zero, <= `MAX_ORACLE_PRICE`, no u128 overflow).
- **Changed (BREAKING, default):** `futureToleranceSeconds` defaults to 0, like the program (a publish time after `now` is OracleStale). The old 60 s client clock-skew allowance is opt-in: pass `futureToleranceSeconds: 60`.
- **Changed (BREAKING, stricter):** `encodePushAuthMark`, `encodePushEwmaMark`, `encodeConfigureAuthMark`, `encodeConfigureEwmaMark` throw for a mark above `MAX_ORACLE_PRICE` (1e12), like `valid_engine_oracle_price`.
- **Added:** `parsePythPriceUpdateV2` (`read_pyth_price_e12`: disc, Full verification, feed id, |expo| <= 18, age in [0, max], conf filter), `parseSwitchboardPullFeedPrice` (`read_switchboard_price_e12`), `composeOraclePriceE6V22` (`compose_price_e12_to_e6`: 1-3 legs, divide flags, `invert`, `unit_scale`, `lot_exp`, one floor), `pythLegE12V22`, `legE12InRangeV22`, `MAX_ORACLE_EXPO_ABS_V22`, types `OracleLegE12` / `OracleReadOptions`.
- **Proof:** 99-row byte differential vs the rc23 TS port: SDK readers + compose match 99/99 (was 56 match, 33 SDK-accepts/program-refuses, 5 price differences, 5 no SDK path). Tests: `test/oracle-vs-prog-*.test.ts` (51).

## 9.0.0-candidate: stake v5 FIRST_LOSS pools in the legacy stake helpers; System program errors

- **Fixed:** `depositAccounts` / `withdrawAccounts` built 12 / 11 accounts on a stake v5 FIRST_LOSS pool, which the devnet stake program refuses with `NotEnoughAccountKeys`. They now take optional `riskMode`, `wrapperProgram` and `insuranceUnits` (`StakeV5RouteAccounts`); `riskMode: 1` returns exactly `ACCOUNTS_STAKE_DEPOSIT_V5` / `ACCOUNTS_STAKE_WITHDRAW_V5` (14 each; `insuranceUnits` is derived from `["ins_units", slab]` when unset). FEE_ONLY, legacy and unset keep the legacy lists. `depositJuniorAccounts` throws on `riskMode: 1` (the program answers `NotSupportedOnFirstLoss`, 41).
- **Fixed:** `decodeStakePool` decodes v5 pools (480 B, version 5) with the unchanged v4 prefix and sets the new optional `StakePoolState.riskMode`; other mismatches name `decodeStakePoolV5` in the error.
- **Fixed:** `parseErrorFromLogs` attributes `Program 11111111111111111111111111111111 failed: custom program error: 0x..` to the System program (`SystemError` table, e.g. 1 = `ResultWithNegativeLamports`) instead of the wrapper table (wrapper 1 = `InvalidVersion`). `ErrorProgramKind` gains `"system"` (an exhaustive `switch` over it needs one more case).
- **Docs:** the `encodeCloseAccount` example passes `portfolio.matcherPositionEpoch` (the wrapper compares the matcher-config position epoch), not `legs[0].epochSnap`.
- **Tests:** `test/v22-stake-v5-first-loss.test.ts` (live devnet FIRST_LOSS pool bytes, `test/fixtures/devnet-stake-pool-v5-first-loss-20261120.json`), `test/parse-error-system-program.test.ts`. Two older tests used the System program id as an "unknown program" placeholder; they now use a non-built-in id.

## 9.0.0-candidate: planCloseSlabAttempt spends a partially backed fee pool in order

- **Fixed:** tag 84 (`amount 0` = all) and tag 90 draw from the same unbudgeted insurance pool, and the planner puts both in the CloseSlab transaction. Tag 84 transfers `min(owed, pool)`, and tag 90 is an exact debit that refuses (`EngineLockActive`) above what is left. With `0 < feeBackingAtoms < protocol owed + payee claim` (e.g. pool 100, protocol 100, payee 40) the plan `[84, ATA, 90, 13]` always failed, although `[84, 13]` closes the market. The planner now spends `feeBackingAtoms` as a budget: tag 84 first, then each payee claim capped at what is left. A leg with nothing left behind it is handled like the `0n` case, so no tag 90 and no AdminSigned throw. `planPayeeGraceCloseSequenceV22` tx2 sees only the backing left after tx1's tag 84. Omitted `feeBackingAtoms` and `0n` are unchanged.
- **Tests:** `test/market-lifecycle-partial-fee-backing.test.ts` (prog `handle_withdraw_protocol_fee` / `handle_withdraw_creator_fee`, engine `withdraw_insurance_surplus_delta`). One assertion in `test/market-lifecycle-unbacked-fee.test.ts` expected tag 90 at a 1-atom pool behind a 100-atom protocol fee, which is exactly this bug. It now uses 101.

## 9.0.0-candidate: lev-guard open limits model D12 fail-tight (unproven authorities read live)

- **Fixed:** on a program build with `LEV_GUARD_PERM_PROOF_REQUIRED` (every non-devnet build), `lev_trade_post` treats a guard whose mint/freeze authorities op 3 never proved (flags bit 2 clear) as having both authorities live (`perm_for_gate`, prog #620). That clamps leverage to L_floor (2x) and size to N_floor ($200). `levGuardOpenLimitsV22` read only the stored bits, so it quoted full limits and `levGuardRefusalV22` admitted opens the program refuses. Over 20,000 seeded scenarios on the proof-required build, 88 verdicts differed; in 60 of them the SDK said ok where the program refuses. New optional input `permProofRequired` (default `false` = the devnet build, unchanged) and constant `LEV_GUARD_FLAG_PERM_PROVEN_V22`. Callers quoting a non-devnet build must pass `true`.
- **Tests:** `test/lev-guard-limits-perm-proof-v22.test.ts`. A scratch differential against a transcription of prog `bc657392` (fixed seed, 20,000 scenarios, run twice) now shows 0 verdict mismatches on both builds.

## 9.0.0-candidate: PumpSwap WSOL-quoted price floors once

- **Fixed:** `computeDexSpotPriceE6("pumpswap", …, solPriceE6)` floored token/SOL to e6 before multiplying by the SOL price, so a WSOL-quoted USD price came out low by up to 1 / (token/SOL e6). On real mainnet pool reserves at SOL $150: chillhouse 1500 → 1548 (was -3.10%), swordcat 4950 → 5029 (was -1.57%); ANSEM snapshot 300730 → 300793. A token under 1e-6 SOL whose USD price is above 1e-6 was refused; it is now priced. Non-WSOL quotes, Raydium CLMM and Meteora DLMM are unchanged.
- **Tests:** `test/dex-pumpswap-wsol-precision.test.ts` (real reserves, sub-1e-6-SOL token, 5,000 seeded draws against the one-floor formula). `test/dex-oracle.test.ts` ANSEM asserts updated to the exact value.

## 9.0.0-candidate: previewGrowthOpenFee prices on the wrapper's G8 N_cap (it under-quoted the utilisation fee)

- **Fixed:** with `v22` input, `previewGrowthOpenFee` priced the utilisation fee on growth-1 `nCapQ(C_m, stored λ)`. The wrapper prices it on the G8 N_cap (`growth_clip_n_cap_view`: λ_eff = min(stored λ, λ_depth) and the κ depth cap). That N_cap is never larger, so the preview was at or below the charge: 11 bps charged vs 4 previewed (stored λ 3x on a tier-0 market), and 321 vs 0 with a binding depth cap. A 0 preview also reported `batchAllowed: true` for a leg the wrapper refuses (99). The preview now uses the same N_cap as `quoteMaxLeverage`. Without `v22` input nothing changes.
- **Fixed:** `utilisationFeeBps` returns null (Rust `None`) at a 100% kink with users OI above N_cap. It used to throw `RangeError: Division by zero`, e.g. when previewing a flip on a kink-100% market.
- **Tests:** `test/growth-open-fee-vs-prog.test.ts` (prog bc657392 `v16_program.rs:47900`, `:48075-48103`, `growth_v19.rs:693`).

## 9.0.0-candidate: p2b alloc split and G6 cushion fns fail closed like vault_lp_v18.rs - BREAKING (types)

- **Fixed:** on inputs the program refuses, four ports returned a value. `vaultLpAllocSplitP2b` now returns null when `dEven + dOdd` or `moved * dSmall` overflows u128 (Rust `checked_add` / `mul_div_floor`). With both dials on and a bps above 10,000, `cushionSplitP2b` returns null (it used to return a negative senior leg) and `cushionLockedP2b` returns null when the target is above 10,000. `creatorFeeVestedP2b` returns false (fail closed) for a target above 10,000 when the cushion is on.
- **Changed (BREAKING types):** `cushionSplitP2b` returns `[bigint, bigint] | null` and `cushionLockedP2b` returns `bigint | null`. Valid dials (0..10,000, which the program's validator enforces) give the same values as before.
- **Tests:** `test/p2b-alloc-cushion-rust-diff.test.ts` diffs all 11 alloc/cushion fns against a quoted BigInt port of prog `vault_lp_v18.rs` (bc657392) on boundary rows plus 10,000 seeded cases each. 0 mismatches.

## 9.0.0-candidate: redactUrl no longer leaks base64 / sub-delim keys or auth, x-api-key, dkey values

- **Fixed:** `redactUrl` (used in RpcPool status/healthCheck, checkRpcHealth, discoverMarketsViaApi and fetchAdlRankings errors) masked only 20+ char values of `[A-Za-z0-9_-.~%]`. A key containing `+ / = ( ) $ & , ; : @`, or a short key under `auth`, `x-api-key` or dRPC's `dkey`, came back unchanged (1506 of 10,000 seeded provider URLs leaked). Any 20+ char path segment or query value is now masked, and those three names are credential names.
- **Behaviour note:** long readable values with punctuation (e.g. a 20+ char `?redirect=` URL) are now shown as `***` in diagnostics.
- **Tests:** `test/redact-url-providers.test.ts` covers 20 documented provider URL shapes (fake keys) and a seeded 10k-URL fuzz test (replay with `REDACT_URL_FUZZ_SEED`).

## 9.0.0-candidate: no runtime @solana/spl-token (cold import about half the cost)

- **Changed:** the SDK no longer imports `@solana/spl-token` at runtime; it is now a devDependency. The six helpers the SDK used (`TOKEN_PROGRAM_ID`, `TOKEN_2022_PROGRAM_ID`, `ASSOCIATED_TOKEN_PROGRAM_ID`, `getAssociatedTokenAddress[Sync]`, `createAssociatedTokenAccountIdempotentInstruction`, `getAccount`) are ported in `src/solana/spl-token-lite.ts`. Public exports, ATA addresses, instruction bytes and `fetchTokenAccount` results are unchanged.
- **Behaviour note:** errors thrown by `getAta`, `getAtaSync` and `fetchTokenAccount` are SDK-local classes with the same `name` and message as spl-token's (`TokenOwnerOffCurveError`, `TokenAccountNotFoundError`, `TokenInvalidAccountOwnerError`, `TokenInvalidAccountSizeError`, `TokenInvalidAccountError`). `err instanceof` spl-token's classes is now false; check `err.name` instead.
- **Tests:** `test/spl-token-lite-parity.test.ts` checks each helper byte for byte against `@solana/spl-token@0.4.14` on fixed and seeded random inputs, and guards that neither `src/` nor `dist/` (JS and .d.ts) imports it.

## 9.0.0-candidate: computeMarkPnl matches the v2.2 engine linear floor - BREAKING (units)

- **Fixed (BREAKING):** `computeMarkPnl(size, entry, oracle)` returned the coin-margined inverse `diff*|q|/oracle` (coin units). The v2.2 engine settles price PnL linearly (percolator `v16.rs:16412` + `:29481`): `floor(|q| * dP / 1e6)` in quote units, no division by oracle. 81% of the grid mismatched (3,200 distinct price/size points x 7 lot_exp values = 22,400 rows; no sign flips; worst gap about 1.1e6x at oracle 1e12). Now returns the engine value, flooring toward -infinity. Callers that converted coin units (`computePnlPercent` inputs, app display) must use the quote-unit result. `computeLiqPrice` was already linear.
- **Not modelled:** post-ADL `a_basis` scaling and funding (F index). The zero-oracle guard (returns 0) is kept.
- **Tests:** `test/trading-markpnl-engine-parity.test.ts` (engine transcription, 22,400-row grid (3,200 distinct points), 0 mismatches); pinned inverse values rewritten in `trading.test.ts`, `trading-math-behaviour.test.ts`, `trading-liq-property.test.ts`.

## 9.0.0-candidate: lot_exp-aware profile decode, Pyth helper and Hybrid lot check (prog #711)

- **Added:** `AssetOracleProfileV17.lotExp` (profile byte +19), `lotExpOfProfileV22`, `pythPriceToLotE6V22` (`$3e-7` -> 300000 at lot 6, 0 at lot 0), `ORACLE_MODE_V22`, `lotAllowedForOracleModeV22` (lot allowed on Manual, Hybrid, AuthMark; EWMA refuses), optional `InitMarketTrailerV22.oracleMode` (the encoder refuses lot + EWMA). Existing per-lot helpers are unchanged.
- **Unchanged:** lot 0 markets and the no-lot trailer are bit-identical (regression test in `test/v22-lot-exp-profile.test.ts`).

## 9.0.0-candidate: v2.2 rc23 prog #653 (#572) occupancy rent PER NOTIONAL (178fedc4) - BREAKING within the candidate (removes #441)

- **Removed (BREAKING vs the #441 tip):** prog #653 reverted the per-slot charge of #647, so every #441 addition is gone: `occ*` ports and constants, `occupancyRatesV22` / `occupancyRatesFromStateV22`, `decodeOccupancyStateV22`, `occupancyClocksFromProfileV22`, `occupancyClocksAtV22`, `occupancyDueV22`, `decodeOccupancyCheckpointV22`, `readBandRentViewV22().occupancy`, `LAYOUT_V22.bandRent.occupancy`, `parsePortfolioV17().occupancyCheckpoint`. `last_fee_slot` is never tagged and the asset-0 profile +408/+416 bytes are the GH#444 maintenance checkpoint again.
- **Changed (BREAKING rate):** `rentRatesFromStateV22` (and `readBandRentViewV22().rentRates`) returns `rent_rates_view` at 178fedc4: per side `max(utilisation rent, occupancy rent)`, plus the program's growth gate (`version != 0`), which the SDK did not check before. A side past 85% of `band_max_positions_per_side` now shows a higher rate.
- **Added:** `RENT_OCC_KNEE_BPS_V22`, `RENT_OCC_CAP_DOMAIN_V22`, `rentOccupancyRateE9V22` (`rent_occupancy_rate_e9`), `rentSideRateE9V22` (`rent_side_rate_e9`); `AssetBandStateV22.storedPosCountLong/Short`, `AssetRentStateV22.growthOn`; `LAYOUT_V22.bandRent.assetState.storedPosCount*`, `.growth.version`.
- **Fixtures:** `test/fixtures/v22-band-parity.json` regenerated at prog 178fedc4 / engine 2f05df8c: existing offsets and 601 rows identical, + 4,197 `rent_occupancy_rate_e9` rows, 6,000 `rent_side_rate_e9` rows, 2,160 `rentRatesView` rows (`rent_rates_view` is private: gates transcribed onto the real pub fns).

## 9.0.0-candidate: v2.2 rc23 prog #651 creator-fee payee grace (bbaa0e7b) - BREAKING within the candidate (one signature)

- **Changed (BREAKING):** `creatorPotOrphanedV22(assetAdmin, payeeFlag, pot, payeeGraceOver)` takes the grace (prog #651 `creator_pot_orphaned` 4-argument form): a payee pot is re-booked by CloseSlab once the grace is over.
- **Added:** `CREATOR_PAYEE_GRACE_SLOTS_V22` (1,512,000 = 7 x 216,000), `MARKET_GROUP_RESOLVED_SLOT_OFF_V22` (675, engine header `resolved_slot`), `payeeGraceElapsedV22(resolved, resolvedSlot, nowSlot)`; `readCreatorFeeClaimStateV22(data, i, nowSlot?)` returns `resolved`, `resolvedSlot`, `payeeGraceOver`.
- **Changed (planner):** `planCloseSlabAttempt({ payeeGraceOver })`: after the grace no tag 90 is bundled for a payee pot (a tag 90 that cannot land would sink the tx); that CloseSlab re-books it. New `planPayeeGraceCloseSequenceV22`: [CloseSlab re-book] then [tag 84 for the re-booked pot, CloseSlab].
- **Changed (text):** error 71 hint names the 7-day re-book.
- **Parity:** oracle updated (4-argument `creator_pot_orphaned`, `payee_grace_elapsed` rows, `offset_of!` of `resolved_slot` / `mode`); fixture regenerated at prog bbaa0e7b / engine 2f05df8c.

## 9.0.0-candidate: v2.2 prog #649 (GH#571) cumulative bond coupon: BondTrancheV20 v2 (176 B) - BREAKING (layout, quote inputs)

- **Changed (layout, BREAKING):** `BondTrancheV20` is 176 B, version 2 (`LAYOUT_V22.accounts.bondTrancheBody` 128 -> 176, `BOND_TRANCHE_VERSION_V22` = 2). Bytes 0..128 keep their offsets; `cBAtoms` now holds the WHOLE claim `K` (settled coupon included). New fields: `couponArrearsAtoms` (`R`, the receivable the fee legs owe the junior, @128), `couponUnfundedAtoms` (`U`, the per-share cap meter, @144), `couponAccrualRem` (carried sub-atom numerator, @160), `couponGateSeen` (gate memory: low 63 bits of `senior_drawn_atoms`, bit 63 = gate closed, @168). `decodeBondTrancheV20` applies the program's `validate_bond_tranche` incl. `version == 2`, `rem < COUPON_DENOM`, `U <= K`; a v1 (128 B) or 144 B account is refused (`TOO_SHORT`), a v1 version byte at full length as `INVALID_RECORD`. Bond markets are re-seeded (no migration).
- **Added (math, ports of `bond_v20` at prog f7a54350):** `COUPON_DENOM_V22`, `couponSettleV22` (`coupon_settle`: remainder carry + per-share cap), `couponGateSeenV22`, `couponIntervalCleanV22`, `couponPayFromLegV22`, `couponMeterAfterDepositV22`, `couponMeterAfterRedemptionV22`, `couponPayOpenV22`, `bondFundedClaimV22`, `couponArrearsCapV22`; handler-level: `bondSettleCouponToV22` (`bond_settle_coupon_to`), `bondClaimUpperBoundAtV22` (`claim_upper_bound_at`, what tags 97 / 103 read), `bondCouponTakeV22` (tag 78's coupon tail: settle, then pay `min(R, leg/2)`).
- **Changed (quotes, BREAKING inputs):** `quoteBondDepositV22` / `quoteBondWithdrawV22` take `{ tranche, nowSlot, seniorDrawnAtoms, ... }` instead of `{ cBAtoms, bSharesTotal, capBps }`: they settle the coupon to `nowSlot` first (gate memory, remainder carry / drop on 108, cap), price at `K / B`, label / slice the meter `U`, and an exit slices `K` only (`R` untouched). Results add `settledCoupon`, `trancheAfter` (and `claimAtPrice` on the deposit). Program order and codes: 89 while a senior draw / G9 backstop is outstanding (new optional inputs), 107 also when `V_worse < C_eff` (the old quote admitted a genesis deposit the program refuses), 109 for zero pending shares (was 110), 15 on overflow.
- **Docs:** `ACCOUNTS_VAULT_LP_ALLOCATE_BOND_P2B` comment (103 reads `claim_upper_bound_at`, not `c_b_atoms`).
- **Fixtures:** new `test/fixtures/bond-carry-571-parity.json` from the real crate (prog #649 head f7a54350, engine 2f05df8c) via `scripts/bond-carry-parity/sdk_571_parity.rs`: rustc layout, 11 records written by the program's own writer with `read_bond_tranche` verdicts, 3,242 rule rows from the real `bond_v20` functions + `claim_upper_bound_at`, 5 handler-sequence scenarios (108 / 110 Live + Resolved / 78, program-written state bytes after each of 61 steps). `test/fixtures/v22-parity.json` regenerated at the same pair by `scripts/v22-parity/sdk_v22_parity.rs` (tranche literal ported to v2): only `layout.bondTrancheBody` and the two tranche records changed.

## 9.0.0-candidate: v2.2 rc23 prog #587 / #644 creator-fee payee (tag 125, kind 19, p4 bit 3, error 136) - additive

- **Added:** `src/abi/creator-fee-payee-v22.ts`: `TAG_SET_CREATOR_FEE_PAYEE_V22` (125), `encodeSetCreatorFeePayeeV22` (`[125][asset_index u16][market_id u64][payee 32][authority_epoch u64]`, 51 B), `ACCOUNTS_SET_CREATOR_FEE_PAYEE_V22` (asset_admin s+w, market w, payee PDA w, system program), `ACCOUNTS_WITHDRAW_CREATOR_FEE_TO_PAYEE_V22` (tag 90 payee route: caller signer, market, payee ATA, vault, vault authority, token program, `[6]` payee PDA), `deriveCreatorFeePayeeV22` (`["creator_fee_payee", market, asset_index u16 LE]`), `creatorFeePayeeDestinationV22` (= the wrapper's `canonical_vault_address(payee, mint)`, classic SPL Token), `decodeCreatorFeePayeeV22` (88 B, kind 19, the wrapper's validity rules), and the pure rules `creatorFeeClaimRouteV22`, `creatorPotOrphanedV22`, `payeeUpdateAllowedV22`, `hasCreatorFeePayeeFlagV22`.
- **Added:** `src/solana/creator-fee-payee-v22.ts`: `buildSetCreatorFeePayeeIxV22`, `buildClaimCreatorFeeToPayeeIxsV22` (idempotent payee-ATA create + permissionless tag 90), `readCreatorFeeClaimStateV22(marketData, assetIndex)` (route, owed incl. the asset-0 legacy pot, authority epoch).
- **Added (tables):** `ACCOUNT_KIND.CreatorFeePayee` = 19, `P4_FLAG_CREATOR_FEE_PAYEE_V22` = 8, error 136 `CreatorFeePayeeInvalid`; error 71 hint names the payee claim.
- **Changed (planner):** `planCloseSlabAttempt` takes optional `creatorFees` (per asset: route, owed, epoch, payee, mint). A payee pot is paid (ATA + tag 90) before CloseSlab; a pot owed under a live asset_admin throws (only that key can claim; CloseSlab would refuse 71); a burned pot with no payee plans nothing (CloseSlab re-books it). Without `creatorFees` the plan is unchanged.
- **Fixtures:** `test/fixtures/creator-fee-payee-parity.json` from the real crate (prog rc23 2b5dce8a, engine 2f05df8c) via `scripts/creator-fee-payee-parity/sdk_587_parity.rs`; `test/fixtures/wrapper-errors.json` regenerated by `scripts/wrapper-errors/gen.py` at 2b5dce8a (137 codes, was 131 at aa55dfde; 131..135 were in the SDK map but not the fixture); `specs/wrapper-tags-v22.json` gains 124 `LevGuard` and 125 `SetCreatorFeePayee` from `src/bin/sdk_parity_fixtures.rs` at 2b5dce8a.

## 9.0.0-candidate: v2.2 rc23 #636 NAV flow tails (percolator-prog #640 + #641 @ 780013c8) + engine #299 portfolio layout (disc 20, 10,607 B) - BREAKING (account lists, layout)

- **Changed (wire, account lists), REQUIRED on a growth market (else Custom(134) `LevGuardInvalid`):** the flow handlers sample the LP-stop NAV at the flow and take the lev guard (`["lev_guard", market]`, w) and the vault ext (`["vault_lp_ext", market]`, w) as trailing accounts. 96: `[7]` guard, `[8]` ext. 97: `[11]` ext (always), `[12]` bond tranche or a pad, `[13]` guard. 98: `[8]` ext (always), `[9]` guard. 102 Live: `[7..11]` pads, `[12]` ext, `[13]` guard (Resolved unchanged). 103: `[9]` bond tranche or a pad, `[10]` guard. 108 / 110: `[13]` ext, `[14]` guard. 111 modes 0/1/3: ext + guard anywhere in `[7..]` (mode 2 unchanged). Appending them is correct on every market (non-growth / uninitialised guard: the program skips the sample), so the builders always do.
- **Changed:** `buildWithdrawJuniorTrancheIxV22` (14 accounts), `buildBondDepositIxV22` / `buildBondExecuteWithdrawIxV22` (15), `buildInsuranceBackstopDrawIxV22` (modes 0/1/3: + ext, guard after the units account, feeds stay last) carry the tail. `ACCOUNT_TAILS_V22` gains the guard columns and rows 96 / 108 / 110.
- **Added:** `src/solana/v22-nav-flow.ts`: `NAV_FLOW_TAILS_V22`, `withNavFlowTailV22(ix, market)` (brings any pre-#640 form to the full list; idempotent; fails closed on a non-PDA ext or an unknown account count), `hasNavFlowTailV22`, `navFlowAccountsV22`, and the v2.2 builders `buildDepositJuniorTrancheIxV22`, `buildVaultLpRecallIxV22`, `buildVaultLpReleaseSurplusLiveIxV22`, `buildVaultLpAllocateIxV22`. The P3 / P2b builders keep the v2.1 lists (live v2.1 program).
- **Added (compute):** `NAV_FLOW_COMPUTE_UNITS_V22` and presets `depositJuniorTranche` 250k, `withdrawJuniorTranche` 300k, `vaultLpRecall` 400k, `vaultLpReleaseSurplus` 300k, `vaultLpAllocate` 600k (tag 103 measured 207k after #640, above the 200k default: always set a limit); `bondDeposit` / `bondExecuteWithdraw` / `insuranceBackstopDraw` stay 600k, now `measured` (185k / 129k / 150k worst). Each limit >= 2x the worst measured case (numbers and sources in the table).
- **Changed (decoder):** `decodeVaultLpExtV19` reads the #641 `other_flow` counters (`otherInAtoms`, `otherOutAtoms`: 88-bit LE at body 106..117 / 117..128, `VAULT_LP_EXT_OTHER_FLOW_OFF_P2B`) and no longer requires those bytes to be zero (the program dropped that check; the old decoder threw on every ext after a bond deposit).
- **Changed (layout, BREAKING):** engine #299 (rc23 engine c630fce4, kept by #302) appends `loss_provenance: u32` to `PortfolioAccountV16Account` (10,459 -> 10,463 B) and bumps `V16_LAYOUT_DISCRIMINATOR` 19 -> 20. `LAYOUT_V22` (variant B): `engineDiscriminator` 20, `portfolio.accountLen` 10,607 (was 10,603), matcher-config / identity trailer at 10,479 (+4), resolved-payout receipt unchanged at 10,409. Wrapper VERSION stays 19. Old (disc 19 / 10,603 B) portfolios are refused (`DISCRIMINATOR_MISMATCH` / `BAD_LENGTH`): devnet re-seed. Stage A row keeps disc 19.
- **Fixed (constant):** `RESCUE_NAV_FLOOR_BPS_V22` 500 -> 5,000 (prog D23 / #595, #624 cb5bfcf2: rescue only above 50% of par). `rescueAdmittedV22` returned `null` (admitted) for vaults between 5% and 50% of par that the program refuses with 115 `RescueNavFloor`. Found by the fixture regeneration (the old fixture predates #624).
- **Tests:** `test/v22-nav-flow.test.ts` pins every flow tag's list by hand from the handlers + the CU table (16 tests; all 16 fail on the previous SDK). Parity fixture `v22-parity.json` regenerated from the real crate at prog f1204c93 (rc23 1adcb05b + repin #642) / engine a100d54d by `scripts/v22-parity/sdk_v22_parity.rs` (ported to rc23: the G9 allowlist is written through `open_g9_feed_allowlist_mut`); it confirms the #299 numbers; recorded devnet portfolios in the Q-7 test are lifted to disc 20 by `test/helpers/portfolio-disc20.ts`.

## 9.0.0-candidate: v2.2 D7 launch-settings table + D26 init signers

- **Added (D7):** `src/abi/v22-launch-settings.ts` (no imports; vendorable byte-for-byte): `V22_LAUNCH_SETTINGS` (frozen, keyed `major` / `meme`), `v22LaunchSettings(cls)`, `V22_MAJOR_MINTS` (wSOL, cbBTC), `classifyV22Asset(mint)` (default `meme`), `V22_STAKE_POOL_MODE_FEE_ONLY` (= 2). Stale window 18,000 (major) / 54,000 (meme); stake cooldown 150; stake mode FEE_ONLY; Earn redemption cooldown 150. Insurance, senior seed, holding fee and bond settings are undecided and not in the table.
- **Changed (wire, account meta, D26):** `ACCOUNTS_INIT_MARKET[1]` (slab) and `ACCOUNTS_INIT_USER[2]` (portfolio) are now `signer: true`, so `buildAccountMetas` marks the new account as a signer. rc23 will require the signature (createAccount + init in one tx, the account keypair signs); the deployed wrapper ignores the extra signer flag. Account order is unchanged.

## 9.0.0-candidate: v2.2 rc23 prog #616 - the legacy 17-byte RequestRedeemLpShares is refused

- **Deprecated:** `encodeRequestRedeemLpShares` (tag 76, `[76, shares]`, 17 bytes, no payout floor). The v2.2 program refuses it since rc23 (prog #616, InvalidInstructionData); use `encodeRequestRedeemLpSharesV22` / `buildRequestRedeemLpSharesIxV22` (26 bytes: shares u128, min_payout_atoms u64, keeper_ok u8; `defaultMinPayoutV22` for a floor). The export stays for v1 / pre-v2.2 programs.
- **Changed (text):** error 126 `PositionCapReached` hint now reads "... Close a position on this market to open another."

## 9.0.0-candidate: v2.2 rc23 open limits — κ / λ caps and the leverage-guard open rules (percolator-prog `feat/v22-rc23-2026-10-22` @ 02524b05)

- **Changed (values):** `growthCeilingView` (so `quoteMaxLeverage`, `nCapG8Q` at its dials, the room and the utilisation fee) applies rc23's two tighten-only lines of `growth_g8_ctx_view` on a clamp-enforced market: κ ← `kappaEffBps(κ, None)` (prog #594: `min(κ, floor(fee·1015/20))`; the pool fee is not plumbed, so 5 bps → **253 bps** on every market) and λ_depth ← `lambdaFallbackBps(λ_depth, σ_72h)` (prog #599: `min(λ, 1.0 before W1, 0.95/(2σ_72h))`, seed variance without data). On by default; `growthCeilingView(..., { rc23Caps: false })` / `QuoteMaxLeverageInput.v22.rc23Caps = false` quotes a wrapper without them. `GrowthCeilingView.lambdaEffBps` / `MaxLeverageQuote.lambdaEffBps`: the λ_eff of the P1 LP cap (68) and P3-H2 cap (80) (`growth_capacity_lambda_view`).
- **Added:** `src/abi/lev-guard-limits-v22.ts`, bit-exact ports of `lev_guard_v22.rs` (`levMergeOverlayV22`, `levLTraderX100V22`, `levLOverlayX100V22`, `levNOverlayQV22`, `levShortUsersCapNotionalV22`, burst memory, `levObservePriceV22`, …) and the ticket view of `lev_trade_post`: `levGuardOpenLimitsV22` (132 guard missing / 6-hour no-opens with the unlock slot / W1 round / L_eff after the fill's own price sample / n_eff), `levGuardMaxFillQV22` (LP-net size + short cap), `levGuardMaxPositionQV22` (leverage at an equity), `levGuardRefusalV22` (which 133 reason a fill hits, in the program's order). `GROWTH_FLAG_LEV_GUARD_V22` (growth flags bit 2).
- **Parity:** `fixtures/v22/lev-guard-limits-parity-02524b05.json`, generated by the program's own pure functions (copied verbatim from 02524b05 into a scratch crate; 3,900 seeded cases over every age band, report age, breaker / freeze / reference roll, burst decay): 0 mismatches. `test/growth-tiers-v22.test.ts` pins the pure growth_v19 math, so it opts out of the wrapper caps.

## 9.0.0-candidate: v2.2 DEATH F-3 DEX pin (percolator-prog #564, `fix/v22-f1-f3-wrapper` @ 4db44b69) - couples with prog #564; merge only when the RC2 wrapper ships

- **Changed (wire, account meta):** tag 123 `SetDepthSource` now requires the market WRITABLE (both ops; `expect_writable(market_ai)`). `ACCOUNTS_SET_DEPTH_SOURCE_V22[2]` is writable, so `buildSetDepthSourceIxV22` / `buildClearDepthSourceIxV22` follow. A read-only market is refused by the new wrapper.
- **Added:** `DEPTH_DEX_PINNED` (byte 44 bit 6), `depthDexPinned(byte)`, `isDexPinned(record)`, `depthPushModeAllowed(byte, mode | null)` (port of `depth_push_mode_allowed`: mode 1 on a pinned asset is refused whole with 129 `DepthSourceInvalid`, mark included; 35 B / mode 0 / mode 2 unchanged), `AssetGrowthV19.depthDexPinned`, and SEC-RC L-1 `depthTwLayoutOk(flags, window)`.
- **Changed (values):** `depthSourceByteOk` accepts bit 6 (0x40), as the wrapper's validator does at 4db44b69.
- Error 129 `DepthSourceInvalid` was already mapped; its comment now names the F-3 refusal. No new error code, no layout change.
- Fixture `test/fixtures/v22-f3-dex-pin-records.json`: four growth records produced by LiteSVM on the canonical .so (sha256 7bdadf4a...).

## 9.0.0-candidate: v2.2 contlev3, security review M-1 / M-2 (percolator-prog `feat/v22-continuous-leverage` @ 21b8ccfd)

- **Added:** `curvePosLag(lead, d, thresholds)`, `curveLagU64`, `KAPPA_LAG_TOP_MUL` (4): bit-exact ports of `curve_pos_lag` / `curve_lag_u64`. κ and λ_depth follow a LAGGING curve on the anchors `[T1, T2, T3, 4·T3]`: `t[0]` below T1, each step value reached at the NEXT anchor, so never looser than the round-2 step (N_cap <= the caf062bd base everywhere).
- **Changed (values):** `smoothDials` / `smoothDialsAndVenueL` read κ / λ_depth on the lagging curve (leverage stays on the continuous curve), so `growthCeilingView.dials`, `nCapG8Q` / `growthMatcherCapsG8` at the dials and `quoteMaxLeverage`'s capacity follow (e.g. $50k on the default config: κ 0.75, λ_depth 1x; was 1.0 / 1.5x). `growthCeilingView` caps the target under a draw / real ADL with the STEPPED `stressCapX100` at the combined tier again (M-2; e.g. a draw at $200k: 5x, 3198539a read 7.15x).
- **Removed:** `smoothDialsVenueLAndPos` (its Rust twin is gone; the stress cap no longer needs a curve position). `stressCapCurveX100` is kept `@deprecated` as the negative control.
- **Parity:** fixture regenerated at 21b8ccfd (17 threshold configs incl. 4·T3 exact / saturating by one / saturated; new lag columns on every curve row: 12,507 depths x 9 tables = 112,563 lag values; 5,100 stressed-target rows x 5 levels): 0 mismatches. Negative controls in-suite: 3198539a's leading κ / λ mismatches 55,460 / 112,563 lag values and 1,721 / 3,400 dial pairs; its continuous stress cap 1,798 / 10,200 draw / ADL target cells. Random differential `scripts/growth-curve-diff.ts` over 1,000,000 generator cases (`BIG=` mode, 40% within +-8 atoms of an anchor): 0 mismatches; the 3198539a maths mismatches 574,244.

## 9.0.0-candidate: v2.2 continuous stress cap (percolator-prog `feat/v22-continuous-leverage` @ 3198539a)

- **Added:** `stressCapCurveX100(stress, pos, table)` (the leverage curve read `s` segments down at the same fractional position; equal to the stepped cap at every anchor) and `smoothDialsVenueLAndPos` (dials + the signal / venue curve positions). Bit-exact ports of `stress_cap_curve_x100` / `smooth_dials_venue_l_and_pos`.
- **Changed (values):** `growthCeilingView` (so `quoteMaxLeverage`) caps the target under a draw / real ADL with the continuous cap at the signal position, as the gate does since 3198539a (e.g. a draw at $200k on the default table: 7.15x, the stepped cap read 5x). `stressCapX100` is kept as the reference step.
- **Parity:** the fixture is regenerated at 3198539a with two new sections (2,969 stress-cap rows x 5 levels incl. anchors +-1 and `CURVE_POS_FAIL`; 840 dial / position rows): 0 mismatches; the stepped cap mismatches 995 of 5,936 draw / ADL cells. Every e699d7da section (log2, curve, dials, venue cap) is byte-identical at 3198539a.

## 9.0.0-candidate: v2.2 continuous leverage / capacity curve (percolator-prog `feat/v22-continuous-leverage` @ e699d7da)

Mirrors `src/growth_v19.rs` at e699d7da BIT-EXACTLY (bigint): leverage, κ and λ_depth are ONE continuous curve of depth, log2-interpolated between the anchors `[T1/4, T1, T2, T3]`, equal to the tier table AT every anchor (e.g. 7.5x at $50k on the default 5x / 10x / 20x table, where the step read 5x and the round-3 ramp 5x). No IDL, wire or layout change; the VALUES the program reads changed, so every consumer that shows or uses the target / capacity must take this release.

- **Added:** `log2Q16` (Q.16: leading zeros + 16 floor-squarings), `curveAnchors`, `curvePos` / `CurvePos` / `CURVE_POS_FAIL`, `curveValue`, `curveU64`, `smoothDialsAndVenueL` (dials + the venue-only fall-only bound), `curveDepthForLeverageX100` (display: smallest depth where the bit-exact curve reaches a leverage), `LOG2_FRAC_BITS`, `CURVE_ANCHOR0_DIV`.
- **Changed (values):** `smoothDials` reads the curve (was `min` of 25% ramps); `venueDepthCapped` clamps an attested depth to the anchor `T_m` (was `T_{m+1} - 1`; same L_m cap); `growthCeilingView` / `quoteMaxLeverage` / `nCapG8Q` / `growthMatcherCapsG8` follow (`GrowthCeilingView.venueLX100` added; `NextUnlock.fullDepthUsd` is now the threshold itself).
- **Deprecated (kept only as the parity suite's negative control):** `tierRampU64`, `TIER_RAMP_DIV`. The program no longer has them.
- **Parity:** `test/growth-curve-parity.test.ts` against `test/fixtures/growth-curve-parity.json`, emitted by `scripts/growth-curve-parity` calling the wrapper's own functions: 3,771 log2 inputs, 8,969 depths x 9 tables over 14 threshold configs (every anchor +-1..3, T1/4, powers of two, saturated / non-increasing / T1 < 4), 2,800 (venue, book) dial pairs, 1,386 venue caps, 1,000 N_cap / matcher-cap compositions: 0 mismatches. The old ramp mirror mismatches 28,493 / 80,721 curve values and 1,179 / 2,800 dial pairs.

## 9.0.0-candidate: Position NFT layout v3 (S1-2 incarnation binding, percolator-nft 95dcece) - DO NOT MERGE before the S1-2 program fix is approved and merged

- `POSITION_NFT_STATE_LEN` 199 -> 239, `POSITION_NFT_VERSION` 2 -> 3. `parsePositionNftAccount` adds `portfolioMarketGroup` (bytes 199..231), `portfolioIdAtMint` (231..239, u64 LE) and `isLegacyV2`. A v2 (199 B) account still parses, as legacy with both fields `null`; it is never current. **Consumers must check `isLegacyV2` / `isNftCurrentForPortfolio`**: the parser now returns v2 successfully. After the S1-2 upgrade a legacy NFT cannot be burned or reconciled (the program rejects accounts under 239 B), so burn legacy NFTs with the OLD program before upgrading.
- New `isNftCurrentForPortfolio(nft, portfolio)` mirrors `verify_portfolio_incarnation`; `POSITION_NFT_LEGACY_V2_LEN`.
- NFT error 28 `StalePortfolioIncarnation`. No instruction, account-list or wrapper change. `specs/nft-parity.json` regenerated from 95dcece.

## 9.0.0-candidate: v2.2 wrapper controller round (R3.14, percolator-prog `feat/v22-growth-controller` @ 666df893)

Mirrors `src/growth_v19.rs` / `src/vault_lp_v18.rs` / the tag 94 and 99 handlers at 666df893 (security review F-1 fix A, F-2, F-3, F-8 included). **BREAKING for the round-2 growth helpers** (never published).

- **Growth record (`AssetGrowthV19`, market [672, 792)):** bytes 0..4 `volVarX100` and 4..8 `rentStamp64` replace `c_launch` ONLY when `flags` bit 0 (`GROWTH_FLAG_R3_LAYOUT`) is set; bit 1 (`GROWTH_FLAG_VOL_DATA`) = variance has data; `growthFlagsOk` (0x00 / 0x01 / 0x03). Bytes 30..34 / 34..38 / 118..120 are the time-weighted depth window (`depthTw: { curTokens, prevTokens, bucketP1 }`, `DEPTH_TW_ABSENT = u32::MAX`, bucket 0 = no history). Legacy (flags 0) records still decode, with `cLaunchAtoms` (deprecated) and "no volatility data". The dead `allocAlphaBps / allocBufferBps / cushionTargetBps / cushionShareBps` growth fields are REMOVED (always 0 before; now the window); `ASSET_GROWTH_FIELD_OFF` renames 0 / 4 / 30 / 34, `ASSET_GROWTH_LEGACY_FIELD_OFF` keeps the old names. Also decoded: `rentKinkBps`, `rentNCapQ`.
- **Depth (item 4):** `depthTwUpdate`, `depthTwMinAtoms`, `depthTwFull`, `depthTwWindowOk`, `depthTwBucketP1`, `depthTokensFloor`; `depthRateLimited(ever, lastGood, lastGoodSlot, riseSlot64, w, riseOk, slot, seed)` (BREAKING signature: first reading `min(w, seed/16)`, a real zero holds `lastGood` (D2), base is the sticky value, a rise needs a full bucket pair); `depthPushUpdate(.., unitAtoms = 1e6)` folds the window; `usableDepthE6(.., twMin?)`, `capDepthE6(.., twMin?)`.
- **Ramps (item 5):** `tierRampU64`, `venueDepthCapped`, `smoothDials`, `KAPPA_TABLE_BPS`, `LAMBDA_DEPTH_TABLE_BPS`, `depthCapQKappa`; `nCapG8Q` / `growthMatcherCapsG8` take optional `dials`.
- **Volatility (item 6):** `volSampleX100`, `volUpdateX100`, `isqrtCeil` (F-8: `isqrtCeil(2) == 2`), `sigmaHBps`, `lVolX100`, `lSignalWithVol`, `growthLVolX100` (`H = 2 * band_max_epoch_slots`; no data -> launch).
- **Stress (item 3) and the ceiling:** `STRESS_*`, `realAdl`, `stressLevel`, `stressCapX100`; `targetCeilingX100(grad, stress, launch, tier, signal, stressCap?)`, `ratchetCeilingX100(.., stress, ..)`, `graduationRatchet` / `graduationFallOnly` (`c_launch` snapshot removed; `stress` replaces `forceDown`, a boolean is still accepted as the h-lock). In force = `min(stored, live target)`: down at once.
- **Rent / bind (item 7):** `rentSnapshotSmooth`, `rentStamp64Of`, `RENT_SNAPSHOT_FALL_SLOTS`, `bandMinLegFitsDepth`.
- **View / quote:** `growthCeilingView(g, band, now, cM, stress, vol?)` returns `stress`, `stressCapX100`, `dials`, `lVolX100`, `lSignalX100`, `volInputsMissing` (fails closed to launch), `venueDepthE6`, `depthTwMinE6`; `NextUnlock.fullDepthUsd` (end of the ramp). `quoteMaxLeverage` `v22` input takes `drawOutstanding`, `modeLong / modeShort`, `vol: { liquidationFeeBps, bandMaxEpochSlots }`.
- **Tag 94:** `buildInitVaultLpIxP3` appends the optional `[11]` `["vault_lp_ext", market]` (w) BY DEFAULT (`ACCOUNTS_INIT_VAULT_LP_WITH_EXT_P3`, 12 accounts; `opts.withVaultLpExt: false` for 11; `opts.data` for the V19 / tiers forms).
- **Earn:** `F3_PROVEN_P2B = false`, `ALLOC_ALPHA_MAX_UNPROVEN_BPS_P2B = 5000`, `ALLOC_ALPHA_MAX_BAND_BPS_P2B = 7000`, `allocAlphaMaxBpsP2b`, `allocAlphaInForceBpsP2b`, `CUSHION_TARGET_DEFAULT_BPS_P2B = 2000`, `CUSHION_SHARE_DEFAULT_BPS_P2B = 5000`. `encodeSetVaultLpRiskV19P2b` CLAMPS alpha to 5000. **Fixed:** `decodeVaultLpExtV19` / `vaultLpAllocLimitP2b` accepted only alpha <= 5000 although the v2.2 validator's ceiling is the band maximum (7000); a band record with 5001..7000 now decodes (`allocAlphaInForceBps` = 5000).

## 9.0.0-candidate: stake close-out split (R3.3, stake 3e39e14)

- **Added:** `closeoutCreatorShare`, `closeoutSplit` (exact mirrors of `math::closeout_creator_share` / `closeout_split`: the creator gets back at most the seed recorded at bind, the rest goes to the stakers, or is unclaimed when there are no real stakers). `StakePoolV5` gains `creatorSeedAtoms` (u56 at 457, valid iff byte 333 bit 0, else `null`), `unclaimedAtoms` (281..288 + 334, full u64) and `creatorTotalForwardedAtoms` (448 + 464); `s2BacklogOwedAtoms` is informational. Tag 19 keeps the pool account writable (read-only is stake error 16); tag 29 docs: always pass the creator ATA. There was no "creator takes all" helper in the SDK to remove.

## 9.0.0-candidate: v2.2 growth round 2 (2026-10-14, R2.1)

Mirrors percolator-prog `feat/v22-growth-tiers` and `feat/v22-growth-dex-depth` @ e2c93138. **BREAKING for the round-1 growth helpers** (never published): `depthTier`, `lDepthX100`, `capitalDoublings`, `nCapQWithDepth` are removed; `growthTargetCeilingX100` is replaced by `targetCeilingX100(graduation, forceDown, lLaunch, lTier, L_table(tier))` (the capital-doublings term is gone: the book tier is the capital term); `NextUnlock` kinds are now `depth | backing | both | ratchet | none`; `AssetGrowthV19.depthSource` is the masked source (0-2) with new `depthEver`, `depthPrevReal`, `attestedMaxTier`, `depthLastGoodE6/Slot`, `tierThresholdUsd`, `tierLeverageX100`; `growthCeilingView(.., cM: bigint | null, ..)` returns venue / book tier, thresholds, table, cap depth, `nextUnlock` and `nextTierUnlock`.

- **Added:** pure mirrors `freshDepthE6`, `depthPushUpdate`, `stickyDepthE6`, `capDepthE6` (W-M1: the depth cap never switches off once a reading was seen; a real 0 reading caps at 0 at once), `tierThresholdsE6`, `venueTier`, `bookDepthE6`, `bookTier`, `combinedTier`, `tierLeverage`, `lTableX100`, `tierConfigOk`, `nCapG8Q`, `growthMatcherCapsG8`, `targetCeilingX100`, `ceilingInForceX100`, `ratchetCeilingX100`, `graduationRatchet`, `graduationFallOnly`.
- **Added:** `validateTierConfig` (client-side bounds, calm messages), `encodeInitVaultLpV22Tiers` (tag 94 + 18-byte tier block), `encodeSetAssetRiskLimitsV22Tiers` (tag 93 + 27-byte trailer incl. `attested_max_tier`).
- **Added:** `abi/v22-depth-source`: tag 123 `SetDepthSource` (+ clear), PDA `["depth_src", market]`, `decodeDepthSourceV22` (kind 16), PushAuthMark mode 2 (`buildPushAuthMarkDexIxV22`, `encodePushAuthMark` accepts `{ mode: 2, depthE6: 0 }`), exact `plus2PctDepthE6` / `reserveValueE6`.
- **Added:** errors 129 `DepthSourceInvalid`, 130 `GrowthTierConfigInvalid` (every table incl. `wrapper-errors.json`).

### Round 2 review follow-up (mirrors percolator-prog `feat/v22-growth-tiers` @ aa55dfde)

- **R2-M1:** usable depth = `min(fresh, rate-limited last_good)`; `depthRateLimited`, `usableDepthE6`, `depthEpoch`; `depthPushUpdate(.., seedE6)` (new 5th argument, `seed = T1 - 1` atoms); `DepthState.riseEpoch`; record byte 114 (u32 LE) decodes as `depthRiseEpoch`. `capDepthE6` / the view / `quoteMaxLeverage` read the usable depth. `NextUnlock` gains `depthRateLimited`, `depthEtaSlots`, `depthEtaMinutes` (the pool depth is there but the hourly doubling limit holds the usable depth back).
- **R2-L1:** `rentSnapshotNCapQ` (a depth cap of 0 is the maximum rent).
- **R2-L2:** tier thresholds are WHOLE COLLATERAL TOKENS scaled by the mint decimals (record byte 46 = decimals + 1, decoded as `collateralDecimals`); `tierThresholdsE6(stored, decimals = 6)`, `wholeTokenAtoms`, `collateralDecimalsOf`; `validateTierConfig({ collateral: { decimals, usdLike, symbol } })` says "$" only on 6-decimal USD-like collateral, else "tokens" / the symbol. `NextUnlock.depthUsd/backingUsd/thresholdUsd` are token amounts.
- **D-L1 / D-L2 (wrapper 17536158):** growth / band markets refuse collateral with more than 12 decimals (`GROWTH_MAX_COLLATERAL_DECIMALS = 12`, `growthCollateralDecimalsOk`, `encodeInitMarketV19(.., collateralDecimals?)` throws, `validateTierConfig` issue `collateral-decimals`); a saturated threshold is never met (`depthTierFor`); a depth rise needs >= 9,000 slots since the LAST RISE: bytes 114..118 are now the last-rise slot in 64-slot units (`depthRiseSlot64`, `depthRiseStamp`, `depthRiseWindowOpen`; `depthRateLimited` / `DepthState` take `riseSlot64`; `depthEpoch` and `riseEpoch` are removed); the rate-limit ETA follows the real window.
- `test/fixtures/wrapper-errors.json` is now generated by `gen.py` from the merged crate at aa55dfde (131 variants, identical to the earlier hand edit).

## 9.0.0-candidate: QA fixes (2026-10-14, EARN-10 / STALE-4 / FUND-2..5 / error copy)

- **Fixed (EARN-10):** `buildVaultLpAllocateIxP2b(m, cranker, amount, { bondTranche: true })` appends the `["bond_tranche", market]` account at `[9]`. The deployed wrapper requires it once the registry bond flag (byte 162) is set (`load_bond_tranche_if_flagged`, `v16_program.rs:38020`) and otherwise fails with NotEnoughAccountKeys. New `ACCOUNTS_VAULT_LP_ALLOCATE_BOND_P2B` (10 entries), `isLpVaultRegistryBondP2b`, `LP_VAULT_REGISTRY_BOND_FLAG_OFF_P2B`. Default (no option) is unchanged: 9 accounts.
- **Fixed (STALE-4 / E-19c):** tag 39 ignores the instruction's `now_slot` (it reads the Clock); a zero or past value returns 27 (OracleStale), not 19. `staleResolveStatusV22(data, clusterSlot, wireNowSlot?)` now documents that its slot is the CLUSTER slot and reports `evaluatedAtSlot`, `wireNowSlot`, `wireNowSlotIgnored`. 19 is reachable only when the cluster clock is behind the market's recorded slot; new `getContextualErrorHint(19, { action: "resolve" })`.
- **Added (FUND-2..5):** `abi/v22-funding`: `decodeMarketFundingV22` (per asset K/F indices, premium + skew + applied rate, payer, `max_abs_funding_e9_per_slot`), `premiumFundingRateE9V22`, `skewFundingRateE9V22`, `combineFundingRateE9V22`, `fundingRatePercentPerDayV22`, `impliedFundingRateE9V22`. Positive rate = longs pay shorts. Pinned on real devnet market bytes.
- **Changed (error copy):** plain user text for wrapper 28, 29, 93 and stake 29 (developer detail moved to source comments); 104 keeps the single P-4 string. `test/stake-dead-lp.test.ts` now pins the new stake 29 wording.

## 9.0.0-candidate: QA fixes (2026-10-11, Q-1 / Q-2 / Q-5 / P-2)

- **BREAKING (devnet defaults):** `PROGRAM_IDS.devnet`, `PROGRAM_IDS_V17`, `STAKE_PROGRAM_IDS.devnet`, the NFT default and `CANONICAL_VAULT_LP_MATCHER_PROGRAM_DEVNET_P3` now resolve to the deployed v2.2 fresh devnet set (`PROGRAM_IDS_DEVNET_V22`: wrapper `6kpg2wi7…`, stake `7JrgAUHi…`, nft `27LWmR72…`, matcher `AsHvEJ8z…`). The v2.1 RC ids were never deployed and are dropped from the defaults and the env allowlists. `NFT_PROGRAM_IDS` added; `NFT_PROGRAM_ID=27LWmR72…` no longer needs the override opt-in.
- **Changed:** `parseErrorFromLogs(logs, opts?)` attributes the error to the failing program (`program`, `programId`) and uses that program's table: stake (`STAKE_ERRORS` + `STAKE_ERRORS_V5`, names in `STAKE_ERROR_NAMES`), nft (`NFT_ERRORS`), matcher (`MATCHER_V2_ERRORS`), SPL Token (`SPL_TOKEN_ERRORS`). Stake 28/29/33/41 used to decode as wrapper names. Unknown programs keep the legacy wrapper decoding (`program: "unknown"`). `opts.programIds` and `opts.context` are new; `getContextualErrorHint` added.
- **Changed:** wrapper 9 and 19 hints. 9 names the trade causes (fee cap below base + matcher fee or above the maximum, limit price missed, 5th position); 19 no longer claims a stale mark and, with `{ action: "withdraw", openLegs > 0 }`, says to close positions first.
- **Added:** `computeTradeFeeBpsToSignV22`, `readTradeFeeInputsV22`, `matcherFeeWorstCaseBpsV22` (fee to sign = base + matcher fee + margin, bounded by `max_trading_fee_bps`; verified against wrapper RC 6c078a0e `handle_trade_cpi` and matcher 2b08537a `v2::requested_fee_bps`).
- **Added (Q-7):** `buildMultiAssetTradeIxsV22`, `refineMultiAssetTradePlanV22`, `buildRefreshCrankIxV22` (multi-asset market, >= 3 legs: refresh LP / taker / LP then trade, 1.4M CU); error context `healthCheckStale` for 19; `staleResolveErrorContextV22`, `staleSlotsRemaining` context for 27 on tag 39.
- **Added:** tag 39 `encodeResolveStalePermissionless` (alias `…V22`), `ACCOUNTS_RESOLVE_STALE_PERMISSIONLESS_V22`, `buildResolveStalePermissionlessIxV22`, `staleResolveStatusV22`.

## 9.0.0-candidate: BREAKING

- **`ACCOUNTS_CREATE_LP_VAULT` (tag 74) is now SEVEN entries** (the market's collateral mint at `[6]`, wrapper #545); 8.x exported six. A v2.2 wrapper refuses the six-account form (`NotEnoughAccountKeys`), the deployed v2.1 wrapper takes six. v2.1 consumers must switch to the new **`ACCOUNTS_CREATE_LP_VAULT_V21`** (the six entries) or keep their own list; `ACCOUNTS_CREATE_LP_VAULT_V22` is the same seven as `ACCOUNTS_CREATE_LP_VAULT`. Instruction data is unchanged.
- Added: `abi/v22-fill-events` (FILL / REDUCE / MOVE decoders, strict log attribution), `abi/v22-lp-share` + `solana/v22-lp-share` (tag 122 builder, share-token identity, Metaplex record reader), `WRAPPER_MAX_PORTFOLIO_ASSETS_V22` / `BATCH_MAX_LEGS_V22` (= 4) and `assertBatchLegsV22`.

## 9.0.0-candidate (v2.2 SDK layer, draft)

- Added (additive; v1 and v2.1 paths unchanged): `abi/layout` (VERSION-keyed `LAYOUT_V21` / `LAYOUT_V22` rows, VERSION + engine-discriminator guard, typed `UnknownLayoutError`), `abi/v22-wire` (tags 0 merged trailer, 76, 77, 106-112, 116-119 encoders, account lists, tails), `abi/v22-state` (BondTranche, BondPosition, InsuranceUnits 192 B, G9 allowlist, 112/128 B redemption), `abi/v22-math` (bond / rescue / G9 / band / lot / redemption math), `abi/v22-stake` (stake v5 wire, StakePool v5, errors 33-45), `solana/v22` (builders, compute presets, Earn exit planner, atomic launch bundle, exact-length portfolio createAccount).
- Added (follow-up): `abi/v22-band` (band / rent state decoders, rent-rate math, favourable-close rule with the floor-stuck exemption), `abi/v22-lot` (one lot conversion, sizes never round up), full ordered launch bundle (74, creates, 94, 107, Earn seeds with the bound tail), `ACCOUNT_TAILS_V22`, 78 / 97 builders; discovery and `isV17Account` / `isV17MarketAccount` accept every known VERSION and skip unknown ones with a warning.
- Changed: market and portfolio decoders now refuse unknown VERSIONs / discriminators with `UnknownLayoutError`; error table gains 104-119, 123, 124.

# Changelog

All notable changes to `@percolator/sdk` are documented here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning follows [Semantic Versioning](https://semver.org/).

---

## [Unreleased] — Solana v1 transactions (SIMD-0385 / SIMD-0296) — DRAFT, stacked on #400; do not publish

Additive. New `src/runtime/txv1.ts` (exported from the package root):
- `compileV1Message` / `signV1Message` / `v1TransactionSignature`: v1 encoder (web3.js 1.x can only deserialize v1; its `MessageV1.serialize()` throws). Budget goes in the config mask (CU, loaded-accounts-data-size, heap, TOTAL-lamports priority fee); ComputeBudget ixs are rejected because v1 ignores them. Cross-checked against web3.js 1.99 and @solana/kit 8.4 decoders and Agave `simulateTransaction` on devnet and mainnet.
- `packInstructionGroups` (exact-size, order-preserving, 4,096 B / 64 accounts / 64 ix / CU aware), `measureTxBytes` (legacy / v0 / v1).
- `detectTxV1Support` (feature-gate account, cached, read-only), `parseTxV1Mode` (`TX_V1=auto|on|off`), `resolveTxFormat`, `isTxV1FormatRejection`, `sendGroupsAdaptive` (v1 when supported, repack + fall back on a FORMAT rejection only; `on` fails closed).
- `simulateV1` / `sendV1` (via the Connection's own transport / `sendRawTransaction`), `walletSupportsV1`, `priorityFeeLamportsFromMicroPerCu`.
- Security review hardening: `MAX_PRIORITY_FEE_LAMPORTS` (0.01 SOL) ceiling in the encoder with explicit `maxPriorityFeeLamports` override, NaN/fractional price refused; programs may not be the payer or a writable/signer account; `isTxV1FormatRejection` classifies by JSON-RPC code only (`V1RpcError.code`, -32602 / -32015), never by message text; `wrapperV1Budget` (the heap bit is explicit, doc corrected).

Changed: `@solana/web3.js` `^1.99.0` (first 1.x that can DECODE v1; 1.98.4 `getTransaction` throws on a v1 tx even with `maxSupportedTransactionVersion: 1`) and `simulateOrSend` reads with `maxSupportedTransactionVersion: 1`. Adds `@noble/curves` (already a web3.js dependency) for ed25519 signing.

---

## [Unreleased] — P2b Earn as counterparty (DRAFT, stacked on growth-v19 + P2b lock exits; do not publish)

Client support for wrapper `dcccrypto/percolator-prog#526` (`d9e3e2d7`, stacked on #525 `a642a20b` and
the `integration/p2b-merged` chain `48d9d4ac`), engine `feat/p2b-lock-exits` (`1c053113`). Every offset
and encoder is round-tripped through the REAL crate (`scripts/p2b-parity/`, fixture
`test/fixtures/p2b-parity.json`). New `src/abi/p2b-earn.ts` and `src/solana/p2b-earn.ts`:

- Tag 103 `VaultLpAllocate {amount u128}` (`encodeVaultLpAllocateP2b`, `buildVaultLpAllocateIxP2b`; 9 accounts;
  pass `U128_MAX_P2B` and the program clamps). Tag 99 dials trailer (`encodeSetVaultLpRiskV19P2b`, 81 B;
  `buildSetVaultLpRiskV19IxP2b`, 6 accounts, upgrade authority WRITABLE).
- `VaultLpExtV19` decoder (`decodeVaultLpExtV19`, 128 B body, kind 10, PDA `["vault_lp_ext", market]`
  `deriveVaultLpExtP2b`, `fetchVaultLpExtP2b`, `isLpVaultRegistryExtP2b` = registry byte 161).
- Ext account lists: tag 98 `[8]`, tag 97 `[11]`, bound tag 78 `[7]` ext + `[8]` LP. `VaultLpMarketP3.vaultLpExt`
  (builders 97/98 and `planResolvedVaultLpExitP3`), `BoundVaultLpTailOptsP3.vaultLpExt`, `withCrankFeesBoundTailP2b`.
- Tag 77 on a Live NON-bound vault needs `[12]` = the redeemer as a SIGNER: `buildExecuteRedemptionIxNonBoundP2b`
  (signer by default); `buildExecuteRedemptionIxP3` gains `{ redeemerSigns }` (bound exits do not need it).
- Errors 100 `VaultLpAllocateRefused`, 101 `VaultLpCapacityLocked`, 102 `VaultLpCreatorFeeVesting`,
  103 `VaultLpSeniorCapitalHalt` ("This side is paused while the market's first-loss capital is rebuilt; closing is
  always allowed"). `test/fixtures/wrapper-errors.json` REGENERATED with `scripts/wrapper-errors/gen.py` (107 variants, prog `d9e3e2d7`).
- Q2 senior floor: `p2b_senior_floor_code` at `AssetRiskLimitsV17` record bytes 42..44 (`decodeSeniorFloorRecordP2b`,
  `seniorFloorDecodeP2b` / `seniorFloorEncodeP2b`, `seniorCapitalHaltP2b`). `AssetVaultLpP3` gains `p2bFlags` /
  `creatorFeeVesting` (record byte 91). **Fix:** `decodeAssetVaultLpRecordP3` used to THROW on a record whose
  `p2b_flags` is non-zero, i.e. on every market in a cushion-below-target state.
- Pricing: entry at PAR, exit at E3 (`nonboundVaultPricingP2b`, `entryVsExitP2b`, `potPhysicalNetAtomsP2b`,
  `nonboundPotAvailableE3P2b`, `nonboundPotEntryAvailableP2b`, `lpSharesForDepositP2b`, `lpAtomsForRedemptionP2b`); `parMinusE3Atoms`
  is the R3-M1 quantity to alert on. Ports of `vault_lp_v18` allocation / cushion rules (`vaultLpAllocLimitP2b`, ...).
- R3-M1 monitor input: `decodeBackingDomainLedgerP2b`, `readPotEngineRecordsP2b` (source credit + bucket of one pot), `nonboundVaultPricingFromAccountsP2b` (raw accounts -> entry NAV, exit NAV, par - E3 gap), rustc-pinned offsets.
- `specs/wrapper-tags.json` regenerated from `sdk_parity_fixtures` (it stopped at tag 92): tags 93..105 are now gated.

Deploy coupling (wrapper review I-3): the program, SDK and keeper ship together, at the v2.1 re-seed only.

### Breaking — v2.1 fresh devnet program IDs (mode ii; programs NOT yet deployed at this commit)

Devnet defaults move to the v2.1 fresh-ID set. Mainnet ids are unchanged. No wire/ABI change.

| program | v2.1 default (`PROGRAM_IDS.devnet` / `PROGRAM_IDS_V17`) | v1 / close-only (`PROGRAM_IDS_DEVNET_V1`) |
|---|---|---|
| wrapper | `5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe` | `ETDLAdiAyWnEUngspYczTXUceT6X8f92eZQvr8nmSkWB` |
| stake/vault | `A6DVNubvzMMETQinK6bipekkaTTrkUu2RMw2kBoJrdkE` | `VmpVUArRnVkrjaPXQ2qaqCQa3ZrZFgsz7rjeALitF5w` |
| nft | `DWUNq2iYh6Sdgdv3qv7aWJNJGhoK25FqyQrqDUrDD9zs` | `EMYT15LZWaP7Mmmm245kQPbrTyVjG16yZiU9kfNTF3GZ` |
| matcher | `DfTxJUT5BbERs1tR33dP82kaUJ1NLymRxXErXAYXcDam` | `EDKKgRaVHna6FCxiY1kgMzegD9rpaN1nwJNSzAzeBUBX` |

- `getProgramId("devnet")`, `PROGRAM_ID_V17`, `STAKE_PROGRAM_IDS.devnet` / `STAKE_PROGRAM_ID`, `NFT_PROGRAM_ID` and
  `CANONICAL_VAULT_LP_MATCHER_PROGRAM_DEVNET_P3` (= percolator-prog `431f6807`'s devnet constant) resolve to v2.1.
- NEW export `PROGRAM_IDS_DEVNET_V1` (`percolator`, `matcher`, `nft`, `vault`): the ETDLAdi world stays live as
  "v1 / close-only" so users can exit. Nothing defaults to it; pass its ids explicitly (`programId`,
  `matcherProgram`, `stakeProgram`) to read or close a v1 market. Its ids are accepted by the `PROGRAM_ID`,
  `MATCHER_PROGRAM_ID`, `STAKE_PROGRAM_ID` and `NFT_PROGRAM_ID` env-override allowlists.

## [Unreleased] — growth-v19 support (DRAFT; needs a version-bump decision, probably 9.0.0; do not publish)

Additive client support for wrapper `dcccrypto/percolator-prog#524` (`e8e5f399`) and matcher
`dcccrypto/percolator-match#33`. New module `src/abi/growth-v19.ts`: `AssetGrowthV19` decoder (120 B at
asset slot + 672), bigint mirror of `growth_v19.rs` (`imrBpsForLeverageX100`, `ceilingImrBps`, `nCapQ`,
`dynImrBps`, `utilizationBps`, ...), `quoteMaxLeverage`, tag 0 / 93 / 94 growth trailer encoders, matcher
call-ext v2/v3 encoders; errors 92 GrowthLeverageExceeded, 93 GrowthCapacityFull, 94 GrowthInvalidConfig.

**Re-verification sync (N-1, BREAKING for `quoteMaxLeverage` callers).** The wrapper now measures
growth capacity on the USERS' open interest per side (`OI_eff(side)` minus the vault LP's own leg),
caps BOTH sides at `N_cap`, and admits growth opens only against the asset's BOUND P3 vault LP.
- `QuoteMaxLeverageInput` gains REQUIRED `assetBound`, `oiEffLongQ`, `oiEffShortQ`; `utilizationBps`
  and `headroomQ` are per side on users OI; the thin side can be `closed: "capacity-full"`; new
  closed reason `"not-bound"`. New helper `usersSideOiQ` (port of `users_side_oi_q`).
- `MaxLeverageQuote.reduceOnlyAlwaysAllowed` is RENAMED `reduceOnlyCapacityExempt` (closes are
  exempt from growth CAPACITY, not from the engine's own IM on the LP, and a NoCpi close into an
  opener is refused as a whole).
- Errors 96 `GrowthBatchTooManyLegs` (was the generic InvalidInstruction) and 97
  `GrowthRequiresBoundVaultLp`; map regenerated with `scripts/wrapper-errors/gen.py` (98 codes).

**Round-3 sync (N-2 utilisation fee, wrapper 9cc6d281).** Opens into a side above its utilisation
kink pay `ceil(max * (u - u_k) / (1 - u_k))` bps of the opening notional to the vault LP (default
max 500 bps at u = 1); closes never pay it.
- `AssetGrowthV19.utilFeeMaxBps` (offset 40; 0 = `GROWTH_UTIL_FEE_DEFAULT_BPS`).
- `utilisationFeeBps`, `utilFeeMaxEffectiveBps`, `openingPartQ`, and `previewGrowthOpenFee(input,
  takerEffQ, sizeQ, tradeFeeBaseBps)` -> the exact fee rate charged, the fee_bps to sign (ex the
  matcher's request) and whether a batch leg is allowed. `MaxLeverageQuote.utilisationFeeBps` is
  the rate at the side's current utilisation.
- `encodeSetAssetRiskLimitsV19(asset, lambda, kink, utilFeeMaxBps?)`: the 52-byte form sets the
  dial (tighten-only 500..2000).
- Errors 98 `GrowthUtilisationFeeNotCovered`, 99 `GrowthUtilisationFeeRequiresTradeCpi`; map
  regenerated (100 codes).

---

## [8.0.1] — unreleased (do not `npm publish` without explicit human go)

Client-side prep for the devnet wrapper upgrade to percolator-prog **`7a3ac04c`**
(`fix/matcher-inventory-sync`: matcher inventory sync `f01b490a`/`1b620da6` + non-bound NAV floor
`fdf07759`) on the SAME program id `ETDLAdi…`, together with matcher `EDKKgRaV…` → percolator-match
`b5b419da`. Additive only; safe to use before and after the upgrade (the live wrapper never raises 91).

### Added

- **Error 91 `LpVaultTargetPotImpaired`** (appended; no existing code shifts): non-bound Earn
  deposits paused. 7a3ac04c refuses a tag 75 into a pot whose net impairment (cumulative loss −
  recovery) exceeds its principal; the H-1 successor required by the 2026-10-03 security review
  reuses the same code for EITHER pot over-impaired or a collapsed share price
  (`nav * 1000 < total_shares`). The map is regenerated from rustc at `7a3ac04c`
  (`scripts/wrapper-errors/gen.py`, 92 codes; 0–90 identical). Error 90
  `VaultLpBindRequiresFlatAsset` was already mapped in 8.0.0 (this branch); `main` (5.0.0) predates both.

### Unchanged (verified by diffing `7a3ac04c` against the deployed `553d76f0`)

- No instruction tag, instruction data, account list, account layout or return-data change. The
  only wire change is the wrapper→matcher CPI (tag-0 call 67 → 83 bytes, ext v2 = 40 bytes; batch
  tag 3 `18 + 26n + 40n`), which the WRAPPER builds; clients send TradeCpi (10) / BatchTradeCpi (67)
  exactly as before. The matcher context layout is unchanged (`inventory_base` is overwritten with
  the LP's real engine position on each v2 fill). `MATCHER_CALL_EXT_*` (v1, parity) stay as they are.

## [8.0.0] — unreleased (do not `npm publish` without explicit human go)

v18.3 fresh-ID relaunch. The devnet wrapper moves to a new program address.

**Relaunch programs (scope set 2026-09-30):**
- Wrapper: the combined **P1 + P3** FINAL head, percolator-prog **`ede691b6`** (P3 candidate FINAL: the `4b1a5d30` batch, plus the cross-pot 77 `221cf006`, resolved-lock fixes A–D `dfa4559b`/`8f2b4ccf`, and worse-of 75/77 pricing `ede691b6`; engine `35ddd692`). It supersedes `4b1a5d30` / `39b138c8` / `d119eebd` / `58e379f1` / `424fe7e4` / `ee29b5ac` / `b2b2559e` / `07a1d0eb`. `d119eebd` changes the P3 loss rule: losses go to the junior first, then Earn seniors pro rata, and winners are paid in full while senior backing remains (errors 87/88; wrapper-only, VERSION 18 and account sizes unchanged). Earlier: `b2b2559e` removed tag-94 path B; `07a1d0eb` added the tag-94 auto-pin, the Resolved fee harvest and C-4(b); `58e379f1` adds F-10 (the batch call extension), the F-14 family (seniors first, floored NAV) and F14-Q2 (single-asset vault markets, error 86). The `.so` sha256 depends on the build path, so no single hash is quoted here; see the deployments ledger for the deployed build.
- Stake: the **F-9** head, percolator-stake `d13b5a9`, plus the fresh-ID bump.

Everything below that targets P1 (tag 93, errors 66–71), P3 (tags 94–102, errors 72–88) or the
F-9 stake (tags 29/30, errors 30–32) targets those relaunch programs. **Only the matcher v2 (P2)
surface targets instructions that are not on the relaunch programs yet**, unless P2
(percolator-match#30) ships with it. The v18.2 wire (`6377376a`) is a subset: none of the
v18.2 instructions or account layouts changed.

### Breaking

- **Default devnet wrapper id is now `ETDLAdiAyWnEUngspYczTXUceT6X8f92eZQvr8nmSkWB`**
  (`PROGRAM_IDS.devnet.percolator`, `PROGRAM_IDS_V17.percolator`, `PROGRAM_ID_V17`,
  `getProgramId()` / `getProgramId("devnet")`). The previous wrapper
  `GnwdeQrAh4qzChJeVLrM21CXXWC1akjLH3DiijwzEEYZ` is ABANDONED; markets, portfolios
  and PDAs under it are not visible to this SDK. It is also no longer in the
  `PROGRAM_ID` env-override allowlist (override to it throws unless
  `PERCOLATOR_SDK_ALLOW_PROGRAM_OVERRIDE=1`). Major bump on purpose: consumers pinned
  to `^7` do not pick up the new id on a fresh install, so the repoint has to be an
  explicit `^8` bump done with the cutover. Rollback = pin `7.0.0`.
- Stake/vault (`GCHhcgw…`), nft (`CNGBPZR…`) and matcher (`4seJWjv3…`) ids are
  unchanged; stake and nft are upgraded in place to trust `ETDLAdi…`.

### Changed (relaunch wrapper `5e4c15ff`, security LOW on top of 5544302a, 2026-10-01)

- Re-pinned to `5e4c15ff` (the 101 claim-payout recycle is capped). Error map (91 codes), P3 wire, layout and pricing are identical (the rustc oracles were re-run). No SDK surface change.

### Changed (relaunch wrapper `5544302a`, DEPLOYED to devnet ETDLAdi 2026-10-01, sha256 `0186c63a…`)

- Re-pinned to `5544302a` (class-(b) resolved haircut fix). Error map (91 codes), P3 wire, layout and pricing are unchanged (the rustc oracles were re-run).
- **Resolved-receipt revisit sweep** (un-paused with the builder's revised rule at 5e4c15ff):
  - `decodeResolvedPayoutReceiptP3`: account offset 9369, 66 B, rustc-pinned.
  - `buildClaimResolvedPayoutTopupIxP3`: tag 46.
  - `buildCloseResolvedUnsignedIxP3`: tag 30, used as the fallback.
  - `listOpenResolvedReceiptsP3`.
  - `planResolvedReceiptRevisitP3`: per open receipt, 46 first and a repeat CloseResolved as the fallback.
  - **Usage:**
    - After the claimants' closes and after the vault LP's 101 settles, REPEAT rounds, re-listing each time, until no receipt is present && !finalized. Dilution comes from any claimant whose pot-backed claim is still unreceipted.
    - Only then close the portfolios (tag 8) and run the seniors' 77. An open receipt blocks terminal-flat, and 77 then fails with 21.
    - The vault LP is excluded (it settles via 101). NFT-escrowed owners are returned in `needsHolder`.

### Changed (relaunch wrapper `592286b4`, DEPLOYED to devnet ETDLAdi 2026-09-30, sha256 `7f34f9d8…`)

- Re-pinned to percolator-prog `592286b4`: wrapper pins for the fresh stake/matcher, G-1, and tag 94 refusing a bind with open interest.
- **Error 90 `VaultLpBindRequiresFlatAsset`** is appended. The map is regenerated from rustc at 592286b4 (91 codes); no code shifted.
- P3 wire, layout and price offsets are identical (the parity oracle was re-run).

### Breaking (all-fresh relaunch IDs, decided 2026-09-30)

- **The devnet stake/vault, nft and matcher also move to NEW addresses**, so the old GnwdeQr world stays untouched:

  | Program | New address | Was |
  |---|---|---|
  | stake/vault | `VmpVUArRnVkrjaPXQ2qaqCQa3ZrZFgsz7rjeALitF5w` | `GCHhcgw…` |
  | nft | `EMYT15LZWaP7Mmmm245kQPbrTyVjG16yZiU9kfNTF3GZ` | `CNGBPZR…` |
  | matcher | `EDKKgRaVHna6FCxiY1kgMzegD9rpaN1nwJNSzAzeBUBX` | `4seJWjv3…` |

- The wrapper stays `ETDLAdi…`.
- Affected: `PROGRAM_IDS.devnet.matcher`, `PROGRAM_IDS_V17.{matcher,nft,vault}`, `STAKE_PROGRAM_IDS.devnet`, and `CANONICAL_VAULT_LP_MATCHER_PROGRAM_DEVNET_P3` (tag 94 auto-pin / 95).
- **Requires the wrapper head that pins the new stake/matcher**: 592a77e2 still compiles in `GCHhcgw…` and `4seJWjv3…`.
- To talk to any of the old addresses, pin 7.0.0.

### Changed (P3 candidate FINAL `592a77e2`: security fixes E-1/G-1/F-1, 2026-09-30)

- **E-1 (77 exit value), ported as `liveExitSeniorValueP3`** (= `vault_lp_v18::live_exit_senior_value`), and `boundVaultSeniorValueP3` routes Live through it.
  - The value is now ALWAYS taken at the worse-for-the-vault price, with no `nav ≥ C` shortcut.
  - A negative worse bound d cuts both the claim (C') and the value: `min(max(0, nav − d), C')`.
  - The pre-fix port overpaid, e.g. 800k instead of 700k. The program's own E-1 unit-test vectors are asserted in the SDK tests.
- G-1 and F-1 (cover scope, owned add-back) are program-internal, with no SDK surface.
- A new 1-byte wrapper flag sits at asset-slot offset 672 (`ASSET_VAULT_PREBIND_OI_OFF`). The SDK does not read or validate that region.
- Error map (90), P3 wire, layout and price offsets are identical (the rustc oracles were re-run).

### Added (compute guidance, 2026-09-30)

- **`RECOMMENDED_CU_P3`** gives each limit with headroom over the security review's measured worst case:

  | Instruction | Recommended | Worst case measured |
  |---|---|---|
  | TradeCpi | 600k | 405,386 |
  | CloseResolved | 300k | 204k |
  | 101 | 400k | 285k |
  | 78 | 120k | 63k |
  | keeper crank | 250k | 151k |

- The runtime's 200k default fails a vault-LP TradeCpi, so always set a limit.
- The JSDoc on the 101 builder and the resolved exit planner now says to loop the resolved close steps until final.

### Changed (P3 candidate FINAL `3245e861`, 2026-09-30)

- Re-pinned to percolator-prog `3245e861`, which is `f0b990e1` plus a fix: Resolved draw/cover is booked only at terminal-flat, counting stray pot backing (junior first).
- Error map (90), P3 wire, layout and price offsets are **identical** (the rustc oracles were re-run).
- The SDK surface and the pricing ports are unchanged.

### Changed (P3 candidate FINAL `f0b990e1`, 2026-09-30)

- Re-pinned to percolator-prog `f0b990e1`, which is `ede691b6` plus two fixes: stray terminal pot backing is absorbed by 78, and a resolved winner's claim is covered from the sibling pot.
- Error map (90 codes), P3 wire, account lists, layout and price offsets are **identical** (the rustc oracles were re-run).
- A Resolved 77 now also returns 84 while stray pot atoms remain, so bundle 78 first; the exit planner already does.
- The pricing ports are unchanged.

### Changed (P3 candidate FINAL `ede691b6`: worse-of Earn pricing, 2026-09-30)

- **New `vaultLpEquityLagBoundsP3`**, a port of `vault_lp_equity_lag_bounds_ro`.
  - It returns `{ worse, better }`: the vault LP's certified equity re-valued at the lagging `effective_price` vs the pending `raw_oracle_target_price`, per leg, with q = |basis_pos_q| and a ceil per side.
  - A flat LP gives conservative equity for both.
- **New `readAssetPricesP3`**, with `ASSET_STATE_RAW_ORACLE_TARGET_PRICE_OFF_P3` = **17** and `ASSET_STATE_EFFECTIVE_PRICE_OFF_P3` = 25 within `AssetStateV16Account`. Both are rustc `offset_of!`, pinned in the parity fixture; `asset` is at 0 in the engine slot.
- **BREAKING (unpublished 8.0.0 API), `boundVaultSeniorValueP3`:** takes `lpEquityWorse`. A 77 exit uses claim = `vaultLpSeniorPricingClaimP3(C, −worse, max(0, nav − C))` when worse < 0, and the LP value is capped at max(worse, 0).
- **BREAKING (unpublished 8.0.0 API), `boundVaultDepositQuoteP3`:** takes `seniorDrawOutstandingAtoms` + `lpEquityBetter`. While a draw is outstanding, a 75 entry adds `min(value above C at the better bound, outstanding)` to C_eff.
- **New `vaultLpSeniorPricingClaimP3`.**
- **Wire, accounts and error codes are unchanged** (the error map re-generated at `ede691b6` is identical, 90 codes).
- **Relaunch markets need a FRESH seed:** pre-existing pots count 0 in the new vault-owned counter.

### Added (P3 senior-lock fix `221cf006`, 2026-09-30)

- **`buildExecuteRedemptionIxP3`**: a fully assembled tag 77 for bound (P3) vaults, with the 13 base accounts plus the bound tail.
  - **Security condition:** both pot ledgers ([8] own, [11] sibling) are ALWAYS writable. `221cf006` tops the chosen pot up from its sibling only when both are writable, and a read-only one makes a senior larger than one pot fail with 88/21.
  - The vault LP [14] is writable.
  - Tested for both registry domains × both source pots, with the exact account order. Negative control: a read-only sibling fails.

### Changed (P3 batched FINAL `4b1a5d30`, 2026-09-30)

- **Error 89 `VaultLpPausedForSeniorDraw`** (appended; no code shifts; the full map is re-generated from rustc at `4b1a5d30`, 90 variants). It replaces the per-instruction halt codes:
  - the vault LP's risk-increasing fill (was 80);
  - 97 (was 76);
  - 98 (was 77, and is now also returned while a draw is pending);
  - 102 (was 83).
- 88 is now also returned on a Live bound 77 whose pot principal cannot fund the payout (was EngineCounterUnderflow).
- The 98 cap is taken on POST-maintenance-fee equity (`6cdd4d08`).
- Wire, accounts and layout are identical to `39b138c8`; the parity oracle was re-run at `4b1a5d30`.

### Changed (P3 senior draw FINAL `d119eebd` / `39b138c8`, 2026-09-30)

- **Errors 87 `VaultLpSeniorDrawRequired` and 88 `VaultLpRedeemNeedsRecall`** added to `PERCOLATOR_ERRORS` / `decodeError`.
  - 87: an undrawn vault-LP deficit must be drawn first. Crank the vault LP, or pass it writable to 75/77.
  - 88: a Live 75/77 needs value that sits in the vault LP's capital. Send VaultLpRecall (98) first.
- **`withBoundVaultLpTailP3` (75/77/78):**
  - the 75/77 vault-LP tail account is now **writable** by default, so a Live 75/77 runs the senior draw in-instruction (opt out with `{ lpReadOnly: true }`);
  - the two pot-ledger base slots (`BOUND_VAULT_LP_LEDGER_SLOTS_P3`: 75 → [7],[10]; 77 → [8],[11]; 78 → [3],[4]) are **forced writable**, because a pending draw is booked into both pots and read-only ledgers fail closed.
  - 97/98/101/102 already pass the vault LP and both ledgers writable (unchanged).
- New export `BoundVaultLpTailOptsP3`. The signature change is additive (optional 4th parameter).
- **`decodeVaultLpStateP3`**: the old `_reserved` tail now carries `seniorDrawnAtoms` (account offset 240) and `seniorDrawOutstandingAtoms` (256). Only `_padding` [232..240) must be zero.
  - **Fix:** the pre-`d119eebd` decoder required [232..272) to be zero, so it would have THROWN on every vault-LP state after the first senior draw.
- **New `decodeAssetVaultLpDrawP3(marketData, assetIndex)`** reads the 64-byte `AssetVaultLpDrawV18` at asset-slot offset 832 (`ASSET_VAULT_LP_DRAW_SLOT_OFF_P3` / `ASSET_VAULT_LP_DRAW_LEN_P3`): pending out per pot (even/odd), outstanding mirror, pending moved, and `hasPendingDraw`.
- **BREAKING (unpublished 8.0.0 API): `boundVaultNavFlooredP3` follows the B24 NAV rule.**
  - Per pot, available = `min(principal, held)`, where held = fresh_unliened + valid_liened (new `vaultPotHeldAtomsP3`).
  - The impairment counters are no longer used.
  - The 4th argument is now `{ own, sibling }` held atoms.
  - `vaultOwnedBackingAtomsP3` is removed, as the program removed `vault_owned_backing_atoms`.
- `boundVaultSeniorValueP3` is unchanged. It is only valid in Live with no undrawn deficit; the program refuses with 87 otherwise.
- `39b138c8` (D-P3-30): VaultLpRecall (98) is additionally capped at the vault LP's certified equity and is 0 while any draw is pending (refusal: `VaultLpRecallRefused`). There is no wire or account change.
- The parity fixture was regenerated from the real crate at `39b138c8`: tag 94–102 vectors identical, errors 86–88 added, and the new layout fields asserted by rustc `offset_of!`.

### Added (additive, 2026-09-30)

- **Matcher v2 (P2) client ABI** — `src/abi/matcher-v2.ts`, pinned byte-for-byte to
  percolator-match `feat/p2-matcher-v2@4a0f696` `sdk_parity_fixtures_v2`:
  tag 5 Configure with owner proof (`encodeMatcherConfigureBackingFeeCap`,
  `encodeMatcherConfigureSetParams`, `buildMatcherConfigureBackingFeeCapIx`,
  `buildMatcherConfigureSetParamsIx`, `matcherConfigureOwnerProofAccounts`), op 1
  SetParams (`encodeMatcherSetParams`, 105 B, `validateMatcherSetParams`,
  `defaultMatcherV2ConfigForKind2`), the 24-byte call extension at tag-0 bytes 43..67
  (`encodeMatcherCallExt` / `decodeMatcherCallExt`), MatcherReturn bits 22..31
  (`decodeMatcherRequestedFeeBps`, `MATCHER_RETURN_KNOWN_FLAGS_V2`), the ctx v2 marker
  (`isMatcherCtxV2`), and matcher errors 8002–8005 (`MATCHER_V2_ERRORS`). Tag 5 replaces
  the unreachable tag 4 (it needed a wrapper-delegate signature). **This targets instructions
  not on the relaunch programs yet:** the matcher `4seJWjv3@12bd671` is v1 unless P2 ships in the
  relaunch, so send tag 5 / the extension only to a v2 matcher. **On a P3 vault-owned LP, tag 5
  cannot be used at all**: owner-proof needs the LP owner to sign, and the vault LP's owner is
  the LP-vault registry PDA, which nothing can sign for. Its matcher params go through wrapper
  tag 95 only.
  `MATCHER_RETURN_KNOWN_FLAGS` is unchanged (it mirrors the deployed wrapper).
- **Tag 44 reduce-only exit** — `buildRebalanceReduceIx`, `planReduceOnlyExit`,
  `ACCOUNTS_REBALANCE_REDUCE` (`[owner signer, market w, portfolio w]`, verified against
  `6377376a` `with_one_portfolio_view`): the owner-signed exit that works in the engine's
  ADL reduce-only state.
- **CloseSlab retirement plan** — `planCloseSlabAttempt` orders one attempt as
  84 WithdrawProtocolFee(0 = all, if owed) → 41 WithdrawInsurance(re-credited budget, if
  any) → 13 CloseSlab; `isClosedMarketTombstone` detects retirement (16-byte header, kind
  `V17_KIND_CLOSED_MARKET = 8`). A market with an Earn LP vault can never be retired
  (dead-share floor, by design): the planner throws and its slab rent is unrecoverable.
- **Error map**: wrapper 64 `RentExemptRequired`, 65 `AssetGenerationMismatch` (both on the
  deployed v18.2 wrapper and previously unmapped) and P1 66–71 (`ExecPriceOutsideOracleBand`,
  `SameOwnerTrade`, `LpExposureCapExceeded`, `LpFloorHalt`, `ProtocolSideOiCapExceeded`,
  `CloseSlabFeesOutstanding`); stake 29 `NoRealLpHolders` (F3 dead-share guard). Fixed the
  63 hint (CreateLpVault is tag 74, not 72).

- **P3 vault-owned LP** (percolator-prog `feat/p3-vault-owned-lp@07a1d0eb`, stacked on P1;
  part of the relaunch wrapper). `src/abi/p3.ts`: `IX_TAG_P3` and encoders + account lists for
  tags 94–102 (`encodeInitVaultLpP3` … `encodeVaultLpReleaseSurplusP3`, `ACCOUNTS_*_P3`).
  `src/solana/p3-vault-lp.ts`: `decodeVaultLpStateP3`, `decodeAssetVaultLpP3` /
  `decodeAssetVaultLpRecordP3` (record at account offset `2246 + 2325·i`),
  `isLpVaultRegistryBoundP3`, `deriveVaultLpStateP3`, `deriveProgramDataAddressP3`, builders
  `build*IxP3` for every tag, `withBoundVaultLpTailP3` (the REQUIRED tail on bound vaults:
  75 → [11] state(w), [12] lp; 77 → [13],[14]; 78 → [6] state(w)), and the vault-LP refresh
  crank `buildVaultLpRefreshCrankIxP3` (tag 5 on the vault LP portfolio; clears error 85 and
  re-snapshots `lp_net_q`). Errors 72–88 (`VaultLpAlreadyBound` … `VaultLpRedeemNeedsRecall`).
  Parity: every encoder round-trips through the real P3 `Instruction::decode`, layouts via
  rustc `offset_of!`, error ordinals by name from the final enum (`scripts/p3-parity/`).
  The deprecated v12 `IX_TAG.InitSharedVault(94)…QueueWithdrawal(102)` / `SlashCreationDeposit(93)`
  names share these numbers (they throw); now annotated as colliding.

- **Stake F-9 wind-down** (percolator-stake #301 `fix/stake-f9-terminal-insurance`, the relaunch
  stake; account lists re-checked at `d13b5a9`, unchanged from `f9b9190`). `STAKE_IX.RecoverTerminalInsurance` (29,
  `[29][amount u64]`) with `encodeStakeRecoverTerminalInsurance`,
  `recoverTerminalInsuranceAccounts` (9 accounts plus an optional stray; the caller does not
  sign) and `buildRecoverTerminalInsuranceIx`. `STAKE_IX.AdminCloseSlab` (30, `[30]`) with
  `encodeStakeAdminCloseSlab`, `adminCloseSlabAccounts` (10 accounts) and
  `buildAdminCloseSlabIx`. `STAKE_ERRORS` 30 `MarketNotTerminal` and 31 `NothingToRecover`;
  29 `NoRealLpHolders` was already present. The Deposit/DepositJunior docs now note they
  return 8 once the wrapper is Resolved. `withdrawAccounts`: `slab` is now optional, so leave
  it out after CloseSlab (10 accounts), because a tombstone there fails `InvalidAccount`.
  `decodeTerminalInsuranceCapacity(marketData, asset)` gives the wrapper tag-41 terminal
  capacity per the v18.2 formula (per-domain budget − spent − reserved, then the global and
  vault caps), with `MARKET_GROUP_HEADER_OFF_V18` / `ENGINE_ASSET_SLOT_OFF_V18`. Those offsets
  are hand-derived from the packed engine structs and checked on 15 live devnet v18 markets.
  `planStakeWindDown` orders the steps: close portfolios → tag 29 (capacity; 21 = retry)
  → tag 29 (0; 31 = done) → tag 30 until a tombstone, with a tag-84 claim in between.
  `specs/stake-parity.json` has tags 29/30 added **by hand** (see
  `specs/stake-parity.HAND-DERIVED.md`), and the stake parity test now also checks SDK → spec.

- **Stake error 32 `UnsupportedWrapperLayout`** (d13b5a9). It is non-retryable: the bound
  wrapper market is not the VERSION-18 layout the stake program pins. Tags 29 and 30 and
  Deposit/DepositJunior (mode-0 path) can return it, and their docs say so. The relaunch
  wrapper `07a1d0eb` satisfies the pin (magic, VERSION 18, config 576, header 758, mode at
  592 + 626).
- **P1 tag 93 `SetAssetRiskLimits`** (relaunch wrapper `07a1d0eb`): `IX_TAG_P1`,
  `encodeSetAssetRiskLimitsP1`, which mirrors the wrapper's own encoder (41 B; the optional
  tail `matcher_ext_mode` u8 is sent if either tail field is non-zero, then
  `max_requested_fee_bps` u16 if it is non-zero), `ACCOUNTS_SET_ASSET_RISK_LIMITS_P1`
  (`[upgrade authority (s), ProgramData, market (w)]`) and `buildSetAssetRiskLimitsIxP1`.
  Also `decodeAssetRiskLimitsP1` / `decodeAssetRiskLimitsRecordP1` for `AssetRiskLimitsV17`
  at account offset `1958 + 2325·i` (`assetRiskLimitsAccountOffsetP1`;
  `max_requested_fee_bps` at +40). Keep `max_requested_fee_bps = 0` at relaunch.

- **P3 tag 94 InitVaultLp is path A only.** By user decision, the relaunch P3 removes the
  upgrade-authority path B. `ACCOUNTS_INIT_VAULT_LP_PATH_B_TAIL_P3` is removed, and
  `buildInitVaultLpIxP3(m, marketauth, juniorFloorBps)` no longer takes `juniorOwner`. It always
  builds the 8-account marketauth form. (8.0.0 is unpublished, so nothing released breaks.)

- **P3 FINAL `07a1d0eb`: tag 94 auto-pin.** InitVaultLp now takes **11 accounts**: [0..7] as
  before, then [8] the canonical matcher (`CANONICAL_VAULT_LP_MATCHER_PROGRAM_DEVNET_P3` =
  `4seJWjv3…`; any other program gives 81 VaultLpMatcherNotApproved, and non-devnet builds
  fail closed), [9] a pre-created matcher ctx (writable, 320 B, owner = matcher, zeroed), and
  [10] the delegate PDA `["matcher", market, lp_portfolio, registry, matcher, ctx]`, which is
  not a transaction signer. `buildInitVaultLpIxP3(m, marketauth, juniorFloorBps, matcherCtx,
  matcherProgram?)` derives the delegate, and the new `buildCreateVaultLpMatcherCtxIxP3`
  pre-creates the ctx. The program pins the matcher with protocol parameters, exported as
  `VAULT_LP_PIN_P3`, `pinnedMatcherCapsP3` / `usdToQCappedP3` (ports of
  `vault_lp_v18::pinned_matcher_caps`), `ENGINE_MAX_POSITION_ABS_Q_P3` and
  `VAULT_LP_DEFAULT_MAX_LEV_BPS_P3` (1x). No wire change on 77/78, only rule changes: tag 78
  is also allowed in Resolved mode once the market is terminal-flat (the [6] tail is still
  required), and the tag-77 [14] vault LP is only key-pinned in Resolved mode (it may be
  garbage-collected). The P3 parity oracle was re-run against the real crate at `07a1d0eb`:
  tags 94–102, errors 66–85, layout and offsets are identical.

- **P3 FINAL `58e379f1`.** The P3 parity oracle was re-run against the real crate: tags 94–102
  and errors 66–85 are unchanged, and the new error 86 is confirmed by name. A handler-by-handler
  check (86 handlers parsed in each tree) found no account-list, signer or writable change since
  `07a1d0eb`, and the decode section is byte-identical.
  - **Error 86 `VaultLpMultiAssetMarket`** (F14-Q2). Tag 94 needs exactly one configured asset
    slot (`max_market_slots == 1`, so create the market with `maxPortfolioAssets: 1`). On a bound
    market no other asset may be activated, traded risk-increasing or backed. The SDK has no
    InitMarket default to change.
  - **Error 77** hint now also covers TradeNoCpi / BatchTradeNoCpi fills that grow either
    portfolio on a bound asset.
  - **Tag 101 VaultLpSettleResolved moves no SPL.** The payout goes into the vault's own pot.
    The exit order is now 78 → 77 per senior → 102 junior (Resolved tail), via the new
    `planResolvedVaultLpExitP3`. `planStakeWindDown` (the stake F-9 flow) is unaffected.
  - **F-10: BatchTradeCpi.** The client wire is unchanged; the wrapper appends one 24-byte call
    extension per leg to the matcher CPI when `matcher_ext_mode == 1`. New
    `encodeMatcherBatchCall` (`18 + 26n` or `18 + 26n + 24n`) and
    `encodeWrapperMatcherCallExt` (a port of `encode_matcher_call_ext`) are byte-exact with the
    wrapper's `invoke_matcher_batch` and the P2 matcher's tag-3 decode. `encodeBatchTradeCpi`
    documents the 11-leg wrapper cap and the CU guidance (~342k CU for 2 legs).
  - **Floored bound-vault NAV** (F-14 / F14-Q1): `boundVaultNavFlooredP3` (impairment floored
    once across both pots, available principal capped at `vaultOwnedBackingAtomsP3`),
    `vaultPhysicalIdleBackingAtomsP3`, `boundVaultSeniorValueP3`,
    `boundVaultRedemptionAtomsP3` and `boundVaultDepositQuoteP3`. These are ports of the tag-75
    and tag-77 bound pricing with the program's floor rounding.

### Fixed

- **CI parity gate** (red since 2026-09-28): it checked the engine out at `main`, and
  percolator-prog's `build.rs` engine-pin guard (GH#503) refuses to build against anything
  but `ENGINE_CI_SIBLING` from `ci/deployed-refs.env`. The workflow now pins the engine to
  that commit. All four fixtures (prog, stake, nft, match) are unchanged and pass —
  `specs/matcher-parity.json` was NOT stale against matcher `main` (4bc7951); `12bd671`
  is only on the deploy branch.

### Carried from 7.0.0 (still required)

- Stake Deposit (tag 1) / DepositJunior (16) / Withdraw (2) / AccrueFees (12) send
  the pool's wrapper market (`pool.slab`) as a trailing account (percolator-stake
  #290). Stake v18.2/v18.3 requires it for mode-0 Deposit/DepositJunior/AccrueFees;
  6.x clients fail there with `NotEnoughAccountKeys`.

### Added

- Cherry-picked #393 (`c2dc4da`): `ACCOUNTS_CLOSE_RESOLVED(_UNSIGNED)`,
  `ACCOUNTS_CLAIM_RESOLVED_PAYOUT_TOPUP(_UNSIGNED)`, `withNftEscrowProof`. The
  unsigned variants are safe on `ETDLAdi…` (its wrapper contains #497 `3262608b`,
  `require_signer_for_escrowed_terminal_payout`).

---

## [7.0.0] — unreleased (do not `npm publish` without explicit human go)

Tracks percolator-stake #298 (fixes #290, stake main `9150dea`/`de7be9a`), which
ships on devnet as stake **v18.2**. A mode-0 pool now books only vault surplus the
wrapper can attribute to tag-87 fee payouts, so four stake instructions take the
pool's wrapper market (`pool.slab`) as ONE extra trailing account.

On-chain compatibility: the extra account is backward-compatible with the live
v18.1 stake (`deploy/v18.1-stake`@`7dae291`), whose Deposit/DepositJunior/
Withdraw/AccrueFees handlers read accounts with `next_account_info` and have no
account-count check, so it is ignored there. Clients built with 7.0.0 therefore
work against both v18.1 and v18.2; clients built with 6.x fail on v18.2 mode-0
Deposit/DepositJunior/AccrueFees (`NotEnoughAccountKeys`).

### Breaking (TypeScript API)

- **`StakeAccounts['deposit']` and `StakeAccounts['withdraw']` gain a required
  `slab: PublicKey`** (pass `decodeStakePool(...).slab`). Major bump because
  existing callers stop compiling — deliberately: omitting it silently breaks
  v18.2 deposits.
- **`depositAccounts()` returns 12 metas** (slab at index 11, read-only).
- **`withdrawAccounts()` returns 11 metas** (slab at index 10, read-only). The
  program treats it as optional, but without it a mode-0 withdrawal redeems at
  the not-yet-accrued price, so the SDK always sends it.

### Added

- `depositJuniorAccounts()` (tag 16; same shape as Deposit, slab at 11).
- `accrueFeesAccounts()` + `StakeAccounts['accrueFees']` (tag 12):
  `[caller(signer), pool(w), vault, clock, slab]`.
- `StakePoolState.mode0FeesAttributed` (offset 272; #290 attribution cursor) and
  `StakePoolState.feeAttributionArmed` (`_reserved[60]`).
- `test/stake-290-slab-accounts.test.ts`: every builder checked index-by-index
  against a verbatim excerpt of stake `src/instruction.rs`@`de7be9a`; with
  `PERCOLATOR_STAKE_SRC` set it also re-verifies the excerpt and the processor's
  parse order against a live stake checkout.

### Deprecated

- `StakePoolState.lastVaultSnapshot` — same bytes as `mode0FeesAttributed`.

---

## [6.0.0] — unreleased (HELD — do not `npm publish` without explicit human go)

Brings the SDK from the deployed VERSION-17 wire (`percolator-prog`@`e8acd708`)
to the v16-migration integration branch's VERSION-18 wire
(`sync/integration-v16`@`a9318945`). This is a full account-layout and
instruction-wire break: every VERSION=17 account must be re-seeded (F-01),
not read with this SDK build. **HELD pending the coordinated, human-gated
migration** (sibling on-chain deploys + F-01 re-seed) — this release must not
ship to npm before that migration ships on-chain.

### Breaking

- **`V17_EXPECTED_VERSION` / `EXPECTED_SLAB_VERSION` 17 → 18.** The SDK now
  fails closed on VERSION=17 (currently-live) accounts and only accepts the
  not-yet-deployed VERSION=18 layout.
- **Identity-binding overhaul across ~41 instruction tags** — CAS/replay-nonce
  binding added to market_id/intent_id/authority_epoch/policy_sequence/
  observation_sequence/expected_sequence/position_epoch across: Deposit(3),
  Withdraw(4), PermissionlessCrank(5, fully redesigned — `action`/
  `funding_rate_e9`/`recovery_reason` REMOVED, replaced by
  `now_slot`+variable-length `observations`), TradeNoCpi(6), ClosePortfolio(8),
  TopUpInsurance(9), TradeCpi(10), CloseSlab(13), ResolveMarket(19),
  TopUpBackingBucket(24), ConvertReleasedPnl(28), UpdateAuthority(32),
  ConfigureHybridOracle(34), ConfigureEwmaMark(35), PushEwmaMark(36),
  BatchTradeNoCpi(66), BatchTradeCpi(67), SetMatcherConfig(68),
  RestartAssetOracle(69), UpdateAssetAuthority(65), WithdrawBackingBucket(50),
  UpdateBackingFeePolicy(51), WithdrawBackingBucketEarnings(52),
  UpdateTradeFeePolicy(55), TopUpInsuranceDomain(56, encoder added for the
  first time), WithdrawInsuranceAsset(57), UpdateAssetLifecycle(40, encoder
  added), CureAndCancelClose(42, encoder added), ForfeitRecoveryLeg(43,
  encoder added — also renames `b_delta_budget` → `b_loss_atom_budget`),
  RebalanceReduce(44, encoder added), UpdateBaseUnitMints(60, encoder added),
  SwapSecondaryForPrimary(61, encoder added), WithdrawProtocolFee(84),
  UpdateFeeSplit(86), WithdrawCreatorFee(90, gains `assetIndex` — GH#420 —
  plus `authorityEpoch`), UpdateInsuranceWithdrawPolicy(92). CAS tags
  (65/84/86/90/92 and others) take the caller's LIVE-READ current
  `authority_epoch` (expected-current), NOT current+1.
- **`parsePortfolioV17` / `PortfolioAccountV17`: PortfolioAccountV16 layout
  changed, PORTFOLIO_ACCOUNT_LEN 9347 → 9563.** Beyond the documented +24B
  wrapper-owned identity trailer (`portfolioId`/`matcherSequence`/
  `matcherExpirySlot`, new fields), the underlying engine struct
  (`percolator-core`, pinned `c141d47f`) independently grew +192B: four new
  `V16PodU128` funding-accounting fields (`fundingLongPaidAtomsTotal`/
  `fundingLongReceivedAtomsTotal`/`fundingShortPaidAtomsTotal`/
  `fundingShortReceivedAtomsTotal`) and a new per-leg `kfEpochSnap: u64`
  field (`PortfolioLegV17`, leg size 144 → 152B) — neither called out in the
  migration's own spec summary; found via `cargo run --example dump_layout`
  ground-truthing. `PortfolioMatcherConfigV16`'s trailing `enabled: u64` field
  is renamed `control: u64` and bit-packed (bit0=enabled, bits1..49=
  positionEpoch, bits50..63=tradeFeeCapBps) — decode via the new
  `decodePortfolioMatcherControl()` export; `matcherEnabled`/
  `matcherPositionEpoch`/`matcherTradeFeeCapBps` are exposed directly on
  `PortfolioV17`.
- **`V17_ASSET_ORACLE_PROFILE_LEN` 400 → 512, `V17_ASSET_ORACLE_WRAPPER_LEN`
  512 → 1024** (new export), **`V17_MARKET_ASSET_SLOT_LEN` 1797 → 2325.**
  `parseAssetOracleProfileV17` decodes 11 new tail fields (see
  `AssetOracleProfileV17`). New `parseAssetControlSequencesV17` +
  `parseProtocolFeeAuthorityEpoch` exports decode the new
  `AssetControlSequencesV16` region (offset 512, 88B — 9 replay-nonce lanes +
  1 CAS `authorityEpoch` lane) and the market-wide
  `protocol_fee_authority_epoch` counter (offset 600) inside each asset's
  wrapper slot. `backing-bucket.ts`'s `V17_ASSET_SLOT_WRAPPER_LEN` (512 →
  1024), `V17_ENGINE_BACKING_LONG_REL` (947 → 963) and
  `V17_ENGINE_BACKING_SHORT_REL` (1044 → 1060) move in lockstep — root cause
  is the SAME undocumented engine-side `AssetStateV16Account` growth (two new
  `kf_epoch_long`/`kf_epoch_short: u64` fields) that shifts the OI parser's
  offsets (`V17_ASSET_STATE_OI_LONG_REL` 273 → 289,
  `V17_ASSET_STATE_OI_SHORT_REL` 289 → 305).
- **New `decodeMatcherReturn`/`encodeMatcherReturn` exports** (`abi/instructions.ts`)
  for the 64-byte matcher CPI-response wire, including `backingFeeCapBps`
  decoded from `flags` bits 8..21 (`sync/w2-e24cf78e`, "require matcher
  consent for CPI backing fees") — fails closed (throws) on any flag bit
  outside `MATCHER_RETURN_KNOWN_FLAGS`, matching the wrapper's own gate.
- **`encodeStakeAdminUpdateFeeSplit`(stake tag 25) and
  `encodeStakeAdminUpdateTradeFeePolicy`(stake tag 28) are NO LONGER
  byte-identical to `encodeUpdateFeeSplit`/`encodeUpdateTradeFeePolicy`.**
  percolator-stake's `cpi.rs` is a separate on-chain program, out of scope
  for this SDK-only branch — it needs its own coordinated migration to
  forward the new `authorityEpoch`/`policySequence` trailing fields before
  those stake-proxy tags can reach the v18 wrapper correctly.

### Fixed

- **`encodeMatcherInitPassive` never set `lp_account_id` — the v18 matcher
  rejects the resulting InitPassive context unconditionally (GH#10 parity).**
  Found by the gate-100 authorization sweep (`migration-v18`@`1d93fce`,
  GATE-100 CYCLE 1). The v18 `percolator-match`'s `process_init` now refuses
  `lp_account_id == 0` (`sync/v16-migration-backing-fee-cap`@`12bd671`) — a
  context created without one had no cross-market spoof-guard binding at all.
  The prior 66-byte payload this encoder emitted falls short of
  `INIT_CTX_LEN` (78), so the matcher's `extended` check treats it as the
  v3-compat shape and defaults `lp_account_id` to 0, meaning every call was
  rejected. `encodeMatcherInitPassive` now emits the full 78-byte
  `InitParams` wire with `lp_account_id` at `[70..78]` (u64 LE), and
  `MatcherInitPassiveArgs.lpAccountId` is a new required, non-zero argument
  (validated client-side via the existing `requirePositiveU64` helper).
  Byte-matched against `percolator-match::vamm::InitParams::{parse,encode}`
  at `sync/v16-migration-backing-fee-cap`@`12bd671`, independently confirmed
  against `specs/matcher-parity.json`'s `init_field_offsets` (already
  checked in, generated by that same repo's `sdk_parity_fixtures` binary).
- **`STAKE_POOL_SIZE` / `STAKE_POOL_CURRENT_VERSION` re-pointed to v4 (408 /
  4) on this branch.** Also a gate-100 CYCLE 1 finding. `percolator-stake`
  `main` has `CURRENT_VERSION = 4` / `size_of::<StakePool>() = 408`
  unconditionally (no code path creates a v3/392 pool any more), and the
  wrapper's own KEEP_LIST already pins `STAKE_POOL_LEN = 408` /
  `STAKE_POOL_VERSION = 4`. This v18-migration branch is the SDK for AFTER
  the coordinated F-01 re-seed, at which point every pool will have been
  recreated fresh at 408 bytes — so, like `PortfolioAccountV16`'s own
  unconditional 9347 → 9563 bump above, the aliases move to v4 here.
  `main` (today's published, pre-re-seed SDK) intentionally keeps these
  aliases on v3/392 instead (`6f00f5f`) because it talks to the real,
  currently-addressable pools, which stay 392 bytes on-chain until the
  re-seed actually recreates them — a program code upgrade alone doesn't
  resize existing account data. `decodeStakePool` itself is unaffected: it
  already derived the expected version from buffer length and accepted v4.

### Notes

- VERSION-17 (currently deployed) markets/portfolios/asset profiles are
  handled by re-seeding under F-01, per the coordinated migration runbook —
  this SDK build does not attempt any in-place VERSION-17 → 18 migration path.
- `~/percolator-ops/sync/wrapper_scope/WRAPPER_SYNC_LOCKED_WIRE.md`'s
  PortfolioAccountV16 note ("was 9539") reflects the integration branch's own
  pre-TB1a baseline, not this SDK's prior deployed-VERSION-17 value (9347) —
  see `V17_PORTFOLIO_ACCOUNT_LEN`'s doc comment in `slab.ts` for the full
  reconciliation.

## [5.0.0] — unreleased

`package.json` was bumped to 5.0.0 by `3704dfd` without a changelog section;
this collects that change and everything since.

### Fixed

- **`ACCOUNTS_NFT_BURN` / `ACCOUNTS_NFT_EMERGENCY_BURN`: the NFT holder is now
  `[signer, writable]`, not `[signer]`.** The holder is the rent recipient for
  every account those instructions close — the ATA, the mint, the PositionNft
  PDA and the ExtraAccountMetaList — and percolator-nft rejects a read-only
  holder outright via `require_writable_rent_recipient` (`processor.rs:825`,
  `:1000`); its own ABI table documents account 0 as `[signer, writable]`
  (`instruction.rs:44`, `:99`). Every burn built from these templates through
  `buildNftAccountMetas` previously went on the wire with `isWritable: false`
  and was rejected with `InvalidAccountData`. This was a live break against the
  deployed programs. (dcccrypto/percolator-sdk#376)

### Breaking

- **`fix(stake)!`** (`3704dfd`): an ambiguous network now throws instead of
  defaulting to mainnet.

### Changed

- **`ACCOUNTS_NFT_RECONCILE` 7 → 9 accounts**, mirroring
  dcccrypto/percolator-nft#183: `extra_metas` (writable) at index 7 and the
  Token-2022 program at index 8, with the NFT mint at index 1 becoming writable
  because the program now closes it. Recovers 7,676,880 lamports per NFT that
  Reconcile previously abandoned unrecoverably.

  **Ahead of chain, but forward-compatible.** The currently deployed programs
  (`FqhKJT9gtScjrmfUuRMjeg7cXNpif1fqsy5Jh65tJmTS` mainnet,
  `CNGBPZRALk9Xu8BdgWNyrLJ7daQ9eJYFf1GnEEC7YCU3` devnet) pull seven accounts off
  an iterator, never check `accounts.len()`, and never check
  `nft_mint.is_writable` — so a nine-account call behaves identically on them.
  The rent reclamation this documents only takes effect once percolator-nft#183
  is deployed. Callers building the instruction by hand must pass nine keys:
  `buildNftAccountMetas` throws `account count mismatch: expected 9, got 7`.

### Added

- **`PositionNftState.lastHolder`.** Bytes `[167..199]` were documented as
  `_reserved`; #138 claimed them for `last_holder`, the field the transfer hook
  rewrites on every transfer. It is the sole authorisation for
  `ReconcileBurnedNft` — the program releases the escrowed portfolio and all
  rent to whichever account matches it — and it is account 6 of
  `ACCOUNTS_NFT_RECONCILE`, which cannot be derived. Without this the SDK
  shipped the Reconcile account template but no way to obtain the one key in it.

- Account-list drift tests (`test/drift-check.test.ts`) that round-trip each
  `ACCOUNTS_NFT_*` template through `buildNftAccountMetas` and assert the
  resulting `{isSigner, isWritable}` booleans. The previous tests asserted the
  shorthand string codes, at which level the holder defect above was invisible.
  Nothing in this repo consumes these templates, so they had no coverage at all.
`package.json` was bumped to 5.0.0 by `3704dfd` without a changelog section.

### Fixed

- **`EXPECTED_SLAB_VERSION` 16 → 17.** The deployed wrapper writes `VERSION = 17`
  into bytes `[8..10]` of every account it owns and hard-rejects a mismatch in
  `check_header`. Confirmed against the live devnet wrapper
  `DhSkE7uTb8HBUYYWF1xkxMYBGtLYJEoDq1tfBD7SnHcj`: of 206 wrapper-owned accounts,
  204 carry version 17 and none carries 16. Nothing in this package consumed the
  constant, but it is a public export, and any integrator gating on it rejected
  every live account. percolator-nft needed the same correction in `3e26fe7`.
  (dcccrypto/percolator-sdk#379)
`package.json` was bumped to 5.0.0 by `3704dfd` without a changelog section.

### Added

- **`STAKE_POOL_SIZE_V4 = 408`** and a v4 arm in `decodeStakePool`.
  `percolator-stake` `d0c6ecb` promoted the #242 cooldown timelock out of
  `_reserved` (392 -> 408): `pending_cooldown_slots` and
  `cooldown_proposed_at_slot` are now real struct fields at absolute 392 and
  400. On v3 they were packed into `_reserved[10..26]`, which PERC-313 HWM
  state already owned -- proposing a cooldown flipped `hwm_enabled` off, and an
  HWM refresh rewrote the proposal slot so the timelock read as long-elapsed.

  Before this change a 408-byte pool satisfied `length >= STAKE_POOL_SIZE_V3`,
  so the decoder concluded v3, expected version 3, read 4, and threw
  `StakePool unsupported version: 4 !== 3` -- every stake read failing at once.

  The decoder now reads each pool at the offsets its OWN version wrote, so a
  392-byte v3 pool still decodes bug-for-bug against the deployed program.

- **`StakePoolState.version`** -- the layout version byte, previously read and
  discarded. Exposed because field MEANING depends on it, not just offsets: on
  `version <= 3`, `cooldownProposedAtSlot` can read non-zero on a pool where no
  proposal was ever made (the HWM bytes sit inside its u64), which is the
  interface's own documented "live proposal" sentinel. Gate on `version >= 4`
  before trusting either timelock field.

**NOT YET DEPLOYED.** Devnet `GCHhcgwPyrai8SWHEVWw3odedguFXEtJobNnWSfWBCU3`
holds 25 pools, all 392 bytes / version 3. The wrapper (`STAKE_POOL_LEN = 408`,
`STAKE_POOL_VERSION = 4`) and the stake program pin v4 EXCLUSIVELY and must be
deployed together; `percolator-stake` has no migration path, so the pools are
re-seeded rather than upgraded. This release is ahead of chain.

### Unchanged, deliberately

- **`STAKE_POOL_SIZE` stays 392 and `STAKE_POOL_CURRENT_VERSION` stays 3.**
  `decodeStakePool` accepting v4 is a strict superset -- it widens what decodes
  and changes no existing pool's meaning. The aliases are not: they are bare
  numbers that consumers use as an exact `getProgramAccounts({ dataSize })`
  filter and as a `data.length < SIZE` gate, so re-pointing them to 408 today
  would match and admit ZERO live pools. They flip with the coordinated v4
  deploy. Pin `STAKE_POOL_SIZE_V4` explicitly if you want the new layout now.

### Fixed

- `specs/stake-parity.json` `stake_pool_size` 392 -> 408. The parity fixtures
  mirror percolator-stake **source** (`scripts/update-parity-fixtures.mjs` runs
  `cargo run --bin sdk_parity_fixtures` against the sibling repo's default
  branch), not the deployed program, so 392 was drift against `main`. The
  deployed layout is now pinned separately as a literal in
  `test/parity-fixtures.test.ts`.

- Doc corrections in `src/solana/stake.ts`: the `_reserved` HWM/cooldown
  byte-aliasing block is scoped to "v3 and earlier; FIXED in v4" rather than
  stated as unconditional present-tense reality, and
  `totalRecoveredFromWrapper` is documented as v3 **and** v4 rather than
  "v3 only".

---

## [4.3.0] — 2026-07-24

Creator fee claim: the read side (`creatorFeeClaimableAtoms`) and the write side
(`WithdrawCreatorFee`, tag 90).

Source: `percolator-prog` `src/v16_program.rs`, branch
`feat/protocol-fee-taker-only`, per the 2026-07-23 creator-fee-claim design.

**ADDITIVE ONLY — no existing offset or tag changed.** `V17_WRAPPER_CONFIG_LEN`
is **still 576** and `V17_MARKET_GROUP_OFF` is **still 592**. The new counter was
carved *in place* out of the pre-existing `_padding_split` tail (which shrank
`[u8;10]` → `[u8;2]`) at 568, the only 8-aligned slot inside it. Growing the
config would have shifted every asset-profile offset and bricked the deployed
576-byte markets — a repeat of the 496→576 incident.

### Context — what this fixes

The creator's fee leg used to be credited into the asset's **insurance domain
budget**, which is the market's loss backstop. Two consequences: a "claim fees"
button was really a *withdraw from the loss backstop* button (tag 57), and there
was no on-chain figure for "creator earned X" at all, because creator revenue
was commingled with the backstop. The leg now accrues to its own counter, and
tag 90 is the only thing that drains it.

### Added

- **`WrapperConfigV17.creatorFeeClaimableAtoms`** — the creator's unclaimed
  trade-fee revenue in collateral atoms, parsed by `parseWrapperConfigV17`. This
  is the honest claimable balance for a creator-claim UI.

  ⚠ **Not monotonic, and not an accrued/withdrawn pair** like the protocol / LP
  / insurance legs. It is a single live balance — trades add, tag 90 subtracts —
  so it *cannot* be used to derive lifetime creator revenue, only what is
  claimable right now. Forced by the 10-byte pad budget (`u64`, not `u128`).

- **`V17_CREATOR_FEE_CLAIMABLE_OFF = 568`** — offset relative to the start of the
  `WrapperConfigV16` block; absolute offset in a market-group account is 584.

- **`encodeWithdrawCreatorFee({ amount })`** / **`WithdrawCreatorFeeArgs`** —
  tag 90. Wire: `tag(1) + amount(u128 LE)` = **17 bytes**.

- **`ACCOUNTS_WITHDRAW_CREATOR_FEE`** — 6 accounts, the same shape as
  `ACCOUNTS_WITHDRAW_PROTOCOL_FEE`: `authority` (signer), `market`, `destToken`,
  `vaultToken`, `vaultAuthority`, `tokenProgram`.

- **`IX_TAG.WithdrawCreatorFee = 90`**. The deprecated v12.x `UpdateMarkPrice`
  alias also sits at 90 and is now annotated as colliding; it is not in v17.

### Three ways tag 90 deliberately differs from tag 84

1. **`amount: 0n` is REJECTED** (`InvalidInstruction`) — it is *not* tag 84's
   "withdraw all available" sentinel. Tag 90's contract is an exact debit of the
   counter. To drain, read `creatorFeeClaimableAtoms` and pass that value.
2. **Over-claim is rejected, never clamped**, and there is **no partial fill**.
   Nothing is debited on failure; if the vault's unbudgeted surplus is
   momentarily thin the whole instruction fails closed and the creator retries
   smaller.
3. **Authority is asset 0's `insurance_operator` and ONLY that** — never
   `cfg.marketauth`, and it does not reuse
   `verify_domain_withdrawal_preflight`'s authority check, which accepts
   `marketauth` as an alternate. On a staked market `marketauth` *is* the
   stake-pool PDA, so accepting it would let the pool claim the creator's
   revenue. Since `StakeInitPool` never rotates `insurance_operator`, claiming
   keeps working after staking.

### Compatibility

- **No migration.** Markets created by a pre-upgrade build have bytes 566..576
  zeroed (they were explicit padding), so `creatorFeeClaimableAtoms` reads a
  well-defined `0n` and accrues fresh after an in-place program upgrade.
- **Type note:** `WrapperConfigV17` gained a required property. Code that
  *consumes* `parseWrapperConfigV17` is unaffected; only code that hand-builds a
  `WrapperConfigV17` literal needs the new field.
- Creator fees already sitting in the insurance budget from before the upgrade
  are **not** migrated.

---

## [4.2.0] — 2026-07-22

Keeper read paths: backing-bucket lapse **detection** (the missing half of tag
89) and canonical vault **derivation** (tags 84 / 87).

Source: `percolator-prog@10acb5ae`, engine `percolator/src/v16.rs`. All layout
offsets produced by `offset_of!` against the engine's own `#[repr(C)]` account
structs, and independently re-derived in tests by walking the field
declarations to the struct's separately-sourced length.

4.1.0 shipped the tag-89 *encoder* with no way to tell whether a bucket had
actually lapsed, so a keeper could only crank blindly or not at all. This
release closes that, plus the vault derivation the keeper was carrying as an
env override.

### Added

- **`parseBackingBucketsV17(data, { chainSlot })`** — per-domain backing-bucket
  state from a raw v17 market account: `status`, `expirySlot`, all five u128
  counters, `marketId`, plus derived `lapsed` and `expirable` flags. Also
  reports `mode`, `headerCurrentSlot`, the resolved `nowSlot`, `maxMarketSlots`,
  `physicalAssetSlots` and `addressableDomainCount`.

- **`isBackingBucketExpirable(bucket, ctx)`** — the tag-89 acceptance predicate,
  matching every gate on the on-chain path so a keeper never sends a doomed
  transaction:

  1. `mode === 0` (Live) — else `EngineLockActive` Custom(21).
  2. `domain < max_market_slots * 2` — else `InvalidInstruction` Custom(9).
  3. `assetIndex < physical slot count` — else the engine's `InvalidLeg`.
     A market may be *configured* for more slots than its account was *sized*
     for; (2) and (3) are folded into `addressableDomainCount`.
  4. `status === Fresh && nowSlot >= expirySlot` — else `Stale` Custom(19).
     Note `>=`, not `>`: at `nowSlot === expirySlot` the bucket is both
     deadlocked and expirable, agreeing with the deadlock side's
     `expiry_slot <= current_slot`.

  `nowSlot` is `max(chainSlot, header.current_slot)`, mirroring
  `authenticated_market_slot_or_fallback_view`. Using the chain slot alone is a
  **false negative** whenever the engine counter runs ahead, and a false
  negative leaves a domain bricked. Omitting `chainSlot` collapses to
  `header.current_slot`, the program's own `Clock`-unavailable fallback.

  ⚠ Does **not** model the engine's `CounterUnderflow` arm, which fires only on
  a domain whose `SourceCreditState` has drifted below its own bucket totals —
  a broken-invariant state, not a reachable steady state.

- **`findExpirableBackingDomains(data, { chainSlot })`** — ascending domain
  indices ready to feed `encodeExpireBackingBucket({ domain })`. Returns `[]`
  when there is nothing to do, which is the common case and the case in which a
  keeper must send nothing.

- **`BackingBucketStatus`** enum (`Empty` 0 / `Fresh` 1 / `Expired` 2 /
  `Impaired` 3) and **`backingBucketStatusName()`**, which reports
  `Unknown(n)` rather than guessing at an unmapped byte.

- Layout constants: `V17_GROUP_CONFIG_REL` (32),
  `V17_GROUP_CURRENT_SLOT_REL` (613), `V17_GROUP_MODE_REL` (626),
  `V17_CONFIG_MAX_MARKET_SLOTS_REL` (2), `V17_ASSET_SLOT_WRAPPER_LEN` (512),
  `V17_ENGINE_BACKING_LONG_REL` (947), `V17_ENGINE_BACKING_SHORT_REL` (1044),
  `V17_BACKING_BUCKET_LEN` (97), `V17_MARKET_MODE_LIVE` (0).

- **`deriveCanonicalVault(programId, market, mint)`** — the market's vault token
  account, mirroring `canonical_vault_address` (`v16_program.rs:17404-17415`):

  ```text
  vault_authority = PDA(["vault", market],                     wrapperProgramId)
  vault           = PDA([vault_authority, SPL_TOKEN_ID, mint], ATA_PROGRAM_ID)
  ```

  ⚠ The middle seed is **always** legacy SPL Token, never Token-2022. The
  wrapper hard-pins `spl_token::ID` in both `verify_token_program` and
  `unpack_token_account`, so a Token-2022-derived ATA is simply the wrong
  address and fails with `InvalidVaultAccount` — which reads as "bad vault"
  rather than "wrong derivation". Do not resolve this with `detectTokenProgram`.

  The wrapper pins this single address (finding F-VAULT-FRAG) rather than
  accepting any `vault_authority`-owned token account, so there is exactly one
  correct answer.

- **`deriveCanonicalVaultForAuthority(vaultAuthority, mint)`** — same
  derivation for callers that already hold the authority.

- **`deriveMarketVaultAccounts(programId, market, mint)`** — `vaultAuthority`,
  `vaultToken`, both bumps and `tokenProgram` in one call, for
  `WithdrawProtocolFee` (tag 84, accounts 3/4/5) and
  `WithdrawInsuranceReserveToStake` (tag 87, accounts 4/5/6).

- **`ASSOCIATED_TOKEN_PROGRAM_ID`** and **`PERCOLATOR_VAULT_TOKEN_PROGRAM_ID`**
  — the two program ids the vault derivation depends on, exported so a consumer
  can assert them rather than re-type them.

### Notes

- Tag 87's stake-side accounts needed no new code: `deriveStakePool`,
  `deriveStakeVaultAuth` and `decodeStakePool` already existed in
  `src/solana/stake.ts` and are now pinned by tests against the program's own
  `STAKE_POOL_SEED` / `STAKE_VAULT_AUTHORITY_SEED` constants.
- `deriveVaultAuthority`'s doc now cites its program anchor
  (`v16_program.rs:17339-17341`).

---

## [4.1.0] — 2026-07-22

Backing-bucket lapse recovery (wrapper tag 89) and error ordinal 61.

Source: `percolator-prog@10acb5ae`. Wire format read off the program's own
tag-89 decode arm, `encode()` arm, and `handle_expire_backing_bucket`.

**NOW DEPLOYED.** Devnet wrapper
`DhSkE7uTb8HBUYYWF1xkxMYBGtLYJEoDq1tfBD7SnHcj` is hash-verified at
`6b2fda2363352aba0ef88abde0d398f9dd477b1208507e7e8393586ed5458931`, which is
this commit. The 4.0.0 fee-collection surface (tags 86/87/88, the 576-byte
config, error ordinals 52-60) is no longer ahead of chain — it is live. The
"NOT YET DEPLOYED" warning on 4.0.0 above is superseded.

### Added

- `encodeExpireBackingBucket` (tag 89) — `tag(1) + domain(u16 LE)` = 3 B.
  **PERMISSIONLESS**: `ACCOUNTS_EXPIRE_BACKING_BUCKET` is a single writable
  market account and NO signer; the handler applies only `expect_writable` +
  `expect_owner`.

  Recovers a domain bricked by a backing-bucket lapse. Once a `Fresh` bucket's
  `expiry_slot` passes, settling a gain fails `Custom(19)`, settling a loss
  fails `Custom(21)`, and even `TopUpBackingBucket` fails `Custom(21)` — the
  bucket cannot be paid to come back. The wrapper previously had no call site
  reaching the engine's `expire_source_backing_bucket_not_atomic` on a LIVE
  market, so the lapse was permanent. Tag 89 is that missing call site.

  ⚠ **This is routine keeper maintenance, not an edge case.** The expiry is
  fixed when the bucket opens and is never extended while it stays `Fresh`, so
  **every backed market lapses eventually** — a longer horizon (even
  `MAX_BACKING_BUCKET_EXPIRY_SLOT`) defers the lapse, it does not avoid it.
  Keepers must scan live markets for `Fresh`-and-lapsed domains and expire
  them, or the first lapse silently bricks the domain.

  Safe to call speculatively: the engine fails closed with `Custom(19)` unless
  the bucket is `Fresh` AND lapsed, and `now_slot` comes from the runtime
  `Clock`, never from the caller, so no caller can force early forfeiture.

- `ACCOUNTS_EXPIRE_BACKING_BUCKET` — 1 account, `[market]` writable, no signer.
- `IX_TAG.ExpireBackingBucket = 89`.
- **Error ordinal 61 `AssetSlotAlreadyConfigured`.** `UpdateAssetLifecycle`
  ACTIVATE against a slot below `max_market_slots` that is already in service.
  Replaces a misleading `Custom(21) EngineLockActive`, which read as "the
  market is locked" and gave no hint the slot was simply already live.

### Changed

- **Error ordinal 61 is no longer free.** `decodeError(61)` /
  `getErrorName(61)` now return `AssetSlotAlreadyConfigured` instead of
  `undefined` / `Unknown(61)`. Consumers that pinned 61 as the table's upper
  boundary — or that carried v12's ADL meaning for `0x3D`
  (`EngineSideBlocked`) — need updating. The v12 meaning is still gone; the
  ordinal has been reused for something unrelated.
- **Ordinal 51 `FeeSplitFloorViolation` hint corrected.** It documented the
  retired tolerance-based `policy_v16::fee_split_floor_ok` on the two-rate
  split raised from tags 51/55. That function has no live call sites. The
  ordinal is now raised only by `policy_v16::validate_fee_split` from
  `UpdateFeeSplit` (tag 86), exactly and with no tolerance, against
  creator ≤ 3600 / LP ≥ 3200 / insurance ≥ 1200 bps.
- Ordinal 49 `EngineInsufficientInitialMargin` confirmed against the program
  enum; the "discriminant tentative — TODO" note is resolved.

---

## [4.0.0] — 2026-07-20

v17 fee-collection split client surface. Wrapper instruction tags 86/87/88,
percolator-stake CPI proxy tags 25-28, error ordinals 52-60, and the
`WrapperConfigV16` growth 496 → 576 bytes.

Sources: `percolator-prog` `feat/protocol-fee-taker-only@2b3a6a65` and
`percolator-stake` `feat/adopt-stake-lineage-plus-n7@474079f`. Wire formats
were read off each program's own decode arms and struct layouts.

**NOT YET DEPLOYED.** The devnet wrapper
`DhSkE7uTb8HBUYYWF1xkxMYBGtLYJEoDq1tfBD7SnHcj` still writes a 496-byte
config and does not accept tags 86/87/88. This release is ahead of chain.

### BREAKING

- **`V17_WRAPPER_CONFIG_LEN` 496 → 576.** `parseWrapperConfigV17` now
  requires 576 config bytes and throws a length error against any market
  created by the currently-deployed wrapper. This is deliberate: a short
  read fails loudly rather than silently misparsing. Every downstream offset
  derives from the constant, so `V17_MARKET_GROUP_OFF` moves 512 → 592 and
  the asset-slot base 1270 → 1350 automatically. Portfolio lengths are
  independent and unchanged (`V17_PORTFOLIO_ACCOUNT_LEN` stays 9347).
- **`WrapperConfigV17` gained seven required fields** — `lpFeeAccruedAtoms`,
  `lpFeeWithdrawnAtoms`, `insuranceReserveAccruedAtoms`,
  `insuranceReserveWithdrawnAtoms` (all `bigint`), then `creatorShareBps`,
  `lpShareBps`, `insuranceShareBps` (all `number`). Anything constructing
  this type literally must be updated.
- **Error table extended 51 → 60.** `decodeError(52..60)` and
  `getErrorName(52..60)` now return real values instead of
  `undefined`/`Unknown(N)`. Consumers asserting the old upper bound will
  need updating.

### Added

- `encodeUpdateFeeSplit` (tag 86) — `tag(1) + u16 × 3` = 7 B, marketauth-gated.
- `encodeWithdrawInsuranceReserveToStake` (tag 87) — `tag(1)` = 1 B,
  permissionless, Live-only. The destination is derived from the pinned stake
  program, never caller-supplied.
- `encodeUpdateMaintenanceFeePerSlot` (tag 88) — `tag(1) + u128` = 17 B.
  **The payload is `u128`, not `u64`**: the wrapper decodes with `read_u128`,
  matching the storage type and InitMarket's own encoding. A `u64` payload
  leaves 8 bytes unconsumed and is rejected outright.
- `encodeUpdateTradeFeePolicy` (tag 55) — `tag(1) + u64` = 9 B. Closes a
  pre-existing gap: `IX_TAG.UpdateTradeFeePolicy` existed with no encoder,
  which left stake tag 28's CPI target unrepresentable. Note the deliberate
  type asymmetry with tag 88.
- Account specs `ACCOUNTS_UPDATE_FEE_SPLIT`,
  `ACCOUNTS_WITHDRAW_INSURANCE_RESERVE_TO_STAKE`,
  `ACCOUNTS_UPDATE_MAINTENANCE_FEE_PER_SLOT`,
  `ACCOUNTS_UPDATE_TRADE_FEE_POLICY`.
- Stake CPI proxy encoders `encodeStakeAdminUpdateFeeSplit` (25 → wrapper 86),
  `encodeStakeAdminUpdateMaintenanceFeePerSlot` (26 → 88),
  `encodeStakeAdminUpdateBackingFeePolicy` (27 → 51),
  `encodeStakeAdminUpdateTradeFeePolicy` (28 → 55), with
  `stakeGroupAProxyAccounts` (4 accounts, pool PDA signs) and
  `stakeGroupBProxyAccounts` (5 accounts, `vault_auth` signs and the pool PDA
  does **not**), plus per-tag aliases.
- `FEE_SPLIT` constants and `validateFeeSplit()`, a client mirror of
  `policy_v16::validate_fee_split`. Convenience only — the wrapper enforces
  the same rules regardless.

### Why these proxies exist

`StakeInitPool` irreversibly rotates `cfg.marketauth` to the stake-pool PDA
and `BindInsuranceAuthority` hands asset 0's `insurance_authority` to
`vault_auth`. A PDA cannot sign a top-level transaction, so the affected
wrapper setters are reachable **only** through a stake-program CPI. Before
tags 25-28 exactly one proxy existed, leaving 1 of 16 marketauth-gated
handlers reachable — the mechanical reason the fee split was unachievable on
a staked market.

### Notes on ordinal 55

Ordinal 55 changed meaning during development
(`StakePoolAssetAdminNotBurned` → `StakePoolOwnerMismatch`). The old variant
existed only on an unmerged branch and never shipped on-chain, so the SDK
carries only the current meaning; a test asserts the dead name is absent from
the table.

### Sequencing (nothing enforces this on-chain)

`InitMarket` (defaults are already correct) → `UpdateFeeSplit` **only if a
non-default split is wanted, and only before `StakeInitPool`** →
`CreateLpVault` + `DepositToLpVault` → `StakeInitPool` →
`BindInsuranceAuthority`, which is **required** or the insurance/staker leg
has no exit.

---

## [3.1.0] — 2026-07-09

PumpSwap (pump.fun AMM) DEX-oracle parser fix. `dex-oracle.ts` had three
compounding bugs that made every PumpSwap-sourced price wrong by ~12.9x.

### Fixed

- **Vault/mint byte offsets** — `parsePumpSwapPool` read `baseMint`/`quoteMint`/
  `baseVault`/`quoteVault` 8 bytes short of the real Anchor `Pool` struct
  layout (`35/67/131/163` instead of `43/75/139/171`), so every field was
  silently pulling from inside the *preceding* field. Verified against the
  live ANSEM pool on mainnet (`FnzKY6x7entQ1eR3D225dQyT7ybfka4PskBMQhb8L3CC`):
  corrected `base_mint` decodes to the real ANSEM mint
  (`9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump`) and corrected
  `pool_quote_token_account` decodes to the pool's actual WSOL vault
  (independently cross-checked via `getTokenAccountsByOwner`).
  `PUMPSWAP_MIN_LEN` raised 195 → 203 to cover the corrected fields.
- **Missing decimal adjustment** — `computePumpSwapPriceE6` computed
  `quote_raw / base_raw` directly on raw token-account amounts, ignoring mint
  decimals. pump.fun base tokens are 6dp and the WSOL quote is 9dp, so every
  price was off by exactly 1000x. `computeDexSpotPriceE6` now REQUIRES
  `decimals: { base, quote }` for `pumpswap`, matching the existing
  `meteora-dlmm` contract.
- **Missing SOL→USD conversion** — PumpSwap pools quote in WSOL, not USD;
  the raw ratio was returned unconverted. `computeDexSpotPriceE6` gained an
  optional 5th parameter `solPriceE6`; for WSOL-quoted PumpSwap pools it is
  now REQUIRED (throws a clear error rather than silently mislabeling a
  token/SOL price as USD) and is multiplied in to produce the final USD e6
  price.

### Verified

- ANSEM + 2 other live PumpSwap pools (TripleT, KINS) computed within
  0.1–0.5% of both Jupiter Price API v3 and DexScreener references. The
  pre-fix formula was ~1186% off on all three (a consistent ~12.9x
  overprice: the missing 1000x decimal correction only partially offset by
  the missing ÷SOL-price conversion).
- `dex-oracle.test.ts` extended with decimal-adjustment cases, a
  WSOL-without-`solPriceE6` throw case, and a real mainnet-fixture regression
  test (frozen ANSEM pool + vault bytes, slot 431709958).
- Full `pnpm test` / `pnpm build` / `tsc --noEmit` clean.

### Impact

Any consumer computing PumpSwap prices via `computeDexSpotPriceE6("pumpswap", ...)`
must now pass `decimals` (and `solPriceE6` for WSOL-quoted pools, the
overwhelming majority) — omitting either now throws instead of silently
returning a wrong price. `parsePumpSwapPool` output (mints/vaults) changes
for identical input bytes (previous output was wrong).

---

## [2.0.9] — 2026-05-02

v12.19 `RiskParams` parser fix for user account creation and trading.

### Fixed

- Corrected the v12.19 engine `RiskParams` block size from 184 bytes to
  168 bytes and added the v12.19 field-order parser. The prior parser reused
  v12.15 offsets, which decoded wrapper-only policy slots as huge bogus u128
  values.
- v12.19 `parseParams()` now returns bounded live values for the mainnet slab:
  `newAccountFee=1`, `minInitialDeposit=0`, `minNonzeroMmReq=21`,
  `minNonzeroImReq=22`, `hMin=1000`, and `hMax=50000`.

### Impact

- Fixes frontend `encU64: value exceeds u64 max` when creating a user account
  before placing a trade. The overflow came from `InitUser.feePayment` being
  derived from the mis-parsed `newAccountFee + minInitialDeposit`.

### Verified

- Live mainnet slab `6ka35x...xe8o` parses with `paramsSize=168` and sane
  v12.19 risk params.
- SDK build and full test suite pass.

---

## [2.0.8] — 2026-05-01

Live v12.19 slab parser fix for the first `af43efc` mainnet market.

### Fixed

- Corrected v12.19 SBF RiskEngine bitmap/free-list/account offsets for the
  live small-tier slab layout:
  - bitmap offset: `engine + 736`
  - `num_used_accounts`: `engine + 768`
  - accounts array: `engine + 1800` (`slab + 2416`)
- Routed v12.19 360-byte accounts through the SBF account-field alignment path.
  Without this, `parseAccount` decoded LP capital/kind correctly but returned
  wrong `matcherProgram`, `matcherContext`, and `owner` public keys.

### Verified

- Live mainnet slab `6ka35x...xe8o` parses with one LP account, capital
  `49.999999` USDC, matcher context `DKkw...bSTw`, and owner
  `7JVQ...V5G`.
- SDK build and full test suite pass.

---

## [2.0.7] — 2026-05-01

`SLAB_TIERS_V12_19` layout bump for the mainnet `af43efc` wrapper redeploy.

### Changed

- Updated v12.19 slab sizes to match the redeployed wrapper's `SLAB_LEN`.
  The small tier used by mainnet is now `96_784` bytes. The prior SDK value
  (`96_760`) causes `InitMarket` to fail with `InvalidSlabLen` (`0x4`) against
  the new binary.
- Derived v12.19 tier sizes now include the same +24 byte layout delta:
  `micro=26_872`, `small=96_784`, `medium=376_432`, `large=1_495_024`.

### Verified

- Mainnet dry-run after the `af43efc` redeploy reached the wrapper and rejected
  only the stale SDK slab size (`expected 0x17a10`, got `0x179f8`).

---

## [2.0.6] — 2026-04-29

`encodeInitMarket` always-ext-tail fix. End-to-end InitMarket simulation against the
deployed mainnet program (ESa89R5..., v12.19 `--features small`) on 2026-04-29
showed every base-only payload (304 bytes) is rejected at the wrapper with
`InvalidInstructionData`. Root cause is a wrapper-side bug in the deployed binary:

`read_risk_params` (percolator-prog/src/percolator.rs:2413) requires
`input.len() >= 40` after consuming `min_liquidation_abs`. For a base-only
304-byte payload, only 32 bytes remain (the two trailing u128s). The check fires
**before** the outer decoder's "rest is empty → use defaults" branch
(percolator.rs:1818-1838) is reached, making that branch dead code.

Since the wrapper is deployed and immutable until next upgrade, the fix is
client-side: the SDK now ALWAYS emits the 66-byte extended tail.

### Changed

- **Breaking-ish (wire format)**: `encodeInitMarket` now always returns a
  370-byte payload (304 base + 66 extended tail), regardless of whether the
  caller provides `extendedTail`. Pre-2.0.6 callers shipping the 304-byte
  base-only payload were silently broken against deployed mainnet — they would
  have hit `InvalidInstructionData` at `handle_init_market`.
- When `extendedTail` is omitted, the SDK fills with values mirroring the
  wrapper's `unwrap_or(DEFAULT_*)` config seeds, so the resulting market
  config is identical to what the (now-dead) wrapper "empty rest → defaults"
  path would have produced:
    - `fundingHorizonSlots: 500`  (`DEFAULT_FUNDING_HORIZON_SLOTS`)
    - `fundingKBps: 100`           (`DEFAULT_FUNDING_K_BPS`)
    - `fundingMaxPremiumBps: 500`  (`DEFAULT_FUNDING_MAX_PREMIUM_BPS`)
    - `fundingMaxBpsPerSlot: 1000` (`DEFAULT_FUNDING_MAX_E9_PER_SLOT`)
    - `forceCloseDelaySlots: 1`    (decoder L1837 default for empty rest)
    - all other tail fields: 0

### Caller impact

- Anyone who was relying on 304-byte payloads working: they were broken on
  mainnet. They will now produce 370-byte payloads that succeed.
- Anyone passing an explicit `extendedTail`: behavior unchanged.

### Verified

End-to-end mainnet simulation (`scripts/init-sim-hyperp-v2.mjs`) of hyperp
InitMarket succeeds at 924k CU with the new default tail. Real-launch tx
should set CU limit to ≥1_000_000.

---

## [2.0.5] — 2026-04-29

`discoverMarkets` gap fix. The keeper+indexer alignment audit on 2026-04-29
flagged that `discoverMarkets` in v2.0.4 was missing `SLAB_TIERS_V12_19` in
its `ALL_TIERS` array, causing v12.19 mainnet slabs (96760-byte for `--features small`,
the only kind the deployed program ESa89R5... produces post-2026-04-28
upgrade) to fall through to the memcmp fallback path with no layout hint.

Same class of bug as the earlier GH#1205 / GH#1237 / GH#1238 missed-tier
issues with V1D / V1D_LEGACY. Fix is symmetric: add the tier set, add to
ALL_TIERS, expose via export.

### Added

- `SLAB_TIERS_V12_19` exported from `src/solana/slab.ts`. Contains the four
  v12.19 SBF tier sizes (probe-confirmed via `cargo build-sbf --features
  small` compile assertions on 2026-04-28):
  - `micro` 26848 bytes (64 accounts)
  - `small` 96760 bytes (256 accounts) — deployed mainnet ESa89R5...
  - `medium` 376408 bytes (1024 accounts)
  - `large` 1495000 bytes (4096 accounts)
- `discoverMarkets` ALL_TIERS now includes `SLAB_TIERS_V12_19` (and
  `SLAB_TIERS_V12_17` explicitly, matching the same pattern). `dataSize`
  filter queries now find v12.19 slabs without falling through to memcmp.

### Workaround that no longer needed

The keeper and indexer services were working around this in v2.0.4 by
running per-cycle `fetchSlab` + `auto-detect parse` instead of relying on
`discoverMarkets`. With v2.0.5, `discoverMarkets` returns v12.19 slabs
correctly with the right layout hint up front. Services can simplify
their discovery code if they want, but the workaround keeps working.

### Gates

- pnpm test 792 PASS / 31 SKIPPED.
- pnpm lint clean.
- pnpm build clean.

### Deprecation

v2.0.4 deprecated. Earlier 2.0.0/2.0.1/2.0.2/2.0.3 already deprecated.

---

## [2.0.4] — 2026-04-28

Independent verifier audit caught a real BYTE_DRIFT_BLOCKING bug missed
by the v2.0.3 ship: `parseAccount` and `parseAllAccounts` had no V12_19
branch in the layout-version dispatch at `src/solana/slab.ts:3408`.
V12_19 layouts (accountSize=360) fell through to the pre-v12.15 V_ADL
path which uses wrong field offsets — capital read as 0 instead of the
written value, pnl read as 2^64-1 instead of -123, kind/owner/etc all
shifted +8 from correct positions.

The verifier reproduced the bug empirically by writing known values to
a synthetic 96760-byte slab buffer and reading back via parseAllAccounts.

### Fix (one-liner)

`src/solana/slab.ts:3408` — added V12_19_ACCOUNT_SIZE_SBF (360) to the
`isV12_17` branch dispatch. v12.19 SBF Account is structurally identical
to v12.17 SBF (same field offsets, same SBF alignment correction
d1=8/d2=16, same struct definition). Only difference is 8 bytes of
trailing padding (352 → 360). The v12.17 SBF fast path applies the
correct field offsets for v12.19 too; just needed routing to it.

```diff
- const isV12_17 = layout.accountSize === V12_17_ACCOUNT_SIZE
-               || layout.accountSize === V12_17_ACCOUNT_SIZE_SBF;
+ const isV12_17 = layout.accountSize === V12_17_ACCOUNT_SIZE
+               || layout.accountSize === V12_17_ACCOUNT_SIZE_SBF
+               || layout.accountSize === V12_19_ACCOUNT_SIZE_SBF;
```

### Verifier-confirmed status post-fix

Every read path probe-verified for v12.19:
- detectSlabLayout: V12_19 size detection (96760 small) ✓
- parseHeader: layout.headerLen=136 ✓
- parseConfig: routes V12_19 to parseConfigV12_19 ✓
- parseEngine: V12_19 offsets via accountSize=360 ✓ (verifier ran 18/18 fields round-trip)
- parseAllAccounts: layout.accountsOff dynamic per tier ✓
- parseAccount: V12_19 routes to V12_17 SBF fast path ✓ (this release)

### Verifier-confirmed independent re-derivation

The independent verifier ran `cargo build-sbf --features small` with
their own deliberately-wrong const assertions on `src/percolator.rs`,
captured 38 small-tier SBF layout constants from compile errors, and
matched them against `slab.ts`. All 38 match exactly. The probe
methodology and offset values shipped in v2.0.2/v2.0.3 reproduce
independently.

### Other verifier observations (non-blocking)

- v2.0.3 git tag is at `sync/v12.19-sdk` HEAD; the LOCAL `main` branch
  is at v1.0.0-beta.38 (origin/main was correctly fast-forwarded via
  `git push origin sync/v12.19-sdk:main`, but the local checkout never
  did `git checkout main && git pull`). v2.0.4 will fast-forward local
  main as part of this release.

### Gates

- pnpm test 792 PASS / 31 SKIPPED.
- pnpm lint clean.
- pnpm build clean.

### Deprecations

v2.0.3 deprecated. v2.0.0/2.0.1/2.0.2 already deprecated.

---

## [2.0.3] — 2026-04-28

Closes the parseConfig + parseAccount V12_19 routing gaps left in v2.0.2.

v2.0.2 fixed parseEngine + buildLayoutV12_19 with probe-confirmed SBF
values, but parseConfig still routed v12.19 layouts (accountSize=360) to
the legacy pre-v12.17 fall-through code, which read fields at completely
wrong offsets. v2.0.3 adds parseConfigV12_19 with V12_19 SBF MarketConfig
offsets and routes accountSize=360 layouts to it.

### Account SBF offsets probe (also captured this round)

V12_19 SBF Account size = 360 bytes. Field offsets all probe-confirmed
via `cargo build-sbf --features small` compile errors:

- capital 0, kind 16, pnl 24, reserved_pnl 40, position_basis_q 56
- adl_a_basis 72, adl_k_snap 88, f_snap 104, adl_epoch_snap 120
- matcher_program 128, matcher_context 160, owner 192, fee_credits 224
- sched_present 248, sched_remaining_q 256, sched_anchor_q 272
- sched_start_slot 288, sched_horizon 296, sched_release_q 304
- pending_present 320, pending_remaining_q 328, pending_horizon 344
- pending_created_slot 352

These match V12_17 SBF Account offsets exactly (Account struct definition
is identical between v12.17 and v12.19). The 8-byte size diff (352 vs 360)
is trailing alignment padding, not a new field. parseAccount works
correctly for both versions without changes.

### Added

- `parseConfigV12_19` reads v12.19 MarketConfig at probe-confirmed
  offsets. Major v12.17 vs v12.19 reorderings:
  - `oracle_authority` renamed to `hyperp_authority` at +144 (same offset)
  - `last_effective_price_e6` shifted from +200 to +192
  - `oracle_price_cap_e2bps` shifted from +192 to +216
  - `dex_pool` shifted from +400 to +368
  - `max_pnl_cap` shifted from +432 to +400
  - `oi_cap_multiplier_bps` shifted from +448 to +416
  - new fields: `tvl_insurance_cap_mult` at +202, `hyperp_mark_e6` at +176
  - `pending_admin` shifted from +480 to +448
- parseConfig dispatches V12_19 layouts (accountSize=360) to
  parseConfigV12_19 before the V12_17 / legacy fallthrough.

### Gates

- pnpm test 792 PASS / 31 SKIPPED.
- pnpm lint clean.
- pnpm build clean.

### Status

After v2.0.3: every v12.19 read path is probe-verified.

- detectSlabLayout: returns V12_19 layout for v12.19 sizes (probe-verified)
- parseHeader: reads via layout.headerLen=136 (probe-verified)
- parseConfig: routes V12_19 → parseConfigV12_19 (this release)
- parseEngine: routes V12_19 via accountSize=360, uses V12_19 offsets (v2.0.2)
- parseAllAccounts: uses layout.accountsOff (computed dynamically per tier in v2.0.2)
- parseAccount: V12_17 SBF offsets work for V12_19 (Account struct identical, this release confirms)

### Deprecations

v2.0.0, v2.0.1, v2.0.2 all have residual v12.19 read-path bugs. Deprecate
all three in favor of v2.0.3. Transaction-building paths in all earlier
versions remain byte-correct.

---

## [2.0.2] — 2026-04-28

V12_19 SBF layout fix using authoritative probe-verified values. v2.0.1's
V12_19 constants were speculative and turned out to be wrong on every
value (engineOff, configLen, accountSize, slab tier sizes). v2.0.2
replaces them with values extracted from `cargo build-sbf --features small`
compile-error messages on deliberately-wrong const assertions in the
wrapper. Every value below was confirmed against the same wrapper code
that produced the deployed mainnet binary (sha256 `205c0e77...`).

### Authoritative v12.19 SBF values (replacing v2.0.1's wrong ones)

| constant | v2.0.1 (wrong) | v2.0.2 (probe-confirmed) |
|---|---|---|
| HEADER_LEN | 72 (V12_17 inheritance) | **136** |
| CONFIG_LEN | 528 | **480** |
| ENGINE_OFF | 600 | **616** |
| ACCOUNT_SIZE | 352 (V12_17 inheritance) | **360** |
| SLAB_LEN small | 94168 (cu_benchmark stale) | **96760** |

V12_19 RiskEngine internal offsets (rel to engine start):

| field | v2.0.1 | v2.0.2 |
|---|---|---|
| current_slot | 216 | **200** |
| market_mode | 224 | **208** |
| c_tot | 328 | **312** |
| pnl_pos_tot | 344 | **328** |
| pnl_matured_pos_tot | 360 | **344** |
| oi_eff_long_q | 488 | **472** |
| oi_eff_short_q | 504 | **488** |
| neg_pnl_count | 608 | **584** |
| rr_cursor_position | 616 | **592** |
| last_oracle_price | 640 | **624** |
| fund_px_last | 648 | **632** |
| last_market_slot | 656 | **640** |
| f_long_num | 664 | **648** |
| f_short_num | 680 | **664** |

Account size grew (352 -> 360) and accounts are now INLINE within
RiskEngine struct (was separate in V12_17). For the small tier
(MAX_ACCOUNTS=256), accounts start at engineOff + 1776.

V12_19 MarketConfig SBF offsets newly added:
- hyperp_authority +144
- last_effective_price_e6 +192
- tvl_insurance_cap_mult +202
- oracle_price_cap_e2bps +216
- min_oracle_price_cap_e2bps +224
- maintenance_fee_per_slot +320
- dex_pool +368
- max_pnl_cap +400
- oi_cap_multiplier_bps +416
- pending_admin +448

### Fixed

- `V12_19_SIZES` now contains correct slab sizes
  (26848/96760/376408/1495000) instead of stale cu_benchmark constants.
- `buildLayoutV12_19` computes accountsOff dynamically per tier (accounts
  are inline within RiskEngine starting after `prev_free` + 8-byte align).
- `parseEngine` V12_19 detection switched from
  `engineOff === V12_19_ENGINE_OFF_SBF` (which never matched anything in
  v2.0.1) to `accountSize === V12_19_ACCOUNT_SIZE_SBF` (matches probe-
  confirmed 360 byte v12.19 SBF Account).

### Methodology

Probe values were extracted by adding `#[cfg(target_arch = "sbf")] const _:
[(); 0] = [(); offset_of!(...)]` blocks to the wrapper, running
`cargo build-sbf --features small`, and reading the compile-error
messages that revealed the actual SBF offsets. The wrapper was then
reverted clean (no source changes shipped). Same source as deployed
binary, so values match the deployed program byte-for-byte.

### Gates

- pnpm test 792 PASS / 31 SKIPPED.
- pnpm lint clean.

### Deprecations

v2.0.0 and v2.0.1 are both incorrect for parsing v12.19 slabs. They are
SAFE for transaction building (encoders, account specs, IX_TAGs are all
still byte-correct). Run `npm deprecate @percolatorct/sdk@2.0.0
"v12.19 layout incorrect, use 2.0.2+"` and same for 2.0.1.

---

## [2.0.1] — 2026-04-28

Correctness fix discovered during post-deploy further-verification. The
v2.0.0 V12_19 slab layout incorrectly inherited engine field offsets from
V12_17 SBF, but the V12_19 RiskEngine struct grew significantly (added
resolved_slot, adl_mult/coeff/epoch_*, side_mode_*, stored_pos_count_*,
phantom_dust_bound_*, rr_cursor_position, sweep_generation,
last_market_slot, etc.; removed last_crank_slot and gc_cursor).

### Fixed

- `buildLayoutV12_19` now uses V12_19-specific engine field offsets
  derived by walking the v12.19 RiskEngine struct definition at
  `/path/to/perc-sync/work/percolator/src/percolator.rs:581`,
  cross-checked against probe constants in
  `/path/to/perc-sync/work/percolator-prog/tests/test_conservation.rs:4574,4586`
  and `/path/to/perc-sync/work/percolator-prog/tests/common/mod.rs:2185`:
  - `c_tot` at engine+328 (was 336 in v2.0.0).
  - `pnl_pos_tot` at engine+344 (was 352).
  - `oi_eff_long/short` at engine+488/504 (was 504/520).
  - `last_market_slot` at engine+656 (replaces V12_17 `last_crank_slot`).
  - `rr_cursor_position` at engine+616 (replaces V12_17 `gc_cursor`).
- `parseEngine` recognises V12_19 explicitly via
  `layout.engineOff === V12_19_ENGINE_OFF_SBF` and routes to V12_19
  field offsets instead of conflating with V12_17 SBF.

### Impact

Consumers of v2.0.0 calling `parseEngine` against any v12.19 slab on
mainnet would have read garbage values for `cTot`, `pnlPosTot`,
`pnlMaturedPosTot`, `longOi`, `shortOi`, `lastCrankSlot`, `gcCursor`.
The bug was latent because no v12.19 slabs exist on the deployed program
yet — no markets created post-2026-04-28 upgrade. v2.0.1 fixes it before
the first market is initialised.

Transaction-building paths (encoders, account specs, IX_TAG bytes,
PDAs) were unaffected and remain byte-correct.

### Gates

- pnpm test 792 PASS / 31 SKIPPED.
- pnpm lint clean.
- pnpm build clean.

---

## [2.0.0] — 2026-04-28

Stable release. Cut after the v12.19 mainnet upgrade landed at slot
416196178 (tx `n6UunJ6a7xB3hCd54CMxPszHgkHKoHyaSUdEyTq8rGEz9tmoycBGsrFRVXt3Wkg6fm1ASRaH1p9SR6wEL5o9DBn`)
and post-merge verification confirmed GO.

### Added

- `buildLayoutV12_19` in `src/solana/slab.ts`. Inherits engine internals
  from V12_17 SBF; differs only in `engineOff` (600 vs 584) and
  `configLen` (528 vs 512). Tier sizes match the wrapper's compile-time
  constants in `tests/cu_benchmark.rs:49-64`:
  - `--features micro`: 19_640 bytes (64 accounts).
  - `--features small`: 94_168 bytes (256 accounts) — currently deployed
    to mainnet program `ESa89R5Es3rJ5mnwGybVRG1GrNt9etP11Z5V2QWD4edv`.
  - `--features medium`: 372_280 bytes (1024 accounts).
  - default: 1_484_728 bytes (4096 accounts).
- `detectSlabLayout` checks V12_19 sizes before V12_17 SBF. The
  collision (94168 in both) resolves to V12_19 in practice because the
  deployed program produces v12.19 slabs only.
- `parseEngine` recognises `engineOff === 600` as V12_19 SBF (same
  internals as V12_17 SBF).

### Mainnet state at release

- program `ESa89R5...` upgraded to v12.19 `--features small`.
- last deployed slot 416196178.
- new binary 626,136 bytes (sha256 `205c0e77865612bd3a529bd851a956acb712543faede318a79c2765ebaa032ea`).

---

## [2.0.0-rc.1] — 2026-04-28

Single-target SDK aligned to wrapper v12.19 (PR #271, branch
sync/v12.19-wrapper, commit d760fc4). The dual v12.17/v12.19 target shape
introduced in 2.0.0-rc.0 is removed because the stale mainnet program at
ESa89R5Es3rJ5mnwGybVRG1GrNt9etP11Z5V2QWD4edv is being abandoned and the
v12.19 deployment is the next mainnet upgrade.

### Removed

- `src/vanilla.ts` and the `@percolatorct/sdk/vanilla` subpath export.
- `WrapperTarget` type and every `target?: 'v12.17' | 'v12.19'` parameter.
- v12.17 default branches in `encodeInitMarket` and `encodeUpdateConfig`.
- The throw-without-target gate on `encodeInitSharedVault`,
  `encodeAllocateMarket`, `encodeQueueWithdrawalSV`,
  `encodeClaimEpochWithdrawal`, `encodeAdvanceEpoch`.
- `test/parity/v12.17-encoder-bytes.parity.test.ts` and
  `fixtures/parity/v12.17-encoder-bytes.json`.
- `test/vanilla.test.ts` and `VANILLA.md`.

### Changed

- `encodeInitMarket` always emits the 304-byte v12.19 base payload.
  Previously defaulted to 344-byte v12.17 layout. Wrapper anchor:
  `src/percolator.rs:1786` (handle_init_market decode in d760fc4).
- `encodeUpdateConfig` always emits 35 bytes including
  `tvl_insurance_cap_mult: u16`. Wrapper anchor:
  `src/percolator.rs:2027-2041` (handle_update_config decode).
- 5 PERC-628 shared-vault encoders (tags 59-63) emit valid v12.19 bytes
  unconditionally.

### Fixed

- **H-1 ACCOUNTS_TRADE_NOCPI: 4 -> 5** accounts. Inserts clock at index 3.
  Wrapper: `src/percolator.rs:8484` expect_len(5).
- **H-2 ACCOUNTS_TOPUP_INSURANCE: 5 -> 6**. Appends clock at index 5.
  Wrapper: `src/percolator.rs:9256` expect_len(6).
- **H-3 ACCOUNTS_UPDATE_CONFIG: 2 -> 3**. Appends clock at index 2.
  Wrapper: `src/percolator.rs:9544` accepts 3 OR 4 (canonical 3-form).
- **H-4 ACCOUNTS_SET_ORACLE_PRICE_CAP: 2 -> 3**. Appends clock at index 2.
  Wrapper: `src/percolator.rs:9654` expect_len(3).
- **H-5 ACCOUNTS_RESOLVE_MARKET: 2 -> 4**. Appends clock + oracle.
  Wrapper: `src/percolator.rs:9748` expect_len(4).
- **H-7 deriveInsuranceLpMint** seed `"ins_lp"` -> `"lp_vault_mint"`.
  Wrapper: `src/percolator.rs:2543` derive_lp_vault_mint.

### Deferred

- **B-9 V12_19 slab layout descriptor** — V12_19 tier sizes
  (19_640 / 94_168 / 372_280 / 1_484_728) collide with V12_17 SBF tier
  sizes. Disambiguator + buildLayoutV12_19 land post-mainnet-deploy when
  a real v12.19 slab can be fingerprinted. Tracked in
  `audit-2026-04-28-v12.19/FINAL.md`.
- **W-1 wrapper sdk_parity_fixtures.rs** missing `UpdateAuthority` tag 83.
  One-line wrapper patch deferred to user (see
  `audit-2026-04-28-v12.19/phase-4-deferred.md`). `pnpm run parity:check`
  remains red until that lands on PR #271.

### Gates

- `pnpm test`: 792 PASS / 31 SKIPPED (was 832 in rc.0, lost 40 from
  dropped vanilla + v12.17 parity tests).
- `pnpm lint`: clean.
- `pnpm build`: clean. `dist/index.js` = 264 KB (no `dist/vanilla.js`).
- `pnpm run parity:check`: red until W-1 wrapper patch lands.

---

## [2.0.0-rc.0] — 2026-04-27

Two-track package split. Adds `@percolatorct/sdk/vanilla` subpath with
the minimal v12.17.7 deployed-line encoder surface (27 instructions,
28 KB bundle). The default `@percolatorct/sdk` import is unchanged
and continues to expose the full fork-extended surface.

Major version bump because the new subpath export is part of the
public API surface contract per SemVer §5.

### Added

- `src/vanilla.ts` entry point.
- `package.json` `exports` field maps `./vanilla`.
- `tsup.config.ts` emits `dist/vanilla.js` and `dist/vanilla.d.ts`.
- `test/vanilla.test.ts` enforces export-set invariant against
  `audit-2026-04-27/vanilla-subset.md`.
- `VANILLA.md` documents the subset and when to use it.

### Changed

- README adds "two flavors" section.

### Coverage

Tests: 826 -> 832 PASS. 31 SKIPPED unchanged. Bundle sizes:
`dist/index.js` 265 KB, `dist/vanilla.js` 28 KB.

---

## [1.0.0-beta.39-presync] — 2026-04-27

v12.19 forward-port + v12.20 prep. Cut on `sync/v12.19-sdk` branch
because PR #88 (engine) and PR #271 (wrapper) are still OPEN MERGEABLE
at the time of cut. NPM publish is blocked until both PRs merge.

### Added

- `WrapperTarget` type. Encoders whose wire format diverges between
  v12.17 and v12.19 accept `target?: 'v12.17' | 'v12.19'` defaulting
  to `'v12.17'` for backward compatibility.
- `encodeUpdateConfig({ target: 'v12.19', tvlInsuranceCapMult })`
  appends `u16` field for the v12.19 35-byte payload. Wrapper
  anchor: src/percolator.rs:2027 (decode).
- `encodeInitMarket({ target: 'v12.19', ... })` produces the 304-byte
  base payload (drops `maxInsuranceFloor`, `minOraclePriceCap`,
  `minInitialDeposit`). Wrapper anchor: src/percolator.rs:1789-1893.
- PERC-628 shared vault encoders un-throw under `target: 'v12.19'`:
  `encodeInitSharedVault`, `encodeAllocateMarket`,
  `encodeQueueWithdrawalSV`, `encodeClaimEpochWithdrawal`,
  `encodeAdvanceEpoch`. Wrapper anchors: src/percolator.rs:2249-2263.
- 17 v12.19 byte-parity tests at
  `test/parity/v12.19-encoder-bytes.parity.test.ts`.

### Changed

- README documents the new wrapper-version target convention.

### Deferred

`audit-2026-04-27/v12.20-design-notes.md` covers three upstream wrapper
commits (`c175ec4`, `f04720e`, `5229c1c`) deferred per the freeze
policy. Each has a documented migration plan for the next sync session.

### Coverage

Tests: 809 -> 826 PASS. 31 SKIPPED unchanged.

---

## [1.0.0-beta.38] — 2026-04-27

Coverage and correctness audit on the v12.17.7 deployed line. Audit
artifacts under `audit-2026-04-27/`. Wrapper baseline d760fc4
(tag h-new-1-resolved).

### Added

- `encodeUpdateAuthority` (tag 83). v12.18.x 4-way authority split.
  `AUTHORITY_KIND` const map with `Admin=0`, `HyperpMark=1`,
  `Insurance=2`, `InsuranceOperator=4`. Wrapper anchor:
  `src/percolator.rs:6876`.
- `encodeReclaimEmptyAccount` (tag 25). Wrapper handler at
  `src/percolator.rs:10470`. Permissionless §2.6 / §10.7.
- `encodeSettleAccount` (tag 26). Wrapper handler at
  `src/percolator.rs:10503`. Permissionless §10.2.
- `encodeDepositFeeCredits` (tag 27). Wrapper handler at
  `src/percolator.rs:10557`. Owner-only §10.3.1.
- `encodeConvertReleasedPnl` (tag 28). Wrapper handler at
  `src/percolator.rs:10636`. Owner-only §10.4.1.
- `ACCOUNTS_RECLAIM_EMPTY_ACCOUNT`, `ACCOUNTS_SETTLE_ACCOUNT`,
  `ACCOUNTS_DEPOSIT_FEE_CREDITS`, `ACCOUNTS_CONVERT_RELEASED_PNL`,
  `ACCOUNTS_SET_INSURANCE_WITHDRAW_POLICY`, `ACCOUNTS_UPDATE_AUTHORITY`.
- 27 byte-level parity tests under `test/parity/v12.17-encoder-bytes.parity.test.ts`
  pinning encoder output against wrapper decode positions documented
  in `audit-2026-04-27/borsh-audit.md`.
- Coverage gate test enumerating the v12.17.7 reachable instruction
  set and asserting every name has an `IX_TAG` entry.
- `UpdateAuthority` entry in `specs/wrapper-tags.json` and the
  `parity-fixtures.test.ts` `sdkMap`.

### Changed

- `encodeUpdateConfig` jsdoc now documents the v12.17 vs v12.19
  wire format split. v12.17 stays at 33 bytes (4 funding fields).
  v12.19 adds `tvl_insurance_cap_mult: u16` for 35-byte total per
  wrapper commit `4ec51cc`. The v12.19 SDK target lands in beta.39.

### Audit findings

- 0 BLOCKING issues.
- 2 HIGH (G-1 UpdateConfig drift v12.19-only, G-2 UpdateAuthority encoder
  missing). G-2 fixed here. G-1 deferred to beta.39 (v12.19 target).
- 4 MEDIUM (G-3 missing per-account encoders 25-28, G-5 deprecated-but-
  handler-exists tags 59-63, G-6 wrapper parity binary missing tag 83,
  G-7 zero parity coverage). G-3 + G-7 fixed here. G-5 deferred to
  beta.39. G-6 logged at `audit-2026-04-27/wrapper-findings.md`.
- 1 LOW (G-4 missing `ACCOUNTS_SET_INSURANCE_WITHDRAW_POLICY`). Fixed.
- 11 deprecated-both-sides entries verified correct.

### Wrapper findings

`audit-2026-04-27/wrapper-findings.md` records one wrapper-side issue:
`src/bin/sdk_parity_fixtures.rs` omits tag 83 UpdateAuthority. Cannot
push wrapper from this session. Tracked for the next wrapper sync.

### Coverage

Tests: 782 -> 809 PASS. 31 SKIPPED unchanged.

---

## [1.0.0-beta.33] — 2026-04-19

### Fixed

- Corrected SDK drift against the live `percolator-stake`, `percolator-prog`, and `percolator-nft` programs.
- Stake SDK now treats tombstoned admin proxy tags `5-9` and `11` as removed, keeps tag `10` aligned with `ReturnInsurance`, and adds live tag `18` for `SetMarketResolved`.
- Standalone NFT parsing now decodes `positionOwner` from the current on-chain account layout.
- Wrapper instruction encoders for removed or disabled paths now fail fast instead of serializing dead tags.
- Added missing account-order specs for active wrapper handlers including permissionless resolve, resolved force-close, LP vault flows, dispute flows, LP collateral, offset pairs, and orphan recovery.

### Changed

- Tightened parity tests so they assert current on-chain behavior instead of accepting legacy instruction layouts.

## [1.0.0-beta.29] — 2026-04-17

- **BREAKING**: Removed `encodeSetOracleAuthority` (IX 16) and `encodePushOraclePrice` (IX 17). The on-chain program no longer supports admin-pushed oracle prices; all live markets must use Pyth, Chainlink, or Hyperp DEX-fed oracles. Phase G of pre-audit hardening — see percolator-prog commit 5391dc4.

---

## [1.0.0-beta.1] — 2026-04-04

### Changed

- **Version bump to 1.0.0-beta.1** (PERC-8474): SDK is functionally complete and mainnet-ready.
  All 709 tests passing. Bumped from `0.5.1` to `1.0.0-beta.1` for public release preparation.

- **`package.json` exports condition order fixed**: `types` condition moved before `import`/`require`
  to resolve tsup build warnings and follow TypeScript `moduleResolution: "bundler"` best practice.

### Notes

- Not yet published to npm. Awaiting Helius API key provisioning + mainnet market deployment.
- See `RELEASE.md` for full release notes, install instructions, and migration guide.

---

## [1.0.0-rc.6] — 2026-04-04

### Added

- **RPC connection pool (`RpcPool`)** (PR#123, PERC-8453): Multi-endpoint connection pool
  with configurable failover and weighted round-robin strategies. Automatically retries
  transient errors (429, 502, 503, 504, network errors) with exponential backoff. Marks
  endpoints unhealthy after consecutive failures and recovers them automatically.

- **Configurable retry logic (`withRetry`)** (PERC-8453): Standalone exponential-backoff
  retry wrapper for any async function. Supports `maxRetries` (default 3), `baseDelayMs`
  (default 500ms), `maxDelayMs` (default 10s), configurable `jitterFactor`, and custom
  `retryableStatusCodes`.

- **RPC health probe (`checkRpcHealth`)** (PERC-8453): Utility that probes an RPC endpoint
  by calling `getSlot()` and measuring round-trip latency. Returns `{ healthy, latencyMs,
  slot, error }`. Also available as `pool.healthCheck()` for all endpoints at once.

- **Request timeout configuration** (PERC-8453): `RpcPool` supports `requestTimeoutMs`
  (default 30s) applied to every `call()` via `Promise.race`.

- **Full TypeScript types** (PERC-8453): `RetryConfig`, `RpcEndpointConfig`,
  `RpcPoolConfig`, `SelectionStrategy`, `RpcHealthResult` — all exported.

- **57 unit tests** for retry logic, pool behavior, failover, round-robin, timeout handling,
  and health probing.

---

## [1.0.0-rc.5] — 2026-04-04

### Added

- **Tier-3 static bundle fallback for `discoverMarkets()`** (PR#119, PERC-8435):
  When both `getProgramAccounts` (tier 1) and the REST API (tier 2) are unavailable,
  `discoverMarkets()` now falls back to a bundled static list of known slab addresses.
  Addresses are fetched on-chain via `getMarketsByAddress` (`getMultipleAccounts`),
  ensuring all data is still verified on-chain. Enabled by passing `network: "mainnet"`
  (or `"devnet"`) in `DiscoverMarketsOptions`.

- **`discoverMarketsViaStaticBundle()`** (PERC-8435): Standalone function to discover
  markets from a static address list. Used internally by tier-3 fallback and also
  available as a public API for callers who want direct control.

- **Static market registry** (PERC-8435): `getStaticMarkets()`, `registerStaticMarkets()`,
  and `clearStaticMarkets()` — runtime-extensible registry of known slab addresses per
  network. Bundled lists can be augmented at runtime before calling `discoverMarkets()`.

---

## [1.0.0-rc.4] — 2026-04-04

### Added

- **`discoverMarketsViaApi()`** (PR#118, PERC-8424, GH#59): API-first market discovery —
  queries the Percolator REST API (`GET /markets`) for slab addresses, then fetches full
  on-chain data via `getMarketsByAddress` (`getMultipleAccounts`). Works on any RPC
  endpoint including public mainnet nodes. Recommended for mainnet users without a
  Helius API key.

- **`apiBaseUrl` option for `discoverMarkets()`** (PERC-8424, GH#59): When set,
  `discoverMarkets()` automatically falls back to the REST API if `getProgramAccounts`
  returns 0 results or is rejected by the RPC node. Combined with `apiTimeoutMs` for
  timeout control. Enables graceful degradation on public RPCs.

### Changed

- **`discoverMarkets()` memcmp fallback resilience** (PERC-8424): The memcmp fallback
  path (used when all dataSize tier queries fail) now catches its own errors instead of
  propagating, allowing the API fallback to execute when available.

---

## [1.0.0-rc.3] — 2026-04-04

### Added

- **`getMarketsByAddress()`** (PR#105, PERC-8407, GH#59): Fetch and parse Percolator
  markets by known slab addresses using `getMultipleAccounts`. Unlike `discoverMarkets()`
  (which uses `getProgramAccounts` — blocked on public mainnet RPCs), this works on any
  RPC endpoint including `api.mainnet-beta.solana.com`. Supports batching (max 100 per
  call), inter-batch delay, and graceful skipping of invalid/missing accounts.

---

## [1.0.0-rc.2] — 2026-04-04

Post-merge hardening release. 14 PRs merged since rc.1: 5 new utility functions,
8 security/correctness fixes from extended audit, and 1 regression fix.

### New Exports

| Export | PR | Description |
|--------|-----|-------------|
| `computeMaxWithdrawable` | #88 | Calculate maximum withdrawable amount for a position |
| `isAccountFlat` | #89 | Check if an account has no open positions |
| `filterOpenPositions` | #89 | Filter account list to only accounts with open positions |
| `computeWarmupProgress` | #90 | Track position warmup countdown toward full leverage |
| `getSlabHealth` | #92 | Assess market slab health status (utilization, capacity) |

### Fixed

- **`isAdlTriggered` regression** (PR#103, GH#102): Returns `false` for unrecognized slab
  layouts instead of throwing. Defensive fix — matches catch-all behavior at function bottom.
  (PERC-8402)

- **`encodePushOraclePrice` validation** (PR#91): Input validation added to oracle price
  push instruction — rejects invalid price/exponent/confidence inputs before encoding.

- **`computeWarmupLeverageCap` negative input** (PR#94, medium): Negative warmup progress
  values now throw instead of producing nonsensical leverage caps.

- **`computeEmaMarkPrice` overflow** (PR#95, medium): Divides early to prevent integer
  overflow when EMA inputs approach `BigInt(2^53)` boundary.

- **`computeMeteoraDlmmPriceE6` unbounded loop** (PR#96, medium): Exponentiation loop now
  has iteration limit (256) to prevent DoS on malicious bin step values.

- **ADL event parsing truncation** (PR#97, medium): `targetIdx` validated against u16 range
  before `BigInt`→`Number` conversion to prevent silent truncation.

- **`parseAccount` bounds check** (PR#98, medium): `acctOwnerOff` validated against buffer
  length before read — prevents out-of-bounds access on truncated slab data.

- **Validation function Number truncation** (PR#99, low): `Number.MAX_SAFE_INTEGER` checks
  added to all validation utility functions that convert BigInt to Number.

- **ADL ranking sign convention** (PR#100, low): Explicit validation that long-side PnL > 0
  and short-side PnL < 0 in ADL ranking — rejects reversed-sign positions.

### Known Issues

- **GH#59**: `discoverMarkets()` requires a Helius (or equivalent) paid-tier RPC on mainnet.
  Public `api.mainnet-beta.solana.com` rejects `getProgramAccounts`. The `sequential: true`
  mode with retry also fails because the public RPC blocks the call entirely, not just
  rate-limits it. **Workaround for public RPC users**: not currently possible for market
  discovery. Consumers must use a paid RPC provider that supports `getProgramAccounts`.
  A future `getMarketsByAddress()` function using `getMultipleAccounts` (which public RPCs
  do support) is planned as an alternative for callers who already know market addresses.

---

## [1.0.0-rc.1] — 2026-03-31

This is the first release-candidate for `@percolator/sdk` v1. It targets the Percolator V_ADL
on-chain program (mainnet + devnet) and includes every breaking change and new API introduced
since the `0.2.0` baseline.

### Breaking Changes

- **`parseSlab` / `detectSlabLayout` now throw on unrecognized slab sizes.**
  Previously, unrecognized sizes silently returned a null layout or fell back to a best-guess
  parse. Now `detectSlabLayout` returns `null` and callers (including `parseEngine`) throw
  a descriptive error. Update any catch logic that expected a silent fallback.

- **`readNonce` / `readLastThrUpdateSlot` throw on null layout.**
  Both functions now throw `Error("slab layout is null — cannot read nonce/slot")` when
  called with a buffer that has no recognized layout, instead of returning `0n` silently.

- **`computePnlPercent` now throws on BigInt-to-Number precision loss.**
  When `capital` exceeds `Number.MAX_SAFE_INTEGER` the function now throws rather than
  silently returning an inaccurate float. Use the BigInt-based path or scale inputs down.

- **`encodeExecuteAdl` validates `targetIdx` range.**
  Passing a `targetIdx < 0` or `targetIdx > 65535` now throws immediately with a clear message
  instead of silently encoding a truncated u16.

- **`buildIx` / `simulateOrSend` validate `signers` array.**
  Passing an empty signers array now throws before hitting the RPC, rather than causing an
  opaque "missing signature" RPC error.

- **`getProgramId` / `getMatcherProgramId` / `getCurrentNetwork` default to `"devnet"`.**
  The default is intentionally devnet for safety (PERC-697). Pass `"mainnet"` explicitly or set
  `NETWORK=mainnet` in the environment for mainnet operations. Production deployments (Railway)
  always set `NETWORK` explicitly.

- **`encodeSetOiImbalanceHardBlock` / `encodeSetOracleAuthority` tag slots changed.**
  These were emitted with incorrect tags in `0.1.x`. Tags are now correct:
  `SetOiImbalanceHardBlock = 71`, `SetOracleAuthority = 16`.

### New Exports

The following symbols are now part of the public API (all re-exported from the root index):

#### ADL types and functions (PERC-8278 / PERC-8312)

| Export | Description |
|--------|-------------|
| `AdlRankedPosition` | Ranked position record (idx, pnl, pnlPct, side, adl_rank) |
| `AdlRankingResult` | Full ranking snapshot: `ranked[]`, top `longs`/`shorts`, `isTriggered` |
| `AdlEvent` | Decoded on-chain `ExecuteAdl` event log entry |
| `AdlApiRanking` | Single ranked position from `/api/adl/rankings` HTTP endpoint |
| `AdlApiResult` | Full HTTP API response including trigger flags and insurance state |
| `AdlSide` | `"long" \| "short"` |
| `fetchAdlRankedPositions` | Fetch slab, rank all open positions by PnL% (requires RPC) |
| `rankAdlPositions` | Pure (no-RPC) ranking of already-fetched slab bytes |
| `isAdlTriggered` | Check if slab's `pnl_pos_tot` exceeds `max_pnl_cap` |
| `buildAdlInstruction` | Build a single `ExecuteAdl` `TransactionInstruction` |
| `buildAdlTransaction` | Fetch + rank + pick top target + return instruction |
| `parseAdlEvent` | Decode `AdlEvent` from transaction log lines |
| `fetchAdlRankings` | Fetch ADL rankings from `/api/adl/rankings` HTTP endpoint |

#### Error codes 61–65

| Code | Name | Trigger |
|------|------|---------|
| 61 | `EngineSideBlocked` | Trade blocked — dominant side in DrainOnly/ResetPending mode |
| 62 | `EngineCorruptState` | Critical: slab state invariant violated |
| 63 | `InsuranceFundNotDepleted` | ADL rejected — insurance fund still has balance > 0 |
| 64 | `NoAdlCandidates` | ADL rejected — no eligible positions to deleverage |
| 65 | `BankruptPositionAlreadyClosed` | ADL rejected — target position already closed |

All five codes are included in `PERCOLATOR_ERRORS`, returned by `decodeError(code)`,
and parsed automatically by `parseErrorFromLogs(logs)`.

#### Admin instruction helpers (PERC-8110 / PERC-8180)

| Export | Description |
|--------|-------------|
| `encodeSetOiImbalanceHardBlock` | Encode `SetOiImbalanceHardBlock` instruction data (tag=71) |
| `ACCOUNTS_SET_OI_IMBALANCE_HARD_BLOCK` | Account descriptor for the instruction |
| `encodeSetOracleAuthority` | Encode `SetOracleAuthority` instruction data (tag=16) |
| `ACCOUNTS_SET_ORACLE_AUTHORITY` | Account descriptor for the instruction |
| `IX_TAG` | Instruction tag enum — all 65+ instruction tags |

#### Shared vault instructions (PERC-628)

`QueueWithdrawalSV`, `ClaimEpochWithdrawal`, `AdvanceEpoch` are now exported instruction tags.

#### Slab layout constants (PERC-8271)

| Export | Description |
|--------|-------------|
| `SLAB_TIERS_V_ADL` | ADL-upgraded slab tier sizes (SLAB_LEN = 1,288,304 bytes) |
| `ALL_TIERS` | All known slab tier sizes for multi-tier market discovery |
| `validateSlabDataSize` | Returns true if size matches a known tier |

### Fixed

- **Security audit (0x-SquidSol, PR#82):** 20 hardening fixes merged from independent audit:
  - `encU8` / `encU16` / `encU32`: range-check before encode — prevents silent truncation
  - `encPubkey`: descriptive error for invalid inputs (null, wrong length, non-base58)
  - `computePnlPercent`: BigInt-to-Number precision guard
  - `parseErrorFromLogs`: hex string bounded to 8 chars to prevent ReDoS
  - `buildAdlInstruction`: signer array and `targetIdx` validation
  - `stake.ts`: Buffer removed — fully browser-compatible via `DataView`
  - `price-router`: removed `as any` casts; added URL-encode for token mint; default fetch timeout
  - `dex-oracle`: `decimals` and `binStep` validated to prevent arithmetic DoS
  - `config`: `process.env` reads guarded for browser environments
  - `slab`: `postBitmap` guard to prevent misreading V1D engine fields
  - `slab`: bitmap–capacity mismatch warning logged when `usedAccounts > slabCapacity`
  - `discovery`: unrecognized slab layouts skipped with warning instead of fallback parse
  - `simulateOrSend`: non-ok HTTP response handled before null-deref

- **RPC concurrency cap** (PR#50): `discoverMarkets()` now caps parallel tier queries at 6
  (configurable via `maxParallelTiers`). This prevents accidental RPC storms when using public
  or free-tier endpoints. On a Helius Starter plan, pass `sequential: true` to serialize
  tier queries with exponential backoff.

- **Market discovery memcmp fallback** (PR#9): If the primary `getProgramAccounts` with
  `dataSize` filter returns empty, the SDK now retries with a memcmp magic-byte filter.

- **V1 slab layout** (PR#12): `SLAB_TIERS` updated to match deployed V1 on-chain values.

- **V_ADL slab SLAB_LEN** (PERC-8271): Updated from 1,025,880 to 1,288,304 bytes after
  `Account` and `RiskEngine` struct additions for ADL state fields.

- **Mainnet program IDs** (GH#1689): `getProgramId("mainnet")` and `getMatcherProgramId("mainnet")`
  now return the correct deployed mainnet addresses.

- **`parseEngine` exception handling:** Wrapped in try/catch — malformed slab data logs a
  warning and returns `null` instead of crashing the caller.

### Deprecated

- `discoverMarkets()` called without `maxParallelTiers` on public RPC endpoints may return
  partial results or 429 errors. Pass `{ sequential: true }` or use a Helius paid-tier key.
  This behaviour will be enforced in `1.0.0` final.

---

## [0.2.0] — 2026-01-10

Initial public release. See git history for full commit log.
