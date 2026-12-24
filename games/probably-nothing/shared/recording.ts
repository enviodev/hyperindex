// What public/data holds of runs that really happened, for playing without the game's server.
import type { PieceFact, PieceRow } from "./pieces.ts";
import type { ChainProgress, Delivery, IndexerProgress, ReorgEvent } from "./types.ts";

/** Times are the real ones, in milliseconds since deploy. How fast it is played back is up to the player. */
export type Frame = [elapsed: number, events: number, block: number, answer: string, status: IndexerProgress["status"]];

export interface RecordedRun {
  recordedAt: string;
  startBlock: number;
  endBlock: number;
  log: string[];
  /** It asked as much as it may, so the answer is up to `endBlock` only. */
  stoppedEarly?: true;
  frames: Frame[];
  /** One entry for each frame, where there is more than one chain. */
  chains?: ChainProgress[][];
  /** What the piece had found by then. */
  rows?: [elapsed: number, rows: PieceRow[], fact: PieceFact | null][];
  deliveries?: Delivery[];
}

export interface RecordedReorg {
  recordedAt: string;
  events: [elapsed: number, event: ReorgEvent][];
}

/** The transaction that emptied The DAO, which was paid again and again from inside its own payout. */
export interface DaoDolls {
  recordedAt: string;
  block: number;
  tx: string;
  /** How long HyperSync took to find it. */
  milliseconds: number;
  /** How deep the calls went inside each other. */
  depth: number;
  /** Every call in the order it was made. */
  calls: { depth: number; to: string; ether: number }[];
  /** One doll inside the other. */
  payouts: { depth: number; ether: number }[];
}
