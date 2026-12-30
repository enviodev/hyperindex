import { expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import { play, type Player } from "./play.ts";
import type { World } from "./world.ts";

/** Seconds. The ride home has no job, and ends with a visit that takes two minutes. */
const VISIT = 120;
/** Seconds. A ride is about a minute and a half, and whoever only looks has the job done for them. */
const LONGEST: Record<Player, { ride: number; stand: number }> = { "does it": { ride: 110, stand: 12 }, "only looks": { ride: 150, stand: 40 }, "hurries on": { ride: 110, stand: 6 }, "touches the wrong thing": { ride: 190, stand: 60 }, "presses anywhere": { ride: 240, stand: 60 } };

/** Every ride comes to its end for everybody, whatever they do, and nobody is kept at a job. */
export function everyRideEnds(opening: Promise<World>): void {
  for (const player of Object.keys(LONGEST) as Player[]) test.each(RIDES)(`the ride %s ends for somebody who ${player}`, async (id) => {
    const world = await opening;
    const ride = await world.ride(id);
    const { seconds, longestStand, done, hall } = await play(world, ride, player);
    ride.dispose();
    world.services.talk.hush();
    const { ride: longest, stand } = LONGEST[player];
    const wrong = [
      ...(seconds === null ? [`it only got to hall ${hall}`] : seconds > longest + (id === "morning" ? VISIT : 0) ? [`it took ${seconds} s`] : []),
      ...(longestStand.seconds > stand ? [`the wagon stood for ${longestStand.seconds} s at "${longestStand.at}"`] : []),
      ...(done.length === 0 && id !== "morning" ? ["no job was finished"] : []),
      ...(player === "does it" ? done.filter(({ byHand }) => !byHand).map(({ job }) => `"${job}" was done for them`) : []),
    ];
    expect(wrong).toEqual([]);
  });
}
