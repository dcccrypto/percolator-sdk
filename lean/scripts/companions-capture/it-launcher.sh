#!/bin/bash
# usage: it-launcher.sh <port> <snapshot dir> <capture root>
# Integration test of the companion layer on a LOCAL validator: the launcher's own e2e harness (Toly's stack, hash-gated, + our launcher ELF)
# builds the simnet; its TEST step is it-runner.mjs, which runs test/integration/companions-live.test.ts of this package.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
export LEAN_SDK_DIR=$(cd "$HERE/../.." && pwd) TEST=$HERE/it-runner.mjs
exec "$HERE/run-capture.sh" launcher "$1" "$2" "$3/it"
