# Parity gate path gaps: what `.github/workflows/parity-gate.yml` does not catch

Job J-20261210-SDK-REPORT-PARITYGATEPATHGAPS, 2026-12-10. Base feat/v22-sdk-growth d6d6c1b. The workflow and `scripts/check-parity-fixtures.mjs` are byte-identical at tip 8b1aa69. Report only, no PR. Fixture staleness (SDK-REPORT-PARITYFIXTURESSTALE, 11-23) is not redone here.

## Verdict

On v2.2 the parity gate catches **no** SDK money-path change, for three separate reasons, any one of which is enough:

1. **Branch filter.** `pull_request.branches: [main]`. A PR into feat/v22-sdk-growth never triggers it. `schedule` runs only on the default branch (main). `workflow_dispatch` has never been used: 0 of 290 runs. Result: **0 parity-gate runs on any feat/v22 ref, ever.** The last non-schedule run was 2026-09-28.
2. **What the gate checks.** `check-parity-fixtures.mjs` runs `cargo run --bin sdk_parity_fixtures` in four sibling Rust repos and diffs the output against committed `specs/{wrapper-tags,stake-parity,nft-parity,matcher-parity}.json`. It never loads SDK `src/`. A PR that changes only `src/abi/*.ts` gets an unchanged spec compared with unchanged Rust, so it passes whatever the TS change is. The gate only detects Rust-side drift. The SDK-vs-spec half lives in vitest (`test/parity-fixtures.test.ts` etc.), which runs under `ci.yml` and not under this gate.
3. **v2.1 targets.** The gate checks out the Rust repos at their default branch (main for prog, stake, nft, match and the engine) and compares the v2.1-era `specs/wrapper-tags.json`. It never touches `specs/wrapper-tags-v22.json` or v22 release branches, and none of the 7 `scripts/*-parity` crates (bond-carry, close-slab-aux, creator-fee-payee, growth-curve, p2b, p3, v22) is run by any workflow (`grep` of .github: 0 hits).

Also: the gate's path filter has no `src/math/**`, so even on main a change to portfolio-liq, trading or warmup does not trigger it. Main's nightly has been red every day since 2026-09-28 (the last success was a PR run on 09-28). The 12-09 log shows that `[percolator-prog] cargo run failed: engine sibling does not match the committed pin (GH#503)`: main's copy of the workflow (26d237e) lacks the engine-pin step that feat/v22 has. stake, nft and match report `parity OK`.

## 1. Triggers and path filters (d6d6c1b, lines 13-31)

```yaml
on:
  pull_request:
    branches: [main]
    paths:
      - "specs/**"
      - "src/abi/**"
      - "src/solana/stake.ts"
      - "src/abi/nft.ts"
      - "src/abi/instructions.ts"
  schedule:
    - cron: "0 3 * * *"
  workflow_dispatch:
```

- The `src/abi/nft.ts` and `src/abi/instructions.ts` entries are already covered by `src/abi/**`.
- Not in paths: `src/math/**`, `src/solana/**` other than stake.ts, `scripts/*-parity/**`, `test/fixtures/*-parity.json`, `scripts/check-parity-fixtures.mjs` itself, and the workflow file itself.
- For comparison, `ci.yml` runs on push and PR for `[main, feat/v22-sdk-growth]` with no path filter (v22 added 2026-12-08). It runs `pnpm test`, which includes the vitest SDK-vs-fixture tests.

## 2. Last 20 runs (`gh run list --workflow parity-gate.yml -L 20`)

All 290 runs ever: 209 schedule/main failure, 24 schedule/main success (last 2026-09-27), 57 pull_request runs (all from 2026-09-28 or earlier; 3 success), and 0 workflow_dispatch runs.

