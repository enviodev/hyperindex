#!/usr/bin/env bash
# Fin review repros. bash Fin_repro.sh <n>   (works in a fresh temp dir it creates)
REPO=/home/user/hyperindex
E="node $REPO/packages/envio/bin.mjs"
D=$(mktemp -d)
case "$1" in
1) # The feature-external-calls template's own tests need a third party's public RPC.
   # `envio init` ends with "pnpm test  # run the tests (recommended for AI)". The template's
   # test says "Effect falls back to 18 when RPC is not configured", and the handler has a
   # `if (!client) return { decimal: 18 }` branch for it. But CHAIN_CLIENTS[1] always exists:
   # `http(process.env.ENVIO_ETHEREUM_MAINNET_RPC!)` with the variable unset is `http(undefined)`,
   # which viem points at the chain's default public RPC (eth.merkle.io). Both the "unit" test
   # (simulated event, mock addresses) and the "integration" test call it.
   # Expected: `pnpm test` passes offline / without RPC urls, as the test's comment says.
   # Actual: the request goes to https://eth.merkle.io; when that rate limits (HTTP 429) the effect
   # retries until "Effect "fetchTokenDetails" did not finish within its timeout of 10 seconds"
   # and 2 of 3 tests fail.
   cd $D && $E init template -t feature-external-calls -n ext -l typescript -d ./ext --api-token dummy >/dev/null 2>&1
   cd ext && pnpm test 2>&1 | grep -oE "URL: https://[a-z.]+/|Status: [0-9]+|did not finish within its timeout[^.]*|Tests +.*" | sort | uniq -c ;;
esac
