# market-lifecycle plans vs live v2.2 devnet (read-only simulate)

SDK `feat/v22-sdk-growth` @ dbe129c (`src/solana/market-lifecycle.ts` identical to 8b1aa69). No key read, nothing signed or sent.
All sims are unsigned `simulateTransaction` (`sigVerify:false`, `replaceRecentBlockhash`). The fee payer is a recent 5NGg fee payer (`FbTbDeGW…`), used as a pubkey only.

## Verdict: no SDK plan bug. No PR.

Every refusal maps to market state, or to a caller input the planner documents as the caller's job. The 3 markets that can be retired do retire with the SDK plan once the closer's ATA exists (post-state is a 16 B kind-8 tombstone).

## Scope (slots 531,701,237 – 531,711,785, 2026-12-10 23:01–23:45 GMT)

| wrapper | markets | resolved | live | tombstones (kind 8) | portfolios | on resolved markets |
|---|---|---|---|---|---|---|
| 6kpg (`src/config` `PROGRAM_IDS_DEVNET_V22`, deployed aca02ba6) | 71 | **24** | 47 | 0 | 211 | 85 |
| 5NGg (live devnet wrapper, 30081c90) | 34 | **0** | 34 | 0 | 91 | 0 |

The portfolio cap of 200 was not reached (85). No market is "closing": there are no tombstones, and no CloseSlab has landed with a partial scan. The only markets in scope are the 24 resolved 6kpg markets.

## Close plans: 24 markets (`planCloseSlabAttempt`)

Inputs come from live bytes: marketauth as closer, vault = ATA(mint, vault-authority PDA), asset-0 `authority_epoch`, protocol fee owed + `protocol_fee_authority_epoch`, creator legs from `readCreatorFeeClaimStateV22`, aux tail from `fetchCloseSlabAuxTailV22`, and `hasLpVault` from the aux-rent marker registry bit. No market was past the payee grace with a payee pot, so `planPayeeGraceCloseSequenceV22` was never selected.

| outcome | n | program error / CU | cause | SDK plan wrong? |
|---|---|---|---|---|
| SDK threw: "AdminSigned creator pot owed under a live asset_admin" | 14 | bare CloseSlab: 21 EngineLockActive on all 14 (14.2k–34.6k CU) | LP-vault dead-share floor present on all 14 (`close_slab_lp_vault_dead_share_floor_present`, aca `v16_program.rs` handle_close_slab, checked **before** the fee gate). 8 of the 14 also have open portfolios | No. The throw is correct, because the program would refuse 71 if nothing else blocked. But it is not the binding refusal (see note 1) |
| tag 13 → 21 EngineLockActive | 6 | 6.3k–35.8k | LP floor (6/6). DK7FJj and GSJ5Z7 also have 1 open portfolio each. On Su3emG, 63jCws and CRC2so the tag 84 leg ran OK first | No: expected state |
| tag 84 → 21 EngineLockActive | 1 (DZfeLd) | 9,238 | Resolved with 2 open portfolios: tag 84 refuses while `materialized_portfolio_count`/`c_tot` ≠ 0 (aca handle_withdraw_protocol_fee). CloseSlab would refuse for the same reason | No: expected state |
| tag 13 → 11 InvalidTokenAccount | 3 (6mqz4o, Hxmbdd, J7wb6D) | 10.5k / 12.0k / 9.0k | The closer (marketauth) has no collateral ATA; `verify_user_token_account(dest_token…)`. **With an idempotent ATA create in front, the same SDK plan simulates OK and the market becomes a 16 B kind-8 tombstone** (33,948 / 35,448 / 33,948 CU) | No: `closerDestToken` is a caller input (note 2) |
| OK | 0 | | | |

The same plan was also run with `feeBackingAtoms` = the header pool (insurance − source credit reserved − domain budget remaining; this reading leaves out `rent_unrouted`, because no SDK reader exposes it). The instruction list matched the default plan on all 10 planned markets, so no outcome changed.

Per-market rows (route + owed, protocol fee owed, pool, LP floor, open portfolios, result, CU):

