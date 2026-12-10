# SDK suite wall-time report (J-20261209-SDK-PERF-REPORT-SUITEWALLTOP)

Base feat/v22-sdk-growth @ 6ab989c. Report only, no PR, no src/test change.

## How measured

- **Full suite x3** (gate-identical flags + `--reporter=json`), under `with-lock full`:
  `vitest run --maxWorkers=4 --testTimeout=60000 --coverage.enabled=true --coverage.provider=v8 --reporter=json`.
  The first three lock attempts (2026-12-09 22:07-23:07Z) each timed out after 20 min (lock held by merge-gate
  percolator-launch#3847). Re-run 2026-12-10 12:58-13:05Z with the lock free: wall 134 / 152 / 167 s, load 9-16,
  4791 tests, 4789 pass, 0 fail, 2 skipped, every run. Lines 98.39 %, branches 93.87 %.
- **Named 4 files, scoped x3** with coverage at load 23-31 (2026-12-09 ~22:10Z), which matches the load in the gate logs.
- **12 latest gate coverage logs** (pr751..pr762, default reporter), for comparison, plus a search of every SDK gate log for failures in the 4 files.
- Probes (scratch copies, deleted afterwards): ratio distribution x6, parse-error time split, hung-rpc at a 3 s deadline, parse-error at 10k.

Raw data: /tmp/perfrep-1209/{run1,run2,run3}.json, scoped{1,2,3}.json, gaterank.txt, ratios.txt, perr.txt.

## Top 15 slowest files (median of 3 full runs, s)

| # | median | runs | file | note |
|---|---|---|---|---|
| 1 | 31.1 | 17.8, 41.7, 31.1 | tx-v1.test.ts | skip: open PR #616/#743 |
| 2 | 14.7 | 6.2, 20.6, 14.7 | spl-token-lite-fuzz-diff.test.ts | |
| 3 | 13.1 | 7.7, 16.0, 13.1 | nft-abi-branches.test.ts | skip: open PR #616/#743 |
| 4 | 12.5 | 10.5, 12.5, 14.4 | ops-scripts-compile.test.ts | tsc --noEmit |
| 5 | 9.9 | 4.1, 14.2, 9.9 | p3-vault-lp-rc23-diff.test.ts | skip: SDK-FLAKY-P3VAULTLPRC23DIFFCHUNK |
| 6 | 9.3 | 8.9, 9.4, 9.3 | **hung-rpc.test.ts** | named |
| 7 | 8.1 | 3.8, 13.7, 8.1 | redact-url-perf.test.ts | |
| 8 | 7.5 | 5.0, 10.0, 7.5 | ata-vs-spltoken.test.ts | skip: SDK-FLAKY-ATAVSSPLTOKENLOAD |
| 9 | 5.4 | 5.4, 6.2, 4.8 | **growth-ceiling-view-perf.test.ts** | named |
| 10 | 5.2 | 4.1, 8.2, 5.2 | web3-free-encode-errors.test.ts | skip: SDK-FLAKY-WEB3FREEENCODECHUNK |
| 11 | 4.7 | 2.6, 4.7, 4.7 | dex-oracle-meteora-edges.test.ts | skip: SDK-FLAKY-METEORAEDGESTIME |
| 12 | 4.3 | 1.7, 4.3, 4.4 | **parse-error-logs-differential.test.ts** | named |
| 13 | 3.4 | 3.7, 3.4, 3.2 | v22-band-safety-law.test.ts | |
| 14 | 2.9 | 1.3, 3.2, 2.9 | matcher-v2-proof-memo.test.ts | |
| 15 | 2.4 | 3.2, 2.4, 2.0 | growth-curve-parity.test.ts | |
| 16 | 2.4 | 4.8, 2.4, 1.2 | **spl-token-lite-parity.test.ts** | named |

## Top 15 slowest tests (median of 3 full runs, s)

| # | median | runs | test |
|---|---|---|---|
| 1 | 13.0 | 7.7, 15.8, 13.0 | nft-abi-branches > PDA memo cache eviction clears at 4096 entries |
| 2 | 12.5 | 10.5, 12.5, 14.4 | ops-scripts-compile > operator scripts compile under tsc --noEmit |
| 3 | 9.6 | 4.3, 15.9, 9.6 | spl-token-lite-fuzz-diff > 2000 seeded ATA derivations and instructions |
| 4 | 8.0 | 8.0, 8.0, 8.0 | hung-rpc > frozen: simulateOrSend settles under an overall timeoutMs |
| 5 | 6.7 | 3.3, 11.9, 6.7 | redact-url-perf > 100k-char URL through redactUrlError |
| 6 | 6.1 | 4.0, 6.1, 6.9 | tx-v1 > v1 FORMAT rejection repacks groups as legacy |
| 7 | 6.0 | 4.0, 6.0, 6.0 | ata-vs-spltoken > TOKEN getAtaSync == spl for 1000 pairs |
| 8 | 4.7 | 1.9, 4.7, 5.2 | spl-token-lite-fuzz-diff > 5000 token-account inputs decode identically |
| 9 | 4.7 | 1.5, 5.6, 4.7 | tx-v1 > sendGroupsAdaptive auto + unsupported cluster: legacy |
| 10 | 4.7 | 1.7, 7.0, 4.7 | p3-vault-lp-rc23-diff > 20k cases |
| 11 | 4.6 | 2.0, 5.9, 4.6 | tx-v1 > size-aware packing never exceeds the byte limit |
| 12 | 4.3 | 1.7, 4.3, 4.4 | parse-error-logs-differential > 30k generated log arrays |
| 13 | 3.4 | 1.4, 3.9, 3.4 | tx-v1 > v1 needs strictly fewer transactions than legacy |
| 14 | 2.9 | 1.5, 4.1, 2.9 | tx-v1 > sendGroupsAdaptive off: legacy only |
| 15 | 2.8 | 1.3, 3.2, 2.8 | matcher-v2-proof-memo > 700 random inputs differential |

Load matters a lot. At load 9-16 (the full runs) the named files take 2-9 s. At load 23-31 (scoped, same as the gate logs)
they take 7-25 s: growth-ceiling 23.0 s, parse-error 19.2 s, hung-rpc 11.0 s, spl-token-lite-parity 7.4 s (medians).
In the 12 gate logs the per-file range is growth-ceiling 2.9-25.0, parse-error 2.0-17.5, hung-rpc 9.1-10.3, spl-parity 1.0-5.5 s.
hung-rpc is the only one that stays fixed at about 9-11 s whatever the load, because it waits on a real 8 s timer.

## The four named files

### growth-ceiling-view-perf.test.ts: flake risk HIGH (wall-clock ratio)
- **Why slow:** the log2Q16 equivalence test runs 200k bigint calls against the old 16-squaring bigint loop (8.4 s scoped under coverage).
  The two ratio tests run 1 + 3 warm-up + 15 timed rounds of both sides (curvePos 7.1 s, wholeTokenAtoms 4.3 s). The curvePos equivalence test takes 2.5 s.
- **Ratio asserts:** both `expect(ratio).toBeLessThan(...)` at :164 and :175 depend on wall-clock under load. Measured under coverage x6 (load 25-31):
  wholeTokenAtoms median ratio 0.25-0.42 against the 0.6 bound. Single rounds spread 0.03-2.71. curvePos 0.25-0.33 against 0.6.
  Gate history: after #723 the wholeTokenAtoms test failed 1 of 73 head coverage runs (`expected 0.6048754961741868 to be less than 0.6`,
  pr645 2026-12-08, 05-head-coverage.log). Before #723 there were 5 fails at the 0.4 bound. The log2Q16 test also timed out once at 60 s (pr750).
  curvePos has never flaked in a real head run (its only fail was the intended fail-before, ratio 0.98).