| run | created (UTC) | event | branch | head | PR | conclusion |
|---|---|---|---|---|---|---|
| 48343695992 | 2026-12-09T16:01 | schedule | main | 26d237e1 | none | failure |
| 48076178671 | 2026-12-08T13:59 | schedule | main | 26d237e1 | none | failure |
| 47823961872 | 2026-12-07T12:49 | schedule | main | 26d237e1 | none | failure |
| 47644104617 | 2026-12-06T11:29 | schedule | main | 26d237e1 | none | failure |
| 47515278356 | 2026-12-05T11:35 | schedule | main | 26d237e1 | none | failure |
| 47262998230 | 2026-12-04T03:57 | schedule | main | 26d237e1 | none | failure |
| 47014120441 | 2026-12-03T01:44 | schedule | main | 26d237e1 | none | failure |
| 46739142383 | 2026-12-01T20:34 | schedule | main | 26d237e1 | none | failure |
| 46424568259 | 2026-11-30T13:03 | schedule | main | 26d237e1 | none | failure |
| 46258180881 | 2026-11-29T11:37 | schedule | main | 26d237e1 | none | failure |
| 46139894058 | 2026-11-28T11:26 | schedule | main | 26d237e1 | none | failure |
| 45993817748 | 2026-11-27T11:51 | schedule | main | 26d237e1 | none | failure |
| 45815384403 | 2026-11-26T11:58 | schedule | main | 26d237e1 | none | failure |
| 45611893142 | 2026-11-25T12:14 | schedule | main | 26d237e1 | none | failure |
| 45402716866 | 2026-11-24T13:22 | schedule | main | 26d237e1 | none | failure |
| 45169595275 | 2026-11-23T11:56 | schedule | main | 26d237e1 | none | failure |
| 45014312633 | 2026-11-22T10:49 | schedule | main | 26d237e1 | none | failure |
| 44895718106 | 2026-11-21T10:43 | schedule | main | 26d237e1 | none | failure |
| 44723833016 | 2026-11-20T10:59 | schedule | main | c2dc4da4 | none | failure |
| 44513084491 | 2026-11-19T11:14 | schedule | main | c2dc4da4 | none | failure |

### SDK PRs merged in the last 14 days (since 2026-11-26) that changed src/abi or src/math

8 of 26 merged PRs. All went into feat/v22-sdk-growth, so the parity gate ran on **none** of them. Their check rollups: #758 had CI (build-and-test, publish, secret-scan) plus CodeRabbit. #755, #754, #753, #752, #751, #747 and #586 had **CodeRabbit only, no CI at all**: they merged before or around the 12-08 change that put ci.yml on feat/v22.

| PR | merged | merge SHA | base | src/abi, src/math files | parity gate ran |
|---|---|---|---|---|---|
| #758 | 2026-12-09 | 6ab989c4 | feat/v22-sdk-growth | src/abi/errors.ts, src/abi/index.ts, src/abi/v22-spot-gate.ts | no |
| #755 | 2026-12-07 | e1e7fa03 | feat/v22-sdk-growth | src/abi/accounts.ts, src/abi/instructions.ts, src/abi/v22-fill-events.ts | no |
| #754 | 2026-12-07 | 6e479a53 | feat/v22-sdk-growth | src/abi/errors.ts, src/abi/instructions.ts, src/abi/v22-stake-errors.ts, src/abi/v22-wire.ts | no |
| #753 | 2026-12-06 | f6ada882 | feat/v22-sdk-growth | src/abi/accounts.ts, src/abi/errors.ts | no |
| #752 | 2026-12-05 | d0d490b3 | feat/v22-sdk-growth | src/abi/layout.ts | no |
| #751 | 2026-12-05 | e533620b | feat/v22-sdk-growth | src/math/index.ts, src/math/portfolio-liq.ts | no |
| #747 | 2026-12-01 | d9e06db6 | feat/v22-sdk-growth | src/abi/v22-stake-errors.ts, src/abi/v22-stake.ts | no |
| #586 | 2026-12-08 | 6e0198c0 | feat/v22-sdk-growth | src/abi/lev-guard-limits-v22.ts | no |

What fixture coverage those 8 PRs had (from the table below): #758 v22-spot-gate.ts **none**. #755 v22-fill-events.ts **none**, instructions.ts thin (≤3/141 fns). #754 v22-stake-errors.ts **none** (only the name-matched rust-diff tests). #753 accounts.ts executed (4/5 fns) by fixture tests as account specs, errors.ts import-level only. #752 layout.ts has fixtures. #751 portfolio-liq.ts **none**. #747 v22-stake.ts thin (2/24), v22-stake-errors **none**. #586 lev-guard-limits-v22.ts **none** (it has its own 50k-row prog differential, which is outside the gate).

## 3. Per-file table: triggers gate / parity fixture

