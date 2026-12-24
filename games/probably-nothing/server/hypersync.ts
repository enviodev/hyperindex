// A tiny client for the HyperSync JSON API: just what the game reads.
import { gate, type GateAnswer } from "./gate.ts";

export type Hex = `0x${string}`;

export interface RawBlock {
  number: number;
  hash: Hex;
  timestamp: Hex | number;
  gas_used: Hex;
  gas_limit: Hex;
  base_fee_per_gas?: Hex;
  miner: Hex;
  extra_data: Hex;
  difficulty?: Hex;
}
export interface RawTransaction {
  block_number: number;
  transaction_index: number;
  hash: Hex;
  from?: Hex;
  to?: Hex;
  value: Hex;
  gas_used?: Hex;
  status?: number;
  sighash?: Hex;
  contract_address?: Hex;
  type?: number;
}
export interface RawLog {
  block_number: number;
  transaction_index: number;
  log_index: number;
  address: Hex;
  data?: Hex;
  topic0?: Hex;
  topic1?: Hex;
  topic2?: Hex;
  topic3?: Hex;
}
export interface BlockRange {
  blocks: RawBlock[];
  transactions: RawTransaction[];
  logs: RawLog[];
  archiveHeight: number;
  /** Wall-clock time the queries took. The HUD shows it, so it must be the real one. */
  milliseconds: number;
}

const FIELDS = {
  block: ["number", "hash", "timestamp", "gas_used", "gas_limit", "base_fee_per_gas", "miner", "extra_data"],
  transaction: ["block_number", "transaction_index", "hash", "from", "to", "value", "gas_used", "status", "sighash", "contract_address", "type"],
  log: ["block_number", "transaction_index", "log_index", "address", "data", "topic0", "topic1", "topic2", "topic3"],
};

export class HyperSyncError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ATTEMPTS = 3;

async function insist(ask: () => Promise<GateAnswer>): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    const { status, body } = await ask();
    if (status === 200) return JSON.parse(body.toString());
    // Asking again only helps when it was HyperSync's trouble, not ours.
    if (status < 500 || attempt === ATTEMPTS) {
      let message = body.toString().slice(0, 200);
      try {
        message = JSON.parse(body.toString()).error ?? message;
      } catch {
        // Then it is said as it came.
      }
      throw new HyperSyncError(status, message);
    }
    await wait(300 * 2 ** attempt);
  }
}

export async function chainHeight(chainId: number): Promise<number> {
  return (await insist(() => gate.ask("level", chainId, "height"))).height;
}

/** One page of an answer. Levels are kept once built, so what they are built from isn't. */
export const askHyperSync = (chainId: number, query: object, isFresh = false): Promise<any> =>
  insist(() => gate.ask("level", chainId, "query", JSON.stringify(query), { isFresh }));

/** Reads every block, transaction and log in [fromBlock, toBlock). */
export async function readBlocks(chainId: number, fromBlock: number, toBlock: number): Promise<BlockRange> {
  const started = performance.now();
  const range: BlockRange = { blocks: [], transactions: [], logs: [], archiveHeight: 0, milliseconds: 0 };
  let next = fromBlock;
  while (next < toBlock) {
    const page = await askHyperSync(
      chainId,
      { from_block: next, to_block: toBlock, include_all_blocks: true, logs: [{}], transactions: [{}], field_selection: FIELDS },
      true,
    );
    for (const batch of page.data) {
      range.blocks.push(...(batch.blocks ?? []));
      range.transactions.push(...(batch.transactions ?? []));
      range.logs.push(...(batch.logs ?? []));
    }
    range.archiveHeight = page.archive_height ?? range.archiveHeight;
    if (page.next_block <= next) break;
    next = page.next_block;
  }
  range.milliseconds = Math.round(performance.now() - started);
  return range;
}
