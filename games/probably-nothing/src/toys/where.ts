import type { RideId } from "../together/rides.ts";

// Apart from the words, because the first screen has to know where a link leads and is to stay small.

/** Halls are counted from the first. In the room it turns up after that ride. */
export type Lies = { ride: RideId; hall: number; on: "floor" | "nail" | "shelf" | "crate" } | { room: "door" | "cushion" | "rug" | "television" | "chest"; after: RideId };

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
  nobody: { room: "door", after: "dao" },
  drive: { room: "cushion", after: "genesis" },
  keeper: { room: "chest", after: "kitties" },
  cube: { room: "rug", after: "merge" },
  cap: { room: "television", after: "jpegs" },
} as const satisfies Record<string, Lies>;
