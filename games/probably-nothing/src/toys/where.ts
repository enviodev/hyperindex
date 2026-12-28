import type { RideId } from "../together/rides.ts";

// Apart from the words, because the first screen has to know where a link leads and is to stay small.

/** Beside the line. Halls are counted from the first. */
export type Lies = { ride: RideId; hall: number; on: "floor" | "nail" | "shelf" | "crate" };

/** The dressing-up corner: a mirror, and a hook for each of `MASKS`. */
export const MASK_STOP = { ride: "jpegs", hall: 6 } as const;
export const MASK_IDS = ["me", "fox", "glasses", "nobody", "squares", "ghost", "toad", "cow"] as const;

/** In the shop windows of the street. */
export const WARE_IDS = ["sushi", "judge", "passenger", "pieces", "plane", "owl", "curtain"] as const;

export const WHERE = {
  sock: { ride: "locks", hall: 3, on: "floor" },
  fox: { ride: "dao", hall: 0, on: "nail" },
  kitten: { ride: "kitties", hall: 6, on: "floor" },
  pizza: { ride: "genesis", hall: 7, on: "floor" },
  horse: { ride: "defi", hall: 1, on: "crate" },
  shoes: { ride: "jpegs", hall: 0, on: "floor" },
  safe: { ride: "locks", hall: 7, on: "floor" },
  mug: { ride: "morning", hall: 8, on: "shelf" },
  nobody: { ride: "letters", hall: 0, on: "nail" },
  drive: { ride: "locks", hall: 0, on: "crate" },
  keeper: { ride: "halt", hall: 0, on: "shelf" },
  cube: { ride: "peg", hall: 0, on: "floor" },
  cap: { ride: "weekend", hall: 0, on: "shelf" },
} as const satisfies Record<string, Lies>;
