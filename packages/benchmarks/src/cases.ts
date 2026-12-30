// What each case indexes. Its handlers are in `cases/<name>`.

export type GeneratedChain = {
  /// Transfers of one token, or pools that a factory creates and the swaps on them.
  kind: "transfers" | "pools";
  /// How many events a chain has at least.
  events: number;
  /// How many accounts or pools take part.
  addresses: number;
  /// 1 picks every address as often. 4 gives the busiest of 100,000 a twentieth of all events.
  skew: number;
  meanEventsPerBlock: number;
};

/// Logs of Ethereum mainnet, fetched once from HyperSync and the same ever after.
export type RecordedChain = {
  fromBlock: number;
  /// Included.
  toBlock: number;
  addresses: string[];
  topics: string[];
  /// Of the logs as `recordedLogs.ts` writes them, before they are compressed.
  sha256: string;
};

export type Case = {
  /// Also its directory under `cases/`.
  name: string;
  /// What gets worse unnoticed without the case.
  guards: string;
  chainIds: number[];
  chain: GeneratedChain | RecordedChain;
  /// The indexer resumes on a database that has rows of every address, with answers that take
  /// a few milliseconds. So nearly every row it asks for has to come from there.
  resumesOnStoredRows: boolean;
};

const transfers = (chain: Partial<GeneratedChain>): GeneratedChain => ({
  kind: "transfers",
  events: 100_000,
  addresses: 100_000,
  skew: 4,
  meanEventsPerBlock: 50,
  ...chain,
});

export const cases: Case[] = [
  {
    name: "erc20",
    guards: "the most common indexer: two rows for each event of a real token",
    chainIds: [1],
    chain: {
      fromBlock: 10_861_674,
      toBlock: 10_877_829,
      addresses: ["0x1f9840a85d5af5bf1d1762f925bdaddc4201f984"],
      topics: [
        "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925",
        "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
      ],
      sha256: "a8db8b1b4c474f397743dd1eb7222a985d31d1f8bdc6e272c6c37bf0448a0abc",
    },
    resumesOnStoredRows: false,
  },
  {
    name: "uniswap-v4",
    guards: "a large real project, with effects and many loads that depend on each other",
    chainIds: [1],
    chain: {
      fromBlock: 21_688_329,
      toBlock: 21_806_370,
      addresses: [
        "0x000000000004444c5dc75cb358380d2e3de08a90",
        "0xbd216513d74c8cf14cf4747e6aaa6420ff64ee9e",
      ],
      topics: [
        "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f",
        "0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438",
        "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
        "0xf208f4912782fd25c7f114ca3723a2d5dd6f3bcc3ac8db5af63baa85f711d5ec",
      ],
      sha256: "005c4ac3407924453a130919b1827c21f0a598401c1b3a7caeb731bd91e81f76",
    },
    resumesOnStoredRows: false,
  },
  {
    name: "nested-loads-from-storage",
    guards: "loads that depend on the row loaded before them, for many events at once",
    chainIds: [1],
    chain: transfers({ events: 2_000, addresses: 1_000, skew: 1 }),
    resumesOnStoredRows: true,
  },
  {
    name: "get-where-from-storage",
    guards: "`getWhere` queries that storage answers",
    chainIds: [1],
    chain: transfers({ events: 10_000, addresses: 20_000, skew: 1 }),
    resumesOnStoredRows: true,
  },
  {
    name: "one-effect-per-block",
    guards: "effects that many events share, and what runs while they are awaited",
    chainIds: [1],
    chain: transfers({ events: 70_000, meanEventsPerBlock: 20 }),
    resumesOnStoredRows: false,
  },
  {
    name: "shared-total-and-stored-accounts",
    guards: "a row that every event changes beside rows that come from storage",
    chainIds: [1],
    chain: transfers({ events: 85_000, skew: 1 }),
    resumesOnStoredRows: true,
  },
  {
    name: "factory",
    guards: "contracts that are registered while indexing",
    chainIds: [1],
    chain: { kind: "pools", events: 200_000, addresses: 1_000, skew: 4, meanEventsPerBlock: 50 },
    resumesOnStoredRows: false,
  },
  {
    name: "four-chains",
    guards: "several chains in one process",
    chainIds: [1, 10, 137, 8453],
    chain: transfers({ events: 35_000 }),
    resumesOnStoredRows: false,
  },
];
