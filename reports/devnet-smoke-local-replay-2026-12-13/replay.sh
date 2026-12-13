#!/usr/bin/env bash
# Local replay of .github/workflows/devnet-smoke.yml (job devnet-smoke), step by step.
# Usage: bash replay.sh <repo-root> <out-dir>
# Runs every step with a scrubbed env (env -i) so no local RPC/program overrides leak in.
# --maxWorkers=4 added (worker rule; 4 test files so no effect on parallelism).
# Mirrors the yml: CI=true, SKIP_DEVNET_TESTS per step, public devnet RPC hardcoded in tests.
set -u
ROOT="$1"; OUT="$2"
mkdir -p "$OUT"
cd "$ROOT" || exit 2
BASE_ENV=(env -i PATH="$PATH" HOME="$HOME" CI=true TERM=dumb)

step() {
  local name="$1"; shift
  local start end rc
  start=$(date +%s)
  "${BASE_ENV[@]}" "$@" >"$OUT/$name.log" 2>&1
  rc=$?
  end=$(date +%s)
  echo "$name rc=$rc secs=$((end-start))" | tee -a "$OUT/summary.txt"
}

: >"$OUT/summary.txt"
echo "node $(node -v) pnpm $(pnpm -v) head $(git rev-parse HEAD)" | tee -a "$OUT/summary.txt"
step 1-install pnpm install --frozen-lockfile
step 2-build pnpm build
step 3-offline env SKIP_DEVNET_TESTS=1 npx vitest run --config vitest.devnet.config.ts --maxWorkers=4
step 4-live env SKIP_DEVNET_TESTS=0 npx vitest run --config vitest.devnet.config.ts --maxWorkers=4
echo done | tee -a "$OUT/summary.txt"
