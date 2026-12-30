import { expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import { outOfTurn, rideWithGreedy } from "./one-at-a-time.ts";
import type { Recorder } from "./recording.ts";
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
