import { hasMoved, hasStayed } from "../engine/finger.ts";
import type { Swipe } from "./flick.ts";

/** Everything that a finger on the glass can turn out to be. */
export type Meaning =
  /** Something hangs on it, or is pulled by it. */
  | "carries"
  /** It has let go of a button, however long it was on it. */
  | "presses"
  | "flicks"
  /** The head goes along with it. */
  | "turns"
  /** The light and the zoom do. */
  | "looks"
  | "taps";
/** A finger from when it came down until now. */
export interface Stroke {
  isInHand: boolean;
  /** It came down on a button that is there to be pressed, and not to be looked at. */
  isOnButton: boolean;
  /** Whether it throws what it came down on. "no" as well for whatever can't be thrown. */
  flick: Swipe | "open" | "no";
  /** From where it came down. */
  pixels: number;
  seconds: number;
  isDown: boolean;
}
/** Who comes first. A tap is only one once the finger has let go, so everything else has been decided by then. */
const ORDER: readonly (readonly [Meaning, (stroke: Stroke) => boolean])[] = [
  ["carries", ({ isInHand }) => isInHand],
  ["presses", ({ isOnButton, isDown, pixels }) => isOnButton && !isDown && !hasMoved(pixels)],
  ["flicks", ({ flick }) => typeof flick === "object"],
  ["turns", ({ flick, isDown, pixels }) => (flick === "no" || !isDown) && hasMoved(pixels)],
  ["looks", ({ flick, isOnButton, seconds }) => flick === "no" && !isOnButton && hasStayed(seconds)],
  ["taps", ({ isDown }) => !isDown],
];
/** Null as long as nobody can know. */
export const meaningOf = (stroke: Stroke): Meaning | null => ORDER.find(([, isIt]) => isIt(stroke))?.[0] ?? null;
