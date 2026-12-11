# test/devnet-full-api.test.ts vs v2.2 devnet (measured 2026-12-11)

Base `feat/v22-sdk-growth` ddcf7ade. Public RPC `api.devnet.solana.com`, SDK devnet program `6kpg2wi7…` (`getProgramId("devnet")`). Read-only calls only. Harness: `reports/devnet-full-api-v22-2026-12-11/`.

## Verdict

- The 18 live tests never run anywhere: not locally, not in CI, not in the gate, and not even with a reachable devnet. `it.skipIf(SKIP || !devnetReachable …)` is evaluated at collect time, before `beforeAll` sets `devnetReachable` (`test/devnet-full-api.test.ts:83`, `:130`). The flag is always `false` then, so every live test is skipped.
- When forced to run against 71 real v2.2 markets: 16 of 18 fail, 2 pass. 11 fail on test bugs that were there from the first commit (bea4bb35: `market.pubkey` / `market.account` never existed on `DiscoveredMarket`, and `getMarketsByAddress` is called without `programId`). 2 time out because the default discovery takes 64–96 s. 2 fail on 429s left over from those timed-out calls (both pass when run alone). 1 (`returns empty for non-existent addresses`) is the missing `programId` again.
- One real SDK bug, proven offline and seen live: `discoverMarkets` returns `[]` without throwing when the PERCV16 memcmp query fails (`src/solana/discovery.ts:772-774` `catch {}`). On v2.2 that query is the only one that can find markets. No PR: discovery.ts already has open PRs #628 and #632 (neither touches this catch).

## (1) Do the gate and CI run it?

| Runner | Runs this file? | Evidence |
|---|---|---|
| `pnpm test` (CI `ci.yml:66`, merge-gate default test cmd) | No | `vitest.config.ts:17` excludes `test/devnet-*.test.ts` |
| `devnet-smoke.yml` | Includes it (`vitest.devnet.config.ts:18`) but only on `push: [main]` + schedule (main) (`devnet-smoke.yml:15-27`) | Never on v2.2 branches (see SDK-REPORT-DEVNETSMOKEV22BRANCH). The job is `continue-on-error` (`:35`, `:71`) |
| Any runner, devnet up | 18 live tests still skipped | collect-time `skipIf` (above). Run 1: `24 passed / 18 skipped / 0 failed` with devnet reachable (no "unreachable" warning) |

Share of the file's devnet coverage that never runs: 18 of 18 tests that call devnet (100%), 18 of 42 tests in the file (43%). The 19th `skipIf` test (`checkRpcHealth() returns unhealthy for dead endpoint`, `skipIf(SKIP)` only) runs, but it calls only the dead TEST-NET IP.

## (2) Runs

