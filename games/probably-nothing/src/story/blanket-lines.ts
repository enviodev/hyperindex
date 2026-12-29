import type { Line } from "./script.ts";

/** What is said and written about the blanket of days. Which day a patch is, and what is true of it, comes off the tape. */
export const BLANKET = {
  /** Once, when it is first looked at. */
  seen: ["gm9", "Every patch is one day. Press one, and we'll go there."] satisfies Line,
  /** On the wall under it. */
  sign: { title: "HOW BUSY IT WAS", text: "One patch is one day. Red is a crowd." },
  lunchtimes: (count: number) => `${count} days`,
  /** Before a finger is on a year, and while it is. */
  slide: "slide along the years",
  letGo: "let go to come closer",
  go: "go there",
  going: "one moment",
  /** For those who have it read to them, and after them for a keyboard. */
  whole: "A knitted blanket. Every patch is one day, and every strip is a year. Left and right choose a year. Enter comes closer. Escape goes back.",
  near: "Arrows choose a day, Enter goes there, Escape goes back.",
} as const;
