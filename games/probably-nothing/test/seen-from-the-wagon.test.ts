// Whatever a scene is made of is seen from where the wagon stops for it, at one moment at least. A thing that nobody ever sees tells nothing.
import { expect, test } from "vitest";
import { RIDES } from "../src/together/rides.ts";
import { eyesBefore, nameOf, type Shown, scenesOf, seconds } from "./scenes-at-moments.ts";
import { shareSeen } from "./solid.ts";

/** Of what one would see of a thing that stood alone: less than this, and one no longer knows what it is. */
const SHOWS = 0.3;
/** What is behind something else for a reason. Whatever comes out again has to go from here. */
const HIDDEN: Record<string, string> = {
  "genesis 3 right, bulb": "in the shade of its lamp",
  "dao 1 right, coins": "seen through glass",
  "dao 1 right, stairs": "whoever waits stands before them",
  "dao 2 right, coins": "seen through glass",
  "kitties 2 right, first": "a cat behind a counter shows its head",
  "defi 8 right, light": "behind the glass of a torch",
  "jpegs 1 right, feet": "behind the dogs",
  "jpegs 7 left, drops": "behind the boat that they fall on",
  "jpegs 8 right, body": "behind a desk, and its head is over it",
  "peg 1 right, back": "of a folded sheet one sees the front",
  "peg 7 right, rooms": "lit rooms, seen through two windows",
  "merge 7 left, rug for a computer": "under the computer",
  "locks 6 right, coins": "seen through glass",
};

function neverSeen(scene: Shown): string[] {
  const best = new Map<string, number>();
  const eye = eyesBefore(scene);
  for (const second of seconds()) {
    scene.goTo(second);
    const all = [...scene.parts(), ...scene.ducks(), ...scene.wings()];
    for (const part of scene.parts()) {
      if ((best.get(part.name) ?? 0) >= SHOWS) continue;
      best.set(part.name, Math.max(best.get(part.name) ?? 0, shareSeen(part, all.filter(({ name }) => name !== part.name), eye)));
    }
  }
  return [...best].filter(([, share]) => share < SHOWS).map(([name]) => `${nameOf(scene)}, ${name}`);
}
test.each(RIDES)("%s: every thing in a scene is seen from the wagon", async (look) => {
  expect((await scenesOf(look)).flatMap(neverSeen).sort()).toEqual(Object.keys(HIDDEN).filter((name) => name.startsWith(`${look} `)).sort());
}, 60_000);
