# CloseSlab aux tail vs live devnet: simulation report (2026-12-11)

Job J-20261210-SDK-REPORT-CLOSESLABAUXDEVNETSIM. Report only: no PR, no source change.
SDK `feat/v22-sdk-growth` dbe129c. `src/solana/close-slab-aux-v22.ts` is byte-identical to the goal's 8b1aa69.

## Verdict

**I found 0 tail defects.** I simulated 48 markets (13 closable, 30 sampled controls, 5 marker-bearing). In every one, the SDK tail (A), every derived aux address (B) and, where the SDK tail is non-empty, no tail (C) returned the same result. No refusal is caused by the tail.

- **Closable:** 3 of the 13 closable markets close for real. The post-state market is a 16 B tombstone, at about 34k CU. The other 10 refuse with 21 EngineLockActive, which is the LP-vault dead-share floor. That is market state, not the tail.
- **RPC rounds:** `fetchCloseSlabAuxTailV22` needed exactly 1 RPC round (`getAccountInfo`) on all 105 markets. It never needed more than one, because no marker records a CreatorFeePayee.
- **New finding:** 5NGg was redeployed at slot **531,615,171**. The 5 newest 5NGg variant-D markets carry marker `[2,0,0,0,0,0,0,0]` (registry bit), so the live 5NGg build now writes the #816 marker. On those markets the SDK tail is `[registry]`. They are Live, so CloseSlab refuses 21 before the aux loop for A, B and C alike. 6kpg is still the pre-#816 build: last deploy slot 511,471,118, and every one of its markers is 0.

## Slot range

| run | slots |
|---|---|
| main census | 531,757,013 → 531,762,531 (sims 531,759,663 → 531,762,525) |
| supplement (5 marker markets) | 531,763,652 → 531,764,147 (sims 531,763,880 → 531,764,143) |

Discovery used getProgramAccounts memcmp@8 `[19,0,1]` on both wrappers: 6kpg 71 markets, 5NGg 34 markets, 0 decode errors.

## Method

For every market, the harness:
1. Decodes closability as handled by `close_slab_scan_and_check` (prog 30081c90 :26121): mode == 1 Resolved, c_tot == 0, materialized_portfolio_count == 0, and a live marketauth.
2. Runs `fetchCloseSlabAuxTailV22` on the real path (no `marketData`) through a counting connection. Rate-limit retries count as one SDK round.
3. Builds CloseSlab with `planCloseSlabAttempt`. The closer is the marketauth. It passes the secondary pair if the market has one, plus `residueMint` and the native escheat ATA, then `auxAccounts` = the tail. An idempotent closer-ATA create goes first.
4. Calls `simulateTransaction` with `sigVerify:false` and `replaceRecentBlockhash`. A funded marketauth is the fee payer, otherwise a fallback funded wallet. The market post-state is requested so a real close can be told apart from an Ok scan step.

Attribution uses two checks. First, the tail is ruled out when A == B (== C). Second, the LP floor is confirmed by the presence of the `u64::MAX/2` expiry sentinel (`ff ff ff ff ff ff ff 7f`) in the market bytes, together with a live registry.

## Summary table

| group | n | tail len (SDK) | rounds | sim A (SDK tail) | sim B (all aux) / C (none) | cause |
|---|---|---|---|---|---|---|
| 6kpg closable, no LP floor (6mqz4o7j, HxmbddqV, J7wb6DhR) | 3 | 0 | 1 | **OK, post-state 16 B tombstone**, 34.2k–35.7k CU | OK | closes |
| 6kpg closable, LP floor (sentinel 1–2, registry live) | 10 | 0 | 1 | 21 EngineLockActive, 14k–30k CU | 21 | STATE: `close_slab_lp_vault_dead_share_floor_present` |
| 6kpg controls (Live, or c_tot/materialized ≠ 0) | 20 | 0 | 1 | 21 | 21 | STATE: mode / c_tot / portfolios |
| 5NGg variant D (4107 B) controls | 3 | 0 | 1 | 21 | 21 | STATE: Live |
| 5NGg variant B (4059 B) controls | 7 | 0 | 1 | InvalidAccountData | InvalidAccountData | STATE/layout: stranded by the 5NGg upgrade (known, 12-10) |
| 5NGg marker-bearing (registry bit) | 5 | 1 `[registry]` | 1 | 21 | B 21 / C 21 | STATE: Live (mode 0, materialized 2–3) |

- **Whole fleet:** 105 markets, 24 Resolved (all on 6kpg), 13 closable by state. Markers are non-zero on 5 markets, all of them 5NGg. 77 registries and 13 InsuranceUnits are live. On the 72 live-registry markets whose marker bit is 0, CloseSlab will not reclaim that rent; this is the 12-09 finding and is not repeated here. Every tail meta is writable and not a signer. `missingCreatorFeePayees` is 0 everywhere.
- **Per-market table:** 43 simulated rows with every column (marker bytes, registry and InsuranceUnits liveness, tail, rounds, both sims, CU, sentinel count and attribution) are in `table.md`. The supplement rows are in `supplement-summary.md`.

## Tail defects for the queued bug job

**None found on devnet.** No market is both closable and marker-bearing, so the success path of a non-empty tail against the #816 program cannot be reached read-only today. The two closest checks for J-20261210-SDK-BUG-CLOSESLABAUXFETCHRPCERR are below. Neither is a reproduced defect. The RPC short-batch case is already PR #809, so it is not repeated.

1. **Regression guard (positive), ready to write.** Take a market built from a 5NGg 4107 B fixture (for example `8xq6865X…`) and set mode=1, c_tot=0 and materialized=0, with marker `[2,0,…]` and no funded domain at expiry `u64::MAX/2`. Then:
   - `selectCloseSlabAuxTailV22` must return exactly `[deriveLpVaultRegistry(5NGg, market)]`, writable.
   - `planCloseSlabAttempt(..., residueMint, auxAccounts)` must place it at index 7 with no secondary market, or at index 9 with a secondary market. That is after every positional optional.
   - The failing variant is the tail inserted before `residueMint`. Expect a fail-first assertion on the key order.
2. **Size risk (not reachable on devnet: max 5 slots).** The tail is unbounded, and the program refuses 137 unless every recorded payee is in one CloseSlab. Test: a market with marker payee count N and N live payees. Assert `planCloseSlabAttempt` keys ≤ the legacy-tx key budget, or that the helper reports the overflow. Today a market with more than about 20 open payees silently builds a transaction that cannot be sent.

## Rerun

```
cd ~/agent-work/J-20261210-SDK-REPORT-CLOSESLABAUXDEVNETSIM-census   # node_modules -> SDK worktree node_modules
SDK_DIR=<sdk checkout> SDK_HEAD=<sha> PERCOLATOR_RPC_URL=https://api.devnet.solana.com ./node_modules/.bin/tsx census.mts out
./node_modules/.bin/tsx analyze.mts out/census.json out > out/table.md
ONLY=<comma market list> ONLY_PID=5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe ./node_modules/.bin/tsx supplement.mts out-supp
```

The main run takes about 25 minutes because of public-RPC 429s. If getProgramAccounts stays throttled, it falls back to the 12-10 VaultLpExt market list, and the `discovery` field says which source was used. Nothing is signed or sent.
