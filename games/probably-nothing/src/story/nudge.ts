import type { Nudges } from "./script.ts";
import type { Talk } from "./talk.ts";

/** Seconds before each of the two, and between one move and the next. */
const TOLD_AFTER = [9, 14];
const MOVES_EVERY = 12;

interface Nudging {
  words: Nudges;
  talk: Pick<Talk, "busy" | "say">;
  /** Makes the thing itself move, to be noticed. */
  stir(): void;
  /** They have done it, or have gone. */
  isOver(): boolean;
  wait(seconds: number): Promise<void>;
}

/** For somebody who doesn't find the one thing there is to do. It is said twice, never in the same words, and after that the thing moves by itself for as long as they take. */
export async function nudge({ words, talk, stir, isOver, wait }: Nudging): Promise<void> {
  for (const [i, line] of words.entries()) {
    await wait(TOLD_AFTER[i]!);
    while (talk.busy && !isOver()) await wait(1);
    if (isOver()) return;
    void talk.say([line]);
  }
  for (;;) {
    await wait(MOVES_EVERY);
    if (isOver()) return;
    stir();
  }
}
