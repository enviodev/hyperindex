import { KITTIES_WRONG } from "./kitties-wrong.ts";
import type { Line } from "./script.ts";

/** What stands on paper around the wooden machine where it stands alone, for somebody who has never heard of any of this. */
export const MACHINE = {
  counted: (answer: string) => `${answer} kittens!`,
  /** Both numbers are from the run that was recorded. */
  speed: (blocks: string, speed: string) => `Really counted, out of ${blocks} blocks, at ${speed} blocks a second.`,
  behind: "There's a whole railway behind this.",
  goIn: "Go in",
  /** As in the game, except that no door is waiting here. */
  wrong: { ...KITTIES_WRONG, measure: ["gm9", "{answer} different owners. We don't judge. But we wanted the cats. Just count."] } as Record<string, Line>,
} as const;
