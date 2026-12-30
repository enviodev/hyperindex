import { deepEqual } from "node:assert/strict";
import { test } from "node:test";
import type { GeneratedChain } from "../src/cases.ts";
import { chainOf, factoryAddress, type Chain } from "../src/chain.ts";

const transfers: GeneratedChain = { kind: "transfers", events: 2_000, addresses: 300, skew: 4, meanEventsPerBlock: 20 };
const pools: GeneratedChain = { ...transfers, kind: "pools" };

const readLogs = (chain: Chain, blocksPerRequest: number) => {
  const logs: { address: string; data: string }[] = [];
  for (let from = 0; from <= chain.lastBlock; from += blocksPerRequest) {
    const filter = { fromBlock: `0x${from.toString(16)}`, toBlock: `0x${(from + blocksPerRequest - 1).toString(16)}` };
    logs.push(...JSON.parse(chain.logs(filter).toString()));
  }
  return logs;
};

test("a generated chain is the same however it is read", () => {
  for (const benchmark of [
    { chain: transfers, resumesOnStoredRows: false },
    { chain: transfers, resumesOnStoredRows: true },
    { chain: pools, resumesOnStoredRows: false },
  ]) {
    const chain = chainOf(benchmark, 1);
    const whole = readLogs(chain, chain.lastBlock + 1);
    deepEqual(
      { inPieces: readLogs(chain, 7), again: readLogs(chainOf(benchmark, 1), 100), count: whole.length },
      { inPieces: whole, again: whole, count: chain.storedEvents + chain.measuredEvents },
    );
  }
});

test("a pool is created before it is swapped on", () => {
  const created = new Set<string>();
  const early = readLogs(chainOf({ chain: pools, resumesOnStoredRows: false }, 1), 50).filter((log) => {
    if (log.address === factoryAddress) created.add(`0x${log.data.slice(-40)}`);
    return log.address !== factoryAddress && !created.has(log.address);
  });
  deepEqual({ early, created: created.size }, { early: [], created: 300 });
});
