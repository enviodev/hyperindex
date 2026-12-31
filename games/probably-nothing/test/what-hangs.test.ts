// What hangs on the walls: each print once in the whole game, in the hall that it was written for, with a place of its own.
import { expect, test } from "vitest";
import { SAD } from "../src/ride/hall-book.ts";
import { LOOKS } from "../src/ride/looks-of-rides.ts";
import { sightSides } from "../src/ride/sights/index.ts";
import { RIDES } from "../src/together/rides.ts";
import { type HallPlan, SCENE_BAYS } from "../src/world/hall-plan.ts";
import { SOLD, STYLES } from "../src/world/looks.ts";
import { FROM_GRANDAD, HANGS } from "../src/world/what-hangs.ts";
import { countHalls, planOf, plansOf } from "./shared/plans.ts";
import { nameOfPrint, PRINTS } from "./shared/prints.ts";

const printsIn = ({ placed }: HallPlan) => placed.flatMap(({ extra }) => PRINTS.filter((print) => print === nameOfPrint(extra)));

test("nothing is drawn that nobody can see, and nothing hangs twice on the rides of the story", () => {
  const onRides = RIDES.flatMap((ride) => plansOf(ride).flatMap(printsIn));
  // Days that nobody has written anything about have eight halls, and are looked at by many.
  const onTrips = [1, 2, 3, 4].flatMap((day) => Array.from({ length: 8 }, (_, hall) => planOf("denim", hall, { from: day * 1_000_000 })).flatMap(printsIn));
  // The small signs of the shelves have a test of their own, in halls.test.ts.
  const seen = new Set([...onRides, ...onTrips]);
  expect({ unseen: PRINTS.filter((print) => !(print in SOLD) && !seen.has(print)), twice: onRides.filter((print, i) => onRides.indexOf(print) !== i), areMany: onRides.length > 60 }).toEqual({ unseen: [], twice: [], areMany: true });
});

test("each has the only place that is kept in its hall, out of the way of the arch and of the scenes, and none hangs where it is sad", () => {
  const wrong = RIDES.flatMap((ride) => {
    const { style } = LOOKS[ride];
    const [scenes, plans] = [sightSides(ride), plansOf(ride)];
    return [HANGS[style], FROM_GRANDAD[style]].flatMap((table) => Object.entries(table ?? {}).flatMap(([number, { print, side, bay, isSpokenOf }]) => {
      const hall = Number(number);
      const faults = {
        "is not on the ride": hall >= countHalls(ride),
        "has no place of its own": JSON.stringify(STYLES[style].keptBays(hall).map((kept) => [kept.side, kept.bay])) !== JSON.stringify([[side, bay], ...(isSpokenOf ? [[side, bay - 1]] : [])]),
        "is not there": plans[hall] !== undefined && printsIn(plans[hall]).filter((other) => other === print).length !== 1,
        "is behind the arch": bay === 0,
        "is behind a scene": scenes.get(hall)?.includes(side) === true && SCENE_BAYS.includes(bay),
        "makes fun where it is sad": SAD[ride]?.includes(hall) === true,
      };
      return Object.entries(faults).flatMap(([fault, isSo]) => (isSo ? [`${ride} ${hall}: ${print} ${fault}`] : []));
    }));
  });
  expect(wrong).toEqual([]);
});
