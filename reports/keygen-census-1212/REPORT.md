# Keypair keygen census, feat/v22-sdk-growth 17875fb (2026-12-12)

WIP: static count done; dynamic full run pending (waiting on the full-suite lock).

## Static (git grep -c "Keypair.generate" -- test src)

202 call sites in 63 files (see static-git-grep.txt). One hit in src is a doc comment (src/solana/p3-vault-lp.ts:507); no src code calls Keypair.generate.

## Harness

- setup.ts wraps Keypair.generate / fromSeed / fromSecretKey and appends {file, calls, ms} per test file in afterAll.
- vitest.kg.config.ts merges the repo config and adds the setup file. Run from a scratch dir `.kg-census/` at the repo root:
  `KG_OUT=/tmp/kg-census/dyn.jsonl npx vitest run --config .kg-census/vitest.kg.config.ts --maxWorkers=4`
- analyze.mjs dyn.jsonl static-git-grep.txt prmap.json prints the table.
