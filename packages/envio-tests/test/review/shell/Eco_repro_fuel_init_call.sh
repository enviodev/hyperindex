#!/bin/bash
# Repro: `envio init fuel contract-import local --all-events` scaffolds an indexer that cannot start.
set -x
S=/tmp/claude-0/s/999837979282/scratchpad/review/Eco
rm -rf $S/imp_call
cd /home/user/hyperindex/scenarios/fuel_test
pnpm exec envio init fuel -n imp -d $S/imp_call -l typescript contract-import local -a abis/greeter-abi.json --contract-name Greeter -c 0xb9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b -b testnet --single-contract --all-events
cd $S/imp_call && pnpm test
# => Error: Call receipt indexing currently supported only in wildcard mode
