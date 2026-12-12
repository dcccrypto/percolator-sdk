# Keypair keygen census, feat/v22-sdk-growth 17875fb (2026-12-12)

No src or test edits. The harness lives in this directory.

## Result

- Static: 202 `Keypair.generate` call sites in 63 files (`git grep -c`, static-git-grep.txt). Of these, 57 files are in the vitest include set. The other 6 are devnet/live-cluster files or tsx scripts, plus one doc comment in src/solana/p3-vault-lp.ts:507. No src code calls keygen.
- Dynamic: 55 files make keygen calls at runtime. Run 1 made 6,190 calls costing 64.2 s CPU; run 2 made 6,190 calls costing 60.8 s. The work is all `generate` plus one `fromSeed` in tx-v1.
- **The first keygen call in each file costs the most.** In run 2 the first call took 36.0 of 60.8 s; the other 6,135 calls took 24.8 s. The first `getPublicKey` builds noble's ed25519 base-point table: 0.3–1.6 s under load 25–35. A PDA search does not build it. cold.mjs shows `findProgramAddressSync` cold at 67–94 ms, and the first `Keypair.generate` after it still takes 880–930 ms. So a file that never signs saves the whole cold cost when it stops calling keygen.
- Because of that cold cost, rank changes a lot between runs: the same file can cost 0.2 s in one run and 1.9 s in the next, depending on load. The only stable large item is nft-abi-branches (its 4,097-key loop takes 10.7–16.6 s of steady keygen time).

## Duration split

- The full instrumented run did not happen. `with-lock both` exited 75 twice (10 min, then 35 min). The lock was held by merge-gate dcccrypto/percolator-launch#3867 head-suite, which had held it since 19:41Z.
- Fallback run: the 57 keygen files with the harness, under `with-lock slot`, `--maxWorkers=4`, load 21–35.
  - run 1: 55 passed, 2 failed (7 tests). Duration 183.32s (transform 43.05s, setup 150.05s, import 202.96s, tests 171.20s)
  - run 2: 57 passed (1574 tests, 2 skipped). Duration 144.93s (transform 28.82s, setup 123.45s, import 128.94s, tests 115.32s)
  - The setup file imports web3.js, so the web3 import cost moves from "import" into "setup".
- Full-suite split for reference, taken from today's SDK merge-gate head runs (no harness, 217–218 files): logs/gate/percolator-sdk-pr845-...T21200171/03-head-suite.log shows 195.43s (transform 32.26s, import 246.93s, tests 196.89s). The pr844/pr843 runs took 237–323s.
- The 7 run-1 failures came from the harness, not from the code. Both files pass without it (51/51 tests, 37.75 s):
  - nft-abi-branches: the BN load-time self-check tests break because setup preloads web3/bn.js.
  - tx-v1: timeouts at 5 s under load.

## Top 15 by keygen ms (run 2; run 1 shown alongside)

| # | file | static | calls | ms r2 | ms r1 | first-call ms | rest ms | signs txs | open PR |
|---|---|---|---|---|---|---|---|---|---|
| 1 | test/nft-abi-branches.test.ts | 7 | 4103 | 17200 | 10747 | 632 | 16568 | no | #803 (4097-loop only; 5 calls left) |
| 2 | test/market-lifecycle.test.ts | 1 | 29 | 1907 | 587 | 1570 | 337 | no | - |
| 3 | test/stake-staker-signer.test.ts | 1 | 25 | 1715 | 432 | 1359 | 356 | yes | - |
| 4 | test/market-lifecycle-partial-fee-backing.test.ts | 1 | 30 | 1696 | 365 | 1467 | 229 | no | - |
| 5 | test/lighthouse.test.ts | 4 | 4 | 1598 | 702 | 1487 | 111 | no | - |
| 6 | test/stake-account-lists-processor.test.ts | 1 | 71 | 1541 | 801 | 1007 | 535 | no | - |
| 7 | test/nft-pda-differential.test.ts | 1 | 40 | 1524 | 197 | 1123 | 402 | no | #834 |
| 8 | test/matcher-v2.test.ts | 4 | 4 | 1395 | 1087 | 1393 | 3 | no | - |
| 9 | test/risk-limits-p1.test.ts | 1 | 2 | 1345 | 433 | 1342 | 2 | no | - |
| 10 | test/lev-guard-v22-wire-rust.test.ts | 11 | 48 | 1296 | 3352 | 916 | 380 | no | #881 |
| 11 | test/creator-fee-payee-v22-killers.test.ts | 1 | 7 | 1296 | 239 | 1200 | 96 | no | - |
| 12 | test/v22-nav-flow.test.ts | 1 | 324 | 1219 | 944 | 363 | 856 | no | #847 |
| 13 | test/stake-352-token-program.test.ts | 1 | 58 | 1157 | 431 | 769 | 388 | no | - |
| 14 | test/tag76-exit-cap-accounts.test.ts | 1 | 5 | 1120 | 231 | 1026 | 94 | no | - |
| 15 | test/sdk421-backstop-mode3.test.ts | 2 | 21 | 1094 | 336 | 896 | 198 | no | - |

