// The JSON-RPC provider of a case, in a process of its own: what it does costs the indexer that is
// measured no CPU. The path of a request names the chain id.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Case } from "./cases.ts";
import { chainOf, type Chain } from "./chain.ts";

export type ChainSummary = { chainId: number; head: number } & Pick<
  Chain,
  "lastStoredBlock" | "lastBlock" | "storedEvents" | "measuredEvents"
>;

export type MessageOfServer =
  | { type: "ready"; port: number; chains: ChainSummary[] }
  /// The indexer asked for the first logs since the last `MessageToServer`.
  | { type: "fetching" };

/// An indexer starts. Whether it is to stop after the rows to resume on: then requests for what
/// comes after stay unanswered.
export type MessageToServer = { onlyStoresRowsToResumeOn: boolean };

/// Far enough past the last event for no block with one to be reorganized any more.
const emptyBlocksAtTheEnd = 1_000;

const benchmark: Case = JSON.parse(process.argv[2]!);
const chains = new Map(benchmark.chainIds.map((chainId) => [chainId, chainOf(benchmark, chainId)]));
const headOf = (chain: Chain) => chain.lastBlock + emptyBlocksAtTheEnd;

const tell = (message: MessageOfServer) => process.send!(message);
let onlyStoresRowsToResumeOn = false;
let hasToldOfFetching = false;
process.on("message", (message: MessageToServer) => {
  ({ onlyStoresRowsToResumeOn } = message);
  hasToldOfFetching = false;
});
process.on("disconnect", () => process.exit());

/// The JSON of the result, or undefined to never answer.
const answer = (chainId: number, method: string, params: any[]): string | Buffer | undefined => {
  const chain = chains.get(chainId)!;
  switch (method) {
    case "eth_chainId":
      return `"0x${chainId.toString(16)}"`;
    case "eth_blockNumber":
      return `"0x${headOf(chain).toString(16)}"`;
    case "eth_getBlockByNumber":
      return JSON.stringify(chain.blockHeader(Number(params[0])));
    case "eth_getLogs":
      if (!hasToldOfFetching) {
        hasToldOfFetching = true;
        tell({ type: "fetching" });
      }
      return onlyStoresRowsToResumeOn && Number(params[0].toBlock) >= chain.firstMeasuredBlock
        ? undefined
        : chain.logs(params[0]);
    default:
      throw new Error(`The benchmark's chain server doesn't answer ${method}.`);
  }
};

const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const { id, method, params } = JSON.parse(body);
    const result = answer(Number(request.url!.slice(1)), method, params);
    if (result === undefined) return;
    response.writeHead(200, { "content-type": "application/json" });
    response.write(`{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":`);
    response.write(result);
    response.end("}");
  });
});
server.listen(0, "127.0.0.1", () =>
  tell({
    type: "ready",
    port: (server.address() as AddressInfo).port,
    chains: [...chains].map(([chainId, chain]) => ({
      chainId,
      head: headOf(chain),
      lastStoredBlock: chain.lastStoredBlock,
      lastBlock: chain.lastBlock,
      storedEvents: chain.storedEvents,
      measuredEvents: chain.measuredEvents,
    })),
  }),
);
