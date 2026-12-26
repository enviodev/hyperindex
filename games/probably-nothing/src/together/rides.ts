import type { ChapterId } from "../../shared/chapters.ts";

/** `morning` is the last ride: it goes over the blocks of `head` again. */
export type RideId = Exclude<ChapterId, "dyor"> | "morning";
export const RIDES = ["genesis", "dao", "kitties", "defi", "jpegs", "peg", "merge", "halt", "weekend", "letters", "head", "locks", "morning"] as const satisfies readonly RideId[];
