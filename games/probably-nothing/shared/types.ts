import type { PieceFact, PieceId, PieceRow } from "./pieces.ts";

// What the server hands the game. Recorded levels in public/data have the same shape.

export type TargetKind =
  | "reward" // the miner's block reward
  | "eth" // a plain ETH transfer
  | "token" // an ERC-20 Transfer
  | "mint" // an ERC-721 minted out of the zero address
  | "nft" // an ERC-721 changing hands
  | "approval"
  | "swap"
  | "kitty" // a CryptoKitties Birth
  | "deploy" // a contract creation
  | "failed" // reverted, and still paid gas
  | "stake" // a beacon chain deposit
  | "vote"
  | "blob" // a type 3 transaction
  | "letter" // an Umbra announcement: a payment only its receiver can recognise
  | "envelope"; // the only invented thing on any shelf: Ines's transfers to her mother

export interface Target {
  kind: TargetKind;
  /** What it reads as once indexed, such as "Transfer 1,204.5 USDT". */
  label: string;
  /** The transaction it belongs to. */
  tx: string;
  /** The token id, for things that hang on a wall. */
  tokenId?: string;
  /** Written by hand for the ride: what its tag says, or null for no tag. Whatever has neither shows its label in plain words. */
  tag?: { title: string; under: string } | null;
  /** The very thing that the tag is about, in place of what stands for the kind. Its names are in src/world/joke-things.ts. */
  thing?: string;
}

export interface LevelBlock {
  number: number;
  hash: string;
  time: number;
  /** gasUsed / gasLimit. */
  fullness: number;
  /** Base fee in gwei, 0 before EIP-1559. */
  baseFee: number;
  /** The readable part of extraData. */
  graffiti: string;
  transactions: number;
  logs: number;
  /** What a dollar token last sold for, where the chapter is about that. */
  price?: number;
  /** Withdrawals an exchange paid out, where the chapter is about that. */
  paidOut?: number;
  /** Customers' deposits it collected. */
  collected?: number;
  /** Never on a tape: the ride shows another day here, which we drew ourselves. See src/ride/when.ts. */
  drawn?: { year: number; card: string | null };
  targets: Target[];
}

export interface Whale {
  block: number;
  ether: number;
  tx: string;
}

export interface LevelData {
  chapter: string;
  chainId: number;
  chainName: string;
  source: "live" | "recorded";
  recordedAt: string;
  /** How long HyperSync took to answer. */
  milliseconds: number;
  transactions: number;
  logs: number;
  blocks: LevelBlock[];
  whale: Whale | null;
}

/** What a player assembles in the Forge. */
export interface IndexerSpec {
  /** Becomes the project folder and the Postgres schema, so [a-z0-9-] only. */
  id: string;
  chainId: number;
  contract: { name: string; address: string };
  /** A human-readable event signature, as config.yaml takes it. */
  event: string;
  measure: Measure;
  startBlock: number;
  /** Absent: keep following the head. */
  endBlock?: number;
  /** The wooden piece clicked into it. See shared/pieces.ts. */
  piece?: PieceId;
}

export type Measure =
  | { kind: "count" }
  | { kind: "unique"; param: string }
  | { kind: "sum"; param: string; decimals: number; unit: string };

export type IndexerFiles = {
  "config.yaml": string;
  "schema.graphql": string;
  "src/handlers/handlers.ts": string;
  "package.json": string;
  "tsconfig.json": string;
} & {
  /** A piece brings a file of its own. */
  [Path in `src/handlers/${PieceId}.ts`]?: string;
};

/** Questions the game's own server may still ask HyperSync this minute. HyperSync doesn't say, so this is our count. */
export interface Marbles {
  left: number;
  of: number;
  /** Seconds until the next one rolls back. 0 when none is out. */
  backIn: number;
  /** A machine has to wait: it is empty, or what is left is kept for the levels. */
  isOut: boolean;
}

/** Whether the game's own server can reach the live chain. */
export interface Access {
  code: "ready" | "no-key" | "stale-key" | "unreachable" | "switched-off";
  isPossible: boolean;
  /** Why not, for the player to read. */
  reason: string | null;
  marbles: Marbles;
}

/** One of the chains an indexer reads. */
export interface ChainProgress {
  id: number;
  startBlock: number;
  /** The last block it has processed. */
  block: number;
  /** Where it is going: the end block, or the newest block there is. */
  head: number;
  events: number;
  isReady: boolean;
}

/** Something the indexer brought to the door by itself. */
export interface Delivery {
  kind: "letter";
  id: string;
  block: number;
  seal: string;
  /** Milliseconds since the player pressed deploy. */
  at: number;
}

export interface IndexerProgress {
  id: string;
  status: "starting" | "indexing" | "realtime" | "done" | "failed";
  mode: "postgres" | "memory" | "recorded";
  /** `tape`: blocks read from a recording, though the indexer that read them may well be running. */
  feed: "live" | "tape";
  /** When the blocks or the run were recorded, for the label on the cassette. */
  recordedAt?: string;
  /** Why it lost the live chain, and is a recording from here on. */
  lostLine?: string;
  /** It asked as much as it may, so the answer is up to `endBlock` only. */
  stoppedEarly?: boolean;
  /** Milliseconds since the player pressed deploy. */
  elapsed: number;
  events: number;
  block: number;
  startBlock: number;
  endBlock: number;
  /** The answer so far: a decimal string, because it may be a BigInt. */
  answer: string;
  /** Over the last seconds. Once done: over the whole run. */
  eventsPerSecond: number;
  /** One, unless its piece adds more. */
  chains: ChainProgress[];
  log: string[];
  error?: string;
  piece?: PieceId;
  /** What the piece found so far. `rowsOf` in shared/pieces.ts gives them their type. */
  rows?: PieceRow[];
  fact?: PieceFact | null;
}
