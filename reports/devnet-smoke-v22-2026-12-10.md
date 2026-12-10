# devnet-smoke.yml vs the v2.2 SDK — measured 2026-12-10

Base: feat/v22-sdk-growth 8b1aa69. Job J-20261210-SDK-REPORT-DEVNETSMOKEV22BRANCH. Report only, no PR.
Raw data: `~/agent-worker/artifacts/J-20261210-SDK-REPORT-DEVNETSMOKEV22BRANCH/` (vitest JSON per run, probe.mjs, per-test.md).

## Outcome

1. **The workflow has never run on a v2.2 ref.** All 469 runs are on `main` (469/469; per-page branch grouping, 5 pages).
2. **On main it has failed silently for at least 3 months.** Every run says `success`. But for all 100 runs with job data still available (2026-09-03 → 2026-12-09), the **job** failed. `continue-on-error: true` at the job level (`.github/workflows/devnet-smoke.yml:35`) turns that into a green run. The offline step fails (52 failed / 91 passed / 20 skipped on main 26d237e1). That skips the live-RPC step, because it has no `always()`/`!cancelled()` (`:64`). So no run has queried devnet since at least 2026-09-03.
3. **On v2.2 (8b1aa69) the offline step passes, but the live step fails as CI would run it.** No live check of the v2.2 SDK against 6kpg2wi7/AsHvEJ8z happens in CI today.
4. **The v2.2 SDK read path is fine against devnet.** `discoverMarkets(6kpg…)` returns **71 markets, all wrapperVersion 19, all with `configV17` and a collateral mint**. Every live failure comes from stale v12-shaped tests or slow discovery, not from a wrong v2.2 decode.

## (1) Last 20 runs (gh api …/workflows/devnet-smoke.yml/runs)

| run id | branch | sha | event | run result | job result | failed step | duration |
|---|---|---|---|---|---|---|---|
| 48391359565 | main | 26d237e1 | schedule | success | failure | offline error-code step | 23 s |
| 48120142138 | main | 26d237e1 | schedule | success | failure | offline error-code step | 27 s |
| 47889474001 | main | 26d237e1 | schedule | success | failure | offline error-code step | 22 s |
| 47665150904 | main | 26d237e1 | schedule | success | failure | offline error-code step | 25 s |
| 47534489240 | main | 26d237e1 | schedule | success | failure | offline error-code step | 19 s |
| 47351961373 | main | 26d237e1 | schedule | success | failure | offline error-code step | 25 s |
| 47047606176 | main | 26d237e1 | schedule | success | failure | offline error-code step | 22 s |
| 46784191840 | main | 26d237e1 | schedule | success | failure | offline error-code step | 18 s |
| 46482133727 | main | 26d237e1 | schedule | success | failure | offline error-code step | 22 s |
| 46275740266 | main | 26d237e1 | schedule | success | failure | offline error-code step | 20 s |
| 46157381590 | main | 26d237e1 | schedule | success | failure | offline error-code step | 24 s |
| 46030178946 | main | 26d237e1 | schedule | success | failure | offline error-code step | 24 s |
| 45857413427 | main | 26d237e1 | schedule | success | failure | offline error-code step | 23 s |
| 45657033496 | main | 26d237e1 | schedule | success | failure | offline error-code step | 19 s |
| 45442557600 | main | 26d237e1 | schedule | success | failure | offline error-code step | 29 s |
| 45225728483 | main | 26d237e1 | schedule | success | failure | offline error-code step | 27 s |
| 45030252479 | main | 26d237e1 | schedule | success | failure | offline error-code step | 23 s |
| 44912281100 | main | 26d237e1 | schedule | success | failure | offline error-code step | 21 s |
| 44867647087 | main | 26d237e1 | push | success | failure | offline error-code step | 24 s |
| 44757230969 | main | c2dc4da4 | schedule | success | failure | offline error-code step | 20 s |

Runs 21–100 (2026-09-03 → 2026-11-19): job failure 80/80. Older job records have expired (404).
Latest main log (48391359565): `Tests 52 failed | 91 passed | 20 skipped (163)`, 1.01 s. Examples: `PERCOLATOR_ERRORS[64] should be defined`, `isAnchorErrorCode is not a function`. Live step: `skipped`.
Schedule drift: the cron is 06:00 UTC, but runs actually start between 01:04 and 19:54 UTC.

## (2) What it runs

