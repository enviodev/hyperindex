// A face belongs on what has one in life: people, animals, ghosts, robots with a head. Never on a safe, a shoe, a yam or a sun.
import { globSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

/** Everybody with a face, by the file that makes them, one for each time that a face is put on. Whoever adds one writes here who it is. */
const WHO: Record<string, readonly string[]> = {
  "src/cabin/crayon.ts": ["a cat", "the robot of the first club", "a doorman"],
  "src/cabin/indexer-toy-parts.ts": ["a doorman"],
  "src/cabin/indexer-toy-pictures.ts": ["a robot", "a monkey", "three people"],
  "src/cards/painter/things.ts": ["you, in the mirror"],
  "src/collapse/drawings.ts": ["a doorman"],
  "src/collapse/drawn-things.ts": ["a cat", "a person", "a hamster"],
  "src/life/bodies.ts": ["a person of pegs", "a rat", "an elephant"],
  "src/play/little-things.ts": ["a chick, awake", "a chick, asleep", "a frog"],
  "src/play/machines/jack-in-the-box.ts": ["a reader", "somebody who asks"],
  "src/ride/sights/pigeon.ts": ["a pigeon"],
  "src/ride/sights/pictures-of-monkeys.ts": ["the man who owns a monkey"],
  "src/ride/sights/shapes.ts": ["a cat"],
  "src/toys/drawings.ts": ["you, in the mirror"],
  "src/toys/secret-props.ts": ["a pigeon", "somebody's grandmother"],
  "src/world/face.ts": ["the duck"],
  "src/world/toys.ts": ["a gnome"],
};

/** There a face is a side of a paper toy. */
const OTHER_SENSE = "src/collapse/smash/toys.ts";
/** A call, and not where it says how one is made. */
const PUTS_ON_A_FACE = /(?<!function )\bface\((?!\w+: )/g;

test("nobody has a face who has none in life", () => {
  const wrong = globSync("src/**/*.ts").filter((file) => file !== OTHER_SENSE).flatMap((file) => {
    const lines = readFileSync(file, "utf8").split("\n").flatMap((line, i) => [...line.matchAll(PUTS_ON_A_FACE)].map(() => i + 1));
    const known = WHO[file] ?? [];
    return lines.length === known.length ? [] : [`${file} puts on ${lines.length} faces, at line ${lines.join(", ")}. Known there: ${known.join(", ") || "nobody"}.`];
  });
  expect(wrong).toEqual([]);
});
