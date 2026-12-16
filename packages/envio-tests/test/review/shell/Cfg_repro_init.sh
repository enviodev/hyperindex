#!/bin/bash
# usage: repro_init.sh <abi.json> <contractName> <outdir>
S=/tmp/claude-0/s/999837979282/scratchpad/review/Cfg
B=/home/user/hyperindex/packages/envio/bin.mjs
cd $S && rm -rf "$3" && node $B init contract-import local -a "$S/$1" --contract-name "$2" -b 1 \
  -c 0x6B175474E89094C44Da98b954EedeAC495271d0F -s 0 -l typescript --single-contract --all-events \
  -n "$3" -d "$3" --api-token dummy --package-manager pnpm </dev/null >/dev/null 2>&1
cd "$3" && echo "--- tsc" && pnpm exec tsc --noEmit 2>&1 | head -4 && echo "--- pnpm test" && pnpm test 2>&1 | grep -E "✓|×|Error|Tests " | head -8
