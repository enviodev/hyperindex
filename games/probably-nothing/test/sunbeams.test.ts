import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { LevelBlock, LevelData } from "../shared/types.ts";
import { Random } from "../src/engine/math.ts";
import { LOOKS } from "../src/ride/looks-of-rides.ts";
import { sightSides, sightSpots } from "../src/ride/sights/index.ts";
import { dressOf, type PackedMonth, unpackDay } from "../src/together/any-day.ts";
import { BEATS, between, type DaylightChapter, HOURS, lightWay, momentAt, sunnySide } from "../src/world/daylight-hours.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { type Bay, BAYS, bayZ, HallPlan, SCENE_BAYS } from "../src/world/hall-plan.ts";
import { STYLES } from "../src/world/looks.ts";
import { isClearBeam, landingOf, lightThrough } from "../src/world/sunbeams.ts";

const RIDES = ["genesis", "dao", "kitties", "defi", "jpegs", "peg", "merge", "halt", "weekend", "letters", "head", "locks", "morning"] as const;
type RideId = (typeof RIDES)[number];
/** The halls of a ride as they are built from its recording, with its scenes, its shelves and its pictures. */
const plansOf = (ride: RideId): HallPlan[] => {
  const { blocks } = JSON.parse(readFileSync(`public/data/level-${ride === "morning" ? "head" : ride}.json`, "utf8")) as LevelData;
  return builtFrom(ride === "morning" ? blocks.slice(-20) : blocks, { look: ride, sun: ride, scenes: sightSides(ride) });
};
const builtFrom = (blocks: readonly LevelBlock[], { look, sun, scenes }: { look: DaylightChapter; sun: DaylightChapter; scenes: ReturnType<typeof sightSides> }): HallPlan[] => {
  const style = STYLES[LOOKS[look].style];
  return blocks.map((data, index) => {
    const sides = scenes.get(index) ?? [], kept = style.keptBays(index);
    const cleared: Bay[] = [...style.clearBays.flatMap((bay): Bay[] => [{ side: -1, bay }, { side: 1, bay }]), ...sides.flatMap((side) => SCENE_BAYS.map((bay): Bay => ({ side, bay })))];
    const isFree = ({ side, bay }: Bay) => ![...cleared, ...kept].some((other) => other.side === side && other.bay === bay);
    const free = new Random(`${data.hash}shelves`).shuffle(Array.from({ length: BAYS * 2 }, (_, slot): Bay => ({ side: slot % 2 ? 1 : -1, bay: slot >> 1 })).filter(isFree));
    const targets = data.targets.slice(0, free.length - 2), isPicture = (i: number) => ["mint", "nft"].includes(targets[i]!.kind);
    const bays = free.slice(0, targets.length);
    const plan = new HallPlan({ data, index, along: index / blocks.length, open: false, quiet: index >= style.quietFrom, claimed: false, walked: sides.length > 0, scenes: sides, sunny: sunnySide(sun), shelved: bays.filter((_, i) => !isPicture(i)), kept, taken: [...bays.filter((_, i) => isPicture(i)), ...cleared] }, style);
    style.build(plan);
    return plan;
  });
};
const plans = new Map(RIDES.map((ride) => [ride, plansOf(ride)]));
/** Where the sun or the moon stands on every beat of a ride, and at three moments on the way from each to the next. */
const sunsOf = (ride: DaylightChapter) => BEATS[ride].flatMap(({ hour }, i, all) => [0, 0.25, 0.5, 0.75].slice(0, i + 1 < all.length ? 4 : 1).map((t) => between(HOURS[hour], HOURS[all[i + 1]?.hour ?? hour], t, momentAt(HOURS[hour]))));
const waysOf = (ride: DaylightChapter) => sunsOf(ride).map((sun) => lightWay(sun));
const hasBeam = (ride: DaylightChapter, { openings }: HallPlan) => waysOf(ride).every((way) => openings.some((hole) => isClearBeam(hole, way)));

describe.each(RIDES)("%s", (ride) => {
  test("has a beam across the line in every hall", () => {
    const without = plans.get(ride)!.filter((plan) => !hasBeam(ride, plan)).map(({ site }) => site.index);
    expect({ ride, without }).toEqual({ ride, without: [] });
  });
  test("has light on or beside every scene", () => {
    // The row of flames in a wall goes on for halls and lights them itself, from its second one on.
    const scenes = sightSpots(ride).filter(({ hall }) => plans.get(ride)![hall]);
    const inTheDark = scenes.filter(({ hall }) => {
      const middle = -hall * HALL_LENGTH - 6.4;
      const nearby = [hall, hall + 1].flatMap((index) => plans.get(ride)![index]?.openings ?? []);
      return !waysOf(ride).every((way) => nearby.some((hole) => lightThrough(hole, way) > 0.4 && Math.abs(landingOf(hole, way).at.z - middle) < 4.5));
    });
    expect({ ride, inTheDark: inTheDark.map(({ hall }) => hall) }).toEqual({ ride, inTheDark: [] });
  });
});

test("a day off the calendar borrows the sun of a ride, and has a beam in every hall on each of its beats", () => {
  const folder = "public/data/days", seen = new Set<string>();
  const without = readdirSync(folder).filter((file) => /^\d/.test(file)).flatMap((file) => {
    const month = JSON.parse(readFileSync(`${folder}/${file}`, "utf8")) as PackedMonth, day = `${file.slice(0, 7)}-${Object.keys(month.days).sort()[0]}`, dress = dressOf(day);
    seen.add(dress.look);
    return builtFrom(unpackDay(month, day)!.level.blocks, { ...dress, scenes: new Map() }).filter((plan) => !hasBeam(dress.sun, plan)).map(({ site }) => `${day}, hall ${site.index}`);
  });
  expect({ looks: seen.size, without }).toEqual({ looks: 8, without: [] });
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
  const ahead = RIDES.filter((ride) => sunsOf(ride).some(({ side }) => Math.abs(side) < 45));
  expect(ahead).toEqual([]);
});

test("the last morning has the broadest beams, and the quiet rides have the slimmest", () => {
  const mean = (ride: RideId) => {
    const halls = plans.get(ride)!, [way] = waysOf(ride);
    return halls.reduce((sum, { openings }) => sum + Math.max(...openings.map((hole) => lightThrough(hole, way!))), 0) / halls.length;
  };
  const blocks = (["morning", "genesis", "peg"] as const).map((ride) => [ride, mean(ride)] as const).sort(([, a], [, b]) => b - a).map(([ride]) => ride);
  expect(blocks).toEqual(["morning", "genesis", "peg"]);
});