Method. "Triggers gate" is read from the `on:` block above. "Parity fixture" comes from scoped coverage: for each of the 13 fixtures (4 gate specs plus 9 `test/fixtures/*-parity.json` produced by the `scripts/*-parity` crates), I ran the vitest files that read that fixture with `--coverage.include=src/abi/** src/math/**` and counted the functions they executed in each file. Hits of 1 function (module-load incidentals) are dropped. "(import)" means the fixture's test imports the file directly (constant or tag checks). All 13 runs passed: 696 test executions (shared files counted once per run), 0 failures, `npx vitest run --maxWorkers=4 --coverage ...`, script `/tmp/pgcov/run.sh`.

Caveats. Executing a function is not the same as asserting it against the fixture, so treat a fixture listed in a row as an upper bound. The 4 gate specs share `test/parity-fixtures.test.ts`, so their per-file attribution is merged. `test/abi.test.ts` only mentions matcher-parity.json in a comment, so it is excluded. "Gate itself checks it" is **no** in every row because `check-parity-fixtures.mjs` never loads SDK src. The last column is a filename match (`rust|prog|rc23|engine|-diff|parity`) over tests that import the file. Those tests run in ci.yml, not in the gate, and several (trading-parity, trading-markpnl-engine-parity) are hand transcriptions of Rust, not generated fixtures.