| Run | Command | Result |
|---|---|---|
| R1 | `npx vitest run --config vitest.devnet.config.ts test/devnet-full-api.test.ts` (SKIP unset) | 24 pass, 18 skip, 0 fail |
| R2 | scratch copy, `skipIf` inputs resolved by top-level await (`scratch-collect-time.patch`), default `discoverMarkets` | discovery returned **0 markets in 83 s** → 5 fail, 29 pass, 8 skip |
| R3 | same, `maxTierQueries:0` | discovery threw `DiscoveryFailedError` (429 on every query; correct behaviour) → 5 fail, 8 skip |
| R4 | same, after 3 min cooldown | **71 markets in 0.7 s** → 16 fail, 26 pass, 0 skip |
| R5 | R4 with `-t "RpcPool failover"` | 9 pass, 0 fail |
| probe | `probe.ts default` ×2 / `tier0` ×2 | default 71 markets in 66.6 s / 96.2 s (35 and 39 of 43 legacy tier gPAs 429'd, 4–8 answered with 0); tier0 71 in 4–8 s |
| intent | `intent.ts` (same calls with `slabAddress` and the current signature) | see last column below |

## (3) Per-test table (R4 unless noted)

| # | Test (line) | R1 | Forced (R4) | Error | Class | Intended call on v2.2 (intent.ts) |
|---|---|---|---|---|---|---|
| 1 | discoverMarkets returns an array (:130) | skip | pass | — | — | passes trivially even when discovery silently returns [] (R2) |
| 2 | does not throw 429 (:137) | skip | FAIL | `Test timed out in 30000ms` | devnet drift + test timeout: 43 legacy tier gPAs, 64–96 s on public RPC | — |
| 3 | each market has valid structure (:147) | skip | FAIL | `expected {wrapperVersion: 19, …} to have property "pubkey"` | test bug since bea4bb35 (`slabAddress`) | — |
| 4 | parseable headers (:164) | skip | FAIL | `Cannot read properties of undefined (reading 'data')` | test bug (`market.account`) | `parseHeader` → `Invalid slab magic … got 5045524356313600`: v2.2 change, v12 parser |
| 5 | detectable layouts (:176) | skip | FAIL | same | test bug | `detectSlabLayout` → `null` on 4059 B v19 market: v2.2 change |
| 6 | handles 0 markets (:189) | skip | FAIL | `Test timed out in 30000ms` | devnet drift + timeout (same as #2) | — |
| 7 | fetchAdlRankedPositions each market (:215) | skip | FAIL | `market.pubkey` undefined | test bug | OK on 10/10 markets: `{isTriggered:false, ranked:[]}` (v2.2 has no per-position ranking, by design `adl.ts:273-281`) |
| 8 | rankAdlPositions on fetched slab (:240) | skip | FAIL | same | test bug | OK |
| 9 | isAdlTriggered boolean (:254) | skip | FAIL | same | test bug | OK `false` |
| 10 | buildAdlTransaction (:286) | skip | FAIL | `reading 'toBase58'` | test bug | OK `null` |
| 11 | RpcPool valid endpoint (:466) | skip | FAIL | `429 … Connection rate limits exceeded` | collateral: timed-out discovery calls from #2/#6 keep running | passes alone (R5) |
| 12 | RpcPool dead+valid failover (:485) | skip | pass | — | — | weak: makes no RPC call |
| 13 | checkRpcHealth healthy (:502) | skip | FAIL | `expected false to be true` | collateral 429 | passes alone (R5); `health.ts` → healthy 1606 ms |
| 14 | getMarketsByAddress known (:613) | skip | FAIL | `addresses` undefined at `discovery.ts:1053` | test bug since bea4bb35 (missing `programId` arg) + `pubkey` | OK 3/3 |
| 15 | getMarketsByAddress non-existent (:633) | skip | FAIL | same | test bug (signature) | OK 0 |
| 16 | parseEngine on devnet slab (:657) | skip | FAIL | `reading 'toBase58'` | test bug | `parseEngine: invalid slab magic`: v2.2 change |
| 17 | parseConfig (:680) | skip | FAIL | same | test bug | `parseConfig: invalid slab magic`: v2.2 change |
| 18 | parseHeader (:692) | skip | FAIL | same | test bug | `Invalid slab magic`: v2.2 change |

No test failed on an SDK decode or ADL bug. Behind the test bugs, the intended calls work on v2.2 except the v12 `parseHeader/parseConfig/parseEngine/detectSlabLayout`, which reject v2.2 bytes as expected.

## Real SDK bug: silent false-empty discovery on v2.2

`discoverMarkets` runs 43 legacy `dataSize` gPAs first, then the PERCV16 memcmp (`discovery.ts:755-774`). If the memcmp query fails (429), the error is swallowed. The TALOCREP fallback answers with 0 and some legacy tier answered, so `rpcAnswered` is true and no `DiscoveryFailedError` is thrown (`:893`). The caller gets `[]`, the same answer as "this program has no markets".

- Offline repro (`repro-v17-429.ts`): legacy tiers + TALOCREP answer `[]`, PERCV16 memcmp throws a 429 → `resolved 0 markets, no throw`. The only warning is `dataSize filters returned 0 markets, falling back to memcmp`. Nothing mentions the PERCV16 failure.
- Live (R2): the collect-time `discoverMarkets(conn, 6kpg)` logged exactly that warning and resolved 0 markets in 83 s. On the same network minutes later it returned 71 (R4, probe). The PERCV16 query returns 583 accounts whenever it answers, so only a failed PERCV16 query can produce that warning.
- The current behaviour is pinned by `test/discovery-branches.test.ts:178` ("v17 memcmp query rejection is best-effort").

## Follow-ups (smallest first)

1. **discovery.ts (after #628/#632 land):** track a PERCV16 query failure. If it failed and no v2.2 market was found, throw `DiscoveryFailedError` (or retry it with the sequential 429 backoff). Flip `discovery-branches.test.ts:178` to expect the throw (it is the failing-first test). Also run the PERCV16 query *before* the legacy tiers, so 43 gPAs do not use up the rate limit first.
2. **devnet-full-api.test.ts:** resolve reachability and discovery at collect time (top-level await, as in `scratch-collect-time.patch`). Use `slabAddress`, pass `programId` to `getMarketsByAddress`, and discover with `{ maxTierQueries: 0 }` (and use it in #2/#6, or give them a 120 s timeout). Replace the v12 `parse*`/`detectSlabLayout` assertions with the v2.2 decoders or expect the magic rejection. Otherwise delete the 18 live tests. As they stand they are 100% dead coverage and can never pass.
3. CI: covered by SDK-REPORT-DEVNETSMOKEV22BRANCH (workflow trigger). Not repeated here.