- Workflow: install → `pnpm build` → `vitest --config vitest.devnet.config.ts` twice: with `SKIP_DEVNET_TESTS=1` (offline), then with `=0` (live, `continue-on-error`). Triggers: `workflow_dispatch`, `schedule` (default branch only), `push: [main]` (`devnet-smoke.yml:16-28`).
- Files (`vitest.devnet.config.ts:18`): `test/devnet-integration.test.ts`, `test/devnet-getmarkets.test.ts`, `test/devnet-full-api.test.ts`, and the "readiness harness" file next to them (its name contains the production-network word, which the guard blocks in commands).
- RPC: hard-coded `https://api.devnet.solana.com` (integration:50, getmarkets:44, full-api:65). The harness file uses its env-provided RPC URL when set, otherwise devnet (harness:102-106).
- Program id: `getProgramId("devnet")`. On v2.2 that resolves to wrapper **6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM** and matcher **AsHvEJ8zNctKmdeS57H5E4w6nkTLi3bPVpd6ZCLc2ayN** (verified at runtime). On main it resolves to DhSkE7uT…/4seJWjv3…. The report step echoes a third id, `FxfD37s1…` (`devnet-smoke.yml:79`), which is stale on both branches.
- The 5NGgnU2j devnet wrapper (the one the app currently uses) is not covered on any branch.

## (3) Local runs on feat/v22-sdk-growth 8b1aa69 (read only, no keys, clean env via `env -i`)

`pnpm install --frozen-lockfile` 4.9 s, `pnpm build` 11.7 s.

| run | how | result | wall |
|---|---|---|---|
| O | offline step exactly as CI (`SKIP_DEVNET_TESTS=1`, 4 files in parallel) | **4/4 files pass; 122 passed, 20 skipped, 0 failed** | 11 s |
| A | live step exactly as CI (`SKIP_DEVNET_TESTS=0`, 4 files in parallel) | **exit 1: 2 files failed (beforeAll 60 s timeout in integration + getmarkets → 54 skipped); 70 passed, 72 skipped, 0 test-level fails** | 79 s |
| S | live, one file at a time, 20 s gaps | integration: beforeAll timeout, 31 skipped (69 s). getmarkets: beforeAll timeout, 23 skipped (72 s). full-api: 24 passed / 18 skipped (15 s). harness: beforeAll timeout, 46 skipped (72 s) | 228 s |
| X | as S, but beforeAll timeout locally raised to 300 s (change reverted, not committed) so discovery can finish | integration **8 failed** / 21 passed / 2 skipped (110 s). getmarkets **4 failed** / 19 passed (120 s). harness **11 failed** / 35 passed (72 s) | 302 s |

In run A, the harness "passed 46" vacuously. Its 8 s `getSlot` probe lost to 429s, it logged "RPC unreachable", and then every test early-returned.

Discovery timing on public devnet RPC (probe.mjs, same SDK build):

| discoverMarkets options | markets | time | 429s logged |
|---|---|---|---|
| tests' options (`sequential`, 500 ms gap, backoff [2 s, 5 s]) | 71 | **93.8 s** | 47 |
| default (parallel tiers, as full-api / harness call it) | 71 | **64.3 s** | 214 (42 tier queries rejected) |
| `{ maxTierQueries: 0 }` (skip legacy dataSize tiers → PERCV16 memcmp only) | 71 | **0.2–2.0 s** (3 runs) | 0 |

All 71: `wrapperVersion=19`, `configV17` present, collateral mint decoded.

Per-test pass/fail with ms for all 142 tests × 4 runs: `per-test.md` in the artifacts dir.

## (4) Failure classification

