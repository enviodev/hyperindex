// The chain that a case indexes. It depends on nothing but the case and the chain id, so every
// run reads the same one, whichever ranges it asks for.

import { createHash } from "node:crypto";
import type { Case, GeneratedChain } from "./cases.ts";
import { isRecorded, readRecordedLogs } from "./recordedLogs.ts";

export const tokenAddress = "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984";
export const factoryAddress = "0x1f98431c8ad98523631ae4a59f267346ea31f984";

const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const poolCreatedTopic = "0x783cca1c0412dd0d695e784568c96da2e9c22ff989357a2e8b1d9b2b4e6b7118";
const swapTopic = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67";

/// The most blocks one `eth_getLogs` covers, as the config of every case that resumes says.
const maxBlocksPerRequest = 100;
const storedRowsPerBlock = 50;

const firstTimestamp = 1_600_000_000;
const secondsPerBlock = 12;

type Log = {
  block: number;
  timestamp: number;
  logIndex: number;
  transactionHash: string;
  address: string;
  topics: string[];
  data: string;
};

type EncodedLog = { address: string; topic: string; json: Buffer };

export type LogsFilter = {
  fromBlock: string;
  toBlock: string;
  address?: string | string[];
  topics?: (string | string[] | null)[];
};

export type Chain = {
  /// The last block of the events that store a row for every address, 0 without any. The blocks
  /// after it are empty for a while, so no request covers both them and what is measured.
  lastStoredBlock: number;
  firstMeasuredBlock: number;
  lastBlock: number;
  storedEvents: number;
  measuredEvents: number;
  /// The `eth_getBlockByNumber` result.
  blockHeader: (block: number) => Record<string, unknown>;
  /// The `eth_getLogs` result, as JSON.
  logs: (filter: LogsFilter) => Buffer;
};

const hex = (value: number) => `0x${value.toString(16)}`;
const word = (value: number | bigint) => value.toString(16).padStart(64, "0");
const addressWord = (address: string) => address.slice(2).padStart(64, "0");
const sha256 = (text: string) => createHash("sha256").update(text).digest();

/// mulberry32: the same on every machine.
const randomNumbers = (seed: number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
};

const generateLogs = (shape: GeneratedChain, resumesOnStoredRows: boolean, chainId: number) => {
  const lastStoredBlock = resumesOnStoredRows ? Math.ceil(shape.addresses / storedRowsPerBlock) : 0;
  const firstMeasuredBlock = lastStoredBlock + (resumesOnStoredRows ? 5 * maxBlocksPerRequest : 0) + 1;
  const randomNumbersOf = (block: number) => randomNumbers(sha256(`${chainId}/${block}`).readInt32LE(0));
  /// Many quiet blocks and a few long ones.
  const eventsInBlock = (random: () => number) =>
    Math.floor(Math.min(-Math.log(1 - random()), 8) * shape.meanEventsPerBlock);

  let lastBlock = firstMeasuredBlock - 1;
  for (let events = 0; events < shape.events; ) events += eventsInBlock(randomNumbersOf(++lastBlock));

  const addressesNamed = (kind: string, count: number) =>
    Array.from({ length: count }, (_, index) => `0x${sha256(`${kind}/${index}`).toString("hex").slice(0, 40)}`);
  const addresses = addressesNamed(shape.kind, shape.addresses);
  const tokens = addressesNamed("tokens", 200);
  const pick = (among: string[], count: number, skew: number, random: () => number) =>
    among[Math.floor(count * random() ** skew)]!;
  /// Pools appear all along the chain, most of them early.
  const poolsCreatedUntil = (block: number) => Math.floor(shape.addresses * Math.sqrt(block / lastBlock));

  const logs: Log[] = [];
  for (let block = 1; block <= lastBlock; block++) {
    const first = logs.length;
    const push = (address: string, topics: string[], data: string) =>
      logs.push({
        block,
        timestamp: firstTimestamp + block * secondsPerBlock,
        logIndex: logs.length - first,
        transactionHash: `0x${sha256(`${chainId}/${block}/${logs.length - first}`).toString("hex")}`,
        address,
        topics,
        data: `0x${data}`,
      });
    const pushTransfer = (from: string, to: string, value: number) =>
      push(tokenAddress, [transferTopic, `0x${addressWord(from)}`, `0x${addressWord(to)}`], word(value));

    if (block <= lastStoredBlock) {
      const start = (block - 1) * storedRowsPerBlock;
      addresses
        .slice(start, start + storedRowsPerBlock)
        .forEach((from, index) => pushTransfer(from, addresses[(start + index + 1) % addresses.length]!, 500_001 + start + index));
    } else if (block >= firstMeasuredBlock) {
      const random = randomNumbersOf(block);
      const count = eventsInBlock(random);
      if (shape.kind === "transfers") {
        while (logs.length - first < count) {
          const from = pick(addresses, addresses.length, shape.skew, random);
          const to = pick(addresses, addresses.length, shape.skew, random);
          pushTransfer(from, to, 1 + Math.floor(random() * 1_000_000));
        }
      } else {
        const existing = poolsCreatedUntil(block - 1);
        for (let index = existing; index < poolsCreatedUntil(block); index++) {
          push(
            factoryAddress,
            [poolCreatedTopic, `0x${addressWord(tokens[index % 199]!)}`, `0x${addressWord(tokens[199]!)}`, `0x${word(3000)}`],
            word(60) + addressWord(addresses[index]!),
          );
        }
        while (existing > 0 && logs.length - first < count) {
          const trader = `0x${addressWord(pick(tokens, tokens.length, 1, random))}`;
          const amount = 1 + Math.floor(random() * 1_000_000);
          push(
            pick(addresses, existing, shape.skew, random),
            [swapTopic, trader, trader],
            word(amount) + word(2n ** 256n - BigInt(amount)) + word(2n ** 96n) + word(1_000_000) + word(0),
          );
        }
      }
    }
  }
  return { logs, lastStoredBlock, firstMeasuredBlock, lastBlock };
};

