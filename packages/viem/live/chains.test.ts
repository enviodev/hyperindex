// envio/viem's client against viem's on real chain data, read through
// HyperRPC: blocks, transactions, receipts and logs, with each chain's own
// formatters. Pinned blocks, so a difference is ours, not the chain's.
import * as viem from "viem";
import * as envio from "envio/viem";
import * as envioChains from "envio/viem/chains";
import * as viemChains from "viem/chains";
import { expect, test } from "vitest";

const token = process.env.ENVIO_API_TOKEN;
if (!token) throw new Error("Set ENVIO_API_TOKEN (a HyperRPC token) to run the live envio/viem tests.");

// No ZKsync: HyperRPC's receipts lack its L1 batch fields, which viem's own
// zksync formatter reads.
const cases = [
  { chain: "mainnet", host: "eth", blockNumber: 24_000_000n },
  { chain: "base", host: "base", blockNumber: 40_000_000n },
  { chain: "optimism", host: "optimism", blockNumber: 145_000_000n },
  { chain: "arbitrum", host: "arbitrum", blockNumber: 410_000_000n },
  { chain: "celo", host: "celo", blockNumber: 50_000_000n },
] as const;

// Every value as the caller sees it: key order, undefined fields and bigints.
const exactly = (value: unknown) =>
  JSON.stringify(value, (_, x) => (x === undefined ? "<undefined>" : typeof x === "bigint" ? `${x}n` : x));

// Each library with its own chain object, as its users import it: envio/viem
// recognizes OP Stack's formatters by identity.
const erc20Events = viem.parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
]);

const read = async (library: typeof viem, chain: viem.Chain, url: string, blockNumber: bigint) => {
  const client = library.createPublicClient({ chain, transport: library.http(url, { retryCount: 5 }) });
  const block = await client.getBlock({ blockNumber, includeTransactions: true });
  const hashes = block.transactions.slice(0, 20).map((transaction) => transaction.hash);
  return exactly({
    block,
    blockWithHashes: await client.getBlock({ blockNumber }),
    transactions: await Promise.all(hashes.map((hash) => client.getTransaction({ hash }))),
    receipts: await Promise.all(hashes.map((hash) => client.getTransactionReceipt({ hash }))),
    logs: await client.getLogs({ fromBlock: blockNumber, toBlock: blockNumber }),
    // Decoded, strict and not: the block's ERC-20 and ERC-721 transfers and approvals.
    events: await client.getContractEvents({ abi: erc20Events, fromBlock: blockNumber, toBlock: blockNumber }),
    strictEvents: await client.getContractEvents({ abi: erc20Events, fromBlock: blockNumber, toBlock: blockNumber, strict: true }),
  });
};

for (const { chain, host, blockNumber } of cases) {
  test(`${chain} block ${blockNumber} reads the same through envio/viem`, async () => {
    const url = `https://${host}.rpc.hypersync.xyz/${token}`;
    const expected = await read(viem, viemChains[chain], url, blockNumber);
    expect(await read(envio as unknown as typeof viem, envioChains[chain] as viem.Chain, url, blockNumber)).toBe(expected);
  });
}
