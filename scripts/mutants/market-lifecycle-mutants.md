# market-lifecycle.ts mutation report (2026-12-11)

Target: `src/solana/market-lifecycle.ts` on feat/v22-sdk-growth 7b18ba6f (file byte-identical to d74de219).
Baseline: the 8 importer files pass 174/174 (`npx vitest run --maxWorkers=4 <8 files>`, 43 s).

Test files run per mutant (`git grep -lE` on the module name and its exports, under test/):
close-slab-aux-v22, creator-fee-payee-v22, market-lifecycle-partial-fee-backing, market-lifecycle-program-diff,
market-lifecycle-unbacked-fee, market-lifecycle, p3, reduce-only-exit-effq (`.test.ts`).

**Result: 62 mutants, 55 killed, 7 survived (6 real test gaps, 1 equivalent).**

Rerun: `node scripts/mutants/market-lifecycle-mutants.mjs /tmp/mlm [id,id,...]` (results in /tmp/mlm/results.json; the file is restored after each mutant and on SIGINT/SIGTERM).
`MLM_TESTS="test/x.test.ts ..."` overrides the test set.

## Survivors and killing assertions

Each killing assertion below passes on base. It was checked against every survivor (in the scratch file `test/zz-mlm-killers.test.ts`,
deleted afterwards) and kills all of them except the equivalent one.

