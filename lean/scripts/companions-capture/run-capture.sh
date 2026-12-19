#!/bin/bash
# usage: run-capture.sh <name> <port> <snapshot dir> <capture root>   name: launcher|betagate|feedrelay|custody|risk|earn|stake|btranche|ltv
# Runs the companion's OWN committed e2e script (from the snapshot) unchanged except for three mechanical edits, written to a generated copy:
#   C= points at the snapshot; surfpool gets --tpu-quic-port 0 (parallel simnets); TSX is wrapped so only the companion test step
#   (cwd inside the snapshot) runs with the capture preload. Output: <capture root>/<name>/{calls.jsonl,txs.jsonl,accounts.json,e2e.log}.
set -uo pipefail
NAME=$1; PORT=$2; SNAP=$(cd "$3" && pwd); CAP=$(mkdir -p "$4" && cd "$4" && pwd)
case $NAME in
  launcher) SCRIPT=e2e/e2e-launcher.sh;; betagate) SCRIPT=e2e/e2e-betagate.sh;; feedrelay) SCRIPT=e2e/e2e-feedrelay.sh;;
  custody) SCRIPT=e2e/e2e-custody.sh;; risk) SCRIPT=e2e/e2e-risk.sh;; earn|earn2) SCRIPT=earn-tranche/e2e/e2e-tranche.sh;;
  stake) SCRIPT=stake-buffer/e2e/e2e-stake.sh;; btranche) SCRIPT=e2e/e2e-btranche.sh;; ltv) SCRIPT=e2e/e2e-ltv.sh;;
  ltv4-*) SCRIPT=e2e/e2e-ltv.sh;;
  risk8-*) SCRIPT=e2e/e2e-risk.sh; V8=1;;   # RC v8 suites run via e2e/v8/e2e-risk-v8.sh (Core a653dcf mix) which exec's e2e-risk.sh
  *) echo "unknown $NAME"; exit 2;; esac
GEN=$CAP/gen; mkdir -p "$GEN" "$CAP/$NAME"; rm -f "$CAP/$NAME"/{calls.jsonl,txs.jsonl,accounts.json}
WRAP=$GEN/tsx-wrap-$NAME.sh
cat > "$WRAP" <<WEOF
#!/bin/bash
case "\$PWD" in "$SNAP"/*) export NODE_OPTIONS="--import $SNAP/.capture/capture-preload.mjs"; export CAPTURE_DIR="$CAP/$NAME";; esac
exec "\$REAL_TSX_BIN" "\$@"
WEOF
chmod +x "$WRAP"
perl -pe '
  s{^C=\$REAL_HOME/leanmig/companions}{C='"$SNAP"'};
  s{(--no-studio )(-p \$RPC_PORT)}{$1--tpu-quic-port 0 $2} unless /--tpu-quic-port/;
  s{^(source \$REAL_HOME/leanmig/e2e/env.sh)\s*$}{$1; export REAL_TSX_BIN=\$TSX; export TSX='"$WRAP"'\n};
' "$SNAP/$SCRIPT" > "$GEN/$NAME.sh"
# scripts use $(dirname $0)/../tools -> place generated copy next to the original
GENDIR=$(dirname "$SNAP/$SCRIPT"); cp "$GEN/$NAME.sh" "$GENDIR/gen-$NAME.sh"; GENS="$GENDIR/gen-$NAME.sh";
if [ -n "${V8:-}" ]; then V8S="$SNAP/e2e/v8/gen-$NAME-v8.sh"; sed -E "s#^exec \\\$C/e2e/e2e-risk.sh#exec bash $GENS#" "$SNAP/e2e/v8/e2e-risk-v8.sh" > "$V8S"; grep -q "exec bash $GENS" "$V8S" || { echo "v8 exec not rewritten"; exit 3; }; export MIX_TAG=-$NAME; GENS="$V8S"; fi
 chmod +x "$GEN/$NAME.sh" "$GENS"
grep -q "REAL_TSX_BIN" "$GEN/$NAME.sh" || { echo "could not inject the tsx wrapper into $SCRIPT"; exit 3; }
grep -n 'leanmig/companions' "$GEN/$NAME.sh" | grep -v "$SNAP" | head -5 | sed 's/^/WARN hardcoded shared path: /'
node "$(dirname "$0")/capture-env.mjs" "$CAP/$NAME/env.json" "$SNAP"   # suite-selecting env of this run -> fixture source.env (pack.mjs)
cd "$SNAP" && C=$SNAP RPC_PORT=$PORT bash "$GENS" "sdkcap-$NAME" > "$CAP/$NAME/e2e.log" 2>&1
rc=$?; echo "$NAME exit $rc: $(tail -2 "$CAP/$NAME/e2e.log" | tr '\n' ' ' | cut -c1-200)"; exit $rc