| file | lines | fns | PR into feat/v22-sdk-growth triggers gate | PR into main triggers gate | parity fixture (fns executed / imported by its tests) | gate itself checks it | other name-matched Rust-diff tests (not in gate) |
|---|---|---|---|---|---|---|---|
| src/abi/accounts.ts | 1954 | 5 | **no** | yes | close-slab-aux 4/5; creator-fee-payee 4/5; p2b 4/5; p3 4/5; v22-parity 4/5 | no | none |
| src/abi/creator-fee-payee-v22.ts | 393 | 14 | **no** | yes | close-slab-aux 2/14; creator-fee-payee 14/14; gate specs via parity-fixtures (import); wrapper-tags-v22 (import) | no | creator-fee-payee-rust-diff parity-fixtures wrapper-tags-v22-prog-diff |
| src/abi/encode.ts | 218 | 13 | **no** | yes | wrapper-tags-v22 9/13; stake-parity 2/13; close-slab-aux 6/13; creator-fee-payee 8/13; p2b 9/13; p3 9/13; v22-parity 9/13 | no | none |
| src/abi/errors.ts | 1008 | 10 | **no** | yes | wrapper-tags-v22 (import); close-slab-aux (import); creator-fee-payee (import); p2b (import); p3 (import); v22-parity (import) | no | parse-error-logs-differential parse-error-system-program v22-parity |
| src/abi/growth-v19.ts | 3535 | 162 | **no** | yes | growth-curve 33/162; p2b 6/162 | no | growth-curve-parity growth-v19-flags-rust |
| src/abi/index.ts | 33 | 0 | **no** | yes | **none** | no | none |
| src/abi/instructions.ts | 5672 | 141 | **no** | yes | wrapper-tags-v22 2/141; close-slab-aux 3/141; creator-fee-payee 3/141; p2b 3/141; p3 2/141; v22-parity 2/141; gate specs via parity-fixtures (import) | no | oracle-vs-prog-m8-push-mark parity-fixtures wrapper-tags-v22-prog-diff |
| src/abi/layout.ts | 796 | 12 | **no** | yes | wrapper-tags-v22 5/12; bond-carry-571 5/12; close-slab-aux 7/12; creator-fee-payee 8/12; p2b 8/12; p3 12/12; v22-band 10/12; v22-parity 7/12 | no | backing-bucket-decode-parity creator-fee-payee-rust-diff p3-vault-lp-rc23-diff risk-limits-p1-rust-diff v22-parity |
| src/abi/lev-guard-limits-v22.ts | 497 | 34 | **no** | yes | **none** | no | growth-v19-flags-rust lev-guard-limits-diff-v22 |
| src/abi/lev-guard-v22.ts | 583 | 22 | **no** | yes | gate specs via parity-fixtures (import); wrapper-tags-v22 (import) | no | lev-guard-limits-diff-v22 lev-guard-v22-wire-rust parity-fixtures wrapper-tags-v22-prog-diff |
| src/abi/matcher-v2-errors.ts | 12 | 0 | **no** | yes | **none** | no | none |
| src/abi/matcher-v2.ts | 708 | 24 | **no** | yes | p3 9/24 | no | none |
| src/abi/nft-errors.ts | 70 | 0 | **no** | yes | **none** | no | none |
| src/abi/nft.ts | 697 | 25 | **no** | yes | wrapper-tags 3/25; stake-parity 3/25; nft-parity 3/25; matcher-parity 3/25; p3 3/25 | no | nft-ix-accounts-rust nft-pda-differential nft-program-env parity-fixtures program-ids |
| src/abi/p2b-earn.ts | 842 | 34 | **no** | yes | p2b 34/34; gate specs via parity-fixtures (import); wrapper-tags-v22 (import) | no | p2b-alloc-cushion-rust-diff p2b-lpshare-nav-rust-diff p2b-senior-floor-rust-diff parity-fixtures wrapper-tags-v22-prog-diff |
| src/abi/p2b-lock-exits.ts | 201 | 12 | **no** | yes | p2b 5/12; gate specs via parity-fixtures (import); wrapper-tags-v22 (import) | no | parity-fixtures wrapper-tags-v22-prog-diff |
| src/abi/p3.ts | 474 | 14 | **no** | yes | p2b 6/14; p3 14/14; gate specs via parity-fixtures (import); wrapper-tags-v22 (import) | no | parity-fixtures program-ids wrapper-tags-v22-prog-diff |
| src/abi/risk-limits-p1.ts | 199 | 7 | **no** | yes | p2b 2/7; v22-parity 7/7; gate specs via parity-fixtures (import); wrapper-tags-v22 (import) | no | parity-fixtures risk-limits-p1-rust-diff wrapper-tags-v22-prog-diff |
| src/abi/stake-dead-lp.ts | 79 | 7 | **no** | yes | **none** | no | none |
| src/abi/v22-band-safety-law.ts | 511 | 23 | **no** | yes | **none** | no | none |
| src/abi/v22-band.ts | 498 | 23 | **no** | yes | v22-band 22/23 | no | none |
| src/abi/v22-depth-source.ts | 416 | 18 | **no** | yes | gate specs via parity-fixtures (import); wrapper-tags-v22 (import) | no | v22-depth-math-parity wrapper-tags-v22-prog-diff |
| src/abi/v22-fill-events.ts | 310 | 9 | **no** | yes | **none** | no | none |
| src/abi/v22-funding.ts | 326 | 10 | **no** | yes | p3 7/10 | no | none |
| src/abi/v22-launch-settings.ts | 91 | 2 | **no** | yes | **none** | no | v22-launch-settings-prog-diff v22-launch-settings-rc23-diff |
| src/abi/v22-lot.ts | 300 | 15 | **no** | yes | v22-band 9/15 | no | oracle-vs-prog-m1-m2-pyth-lot oracle-vs-prog-m3-m4-m9-missing-paths |
| src/abi/v22-lp-share.ts | 155 | 6 | **no** | yes | **none** | no | none |
| src/abi/v22-math.ts | 1503 | 59 | **no** | yes | wrapper-tags-v22 33/59; bond-carry-571 28/59; v22-band 2/59; v22-parity 33/59 | no | v22-parity |
| src/abi/v22-resolve.ts | 164 | 4 | **no** | yes | **none** | no | none |
| src/abi/v22-spot-gate.ts | 76 | 3 | **no** | yes | **none** | no | none |
| src/abi/v22-stake-errors.ts | 50 | 0 | **no** | yes | **none** | no | stake-errors-v5-rust-diff v22-stake-errors-v5-vs-rust |
| src/abi/v22-stake.ts | 703 | 24 | **no** | yes | stake-parity 2/24 | no | stake-parity-rust-static |
| src/abi/v22-state.ts | 434 | 12 | **no** | yes | wrapper-tags-v22 12/12; bond-carry-571 6/12; v22-parity 12/12 | no | v22-parity |
| src/abi/v22-trade-fee.ts | 185 | 4 | **no** | yes | **none** | no | none |
| src/abi/v22-wire.ts | 1043 | 34 | **no** | yes | wrapper-tags-v22 32/34; v22-parity 32/34; gate specs via parity-fixtures (import); close-slab-aux (import); creator-fee-payee (import) | no | parity-fixtures v22-parity wrapper-tags-v22-prog-diff |
| src/math/index.ts | 4 | 0 | **no** | **no** | **none** | no | none |
| src/math/portfolio-liq.ts | 408 | 21 | **no** | **no** | **none** | no | none |
| src/math/trading.ts | 317 | 13 | **no** | **no** | **none** | no | trading-markpnl-engine-parity trading-parity |
| src/math/warmup.ts | 132 | 3 | **no** | **no** | **none** | no | none |