- **Change (test only):** `it.skipIf(COVERAGE_ON)` on the two ratio tests. The gate's plain suite (check 3, 02-head-suite) still enforces
  the strict 0.4/0.6 bounds without v8 counters, so the regression guard stays and the coverage-only flake goes away. Cut the log2Q16 seeded set
  from 200k to 50k (about 780 values per bit length, and every power-of-two edge stays).
  **Expected saving under coverage: about 11 s (ratios) + about 6 s (log2Q16), so 23 s → about 5 s at load 25-30. At low load 5.4 s → about 2 s.**

### parse-error-logs-differential.test.ts: flake risk LOW (no wall-clock assert; one 120 s timeout at pr626)
- **Why slow:** 30k random log arrays of up to 60 lines each. Time split under coverage (load ~28): generator 4.8-7.7 s, frozen legacy parser
  6.7-12.7 s, current parser 5.4-8.4 s, JSON compare 1.1 s. v8 instruments all three, including test/fixtures/errors-legacy.ts, which is excluded
  only from the report. Without coverage the whole loop is 6.4 s.
- **Change (test only):** `N = COVERAGE_ON ? 10_000 : 30_000` at :88, with the sanity floors scaled to N/10. At 10k: errors 8538, nulls 1462, so the
  current 3000 floor would fail on nulls and has to scale to 1000. A trial at 10k under coverage passed 3/3 in 2.8-4.4 s.
  **Expected saving: 19.2 → about 4 s at load 25-30 (about 15 s). At low load 4.3 → about 1.5 s.**