| market | plan | creator leg | protocol owed | pool | LP floor | open pf | result | CU | cause |
|---|---|---|---|---|---|---|---|---|---|
| DZfeLdFFz3DMCKcBCtfpDSAq1Fnz4RHDoDtiNBFLc3o | [84,13] | Refused 96000 | 120000 | 600000 | yes | 2 | tag 84: 21 | 9238 | open pf (+floor) |
| Su3emGX1YuyfEevu4HB1ANMXrnGdxcjXcR2JbRvAoGC | [84,13] | Refused 2160000 | 2700000 | 4860000 | yes | 0 | tag 13: 21 | 35829 | floor |
| 25xGmJg5ZaAckSXCnnvhSwsvzJqi82UqpR82UFtsZiNC | throws | AdminSigned 2057940 | 2572424 | 8097346 | yes | 29 | bare 13: 21 | 34588 | floor + 29 pf |
| 5DWaFGSEZ3VesmWuk2Rr2k35nios4R8zz5sx5B4FwFkf | throws | AdminSigned 2024136 | 2530170 | 9057746 | yes | 25 | bare 13: 21 | 30012 | floor + 25 pf |
| 63jCwsLasFSHB1cSgNbZaveKZnpZahxMUiMciMDFJoqL | [84,13] | AdminSigned 0 | 1200000 | 2160000 | yes | 0 | tag 13: 21 | 31307 | floor |
| 68Jqwvd7o5gvsgG9y5d1W4WR141KkhmNNAkhsB5LGkPu | throws | AdminSigned 2106277 | 2632852 | 8289056 | yes | 0 | bare 13: 21 | 23266 | floor |
| 6fonYScxUpeN8782wm1DQMPJVZj5vUGXnKg75GTRSBUF | throws | AdminSigned 7145208 | 8931522 | 31164256 | yes | 0 | bare 13: 21 | 27768 | floor |
| 6mqz4o7juaYYv78oQtrz5fNFPZtvYp8sC1UgdSmWvbNX | [13] | AdminSigned 0 | 0 | 0 | no | 0 | tag 13: 11 | 10524 | closer ATA missing → +ATA: OK, tombstone, 33948 CU |
| 7szMk5jm6piFEGLnowwbAVSBYiLY5RH7QMdnJ9Xjyoht | throws | AdminSigned 96000 | 120000 | 600000 | yes | 2 | bare 13: 21 | 28580 | floor + 2 pf |
| 8JAjikNFneRQXCXAfkEpXMHMX6wB5bXnFKhatwnw4277 | throws | AdminSigned 240000 | 300000 | 780000 | yes | 0 | bare 13: 21 | 15679 | floor |
| CRC2sowKoJaMt388iovH3ZkLeHSEYAmHp15nokwrz9Zk | [84,13] | Refused 1200000 | 1500000 | 2700000 | yes | 0 | tag 13: 21 | 31329 | floor |
| DBm9EhroVbVPJyRjQUpje9DWHmm79Jds7YXPsQEPRrRi | throws | AdminSigned 72000 | 90000 | 450000 | yes | 3 | bare 13: 21 | 25584 | floor + 3 pf |
| DJM81s8hi5KnozZrgL5MzdJ8sN1mnxBzAY17VBTVkxwU | throws | AdminSigned 96000 | 120000 | 600000 | yes | 0 | bare 13: 21 | 29262 | floor |
| DK7FJjVWsMvbriMwmC5ixpT9topuBzBfevD2hqrd3hZ2 | [13] | AdminSigned 0 | 0 | 0 | yes | 1 | tag 13: 21 | 6301 | floor + 1 pf |
| EC9VKYTz4omiCPacX5hYrHoReETeTeWPX9rbU4ukYM48 | throws | AdminSigned 144000 | 180000 | 468000 | yes | 0 | bare 13: 21 | 14177 | floor |
| FRVP35ujCY5bX4k5e5BWwpsJsiGaBeLZ6K3VckJNemEz | throws | AdminSigned 528000 | 660000 | 3300000 | yes | 4 | bare 13: 21 | 26740 | floor + 4 pf |
| GSJ5Z7CBYjCepi8HLE5DjwyTPCRiVVofptXFQZ4iM8on | [13] | AdminSigned 0 | 0 | 0 | yes | 1 | tag 13: 21 | 11248 | floor + 1 pf |
| HGcBU3LXdfQL3FtceKmHEWJCLKU4QxodJwUpyxCTvGgs | throws | AdminSigned 240000 | 300000 | 1500000 | yes | 1 | bare 13: 21 | 27762 | floor + 1 pf |
| HKpBepzgPNXJmJjBXRDeAMPLbkyizM1q56gXBKqs7B3o | throws | AdminSigned 1249198 | 1561497 | 4547246 | yes | 15 | bare 13: 21 | 27008 | floor + 15 pf |
| HtaexRpm2aEJ79smhFVRbLDcj8KktreysjeUeaYVnrYE | [13] | AdminSigned 0 | 0 | 0 | yes | 0 | tag 13: 21 | 9643 | floor |
| HxmbddqVGpims4DAYx3nxiSeNfBCyfpngdojhz3yWGCJ | [13] | AdminSigned 0 | 0 | 0 | no | 0 | tag 13: 11 | 12024 | closer ATA missing → +ATA: OK, tombstone, 35448 CU |
| J1b5LxLKipxiM5QzXB5147poLxQneSF6c5F2HuPLQrec | throws | AdminSigned 201600 | 252000 | 799200 | yes | 2 | bare 13: 21 | 28242 | floor + 2 pf |
| J5vfVELevNZ5TUZjzPekB1czphR8W8tgVXZNQRBfSojs | throws | AdminSigned 960000 | 1200000 | 3120000 | yes | 0 | bare 13: 21 | 20402 | floor |
| J7wb6DhRV1WdtQkYXwb5BqA1jBF2mPZ3F8F5XpEDJZbE | [13] | AdminSigned 0 | 0 | 0 | no | 0 | tag 13: 11 | 9024 | closer ATA missing → +ATA: OK, tombstone, 33948 CU |