| id | diff | killing assertion (none of the existing tests checks this) |
|---|---|---|
| TS-no-length | `data.length === V17_HEADER_LEN && data[V17_KIND_OFF] === 8` → `data[V17_KIND_OFF] === 8` | `const a = new Uint8Array(17); a[10] = 8; expect(isClosedMarketTombstone(a)).toBe(false)` |
| TS-length-ge | `data.length === V17_HEADER_LEN` → `>=` | same assertion as above (17-byte account with kind byte 8) |
| PF-swap-dest-vault | tag 84 `destToken: a.protocolFee.destToken, vaultToken: a.vaultToken` swapped | `ix84.keys[2].pubkey == protocolFee.destToken && ix84.keys[3].pubkey == vaultToken` |
| IN-swap-dest-vault | tag 41 `destToken` / `vaultToken` swapped | `ix41.keys[2].pubkey == insuranceRecredit.destToken && ix41.keys[3].pubkey == vaultToken` |
| IN-ledger-readonly | ledger meta `isWritable: true` → `false` | `expect(ix41.keys[6]).toEqual({ pubkey: ledger, isSigner: false, isWritable: true })` |
| CL-epoch-plus1 | `encodeCloseSlab(a.closeAuthorityEpoch)` → `(+ 1n)` | last ix: `data.length == 9`, `data[0] == 13`, `getBigUint64(1, true) == closeAuthorityEpoch` |
| GS-tx2-keeps-creator | tx2 drops `creatorFees: []` (keeps the caller's legs) | **Equivalent.** tx2 forces `payeeGraceOver`, so Payee legs are skipped and Refused legs are skipped anyway. An AdminSigned leg throws in tx2 only if tx2's backing at the check is not 0, and that backing is ≤ backing2, which is tx1's backing at its own check. So tx1 would already have thrown. No test can kill it. |

Swapping the vault/dest tokens matters most: tag 84 or tag 41 would then send funds from the destination into the vault.
The handler's vault-key check probably refuses that, which would make it a failed transaction rather than lost funds. This report did not check the handler.
The existing tests check only the tags and ordering of 84/41, not their key positions.

## Full table

| id | mutant | status | failed/total | first killing test |
|---|---|---|---|---|
| RR-swap-market-portfolio | swap market/portfolio metas | KILLED | 1/174 | test/market-lifecycle.test.ts › tag 44 RebalanceReduce encodes tag 44 + portfolio_id u64 + position_epoch u64 + asset u16 + reduce_q u128 (35  |
| RR-owner-writable | owner writable true | KILLED | 1/174 | test/market-lifecycle.test.ts › tag 44 RebalanceReduce encodes tag 44 + portfolio_id u64 + position_epoch u64 + asset u16 + reduce_q u128 (35  |
| RR-owner-not-signer | owner signer false | KILLED | 1/174 | test/market-lifecycle.test.ts › tag 44 RebalanceReduce encodes tag 44 + portfolio_id u64 + position_epoch u64 + asset u16 + reduce_q u128 (35  |
| RR-market-readonly | market writable false | KILLED | 1/174 | test/market-lifecycle.test.ts › tag 44 RebalanceReduce encodes tag 44 + portfolio_id u64 + position_epoch u64 + asset u16 + reduce_q u128 (35  |
| RR-portfolio-readonly | portfolio writable false | KILLED | 1/174 | test/market-lifecycle.test.ts › tag 44 RebalanceReduce encodes tag 44 + portfolio_id u64 + position_epoch u64 + asset u16 + reduce_q u128 (35  |
| RR-reduceQ-zero-ok | reduceQ guard <= → < | KILLED | 1/174 | test/market-lifecycle.test.ts › tag 44 RebalanceReduce encodes tag 44 + portfolio_id u64 + position_epoch u64 + asset u16 + reduce_q u128 (35  |
| RR-swap-id-epoch | swap portfolioId/positionEpoch in data | KILLED | 11/174 | test/market-lifecycle.test.ts › tag 44 RebalanceReduce encodes tag 44 + portfolio_id u64 + position_epoch u64 + asset u16 + reduce_q u128 (35  |
| PRE-ignore-active | leg filter drops l.active | KILLED | 1/174 | test/reduce-only-exit-effq.test.ts › planReduceOnlyExit vs the engine tag-44 rule (real v18 portfolio bytes) 'inactive slot with a stale basis firs |
| PRE-ignore-asset | leg filter drops assetIndex match | KILLED | 2/174 | test/market-lifecycle.test.ts › tag 44 RebalanceReduce planReduceOnlyExit reads a real v18 portfolio (devnet fixture) and reduces the whole le |
| PRE-no-abs | reduceQ = signed basisPosQ | KILLED | 11/174 | test/market-lifecycle.test.ts › tag 44 RebalanceReduce planReduceOnlyExit reads a real v18 portfolio (devnet fixture) and reduces the whole le |
| PRE-side-flip | side long/short flipped | KILLED | 10/174 | test/market-lifecycle.test.ts › tag 44 RebalanceReduce planReduceOnlyExit reads a real v18 portfolio (devnet fixture) and reduces the whole le |
| PRE-epoch-from-id | positionEpoch read from portfolioId | KILLED | 10/174 | test/market-lifecycle.test.ts › tag 44 RebalanceReduce planReduceOnlyExit reads a real v18 portfolio (devnet fixture) and reduces the whole le |
| TS-kind-8-to-7 | V17_KIND_CLOSED_MARKET 8 → 7 | KILLED | 1/174 | test/market-lifecycle-program-diff.test.ts › market-lifecycle vs wrapper handler parsing payee-grace sequence: tx2 tag 84 amount 0 carries live epoch; tomb |
| TS-no-length | length check removed | SURVIVED | 0/174 | — |
| TS-no-kind | kind check removed | KILLED | 1/174 | test/market-lifecycle.test.ts › CloseSlab retirement plan isClosedMarketTombstone: 16-byte header with kind 8 (or gone) = retired; a full mark |
| TS-and-to-or | && → || | KILLED | 1/174 | test/market-lifecycle.test.ts › CloseSlab retirement plan isClosedMarketTombstone: 16-byte header with kind 8 (or gone) = retired; a full mark |
| TS-null-false | null data → false | KILLED | 1/174 | test/market-lifecycle.test.ts › CloseSlab retirement plan isClosedMarketTombstone: 16-byte header with kind 8 (or gone) = retired; a full mark |
| TS-length-ge | length === → >= | SURVIVED | 0/174 | — |
| CS-no-lpvault-throw | hasLpVault throw removed | KILLED | 1/174 | test/market-lifecycle.test.ts › CloseSlab retirement plan refuses a market with an Earn LP vault (never retirable; rent unrecoverable) |
| CS-no-tokenprog-check | assertClassicTokenProgram skipped | KILLED | 2/174 | test/market-lifecycle.test.ts › CloseSlab retirement plan rejects a Token-2022 tokenProgram (TransferFee mints would mis-account the vault); c |
| CS-no-neg-backing-throw | negative feeBackingAtoms allowed | KILLED | 1/174 | test/market-lifecycle-unbacked-fee.test.ts › unchanged when the pool backs the fees or the caller does not pass it rejects a negative feeBackingAtoms |
| PF-owed-ge-zero | protocol leg planned at owed 0 | KILLED | 3/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs prog #651: the sequence after the grace = [CloseSlab re-book] then  |
| PF-ignore-zero-backing | protocol leg planned at backing 0 | KILLED | 5/174 | test/market-lifecycle-partial-fee-backing.test.ts › planCloseSlabAttempt with a partially backed fee pool payee-grace tx2 only claims what tx1's tag 84 left in th |
| PF-no-backing-spend | tag 84 does not spend backing | KILLED | 6/174 | test/market-lifecycle-partial-fee-backing.test.ts › planCloseSlabAttempt with a partially backed fee pool drops tag 90 when tag 84 spends the whole pool (pool 100 |
| PF-amount-owed | tag 84 amount owed instead of 0 (all) | KILLED | 2/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs prog #651: the sequence after the grace = [CloseSlab re-book] then  |
| PF-swap-dest-vault | tag 84 swap destToken/vaultToken | SURVIVED | 0/174 | — |
| IN-amount-ge-zero | tag 41 planned at amount 0 | KILLED | 1/174 | test/market-lifecycle.test.ts › planCloseSlabAttempt creator-fee legs ignores insuranceRecredit with amount 0 and omits the ledger key when ab |
| IN-ledger-readonly | insurance ledger writable false | SURVIVED | 0/174 | — |
| IN-drop-ledger | insurance ledger meta dropped | KILLED | 1/174 | test/market-lifecycle.test.ts › CloseSlab retirement plan orders 84 (amount 0) → 41 (re-credited amount) → 13 in one attempt |
| IN-swap-dest-vault | tag 41 swap destToken/vaultToken | SURVIVED | 0/174 | — |
| CF-drop-leg | creator-fee claim ixs not pushed | KILLED | 17/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs a payee pot is paid (ATA + tag 90 to the payee) BEFORE CloseSlab |
| CF-no-grace-skip | payeeGraceOver skip removed | KILLED | 7/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs prog #651: after the grace no tag 90 is bundled (it may not land);  |
| CF-plan-refused | Refused route not skipped | KILLED | 2/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs orders after tag 84 and handles several assets; Refused and zero po |
| CF-owed-zero-planned | owed 0 leg not skipped | KILLED | 3/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs orders after tag 84 and handles several assets; Refused and zero po |
| CF-zero-backing-claims | payee claim at backing 0 | KILLED | 6/174 | test/market-lifecycle-partial-fee-backing.test.ts › planCloseSlabAttempt with a partially backed fee pool drops tag 90 when tag 84 spends the whole pool (pool 100 |
| CF-no-admin-throw | AdminSigned throw removed | KILLED | 7/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs refuses to plan CloseSlab while a live admin's pot is owed, or a pa |
| CF-admin-throw-at-zero | AdminSigned throws even at backing 0 | KILLED | 4/174 | test/market-lifecycle-partial-fee-backing.test.ts › planCloseSlabAttempt with a partially backed fee pool does not throw for an AdminSigned pot that tag 84 left u |
| CF-no-cap | backing cap on payee amount removed | KILLED | 8/174 | test/market-lifecycle-partial-fee-backing.test.ts › planCloseSlabAttempt with a partially backed fee pool caps the payee claim at what tag 84 leaves (pool 120 → t |
| CF-no-range-check | claim amount range check removed | KILLED | 2/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs refuses to plan CloseSlab while a live admin's pot is owed, or a pa |
| CF-no-payee-check | missing payee/vaultMint not thrown | KILLED | 2/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs refuses to plan CloseSlab while a live admin's pot is owed, or a pa |
| CF-caller-market | claim caller = market | KILLED | 1/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs a payee pot is paid (ATA + tag 90 to the payee) BEFORE CloseSlab |
| CL-swap-vault-destAta | CloseSlab swap vault/destAta | KILLED | 1/174 | test/market-lifecycle-program-diff.test.ts › market-lifecycle vs wrapper handler parsing CloseSlab keys follow handle_close_slab :25993 order and flags |
| CL-swap-dest-slab | CloseSlab swap dest/slab | KILLED | 2/174 | test/market-lifecycle-program-diff.test.ts › market-lifecycle vs wrapper handler parsing CloseSlab keys follow handle_close_slab :25993 order and flags |
| CL-secondary-readonly | secondary vault writable false | KILLED | 1/174 | test/market-lifecycle-program-diff.test.ts › market-lifecycle vs wrapper handler parsing secondary-mint market: CloseSlab needs accounts 6,7 (:26215) and t |
| CL-secondary-swap | secondary vault/destAta swapped | KILLED | 2/174 | test/close-slab-aux-v22.test.ts › planCloseSlabAttempt appends the aux tail LAST (after the positional optionals) secondary + residue mint + esc |
| CL-residue-readonly | residueMint writable false | KILLED | 1/174 | test/market-lifecycle-program-diff.test.ts › market-lifecycle vs wrapper handler parsing secondary-mint market: CloseSlab needs accounts 6,7 (:26215) and t |
| CL-escheat-no-require | escheat-without-mint throw removed | KILLED | 1/174 | test/market-lifecycle-program-diff.test.ts › market-lifecycle vs wrapper handler parsing secondary-mint market: CloseSlab needs accounts 6,7 (:26215) and t |
| CL-escheat-readonly | escheat dest writable false | KILLED | 1/174 | test/market-lifecycle-program-diff.test.ts › market-lifecycle vs wrapper handler parsing secondary-mint market: CloseSlab needs accounts 6,7 (:26215) and t |
| AUX-skip | aux tail not appended (skip aux close) | KILLED | 3/174 | test/close-slab-aux-v22.test.ts › planCloseSlabAttempt appends the aux tail LAST (after the positional optionals) no secondary / residue: aux at |
| AUX-readonly | aux metas writable false | KILLED | 2/174 | test/close-slab-aux-v22.test.ts › planCloseSlabAttempt appends the aux tail LAST (after the positional optionals) no secondary / residue: aux at |
| AUX-keep-meta-flags | aux AccountMeta passed through (flags kept) | KILLED | 1/174 | test/close-slab-aux-v22.test.ts › planCloseSlabAttempt appends the aux tail LAST (after the positional optionals) secondary + residue mint + esc |
| AUX-before-residue | aux tail placed before residue accounts | KILLED | 1/174 | test/close-slab-aux-v22.test.ts › planCloseSlabAttempt appends the aux tail LAST (after the positional optionals) secondary + residue mint + esc |
| CL-epoch-plus1 | CloseSlab epoch + 1 | SURVIVED | 0/174 | — |
| GS-reorder-halves | return [tx2, tx1] | KILLED | 4/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs prog #651: the sequence after the grace = [CloseSlab re-book] then  |
| GS-no-protocolFee-throw | missing protocolFee not thrown | KILLED | 2/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs prog #651: the sequence after the grace = [CloseSlab re-book] then  |
| GS-no-rebook-throw | zero rebooked not thrown | KILLED | 2/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs prog #651: the sequence after the grace = [CloseSlab re-book] then  |
| GS-rebook-all-routes | rebooked sums every route | KILLED | 1/174 | test/market-lifecycle.test.ts › planPayeeGraceCloseSequenceV22 throws when there is no unpaid payee pot |
| GS-tx1-grace-false | tx1 payeeGraceOver not forced | KILLED | 5/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs prog #651: the sequence after the grace = [CloseSlab re-book] then  |
| GS-tx2-keeps-creator | tx2 keeps creatorFees | SURVIVED | 0/174 | — |
| GS-tx2-keeps-insurance | tx2 keeps insuranceRecredit | KILLED | 1/174 | test/market-lifecycle.test.ts › planPayeeGraceCloseSequenceV22 returns [tx1: 84,41,13 without tag 90] and [tx2: 84 for the re-booked sum, 13] |
| GS-tx2-owed-original | tx2 protocol owed = original owed | KILLED | 2/174 | test/creator-fee-payee-v22.test.ts › planCloseSlabAttempt with creator-fee legs prog #651: the sequence after the grace = [CloseSlab re-book] then  |
| GS-backing2-unspent | tx2 backing not reduced by tx1 tag 84 | KILLED | 1/174 | test/market-lifecycle-partial-fee-backing.test.ts › planCloseSlabAttempt with a partially backed fee pool payee-grace tx2 only claims what tx1's tag 84 left in th |