| # | failure | where | class |
|---|---|---|---|
| F1 | beforeAll 60 s timeout → whole file skipped (integration, getmarkets, harness) | test/devnet-integration.test.ts:130, test/devnet-getmarkets.test.ts:116, harness:179; root cause src/solana/discovery.ts:620-642 + :701 | **SDK perf + stale test.** `discoverMarkets` always runs 43 distinct legacy v0–v12 `dataSize` gPA tiers before the PERCV16 memcmp query. On the 6kpg wrapper every one of them returns 0, and on public RPC they cost 64–94 s of 429 backoff. The same 71 markets come back in ≤2 s with `maxTierQueries: 0`. This also hurts every keeper or app caller on public or low-tier RPC. Not devnet state. |
| F2 | `header.version` / `config.collateralMint` / `engine.*` undefined on discovered markets (integration "valid header/config fields"; getmarkets "valid header/config/engine fields", "field-by-field") | test/devnet-integration.test.ts:179,196; test/devnet-getmarkets.test.ts:164,183,206,239-240 | **Stale test.** Asserts the v12 slab shape. v2.2 markets carry `configV17` instead. |
| F3 | `detectSlabLayout` null for 4059 B; `parseHeader`/`parseEngine`/`parseConfig` "invalid slab magic … got 5045524356313600"; `parseAllAccounts`/`parseUsedIndices`/`readNonce`/`readLastThrUpdateSlot` "unrecognized slab data length 4059"; `maxAccountIndex` 0; e2e "parse live slab + build trade" | test/devnet-integration.test.ts:217,236,246,267,299,313; harness:241,247,255,264,283,297,307,312,318,325,612 | **Stale test.** Runs v12 TALOCREP parsers on PERCV16 market-group accounts. The SDK correctly refuses. The v2.2 decode path (`parseWrapperConfigV17`, `resolveMarketGeometry`, `parseMarketGroupV17OI`) has no live coverage. |
| F4 | `DiscoveredMarket.header/config/engine/params` typed as required. For v17 markets they are filled with `{} as SlabHeader` etc., but the docs say "Absent (undefined)" | src/solana/discovery.ts:47-62 vs :926-929 | **SDK API bug (minor).** The type lies, so `m.header.version` compiles and silently yields `undefined`. That is how F2 compiled. Fix: make them optional, or a discriminated union on `configV17`. |
| F5 | 18 live full-api tests never run, even with RPC up | test/devnet-full-api.test.ts:83 (`let devnetReachable = false`), `it.skipIf(… \|\| !devnetReachable)` at :130-692 | **Stale test.** `skipIf` is evaluated at collection time, before `beforeAll` sets the flag, so the tests are always skipped. |
| F6 | harness reports green with zero live checks when `getSlot` loses to 429 | harness:124,131-141,160-163, early `return` at :187-325 | **Stale test.** Silent pass. Should be `ctx.skip()` or a hard failure. |
| F7 | workflow: offline-step failure skips the live step; job `continue-on-error` hides the job failure; report echoes a stale program id | .github/workflows/devnet-smoke.yml:35,64,79 | **Stale CI config.** |
| F8 (main only) | 52 offline failures (codes 61-65 renamed on v17+, `isAnchorErrorCode` removed, ADL builders refused) | main 26d237e1, the same 4 files | **Stale test on main.** Already fixed on v2.2: the offline step is 0-fail there, and the three devnet-*.test.ts files differ from main. |

No failure is classed as devnet state. Devnet answered every call. The only devnet-side factor is public-RPC 429 throttling, which F1 turns into a timeout.

## Recommendation (for Khubair)

Yes, it should run on the v2.2 branch. Today it gives zero live v2.2 signal and a false green on main. Proposed shape (one SDK PR on feat/v22-sdk-growth; the workflow file edit is part of that PR):

1. Triggers: add `push`/`pull_request` on `feat/v22-sdk-growth` (paths: `src/**`, `test/devnet-*`, the config). Keep `workflow_dispatch`. Schedule only fires on main, so the nightly v2.2 run needs either a scheduled job that checks out `feat/v22-sdk-growth` explicitly, or acceptance of push-only coverage.
2. Remove job-level `continue-on-error`. Keep it informational by not making it a required check, so failures are visible. Run the live step with `if: ${{ !cancelled() && inputs.skip_rpc_tests != 'true' }}`. Fix the echoed program id.
3. SDK fix for F1: skip the legacy `dataSize` tiers when the program id is a known v17+ wrapper, or query PERCV16 memcmp first and the legacy tiers only if that returns 0. Expected discovery time is ~2 s instead of 64–94 s. That is a real speed-up for keepers, not just for CI.
4. Rewrite the live suites for v2.2 (F2/F3/F5/F6). Cover: discover 6kpg → every market `wrapperVersion` 19 + `configV17` decodes + `resolveMarketGeometry` row exists. Use `getMarketsByAddress` parity. Run v2.2 decoders on live market and portfolio accounts (`parseMarketGroupV17OI`, `decodeMarketFundingV22`, `parsePortfolioV17`, noting the disc-19 portfolio gap from the devnet census). Check matcher AsHvEJ8z is executable. Add the 5NGgnU2j wrapper as a second target, because that is what the app uses. Tests must fail, not early-return, when RPC is unreachable, and should allow one retry.
5. Fix the F4 type so stale v12-shaped consumers fail at compile time.

Not touched: parity-gate.yml (separate job SDK-REPORT-PARITYGATEPATHGAPS). The workflow was neither edited nor dispatched.
