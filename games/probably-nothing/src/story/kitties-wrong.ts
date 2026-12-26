import type { Line } from "./script.ts";

// Apart from the rest of the story, because the machine on a page by itself says them too: src/machine/machine-page.ts.

export const KITTIES_WRONG: Record<string, Line> = {
  "0.0": ["gm9", "{answer}. That's cats for sale. We want to know how many were born."],
  "0.1": ["gm9", "{answer}. That's cats being sold. We want to know how many were born."],
  "1.0": ["gm9", "{answer}. That's cats going to a new home. We want to know how many were born."],
  "1.2": ["gm9", "{answer}. Those cats are still waiting for babies. So close!"],
  measure: ["gm9", "{answer} owners. We want the cats. Count every one."],
};
