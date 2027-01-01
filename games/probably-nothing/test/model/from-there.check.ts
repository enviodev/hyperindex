import { expect, test } from "vitest";
import { hasTwoFaces } from "../../src/world/tag-label.ts";
import { openWorld } from "./world.ts";

/** Seconds after which every trick is over. */
const TRICK = 3;

test("what a thing on a shelf does, and a tag that turns over, is heard from where it is", async () => {
  const world = await openWorld();
  const ride = await world.ride("head");
  await world.step(ride, 0.1);
  const [wrong, heard] = [[] as string[], new Set<string>()];
  const isFrom = (what: string, side: number, { x, z }: { x: number; z: number }, plays: () => void) => {
    const before = world.sounds.length;
    plays();
    for (const { name, from } of world.sounds.slice(before)) {
      heard.add(what);
      if (!from || Math.hypot(from.x - x, from.z - z) > 0.5) wrong.push(`${what} ${side}: ${name} from ${from ? from.toArray().join() : "nowhere"}`);
    }
  };
  for (const side of [-1, 1]) {
    const beside = ride.tunnel.halls.flatMap(({ records }) => records).filter(({ bay }) => bay.side === side);
    // Some of them do what they do in silence.
    for (const thing of beside.filter((record) => ride.shelves.gripOf(record))) {
      isFrom("thing", side, thing.position, () => ride.shelves.hop(thing));
      await world.step(ride, TRICK);
    }
    const tag = beside.find(({ data }) => hasTwoFaces(data))!;
    isFrom("tag", side, tag.position, () => ride.tagSwings.onPunchline!(tag));
  }
  ride.dispose();
  expect({ wrong, heard: [...heard] }).toEqual({ wrong: [], heard: ["thing", "tag"] });
});
