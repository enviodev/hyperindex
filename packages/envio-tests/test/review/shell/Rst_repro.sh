#!/usr/bin/env bash
# Rst review repros. bash Rst_repro.sh <n>   (works in a fresh temp dir it creates)
# Needs Postgres on 5433 and ENVIO_API_TOKEN (two short live HyperSync ranges).
REPO=/home/user/hyperindex
E="node $REPO/packages/envio/bin.mjs"
SRC=$REPO/scenarios/split_test
D=$(mktemp -d)
mk() { # project dir = copy of scenarios/split_test without its node_modules
  mkdir -p $D/p/node_modules $D/p/src/handlers
  cp $SRC/config.yaml $SRC/schema.graphql $SRC/package.json $SRC/tsconfig.json $D/p/
  ln -s $REPO/packages/envio $D/p/node_modules/envio
  ln -s $SRC/node_modules/typescript $D/p/node_modules/typescript
  ln -s $SRC/node_modules/@types $D/p/node_modules/@types
}
case "$1" in
1) # Split run: a handler sees only its own worker's chain in indexer.chainIds / indexer.chains.
   # Expected: both runs print chainIds=[1,8453] and exit 0.
   # Actual: with ENVIO_PG_MAX_CONNECTIONS=4 each worker prints only its own chain and the run exits 1.
   mk
   cat > $D/p/src/handlers/ERC20.ts <<'TS'
import { indexer } from "envio";
let printed = false;
indexer.onEvent({ contract: "ERC20", event: "Transfer" }, async ({ event, context }) => {
  if (context.isPreload) return;
  if (!printed) {
    printed = true;
    console.log(`PROBE chain=${event.chainId} chainIds=${JSON.stringify(indexer.chainIds)}`);
  }
  const other = event.chainId === 1 ? 8453 : 1;
  // typed as always defined: IndexerChains has a key per configured chain
  const otherToken = indexer.chains[other].ERC20.addresses[0];
  context.Transfer.set({
    id: `${event.chainId}-${event.block.number}-${event.logIndex}`,
    from: event.params.from, to: otherToken ?? "", value: event.params.value,
    blockNumber: event.block.number,
  });
});
TS
   cd $D/p && $E codegen >/dev/null 2>&1
   for conns in 2 4; do
     echo "--- ENVIO_PG_MAX_CONNECTIONS=$conns"
     ENVIO_PG_SCHEMA=rst_split_repro ENVIO_PG_MAX_CONNECTIONS=$conns ENVIO_HASURA=false ENVIO_TUI=false \
       ENVIO_INDEXER_PORT=9917 timeout 120 $E start -r 2>&1 | grep -E "PROBE|TypeError|exited with a failure" | cut -c1-200
     echo "exit=${PIPESTATUS[0]}"
   done ;;
2) # TUI advertises the Hasura GraphQL endpoint and admin secret although ENVIO_HASURA=false.
   # Expected: no "GraphQL" line. Actual: "GraphQL  http://localhost:8080 (admin secret: testing)".
   mk; cp $SRC/src/handlers/ERC20.ts $D/p/src/handlers/
   cd $D/p && $E codegen >/dev/null 2>&1
   # The TUI only draws on a terminal: `script` provides one; CLAUDECODE/CI switch the TUI off.
   env -u CLAUDECODE -u CI TERM=xterm-256color ENVIO_PG_SCHEMA=rst_tui_repro ENVIO_HASURA=false ENVIO_INDEXER_PORT=9918 \
     script -qfc "timeout 120 $E start -r" /dev/null | sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' | grep -a -o -m1 "GraphQL.*testing)" ;;
3) # `handlers:` pointing at a directory that doesn't exist is not reported.
   # Expected: an error naming the missing handlers directory.
   # Actual: "Events without a handler, skipped..." then "Invalid configuration: Nothing to fetch on chain 1".
   mk; printf 'handlers: ./src/handlrs\n' >> $D/p/config.yaml; cp $SRC/src/handlers/ERC20.ts $D/p/src/handlers/
   cd $D/p && $E codegen >/dev/null 2>&1
   ENVIO_PG_SCHEMA=rst_handlers_repro ENVIO_HASURA=false ENVIO_TUI=false ENVIO_INDEXER_PORT=9919 \
     timeout 60 $E start -r 2>&1 | grep -E "INFO|ERROR" | cut -c1-200 ;;
esac
