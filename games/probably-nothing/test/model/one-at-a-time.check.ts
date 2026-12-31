import { expect, test } from "vitest";
import { bookOf } from "../../src/ride/hall-book.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { RIDES } from "../../src/together/rides.ts";
import { outOfTurn, rideWithGreedy, type Watched } from "./one-at-a-time.ts";
import { recordRide } from "./recording.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();

// All thirteen of them, by all kinds of players, are ridden in one-at-a-time.late.ts.
test.each([
  { ride: "jpegs", player: "does it", screen: "computer" },
  { ride: "letters", player: "does it", screen: "computer" },
  // With a mouse somebody touches four times as much as with a finger.
  { ride: "kitties", player: "tries everything", screen: "computer" },
] as const)("on the ride $ride nothing begins by itself into the story, or too soon after something else", async (playing) => {
  const { refused, isOver, ...watched } = await rideWithGreedy(await opening, playing);
  expect({ isOver, hasBegun: watched.begun.length > 0, outOfTurn: outOfTurn(watched) }).toEqual({ isOver: true, hasBegun: true, outOfTurn: [] });
});

/** Two things that are on for a second each, the second one so long after the first, and a line that is said from the tenth second to the twelfth. */
const two = (rest: number, from = 30, place: Watched["place"] = "ride"): Watched => ({
  place,
  begun: [{ second: from, ends: from + 1 }, { second: from + 1 + rest, ends: from + 2 + rest }].map((one, i) => ({ id: `thing ${i}`, kind: "bird", hall: 0, side: null, ...one })),
  touches: [],
  lines: [{ kind: "story", text: "Two pizzas.", from: 10, seconds: 2, stoppedAt: null }],
});
test("both faults of each kind are found, by far and by a fifth, and nothing is said about what is a fifth inside", () => {
  const faults = (watched: Watched) => outOfTurn(watched).length;
  expect({
    rest: [two(-0.5), two(6 / 1.2), two(6 / 0.8)].map(faults),
    quietRest: [two(1, 30, "quietRide"), two(12 / 1.2, 30, "quietRide"), two(12 / 0.8, 30, "quietRide")].map(faults),
    // The first one is over at 9 s less so many.
    beforeTheStory: [9.5, 9 - 1.5 / 1.2, 9 - 1.5 / 0.8].map((from) => faults(two(20, from))),
    afterTheStory: [12.1, 12 + 3.5 / 1.2, 12 + 3.5 / 0.8].map((from) => faults(two(20, from))),
    // The second one begins at 51 s, and the first one ends at 31 s.
    afterAHand: [50.9, 51 - 6 / 1.2, 51 - 6 / 0.8].map((touch) => faults({ ...two(20), touches: [touch] })),
    onAfterAHand: faults({ ...two(20), touches: [30.5] }),
  }).toEqual({ afterAHand: [1, 1, 0], onAfterAHand: 1, rest: [1, 1, 0], quietRest: [1, 1, 0], beforeTheStory: [1, 1, 0], afterTheStory: [1, 1, 0] });
});

/** Every ride with something on it that is better left alone, and the last hall that has any. */
const TEMPTING = RIDES.flatMap((ride) => {
  const halls = bookOf(ride).filter(({ kind }) => kind === "temptation").map(({ hall }) => hall);
  return halls.length > 0 ? [{ ride, last: Math.max(...halls) }] : [];
});
test("whatever is better left alone stirs once for somebody who only looks, on every ride that has it", async () => {
  const world = await opening;
  const stirs: Record<string, { stirred: number; waits: number }> = {};
  for (const { ride, last } of TEMPTING) {
    let on!: Ride;
    await recordRide(world, { ride, player: "only looks", screen: "phone", put: (_, begun) => void (on = begun), each: () => {
      if (on.hallIndex > last) on.onDone?.({} as never);
    } });
    stirs[ride] = { stirred: on.attention.begun.filter(({ kind }) => kind === "stir").length, waits: on.temptations.length };
  }
  expect(Object.entries(stirs).filter(([, { stirred, waits }]) => stirred !== waits).map((one) => JSON.stringify(one))).toEqual([]);
}, 240_000);