const recordedLogs = (chain: Parameters<typeof readRecordedLogs>[0]) => ({
  logs: readRecordedLogs(chain),
  lastStoredBlock: 0,
  firstMeasuredBlock: chain.fromBlock,
  lastBlock: chain.toBlock,
});

export const chainOf = ({ chain, resumesOnStoredRows }: Pick<Case, "chain" | "resumesOnStoredRows">, chainId: number): Chain => {
  const { logs, lastStoredBlock, firstMeasuredBlock, lastBlock } = isRecorded(chain)
    ? recordedLogs(chain)
    : generateLogs(chain, resumesOnStoredRows, chainId);

  const blockHash = (block: number) => `0x${sha256(`${chainId}/${block}`).toString("hex")}`;
  const timestamps = new Map<number, number>();
  // Encoded ahead, so that serving a request is a copy.
  const byBlock = new Map<number, EncodedLog[]>();
  for (const { block, timestamp, logIndex, transactionHash, address, topics, data } of logs) {
    timestamps.set(block, timestamp);
    if (!byBlock.has(block)) byBlock.set(block, []);
    byBlock.get(block)!.push({
      address: address.toLowerCase(),
      topic: topics[0]!,
      json: Buffer.from(
        JSON.stringify({
          address,
          topics,
          data,
          blockNumber: hex(block),
          blockHash: blockHash(block),
          blockTimestamp: hex(timestamp),
          transactionHash,
          transactionIndex: "0x0",
          logIndex: hex(logIndex),
          removed: false,
        }),
      ),
    });
  }
  const storedEvents = logs.filter(({ block }) => block < firstMeasuredBlock).length;

  return {
    lastStoredBlock,
    firstMeasuredBlock,
    lastBlock,
    storedEvents,
    measuredEvents: logs.length - storedEvents,
    blockHeader: (block) => ({
      number: hex(block),
      hash: blockHash(block),
      parentHash: blockHash(block - 1),
      timestamp: hex(timestamps.get(block) ?? firstTimestamp + block * secondsPerBlock),
      logsBloom: `0x${"f".repeat(512)}`,
      transactions: [],
    }),
    logs: ({ fromBlock, toBlock, address, topics }) => {
      const addressesAsked = address === undefined ? undefined : new Set([address].flat().map((it) => it.toLowerCase()));
      const topicsAsked = topics?.[0] ? new Set([topics[0]].flat()) : undefined;
      const parts: Buffer[] = [];
      for (let block = Number(fromBlock); block <= Math.min(Number(toBlock), lastBlock); block++) {
        for (const log of byBlock.get(block) ?? []) {
          if ((addressesAsked?.has(log.address) ?? true) && (topicsAsked?.has(log.topic) ?? true)) {
            parts.push(Buffer.from(parts.length === 0 ? "[" : ","), log.json);
          }
        }
      }
      return parts.length === 0 ? Buffer.from("[]") : Buffer.concat([...parts, Buffer.from("]")]);
    },
  };
};
