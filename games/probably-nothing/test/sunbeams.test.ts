import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { LevelData } from "../shared/types.ts";
import { Random } from "../src/engine/math.ts";
import { LOOKS } from "../src/ride/ride.ts";
import { sightSides } from "../src/ride/sights/index.ts";
import { HOURS, lightWay, PASSAGES, sunnySide } from "../src/world/daylight-hours.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { type Bay, BAYS, bayZ, HallPlan, SCENE_BAYS } from "../src/world/hall-plan.ts";
import { STYLES } from "../src/world/looks.ts";
import { isClearBeam, landingOf, lightThrough } from "../src/world/sunbeams.ts";

const RIDES = ["genesis", "dao", "kitties", "defi", "jpegs", "peg", "merge", "halt", "weekend", "letters", "head", "locks", "morning"] as const;
type RideId = (typeof RIDES)[number];
const QUIET: readonly RideId[] = ["peg", "halt", "weekend", "letters"];
/** The halls of a ride as they are built from its recording, with its scenes, its shelves and its pictures. */
const plansOf = (ride: RideId): HallPlan[] => {
  const { blocks } = JSON.parse(readFileSync(`public/data/level-${ride === "morning" ? "head" : ride}.json`, "utf8")) as LevelData;
  const shown = ride === "morning" ? blocks.slice(-20) : blocks;
  const style = STYLES[LOOKS[ride].style], scenes = sightSides(ride);
  return shown.map((data, index) => {
    const sides = scenes.get(index) ?? [], kept = style.keptBays(index);
    const cleared: Bay[] = [...style.clearBays.flatMap((bay): Bay[] => [{ side: -1, bay }, { side: 1, bay }]), ...sides.flatMap((side) => SCENE_BAYS.map((bay): Bay => ({ side, bay })))];
    const isFree = ({ side, bay }: Bay) => ![...cleared, ...kept].some((other) => other.side === side && other.bay === bay);
    const free = new Random(`${data.hash}shelves`).shuffle(Array.from({ length: BAYS * 2 }, (_, slot): Bay => ({ side: slot % 2 ? 1 : -1, bay: slot >> 1 })).filter(isFree));
    const targets = data.targets.slice(0, free.length - 2), isPicture = (i: number) => ["mint", "nft"].includes(targets[i]!.kind);
    const bays = free.slice(0, targets.length);
    const plan = new HallPlan({ data, index, along: index / shown.length, open: false, quiet: index >= style.quietFrom, claimed: false, walked: sides.length > 0, scenes: sides, sunny: sunnySide(ride), shelved: bays.filter((_, i) => !isPicture(i)), kept, taken: [...bays.filter((_, i) => isPicture(i)), ...cleared] }, style);
    style.build(plan);
    return plan;
  });
};
const plans = new Map(RIDES.map((ride) => [ride, plansOf(ride)]));
/** At the start and at the end of the ride, for the hour moves on. */
const waysOf = (ride: RideId) => [PASSAGES[ride].from, PASSAGES[ride].to].map((hour) => lightWay(HOURS[hour]));
const hasBeam = (ride: RideId, { openings }: HallPlan) => waysOf(ride).every((way) => openings.some((hole) => isClearBeam(hole, way)));

describe.each(RIDES)("%s", (ride) => {
  test("has a beam across the line at least every second hall, and a quiet ride every fourth", () => {
    const halls = plans.get(ride)!, most = ride === "morning" ? 1 : QUIET.includes(ride) ? 4 : 2;
    const without = halls.map((plan) => hasBeam(ride, plan)).map((_, i, all) => all.slice(i, i + most)).filter((stretch, i) => i + most <= halls.length && !stretch.includes(true)).length;
    expect({ ride, stretchesWithoutOne: without }).toEqual({ ride, stretchesWithoutOne: 0 });
  });
  test("has light on or beside every scene", () => {
    const scenes = [...sightSides(ride)].filter(([hall]) => plans.get(ride)![hall]);
    const inTheDark = scenes.filter(([hall]) => {
      const middle = -hall * HALL_LENGTH - 6.4;
      const nearby = [hall, hall + 1].flatMap((index) => plans.get(ride)![index]?.openings ?? []);
      return !waysOf(ride).every((way) => nearby.some((hole) => lightThrough(hole, way) > 0.4 && Math.abs(landingOf(hole, way).at.z - middle) < 4.5));
    });
    expect({ ride, inTheDark: inTheDark.map(([hall]) => hall) }).toEqual({ ride, inTheDark: [] });
  });
});

/** Those whose walls are blocks, where a beam can be cut anywhere. Elsewhere it has the places that a knitted ring or the side of a box has for it, above whatever hangs there. */
const OF_BLOCKS: readonly RideId[] = ["genesis", "dao", "peg", "weekend", "head", "locks", "morning"];
test("no beam that a hall has to have is cut behind a picture or a note", () => {
  const behind = OF_BLOCKS.flatMap((ride) => plans.get(ride)!.flatMap(({ openings, site: { index, taken, scenes } }) => openings
    .filter(({ side, y, width }) => side !== 0 && y > 2 && width > 1.2)
    .filter(({ side, z, width }) => taken.some((bay) => bay.side === side && !scenes?.includes(bay.side) && Math.abs(bayZ(bay.bay) + index * HALL_LENGTH + z) < width / 2 + 0.3))
    .map(() => `${ride} ${index}`)));
  expect(behind).toEqual([]);
});

test("the sun is never ahead, where it would shine into somebody's eyes", () => {
  const ahead = RIDES.filter((ride) => [PASSAGES[ride].from, PASSAGES[ride].to].some((hour) => Math.abs(HOURS[hour].side) < 45));
  expect(ahead).toEqual([]);
});

test("the last morning has the broadest beams, and the quiet rides have the slimmest", () => {
  const mean = (ride: RideId) => {
    const halls = plans.get(ride)!.filter((plan) => plan.needsBeam), [way] = waysOf(ride);
    return halls.reduce((sum, { openings }) => sum + Math.max(...openings.map((hole) => lightThrough(hole, way!))), 0) / halls.length;
  };
  const blocks = (["morning", "genesis", "peg"] as const).map((ride) => [ride, mean(ride)] as const).sort(([, a], [, b]) => b - a).map(([ride]) => ride);
  expect(blocks).toEqual(["morning", "genesis", "peg"]);
});
