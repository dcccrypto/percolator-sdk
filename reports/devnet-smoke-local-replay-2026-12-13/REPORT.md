# devnet-smoke.yml local replay — 2026-12-13

Verdict: **workflow broken in two places, neither a small fix. No PR opened.**

- CI runs this workflow on `main` only (schedule + push:main). It has never run on `feat/v22-sdk-growth`.
  Last 472 runs (2026-03-31 → 2026-12-12): all `main`, all show `success`. That green is false:
  the job has failed in every run since 2026-04-16 (run 24496006998 was the last real pass). The
  job-level `continue-on-error: true` hides it.
- On `main` (26d237e) the **offline** step fails (52 tests). The live step has no `always()`, so it is
  **skipped** in every recent CI run. It has not executed since mid-April.
- On the v2.2 branch (17875fb) the offline step passes. The live step fails with 2 beforeAll timeouts.
  Fixing those timeouts reveals 24 stale v12/v17 assertions (see below). That needs a rewrite, not a small fix.

## Program ids exercised by the live step

All 4 files use `getProgramId("devnet")` and the public `https://api.devnet.solana.com`.

| Ref | `getProgramId("devnet")` | What it is |
|---|---|---|
| main 26d237e (what CI would run) | `DhSkE7uTb8HBUYYWF1xkxMYBGtLYJEoDq1tfBD7SnHcj` | v17 devnet wrapper (CI never reaches the live step anyway) |
| feat/v22-sdk-growth 17875fb | `6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM` | v2.2 devnet wrapper (only ever exercised by this local replay) |

The `Report devnet test status` step still prints `Program: FxfD37s1…`, which is stale on both refs.

## Local replay (17875fb, the base branch)

Harness: `replay.sh` (same dir). Every step runs under `env -i PATH HOME CI=true` so no local RPC or
program overrides leak in. Node v25.6.1 / pnpm 9.15.9. CI uses node 20 / pnpm 9. `--maxWorkers=4` is
added; there are only 4 files, so parallelism is unchanged. Mac mini load was 25-40.

| # | Step (yml name) | Exact command | Result | Time | Failures |
|---|---|---|---|---|---|
| 1 | Install dependencies | `pnpm install --frozen-lockfile` | PASS | 20 s | — |
| 2 | Build SDK | `pnpm build` | PASS | 30 s | (side effect: rewrites 6 committed `dist/` files, 122+/53-; the committed dist is stale) |
| 3 | error-code parsing, always | `SKIP_DEVNET_TESTS=1 npx vitest run --config vitest.devnet.config.ts` | PASS | 25 s | 122 passed, 20 skipped |
| 4 | live RPC | `SKIP_DEVNET_TESTS=0 npx vitest run --config vitest.devnet.config.ts` | **FAIL** (continue-on-error in yml) | 79 s | 2 failed suites, 0 failed tests, 47 passed, 95 skipped |
| 5 | Report devnet test status | echo only | n/a | — | — |

Step 4 failures:
- `test/devnet-integration.test.ts` beforeAll (line 99): `Hook timed out in 60000ms`. It is stuck in `discoverMarkets` on 43 legacy tiers that hit 429s.
- `test/mainnet-harness.test.ts` beforeAll (line 154): same 60 s timeout.
- `test/devnet-getmarkets.test.ts`: getSlot hit its 8 s limit under 429s → "RPC unreachable — early-return". All 23 tests pass vacuously.
- `test/devnet-full-api.test.ts`: the 18 live tests skip at collect time (`skipIf` is evaluated before beforeAll). Already known.

### Probe: step 4 with `maxTierQueries: 0` (not committed; diff in `logs/maxTierQueries.diff`)

Discovery then finishes (71 markets on 6kpg). Result: 129 s, **24 failed** | 98 passed | 20 skipped.

| File > describe | Failed |
|---|---|
| harness > PERC-8417 | 11 |
| devnet-integration > getMarketStats | 5 |
| devnet-integration > discoverMarkets | 3 |
| devnet-getmarkets > getMarketsByAddress | 4 |
| devnet-getmarkets > fetchAdlRankedPositions | 1 |

Top causes: `invalid slab magic` (6; tests call v12 parseEngine/parseConfig on PERCV16 slabs),
`Unrecognized slab data length: 4059` (4; 5NGg-era stranded 4059 B markets), 429s (2), and v12 shape
asserts. These are stale tests, not SDK decode bugs (same finding as the 2026-12-10 report, which had 23).
The timeout fix alone would turn a hidden failure into 24 visible ones, so it does not qualify as a small fix.

## Local replay of main 26d237e vs CI (offline step only)

| | Local | CI run 49028590665 (2026-12-12) |
|---|---|---|
| install / build | PASS 58 s / PASS 49 s | PASS / PASS |
| offline step | FAIL: 52 failed, 91 passed, 20 skipped (163) | FAIL: 52 failed, 91 passed, 20 skipped (163) |
| failing test names | 52 | **identical** (sorted `diff` empty) |
| live step | not run | skipped (offline step failed) |

Main's causes: error codes 61-65 renamed (`AssetSlotAlreadyConfigured` vs `EngineSideBlocked`, 12),
v17 refusal of `buildAdlInstruction` (4) and `InitLP` (2), and missing args such as `encU16 undefined` and `deriveKeeperFund`.

## Last 10 CI runs (`gh run list --workflow devnet-smoke.yml --limit 10`)

All are `schedule` runs on `main` at 26d237e, 2026-12-03 … 2026-12-12. Run conclusion is `success`, job
conclusion is `failure`. Step 7 (offline) fails and step 8 (live) is skipped in each run checked (12-12 and 12-03; also
sampled 12-02, 11-12, 10-13, 09-04, 06-29, all the same). Runs take about 20 s, and the 06:00 cron actually fired between 06:07 and 22:47 UTC (GitHub schedule delay).

## What a real fix needs (not done, out of scope for "small")

1. Get the workflow to run v2.2 code at all. Schedule only uses the default branch, so this needs either
   main to carry v2.2 or a `ref:` on checkout. Both are main or launch decisions.
2. Rewrite the 4 devnet suites for v19/PERCV16 (`maxTierQueries: 0`, v2.2 readers, top-level-await skip).
3. Give step 8 `if: always() && …` and drop job-level `continue-on-error`, or the result stays invisible.
