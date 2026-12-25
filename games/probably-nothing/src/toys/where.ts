import type { RideId } from "../together/lamp-list.ts";

// Apart from the words, because the first screen has to know where a link leads and is to stay small.

/** Halls are counted from the first. In the room it turns up after that ride. */
export type Lies = { ride: RideId; hall: number; on: "floor" | "nail" | "shelf" | "crate" } | { room: "door" | "cushion" | "rug" | "television" | "chest"; after: RideId };

/** The dressing-up corner: a mirror, and a hook for each of `MASKS`. */
export const MASK_STOP = { ride: "jpegs", hall: 24 } as const;
export const MASK_IDS = ["me", "fox", "glasses", "nobody", "squares", "ghost", "toad", "cow"] as const;

export const WHERE = {
  sock: { ride: "genesis", hall: 12, on: "floor" },
  fox: { ride: "dao", hall: 8, on: "nail" },
  kitten: { ride: "kitties", hall: 19, on: "floor" },
  horse: { ride: "defi", hall: 7, on: "crate" },
  shoes: { ride: "jpegs", hall: 18, on: "floor" },
  glasses: { ride: "merge", hall: 9, on: "shelf" },
  safe: { ride: "letters", hall: 6, on: "floor" },
  mug: { ride: "morning", hall: 7, on: "shelf" },
  nobody: { room: "door", after: "genesis" },
  drive: { room: "cushion", after: "dao" },
  keeper: { room: "chest", after: "kitties" },
  cube: { room: "rug", after: "jpegs" },
  cap: { room: "television", after: "merge" },
} as const satisfies Record<string, Lies>;