### spl-token-lite-parity.test.ts: flake risk LOW (no timing assert; 60 s budgets, peak use 8.7 s)
- **Why slow:** getAssociatedTokenAddressSync on 248 vectors for both lite and spl (findProgramAddressSync = sha256 + on-curve check,
  4.8 s scoped), the async variant on 60 vectors (1.3 s), and loading @solana/spl-token.
- **Change (test only):** give the ATA describe its own `N_ATA = 60` instead of the shared `N = 200` at :37 (fixed vectors and the ix/decode tests unchanged). spl-token-lite-fuzz-diff.test.ts already
  checks 2000 seeded ATA derivations against spl-token, so these random vectors repeat that coverage. Keep the `threw > 10 / ok > 10` floors
  (about 15 off-curve throws expected at 60, plus the fixed ones; this needs a check when made).
  **Expected saving: about 3.5 s at load 25-30 (7.4 → about 4 s). Under 1 s at low load.**

### hung-rpc.test.ts: flake risk MEDIUM-LOW (absolute wall-clock caps, not ratios)
- **Why slow:** fixed, not CPU-bound. The concurrent "frozen ... overall timeoutMs" case takes exactly FROZEN_OVERALL_MS = 8000 ms
  (8.0 s in all 3 full runs and in all 12 gate logs). Everything else runs alongside it in under 2 s.
- **Wall-clock asserts:** `Date.now() - t0 < 3000` and settle caps of 3 s / 15 s. These are absolute bounds against a 300 ms deadline,
  so there is 10x headroom. In gate history the only post-fix fail is the discoverMarkets "hung" result (Symbol(hung)) on pr584/pr622
  head-suite logs. Those are older stacked branches, so the fail may come from their code rather than load. The 7-9x all-case fails are fail-before or base runs.
- **Change (test only):** FROZEN_OVERALL_MS 8000 → 3000 (hung-rpc.test.ts:22). The send phase settles in about 1.1-1.9 s under coverage at load 25-30, so 3 s still
  lets the deadline fire after the send, which is the path this case covers. Trial with a scratch copy: 3/3 pass, frozen case 3.0 s, file 4.7 s.
  **Expected saving: about 5-6 s whatever the load (11.0 → 4.7 s scoped, 9.3 → about 4 s in the full run).**

## Total
At gate-like load (25-30) the four changes save about 40 s of worker time per coverage run (61 s → about 18 s). At low load they save about 10 s.
On a 4-worker run that is roughly 10 s of wall clock, plus removing the one ratio flake seen so far (about 1.4 % of coverage runs, and each one costs a gate rerun).
The bigger levers are in files left to other jobs: tx-v1 (31 s), nft-abi-branches (13 s), and ops-scripts-compile (12.5 s, tsc), which no job covers yet.
