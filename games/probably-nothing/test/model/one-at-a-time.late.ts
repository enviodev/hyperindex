import { expect, test } from "vitest";
import { bookOf } from "../../src/ride/hall-book.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { RIDES } from "../../src/together/rides.ts";
import { outOfTurn, rideWithGreedy } from "./one-at-a-time.ts";
import { type Recorder, recordRide } from "./recording.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();
const PLAYERS: readonly Omit<Recorder, "ride">[] = [
  { player: "does it", screen: "computer" },
  { player: "tries everything", screen: "phone" },
  { player: "tries everything", screen: "computer" },
  { player: "presses anywhere", screen: "computer", seed: 3 },
];

test.each(RIDES)("on the ride %s nothing begins by itself into the story, or too soon after something else", async (ride) => {
  for (const playing of PLAYERS) {
    const { refused, ...watched } = await rideWithGreedy(await opening, { ride, ...playing });
    console.log(`${ride}, ${playing.player}, ${playing.screen}: ${watched.begun.length} began. Refused: ${JSON.stringify(refused)}`);
    expect({ playing, outOfTurn: outOfTurn(watched) }).toEqual({ playing, outOfTurn: [] });
  }
});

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
