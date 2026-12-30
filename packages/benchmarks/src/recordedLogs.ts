// The logs of the cases with real data. They are too large for git, so they are fetched once and
// kept in `.recorded-logs`. Their checksum in `cases.ts` makes every machine index the same ones.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { cases, type Case, type RecordedChain } from "./cases.ts";

const directory = join(import.meta.dirname, "../.recorded-logs");
const fileOf = ({ fromBlock, toBlock }: RecordedChain) => join(directory, `ethereum-${fromBlock}-${toBlock}.gz`);

export type RecordedLog = {
  block: number;
  timestamp: number;
  logIndex: number;
  transactionHash: string;
  address: string;
  topics: string[];
  data: string;
};

type HyperSyncAnswer = {
  next_block: number;
  data: {
    blocks?: { number: number; timestamp: string }[];
    logs?: {
      block_number: number;
      log_index: number;
      transaction_hash: string;
      address: string;
      topic0?: string;
      topic1?: string;
      topic2?: string;
      topic3?: string;
      data: string;
    }[];
  }[];
};

const fetchLogs = async ({ fromBlock, toBlock, addresses, topics }: RecordedChain, token: string): Promise<string> => {
  const lines: string[] = [];
  for (let next = fromBlock; next <= toBlock; ) {
    const response = await fetch("https://eth.hypersync.xyz/query", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        from_block: next,
        // Not included.
        to_block: toBlock + 1,
        logs: [{ address: addresses, topics: [topics] }],
        field_selection: {
          log: ["block_number", "log_index", "transaction_hash", "address", "topic0", "topic1", "topic2", "topic3", "data"],
          block: ["number", "timestamp"],
        },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`HyperSync answered ${response.status}: ${await response.text()}`);
    const { next_block, data } = (await response.json()) as HyperSyncAnswer;
    const timestamps = new Map(
      data.flatMap(({ blocks = [] }) => blocks.map(({ number, timestamp }) => [number, Number(timestamp)] as const)),
    );
    const logs: RecordedLog[] = data.flatMap(({ logs = [] }) =>
      logs.map((log) => ({
        block: log.block_number,
        timestamp: timestamps.get(log.block_number)!,
        logIndex: log.log_index,
        transactionHash: log.transaction_hash,
        address: log.address,
        topics: [log.topic0, log.topic1, log.topic2, log.topic3].filter((topic) => topic != null),
        data: log.data,
      })),
    );
    logs.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
    lines.push(...logs.map((log) => `${JSON.stringify(log)}\n`));
    if (next_block <= next) throw new Error(`HyperSync did not get past block ${next}.`);
    next = next_block;
  }
  return lines.join("");
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/// What is kept of the chain, if that is what `cases.ts` asks for.
const readKept = (chain: RecordedChain): string | undefined => {
  if (!existsSync(fileOf(chain))) return undefined;
  let text: string;
  try {
    text = gunzipSync(readFileSync(fileOf(chain))).toString();
  } catch {
    // Fetching was interrupted while it wrote the file.
    return undefined;
  }
  return sha256(text) === chain.sha256 ? text : undefined;
};

export const isRecorded = (chain: Case["chain"]): chain is RecordedChain => "sha256" in chain;

export const hasRecordedLogs = (chain: RecordedChain): boolean => readKept(chain) !== undefined;

export const readRecordedLogs = (chain: RecordedChain): RecordedLog[] => {
  const text = readKept(chain);
  if (text === undefined) throw new Error(`${fileOf(chain)} is missing or holds other logs. Run \`pnpm fetch-recorded-logs\`.`);
  return text.trimEnd().split("\n").map((line) => JSON.parse(line));
};

if (import.meta.main) {
  const missing = cases.filter(({ chain }) => isRecorded(chain) && !hasRecordedLogs(chain));
  const token = process.env.ENVIO_API_TOKEN;
  if (missing.length > 0 && !token) {
    console.log(`Without ENVIO_API_TOKEN these cases are left out: ${missing.map(({ name }) => name).join(", ")}.`);
  } else {
    mkdirSync(directory, { recursive: true });
    for (const { name, chain } of missing) {
      if (!isRecorded(chain)) continue;
      const text = await fetchLogs(chain, token!);
      const logs = text.split("\n").length - 1;
      if (sha256(text) !== chain.sha256) {
        throw new Error(
          `The logs of ${name} are not those that \`src/cases.ts\` names: ${logs} logs with the checksum ${sha256(text)}. If you changed the case, put these there.`,
        );
      }
      writeFileSync(fileOf(chain), gzipSync(text, { level: 9 }));
      console.log(`Fetched ${logs} logs for ${name}.`);
    }
  }
}
