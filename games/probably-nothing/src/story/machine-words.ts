import { KITTIES_WRONG } from "./kitties-wrong.ts";
import type { Line } from "./script.ts";

/** What stands on paper around the wooden machine where it stands alone, for somebody who has never heard of any of this. */
export const MACHINE = {
  counted: (answer: string) => `${answer} kittens!`,
  /** Both numbers are from the run that was recorded. */
  speed: (blocks: string, speed: string) => `It read ${blocks} boxes, ${speed} a second.`,
  behind: "There's a toy railway behind this door.",
  goIn: "Go in",
  /** As in the game, except that no door is waiting here. */
  wrong: { ...KITTIES_WRONG, measure: ["gm9", "{answer} owners. We want the cats. Count every one."] } as Record<string, Line>,
} as const;
