#!/bin/bash
# Repro for contract-import findings. Each case: `envio init contract-import local` on a small ABI.
cd /tmp/claude-0/s/999837979282/scratchpad/review/Gen/ci
ENVIO=/home/user/hyperindex/scenarios/test_codegen/node_modules/.bin/envio
run() { # abi, contract name, dir
  rm -rf "$3"
  (timeout 280 $ENVIO init contract-import local -a "$1" -n ci-test --contract-name "$2" -b ethereum-mainnet \
    -c 0x1111111111111111111111111111111111111111 -s 0 -l typescript --single-contract --all-events \
    --package-manager pnpm --api-token dummy -d "./$3" < /dev/null) 2>&1 \
    | grep -E "ERROR|ready!" ; echo "init exit code: ${PIPESTATUS[0]}"
}
echo "== 1. event param named chainId (abi2.json)"; run abi2.json Bridge p_chainid
echo "== 2. bool[] event param (abi4.json)"; run abi4.json Flags p_boolarr
echo "== 3. address only inside a tuple: generated test lacks the TestHelpers import (abi5.json)"; run abi5.json Exchange p_tuple
(cd p_tuple && pnpm exec tsc --noEmit 2>&1 | head -5)
