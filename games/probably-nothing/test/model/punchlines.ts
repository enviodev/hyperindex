import { hasTwoFaces, tagOf } from "../../src/world/tag-label.ts";
import { readsFor } from "../../src/world/tag-swing.ts";
import type { ThingRecord } from "../../src/world/tunnel.ts";
import { isPunchlineRead } from "./held-tags.ts";
import { play } from "./play.ts";
import { PICTURE, SCREENS, type World } from "./world.ts";

/** Seconds that don't matter. */
const HAIR = 0.1;

/** Every punchline that comes up on a phone for somebody who does what there is to do and points at no tag, and those of them that go before they have been read. */
export async function punchlinesOnPhone(world: World, id: string): Promise<{ read: number; cut: string[] }> {
  world.startAgain({ size: SCREENS.phone, seed: 2 });
  const ride = await world.ride(id), records = ride.tunnel.halls.flatMap((hall) => hall.records).filter(({ data }) => hasTwoFaces(data));
  const seconds = new Map<ThingRecord, number>();
  await play(world, ride, "does it", {
    each: () => {
      for (const record of records) if (record.face === 1) seconds.set(record, (seconds.get(record) ?? 0) + (isPunchlineRead(world, ride, record) ? PICTURE : 0));
    },
  });
  ride.dispose();
  const cut = [...seconds].flatMap(([{ hall, data }, shown]) => {
    const { under } = tagOf(data)!, needs = readsFor(under);
    return shown >= needs - HAIR ? [] : [`${id}, hall ${hall}: "${under}" is there for ${shown.toFixed(1)} s of ${needs.toFixed(1)}`];
  });
  return { read: seconds.size - cut.length, cut };
}