The top 15 by run-1 ms is a different list: v22-builders 3156, risk-limits-p1-rust-diff 2289, v22-stake-v5-first-loss 2252, stake-cpi 2236, errors-pda-pins 1929 and others. All 55 rows are in table2.txt.

Open PRs that already remove keygen (8 files): #803 (partial), #834, #839 adl-ranking, #840 creator-fee-payee-v22, #847, #853 reduce-only-exit-effq, #881, #882 matcher-v2-proof-memo. These 8 files cost 23.6 s in run 2 and 20.0 s in run 1. #803 removes about 16.5 s of that by itself.

## Projected saving for the other 47 files

- Their keygen cost is 37.2 s CPU in run 2 (31.3 s first-call, 5.9 s rest) and 44.2 s in run 1.
- 6 of them sign transactions: stake-staker-signer, stake-parity-rust-static, tx-v1, tx-branches, p3, tx. They keep the cold table cost, because signing builds the same table; that is 3.5 s in run 2.
- What can be removed: about 34–41 s CPU, or about **8.5–10 s wall at 4 workers**. That is roughly 3–5% of a 195–320 s gate suite.
- Adding the 8 PR-covered files gives about 14–16 s wall in total.
- Fixed keys also take a 0.3–1.6 s cold stall out of the first test in each file. Under load that stall is what pushes 5 s-timeout tests over their limit.

## Shared helper shape (measured with bench.mjs, load 25)

| method | cost per call |
|---|---|
| `Keypair.generate` | 3.7 ms (cold 1.8 s) |
| `Keypair.fromSeed` | 6.5 ms (same ed25519 derivation, so no saving) |
| `Keypair.fromSecretKey(precomputed, { skipValidation: true })` | 0.6 µs |
| `new PublicKey(32 bytes)` | 0.3 µs |

Recommended helper: a constant table of N real ed25519 keypairs, held as precomputed 64-byte secret keys. It exposes `kp(i)` through `fromSecretKey` with skipValidation, and `pk(i)` as `kp(i).publicKey`.

- These keys are on-curve and can sign, so they are safe for the ATA-owner and signer tests.
- Raw-byte keys, as used in #839/#840/#847/#853/#882, are about 50% off-curve. They work only where nothing derives an ATA for that owner with `allowOwnerOffCurve=false`, and only where nothing signs.

## Does any test rely on randomness?

I found none that needs fresh randomness. I read the code for adl-ranking, matcher-v2-proof-memo, nft-abi-branches, errors-pda-pins and the ATA/isOnCurve tests; for the rest I checked the call shape with grep. What tests do need is:

- **Distinct keys.**
  - nft-abi-branches: 4,097 keys to force memo eviction.
  - matcher-v2-proof-memo: "560 distinct by bytes for this seed". The test already uses a seeded LCG and fakes `findProgramAddressSync`.
  - nft-pda-differential: 40 keys.
  - The many `pk()` helpers.
- **Real secret keys** in the 6 signing files above. A bare `PublicKey` would break them.
- **On-curve owners** wherever an SDK builder derives an ATA without `allowOwnerOffCurve`. This applies to v22-builders, stake-wind-down, growth-depth-v22 and creator-fee-payee-v22. #840 passes CI with raw bytes, so a raw-byte helper can still pass by luck of the chosen bytes. That is a trap, not a guarantee.
- **Weak coverage loss:**
  - nft-pda-differential, lev-guard-v22-wire-rust, nft-ix-accounts-v22-rust-diff and nft-ix-accounts-rust see different keys (and PDA bump counts) on each run. With fixed keys the inputs are the same every run.
  - In those differentials both sides use the same `findProgramAddressSync`, so the extra variety tests little. #881 replaces it with pinned boundary rows.
  - ADL ranking never sorts by owner.

## Reproduce

Copy setup.ts and vitest.kg.config.ts to `.kg-census/` at the repo root, then run:

```
KG_OUT=/tmp/kg-census/dyn.jsonl node ~/agent-worker/with-lock.mjs slot -- bash -c \
  'npx vitest run --config .kg-census/vitest.kg.config.ts --maxWorkers=4 $(cat files.txt)'
```

Swap `slot` for `both` and drop the file list to run the full suite. To print the table, run `node analyze.mjs dyn.jsonl static-git-grep.txt prmap.json`.