NO_FIXTURE:
src/abi/index.ts (33 lines; Rust-diff by name: none)
src/abi/lev-guard-limits-v22.ts (497 lines; Rust-diff by name: growth-v19-flags-rust lev-guard-limits-diff-v22)
src/abi/matcher-v2-errors.ts (12 lines; Rust-diff by name: none)
src/abi/nft-errors.ts (70 lines; Rust-diff by name: none)
src/abi/stake-dead-lp.ts (79 lines; Rust-diff by name: none)
src/abi/v22-band-safety-law.ts (511 lines; Rust-diff by name: none)
src/abi/v22-fill-events.ts (310 lines; Rust-diff by name: none)
src/abi/v22-launch-settings.ts (91 lines; Rust-diff by name: v22-launch-settings-prog-diff v22-launch-settings-rc23-diff)
src/abi/v22-lp-share.ts (155 lines; Rust-diff by name: none)
src/abi/v22-resolve.ts (164 lines; Rust-diff by name: none)
src/abi/v22-spot-gate.ts (76 lines; Rust-diff by name: none)
src/abi/v22-stake-errors.ts (50 lines; Rust-diff by name: stake-errors-v5-rust-diff v22-stake-errors-v5-vs-rust)
src/abi/v22-trade-fee.ts (185 lines; Rust-diff by name: none)
src/math/index.ts (4 lines; Rust-diff by name: none)
src/math/portfolio-liq.ts (408 lines; Rust-diff by name: none)
src/math/trading.ts (317 lines; Rust-diff by name: trading-markpnl-engine-parity trading-parity)

## 4. Money-path files with no gate coverage

**Gate coverage: none of the 39 src/abi and src/math files.** On feat/v22 the gate never triggers. On main the gate triggers for src/abi but checks no SDK code.

Files with no parity fixture at all, which is the stricter gap (17; size in lines):

- src/math/portfolio-liq.ts (408): computePortfolioLiqPrice, merged in #751 with no CI and no fixture
- src/math/trading.ts (317): only hand-transcribed engine parity tests
- src/math/warmup.ts (132)
- src/math/index.ts (4, barrel)
- src/abi/v22-band-safety-law.ts (511)
- src/abi/lev-guard-limits-v22.ts (497): has its own lev-guard-limits-diff-v22 differential, not a fixture
- src/abi/v22-fill-events.ts (310): changed in #755
- src/abi/v22-trade-fee.ts (185)
- src/abi/v22-resolve.ts (164)
- src/abi/v22-lp-share.ts (155)
- src/abi/v22-launch-settings.ts (91): has prog-diff and rc23-diff tests
- src/abi/stake-dead-lp.ts (79)
- src/abi/v22-spot-gate.ts (76): changed in #758
- src/abi/nft-errors.ts (70)
- src/abi/v22-stake-errors.ts (50): changed in #747 and #754; has stake-errors rust-diff tests
- src/abi/matcher-v2-errors.ts (12)
- src/abi/index.ts (33, barrel)

Thin fixture coverage (fixture tests execute only a small share of the functions): instructions.ts ≤3/141, v22-stake.ts 2/24, nft.ts 3/25, growth-v19.ts 33/162.

## 5. What would close it (not done here; for a follow-up change job)

1. `pull_request.branches: [main, feat/v22-sdk-growth]` and add `src/math/**`, `scripts/*-parity/**`, `test/fixtures/*-parity.json`, the checker script and the workflow file to `paths`.
2. Make the gate test the SDK side: add a step that runs the parity vitest files (the 20 distinct test files (abi.test.ts excluded) in `/tmp/pgcov/run.sh`). As it stands, an SDK-only PR cannot fail the gate.
3. For v22, check out prog and stake at the v22 release refs pinned in the SDK, compare `specs/wrapper-tags-v22.json`, and run the 7 `scripts/*-parity` crates with a regenerate-and-diff check. Overlaps with the PARITYFIXTURESSTALE follow-up.
4. Main's nightly has been red since 09-28 because main's workflow lacks the engine-pin step. Fixing it means a push to main, which needs Khubair's approval. Recorded here, not acted on.

Raw data: `/tmp/pgcov/{table.tsv,rustdiff.tsv,*/coverage-final.json,*.log}`, `/tmp/pg-runs.json`, `/tmp/pg-prs.json`.
