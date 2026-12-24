// "Do your own research": turns any contract address into a level and an indexer.
import type { EventOption } from "../shared/chapters.ts";
import type { LevelData } from "../shared/types.ts";
import { askHyperSync, chainHeight, readBlocks } from "./hypersync.ts";
import { buildLevel } from "./level.ts";

export const DYOR_CHAINS: Record<number, string> = {
  1: "Ethereum",
  8453: "Base",
  42161: "Arbitrum",
  10: "Optimism",
  137: "Polygon",
  100: "Gnosis",
};
const LEVEL_BLOCKS = 48;
/** Enough to count something, and few enough requests for a free token. */
const INDEXED_BLOCKS = 20_000;
const MAX_EVENTS = 6;

export interface Research {
  name: string;
  address: string;
  chainId: number;
  events: EventOption[];
  startBlock: number;
  endBlock: number;
  level: LevelData;
}

export interface AbiItem {
  type: string;
  name?: string;
  anonymous?: boolean;
  inputs?: { type: string; name: string; indexed?: boolean }[];
}

/** Solidity allows `$` in names. A generated handler doesn't. */
const isPlainName = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);

/**
 * Drops what config.yaml would need more than a signature for: events with tuples, repeated names,
 * and anonymous events, which logs don't name.
 */
export function eventsFromAbi(abi: AbiItem[]): EventOption[] {
  const seen = new Set<string>();
  const events: EventOption[] = [];
  for (const item of abi) {
    if (item.type !== "event" || item.anonymous || !item.name || !isPlainName(item.name) || seen.has(item.name)) continue;
    const inputs = item.inputs ?? [];
    if (inputs.some((input) => input.type.startsWith("tuple") || (input.name && !isPlainName(input.name)))) continue;
    seen.add(item.name);
    const params = inputs.map((input, index) => `${input.type}${input.indexed ? " indexed" : ""} ${input.name || `arg${index}`}`);
    events.push({ signature: `${item.name}(${params.join(", ")})`, hint: "From the verified source" });
  }
  // What people come for first: value moving.
  const rank = (event: EventOption) => (/^(Transfer|Swap|Deposit|Mint)\(/.test(event.signature) ? 0 : 1);
  return events.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_EVENTS);
}

async function verifiedContract(chainId: number, address: string): Promise<{ name: string; abi: AbiItem[] } | null> {
  const lookUp = async (target: string) => {
    const response = await fetch(`https://sourcify.dev/server/v2/contract/${chainId}/${target}?fields=abi,compilation,proxyResolution`, {
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok ? ((await response.json()) as any) : null;
  };
  try {
    const contract = await lookUp(address);
    if (!contract) return null;
    const implementation = contract.proxyResolution?.implementations?.[0]?.address;
    const behind = implementation ? await lookUp(implementation) : null;
    const source = behind ?? contract;
    const name = String(source.compilation?.name ?? "Contract").replace(/[^A-Za-z0-9_]/g, "").slice(0, 60) || "Contract";
    return { name: /^[A-Za-z]/.test(name) ? name : `C${name}`, abi: [...(contract.abi ?? []), ...(behind?.abi ?? [])] };
  } catch {
    return null;
  }
}

export class ResearchError extends Error {}

export async function research(chainId: number, address: string): Promise<Research> {
  const chainName = DYOR_CHAINS[chainId];
  if (!chainName) throw new ResearchError(`Chain ${chainId} isn't on this ship's map. Try 1 for Ethereum or 8453 for Base.`);
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new ResearchError("A contract address is 0x and 40 hex digits. Paste one from a block explorer.");

  const [head, contract, firstBlock] = await Promise.all([
    chainHeight(chainId),
    verifiedContract(chainId, address),
    firstEventBlock(chainId, address),
  ]);
  if (firstBlock === null) {
    throw new ResearchError("That address never emitted an event, so there is nothing to read. Is it a wallet? Try the contract instead.");
  }
  const events = eventsFromAbi(contract?.abi ?? []);
  if (events.length === 0) {
    events.push(
      { signature: "Transfer(address indexed from, address indexed to, uint256 value)", hint: "Unverified source, so this is a guess" },
      { signature: "Approval(address indexed owner, address indexed spender, uint256 value)", hint: "Another guess" },
    );
  }
  const from = Math.max(0, Math.min(firstBlock - 4, head - LEVEL_BLOCKS));
  const range = await readBlocks(chainId, from, from + LEVEL_BLOCKS);
  const level = buildLevel(range, { chapter: "dyor", chainId, chainName, source: "live" });
  return {
    name: contract?.name ?? "Mystery",
    address,
    chainId,
    events,
    startBlock: firstBlock,
    endBlock: Math.min(head, firstBlock + INDEXED_BLOCKS),
    level,
  };
}

async function firstEventBlock(chainId: number, address: string): Promise<number | null> {
  const height = await chainHeight(chainId);
  let next = 0;
  const giveUpAt = Date.now() + 25_000;
  while (next < height && Date.now() < giveUpAt) {
    const page = await askHyperSync(chainId, {
      from_block: next,
      to_block: height,
      max_num_logs: 1,
      logs: [{ address: [address] }],
      field_selection: { log: ["block_number"] },
    });
    for (const batch of page.data) for (const log of batch.logs ?? []) return log.block_number;
    if (page.next_block <= next) return null;
    next = page.next_block;
  }
  return null;
}
