import type * as THREE from "three";
import { expect, test } from "vitest";
import { Vector3 } from "three";
import type { Ride } from "../../src/ride/ride.ts";
import { STORY } from "../../src/story/script.ts";
import { SIZES, outOfSight, type ToldOf, toldOn, tooSmall } from "./told.ts";
import type { Recorder } from "./recording.ts";
import { openWorld, type World } from "./world.ts";

/** The longest way off that anything is told of on a phone, where all is smallest. ./told.late.ts looks at every other line, too. */
const AT = { ride: "kitties", player: "does it", screen: "phone", until: 14 } as const satisfies Recorder;
const FIRST = STORY.kitties.ride[0]!.lines[0]![1];
const opening = openWorld();
const firstTold = async (put?: Recorder["put"]): Promise<ToldOf> => (await toldOn(await opening, { ...AT, ...(put && { put }) }, { readsWords: true })).find(({ text }) => text === FIRST)!;
/** As small as if it stood so many times as far away. */
const smaller = (by: number) => (_: World, ride: Ride): void => {
  const { sights } = ride as unknown as { sights: { group: THREE.Group; pointIn(hall: number): Vector3 | null }[] };
  sights.find((sight) => sight.pointIn(1))!.group.scale.multiplyScalar(by);
};

test("what is told of first, and furthest away, can be made out and is large in the end, and whatever isn't is found", async () => {
  const told = await firstTold();
  const of = (one: ToldOf) => tooSmall([one], SIZES.phone).length;
  // What there is to spare is worked out, so that the faults are a fifth past the limit and the harmless one a fifth within it.
  const spare = 0.08 / told.first.high;
  expect({
    now: [...tooSmall([told], SIZES.phone), ...outOfSight([told])],
    gross: of(await firstTold(smaller(0.3))) > 0,
    justOver: of(await firstTold(smaller(spare / 1.2))) > 0,
    harmless: of(await firstTold(smaller(Math.min(1, spare / 0.8)))),
    unseen: outOfSight([{ ...told, seen: new Set(["jar"]) }]).length > 0,
  }).toEqual({ now: [], gross: true, justOver: true, harmless: 0, unseen: true });
});
