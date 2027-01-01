import type { Line } from "../../src/story/script.ts";
import { type Screen, recordRide } from "./recording.ts";
import type { World } from "./world.ts";

/** Seconds that nobody misses at the end of a line. */
const LAST_BREATH = 0.5;

interface Saying {
  turn: { line: Line; isAboutThing: boolean };
  left: number;
  written: number;
}

/** What is said about things on a ride, and what of that stops in the middle of its first sentence. */
export async function remarksOn(world: World, ride: string, screen: Screen): Promise<{ said: number; cut: string[] }> {
  const cut: string[] = [];
  let said = 0, last: Saying | null = null, left = 0, written = 0;
  await recordRide(world, {
    ride,
    player: "tries everything",
    screen,
    each: ({ second }) => {
      const now = (world.services.talk as unknown as { current: Saying | null }).current;
      if (now !== last) {
        if (last?.turn.isAboutThing && written === 0 && left > LAST_BREATH) cut.push(`${ride}, ${second.toFixed(1)} s: "${last.turn.line[1]}" stops ${left.toFixed(1)} s too early`);
        if (now?.turn.isAboutThing) said++;
      }
      last = now;
      if (now) ({ left, written } = now);
    },
  });
  return { said, cut };
}
