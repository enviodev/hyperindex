import type { ChapterId } from "../../shared/chapters.ts";
import { MADE_FROM } from "../engine/room.ts";
import type { MadeOf } from "../engine/toy-sounds.ts";
import type { StyleId, Thing } from "../world/looks.ts";
import type { PartId } from "../world/toys.ts";

// What things sound like that are drawn somewhere else.

/** What it sounds like to fall in a hall: a rug is cloth, like felt. */
export const FLOOR_OF = Object.fromEntries(Object.entries(MADE_FROM).map(([style, { floor }]) => [style, floor === "rug" ? "felt" : floor === "boards" ? "wood" : floor])) as Record<StyleId, MadeOf>;

/** The souvenirs in `KEEPSAKES` of src/cabin/furniture.ts. */
export const KEEPSAKE_OF: Record<Exclude<ChapterId, "dyor">, MadeOf> = {
  genesis: "glass", dao: "glass", kitties: "wood", defi: "box", jpegs: "felt", merge: "felt", peg: "brass", halt: "box", weekend: "brass", letters: "box", head: "box", locks: "brass",
};

const PARTS: Partial<Record<PartId, MadeOf>> = { trunk: "box", coins: "brass", chocolateCoin: "paper", till: "brass", standingBook: "paper", alarmClock: "brass" };
/** What stands on a shelf of a hall. What isn't said to be anything else is wood. */
export function madeOfThing({ shape }: Thing): MadeOf {
  if ("paper" in shape) return "paper";
  if ("part" in shape) return PARTS[shape.part] ?? "wood";
  if ("joke" in shape) return "wood";
  if (shape.madeOf) return "felt";
  // The rest is something to eat.
  return shape.model === "rubber_duck_toy" ? "rubber" : "box";
}
