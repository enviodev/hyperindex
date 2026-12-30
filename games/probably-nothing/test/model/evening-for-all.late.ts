import { afterAll, expect, test } from "vitest";
import { spend } from "./spend.ts";
import { plainGuest } from "./guests.ts";
import { openWorld, SCREENS } from "./world.ts";

/** Eight kinds of player: each pair of the five things in which they differ occurs in all four ways. */
const KINDS = [0, 1, 2, 3, 4, 5, 6, 7].map((number) => {
  const [isTouched, isStill, isByKeys] = [(number & 1) > 0, (number & 2) > 0, (number & 4) > 0];
  const [areVoicesHeard, isSlow] = [isTouched === isStill, isTouched === isByKeys];
  const name = [isTouched ? "on a phone" : "at a computer", isByKeys && "with keys only", isStill && "with less motion", areVoicesHeard ? "hears the voices" : "reads", isSlow ? "sees 20 pictures a second" : "sees 60 pictures a second"].filter(Boolean).join(", ");
  return { name, isTouched, isStill, isByKeys, areVoicesHeard, pictures: isSlow ? 20 : 60 };
});
const opening = openWorld();
const evenings = new Map<string, { seconds: number; lines: string[]; areVoicesHeard: boolean }>();

test.each(KINDS.map((kind) => [kind.name, kind] as const))("somebody %s comes to the good end", async (name, { isTouched, isStill, isByKeys, areVoicesHeard, pictures }) => {
  const world = await opening;
  world.startAgain({ size: { ...(isTouched ? SCREENS.phone : SCREENS.computer), isStill }, areVoicesHeard });
  const { ended, errors, seconds } = await spend(world, plainGuest({ keys: isByKeys }), { pictures });
  evenings.set(name, { seconds, areVoicesHeard, lines: world.spoken.map(({ line: [who, text] }) => `${who}: ${text}`) });
  expect({ ended, errors }).toEqual({ ended: "good", errors: [] });
});
/** Of what the shortest-spoken evening told, how much all others told as well. The rest are hints, and what depends on what is in a hand. */
const SAME_STORY = 0.9;
test("all of them were told the same story", () => {
  const all = [...evenings.values()].map(({ lines }) => lines);
  const told = all[0]!.filter((line) => all.every((lines) => lines.includes(line)));
  const inOrder = (lines: string[]) => [...new Set(lines.filter((line) => told.includes(line)))];
  expect(told.length / Math.min(...all.map(({ length }) => length))).toBeGreaterThan(SAME_STORY);
  expect(Object.fromEntries([...evenings].map(([name, { lines }]) => [name, inOrder(lines)]))).toEqual(Object.fromEntries([...evenings.keys()].map((name) => [name, inOrder(all[0]!)])));
});
/** The same evening, drawn less often. Under 20 pictures a second everything in the game is slower: see `Game.frame`. */
test("it takes as long at 20 pictures a second as at 60", async () => {
  const world = await opening;
  const took: number[] = [];
  for (const pictures of [20, 60]) {
    world.startAgain({ size: SCREENS.computer, areVoicesHeard: true });
    took.push((await spend(world, "plain", { pictures })).seconds);
  }
  expect(Math.abs(took[0]! / took[1]! - 1)).toBeLessThan(0.02);
});
afterAll(() => {
  for (const [name, { seconds, lines }] of evenings) console.log(`${Math.round(seconds)} s, ${lines.length} lines: ${name}`);
});
