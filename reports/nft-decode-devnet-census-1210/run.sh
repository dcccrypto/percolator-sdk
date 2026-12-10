#!/usr/bin/env bash
# One-command rerun: read-only devnet fetch, then offline decode census. Usage: ./run.sh [outDir]
set -euo pipefail
cd "$(dirname "$0")"
OUT="${1:-out}"
export SDK_DIR="${SDK_DIR:-/Users/khubair/agent-work/wt/J-20261209-SDK-REPORT-NFTDECODEDEVNETCENSUS}"
export PERCOLATOR_RPC_URL="${PERCOLATOR_RPC_URL:-https://api.devnet.solana.com}"
npx tsx fetch.mts "$OUT"
npx tsx analyze.mts "$OUT"
