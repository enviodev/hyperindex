import { afterAll, expect, test } from "vitest";
import { entriesOf } from "../../src/ride/told-when-seen.ts";
import { MORNING, STORY } from "../../src/story/script.ts";
import { RIDES } from "../../src/together/rides.ts";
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
/** Whatever is told without anybody having asked for it: whoever hides in here has missed a part of the story. */
const STORY_LINES = RIDES.flatMap((ride) => entriesOf(ride === "morning" ? MORNING.ride : STORY[ride].ride)).filter(({ kind }) => kind !== "remark").flatMap(({ lines }) => lines.map(([who, text]) => `${who}: ${text}`));
test("all of them were told the whole story, whether they hear it or read it, and in the same order", () => {
  const missing = (lines: string[]) => STORY_LINES.filter((line) => !lines.includes(line));
  const inOrder = (lines: string[]) => [...new Set(lines.filter((line) => STORY_LINES.includes(line)))];
  const wanted = Object.fromEntries([...evenings.keys()].map((name) => [name, { missing: [], inOrder: STORY_LINES }]));
  expect(Object.fromEntries([...evenings].map(([name, { lines }]) => [name, { missing: missing(lines), inOrder: inOrder(lines) }]))).toEqual(wanted);
});
/** Seconds. Whoever reads mustn't hurry, and shouldn't sit there for much longer than whoever listens. */
const LONGEST = { heard: 1255, read: 1240 };
test("nobody's evening gets out of hand", () => {
  expect([...evenings].filter(([, { seconds, areVoicesHeard }]) => seconds > LONGEST[areVoicesHeard ? "heard" : "read"]).map(([name, { seconds }]) => `${name}: ${Math.round(seconds)} s`)).toEqual([]);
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
