#!/usr/bin/env bash
# CLI review repros. Run from an empty scratch dir OUTSIDE the repo: bash repro.sh <n>
# Needs Postgres on 5433; no Docker. Each case prints the actual (buggy) output.
E="node /home/user/hyperindex/packages/envio/bin.mjs"
ADDR=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
ev() { echo "[{\"type\":\"event\",\"name\":\"$1\",\"inputs\":$2,\"anonymous\":${3:-false}}]"; }
TRANSFER='[{"name":"from","type":"address","indexed":true},{"name":"value","type":"uint256","indexed":false}]'
imp() { d=$1; shift; $E init contract-import -c $ADDR local "$@" --single-contract --all-events -d $d --api-token tok </dev/null 2>&1 | grep -E "ERROR|ready"; }
case "$1" in
1) # relative -d breaks start/dev (expected: starts like an absolute -d)
   $E init template -t greeter -d p1 --api-token tok </dev/null >/dev/null 2>&1
   ENVIO_HASURA=false ENVIO_TUI=false ENVIO_PG_SCHEMA=review_cli_r1 timeout 15 $E start -d p1 2>&1 | grep ERROR
   ENVIO_HASURA=false ENVIO_TUI=false ENVIO_PG_SCHEMA=review_cli_r1 timeout 15 $E dev -d ./p1 2>&1 | grep ERROR ;;
2) # -d: project .env is not read by the runtime (expected: connection refused on port 1, Hasura off)
   $E init template -t greeter -d p2 --api-token tok </dev/null >/dev/null 2>&1
   printf 'ENVIO_PG_PORT=1\nENVIO_HASURA=false\nENVIO_TUI=false\nENVIO_PG_SCHEMA=review_cli_r2\n' > p2/.env
   timeout 15 $E start -d "$PWD/p2" 2>&1 | grep -E "INFO|ERROR" | cut -c1-200 ;;
3) # HASURA_EXTERNAL_PORT: dev hangs on a hardcoded :8080 health check
   $E init template -t greeter -d p3 --api-token tok </dev/null >/dev/null 2>&1
   node -e 'require("http").createServer((q,s)=>s.end("{}")).listen(8081)' & H=$!
   (cd p3 && HASURA_EXTERNAL_PORT=8081 HASURA_GRAPHQL_ENDPOINT=http://localhost:8081/v1/metadata ENVIO_TUI=false ENVIO_PG_SCHEMA=review_cli_r3 timeout 15 $E dev 2>&1 | grep -E "Using|Waiting|INFO" | tail -3); kill $H ;;
4) # lowercase contract name -> generated project fails its own type check, `envio start` refuses
   ev Transfer "$TRANSFER" > a.json; imp p4 -a a.json --contract-name token -b 1
   (cd p4 && pnpm exec tsc --noEmit | head -2) ;;
5) # anonymous event -> generated handlers/tests fail
   ev LogNote '[{"name":"sig","type":"bytes4","indexed":true}]' true > a5.json; imp p5 -a a5.json --contract-name Tok -b 1
   (cd p5 && pnpm test 2>&1 | grep -E "Error|Tests ") ;;
6) # event param named chainId -> init fails after writing the project
   ev Sent '[{"name":"chainId","type":"uint256","indexed":false}]' > a6.json; imp p6 -a a6.json --contract-name Bridge -b 1; ls p6 | head -3 ;;
7) # --start-block/--rpc-url silently ignored on a HyperSync chain
   ev Transfer "$TRANSFER" > a.json; imp p7 -a a.json --contract-name Tok -b 1 --start-block 18000000 --rpc-url https://my.rpc/x; grep -n "start_block\|rpc" p7/config.yaml ;;
8) # RPC chain with non-zero start block -> generated test expects id <chain>_0_0
   ev Transfer "$TRANSFER" > a.json; imp p8 -a a.json --contract-name Tok -b 99999999 --rpc-url https://example.com/rpc --start-block 5
   (cd p8 && pnpm exec vitest run -t "created correctly" 2>&1 | grep -E "Error|Tests ") ;;
9) # fuel contract-import --all-events -> indexer cannot start
   $E init fuel contract-import -c 0xb9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b local -a /home/user/hyperindex/packages/e2e-tests/fixtures/fuel-greeter-abi.json --contract-name Greeter -b testnet --single-contract --all-events -d p9 --api-token tok </dev/null >/dev/null 2>&1
   (cd p9 && pnpm test 2>&1 | grep -E "Error|Tests ") ;;
10) # agent prompt's `explorer -b ${chainId}` is rejected; parent-level --all-events ignored; --api-token help
   $E init contract-import explorer -n x -c $ADDR -b 1 --single-contract --all-events -d p10 </dev/null 2>&1 | grep ERROR | cut -c1-120
   $E init contract-import --all-events --single-contract -c $ADDR explorer -b ethereum-mainnet -d p10b --api-token T </dev/null 2>&1 | grep ERROR
   $E init contract-import explorer --help 2>/dev/null | grep -A1 "api-token" ;;
11) # init: name defaults to the -d path / is not JSON-escaped; .git blocks an existing folder
   $E init contract-import -c $ADDR local -a a.json --contract-name Tok -b 1 --single-contract --all-events -d "$PWD/p11" --api-token t </dev/null >/dev/null 2>&1; grep -n '"name"' p11/package.json; grep -n "^name" p11/config.yaml
   $E init template -t greeter -d p11b -n 'My "Proj"' --api-token t </dev/null 2>&1 | grep ERROR
   mkdir p11c && (cd p11c && git init -q) && $E init template -t greeter -d p11c --api-token t </dev/null 2>&1 | grep ERROR ;;
12) # small ones
   LOG_STRATEGY=nope $E codegen 2>&1 | grep -E "Error|at " | head -3
   $E tools fetch-docs "not a url" >/dev/null 2>&1; echo "fetch-docs exit $?"
   $E init fuel template -d p12 --api-token t </dev/null 2>&1 | grep ERROR ;;
esac
