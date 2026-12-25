import type { RideId } from "../together/lamp-list.ts";

// Apart from the words, because the first screen has to know where a link leads and is to stay small.

/** Halls are counted from the first. In the room it turns up after that ride. */
export type Lies = { ride: RideId; hall: number; on: "floor" | "nail" | "shelf" | "crate" } | { room: "door" | "cushion" | "rug" | "television" | "chest"; after: RideId };

/** The dressing-up corner: a mirror, and a hook for each of `MASKS`. */
export const MASK_STOP = { ride: "jpegs", hall: 24 } as const;
export const MASK_IDS = ["me", "fox", "glasses", "nobody", "squares", "ghost", "toad", "cow"] as const;

/** In the shop windows of the street. */
export const WARE_IDS = ["sushi", "judge", "passenger", "pieces", "plane", "owl", "curtain"] as const;

export const WHERE = {
  sock: { ride: "locks", hall: 11, on: "floor" },
  fox: { ride: "dao", hall: 5, on: "nail" },
  kitten: { ride: "kitties", hall: 19, on: "floor" },
  pizza: { ride: "genesis", hall: 4, on: "floor" },
  horse: { ride: "defi", hall: 7, on: "crate" },
  shoes: { ride: "jpegs", hall: 18, on: "floor" },
  safe: { ride: "locks", hall: 31, on: "floor" },
  mug: { ride: "morning", hall: 14, on: "shelf" },
  nobody: { room: "door", after: "dao" },
  drive: { room: "cushion", after: "genesis" },
  keeper: { room: "chest", after: "kitties" },
  cube: { room: "rug", after: "merge" },
  cap: { room: "television", after: "jpegs" },
} as const satisfies Record<string, Lies>;