## Reduce-only exit: 85 portfolios on the 24 resolved markets (`planReduceOnlyExit`)

| outcome | n | program | cause | SDK wrong? |
|---|---|---|---|---|
| SDK threw at `parsePortfolioV17` (engine disc 19 ≠ 20) | 85/85 | — | Deployed 6kpg (aca02ba6) writes 10,603 B disc-19 portfolios; the SDK reads only disc 20 (known: memory devnet-6kpg-portfolios-disc19) | Known layout gap, not a plan bug |
| After rebuilding at 10,607 B (4 zero bytes before the matcher config, disc → 20): flat, so SDK "nothing to do" | 77 | probe tag 44 reduceQ=1 (3 sampled): 21 EngineLockActive (~21.6k CU) | engine `rebalance_reduce_position_not_atomic` refuses any non-Live market (engine 3ce4cbd1 `v16.rs:21013`) | Agrees: neither acts |
| Rebuilt, leg open, SDK plans tag 44 | 8 | 3× 21 EngineLockActive (21.7k–49.7k), 3× 104 PriceBandPinned (49.7k), 2× 14 EngineInvalidConfig (30.0k) | Tag 44 is the Live ADL reduce-only exit. On Resolved the engine always refuses (21). The 104/14 refusals are wrapper pre-steps (band check, funding accrual) that fire before the engine gate | No. The planner sees only portfolio bytes, so it cannot see market mode. Resolved exits go through the resolved-close path, not tag 44 |

Mismatch count: "SDK says nothing to do, program would act" = **0**. "SDK plans, program refuses" = 8 tag-44 plans (all on Resolved, as designed) + 10 close plans (state).

## Notes (gaps, not plan bugs; candidates for follow-up jobs)

1. **No SDK reader for the LP-vault dead-share floor.** `hasLpVault` is a caller input. The obvious source, the aux-rent marker registry bit (prog #816), is 0 on all 24 markets because the deployed 6kpg predates it. Yet 21/24 carry the floor sentinel (a funded backing bucket with `expiry_slot == u64::MAX/2`). With `hasLpVault:false` the planner throws an AdminSigned/71 message on 14 markets that can never close. A `hasLpVaultDeadShareFloorV22(marketData)` reader (same predicate as the program) would make the planner throw the right reason. This is small and needs a failing-first test.
2. **Closer ATA is not created by the plan.** The planner creates the payee ATA idempotently (tag 90 legs) but not `closerDestToken`. On devnet, 3/3 retirable markets fail 11 only for that reason and retire once it exists. An opt-in `createCloserAta` flag (idempotent create, payer = closer) would remove the precondition.
3. **Tag 84 on Resolved with open portfolios refuses 21** (DZfeLd). The planner's `protocolFee` doc says to include it "whenever owed > 0". On Resolved it should also say "and no portfolio is still open". This is a doc change only, since the CloseSlab in the same transaction would refuse anyway.
4. The 5NGg live wrapper has no resolved markets, so the close path is exercised only against aca02ba6 (6kpg). Run the harness again after a 5NGg market resolves.

## Rerun

```
pnpm install --frozen-lockfile
PERCOLATOR_RPC_URL=https://api.devnet.solana.com npx tsx reports/close-plans-devnet/harness.mts reports/close-plans-devnet/out2
PERCOLATOR_RPC_URL=https://api.devnet.solana.com npx tsx reports/close-plans-devnet/supplement.mts reports/close-plans-devnet/out2
ONLY_B=1 PERCOLATOR_RPC_URL=https://api.devnet.solana.com npx tsx reports/close-plans-devnet/supplement.mts reports/close-plans-devnet/out2
```
Optional settings: `ONLY=6kpg|5NGg` (one wrapper), `PF_CAP` (default 200), `PACE_MS` (default 3000). Public devnet RPC returns 429; a full run takes about 25–30 min. Raw output: `out2/result.json`, `out2/supplement.json`, `out2/supplement-B.json`.
