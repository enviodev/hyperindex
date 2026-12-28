import type { Line } from "./script.ts";

/** What stands on paper around the wooden machine where it stands alone, for somebody who has never heard of any of this. */
export const MACHINE = {
  counted: (answer: string) => `${answer} kittens!`,
  /** Both numbers are from the run that was recorded. */
  speed: (blocks: string, speed: string) => `It read ${blocks} boxes, ${speed} a second.`,
  behind: "There's a toy train behind this door.",
  goIn: "Go in",
  /** What each wrong turn teaches. Keyed `contract.event`, or `measure`. */
  wrong: {
    "0.0": ["gm9", "{answer}. That's cats for sale. We want to know how many were born."],
    "0.1": ["gm9", "{answer}. That's cats being sold. We want to know how many were born."],
    "1.0": ["gm9", "{answer}. That's cats going to a new home. We want to know how many were born."],
    "1.2": ["gm9", "{answer}. Those cats are still waiting for babies. So close!"],
    measure: ["gm9", "{answer} owners. We want the cats. Count every one."],
  } as Record<string, Line>,
} as const;
