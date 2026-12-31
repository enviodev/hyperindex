// What the player has brought down once stands again, and one sees where it was mended.
import { expect, test } from "vitest";
import type { CardId } from "../src/collapse/cards.ts";
import { CARDS } from "../src/collapse/cards.ts";
import { mendedHalls } from "../src/collapse/mended.ts";
import { sightSides } from "../src/ride/sights/index.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import type { HallPlan } from "../src/world/hall-plan.ts";
import { plansOf } from "./shared/plans.ts";
import { nameOfPrint } from "./shared/prints.ts";

/** Written down here a second time, so that it is seen if a fall and its hall are ever parted. */
const FELL_AT = { cats: "kitties 5", yams: "defi 7", twins: "merge 3", doorman: "letters 3", robot: "head 6", snooze: "locks 1" } as const satisfies Partial<Record<CardId, `${RideId} ${number}`>>;
const FELL = Object.keys(FELL_AT) as (keyof typeof FELL_AT)[];

const plastersOf = ({ placed }: HallPlan) => placed.filter(({ extra }) => /plaster/i.test(nameOfPrint(extra) ?? ""));
const plasters = (plan: HallPlan) => plastersOf(plan).map(({ matrix }) => Math.hypot(matrix.elements[0]!, matrix.elements[1]!, matrix.elements[2]!));
/** Longer than any that is there for wear. */
const isEnormous = (metres: number): boolean => metres > 0.8;

test("every one of the 64 sets of things that fell down mends exactly its own halls, with two enormous plasters each, and nothing else in them is different", () => {
  const looks = (isMended: boolean) => new Map(RIDES.flatMap((ride) => plansOf(ride, () => ({ isMended })).map((plan, hall) => [`${ride} ${hall}`, { enormous: plasters(plan).filter(isEnormous).length, rest: plan.placed.filter(({ part }) => !/sticker|arch|shelf/i.test(part)) }])));
  const [whole, mended] = [looks(false), looks(true)];
  const wrong = Array.from({ length: 2 ** FELL.length }, (_, set) => FELL.filter((_, i) => set & (1 << i))).flatMap((cards) => {
    const halls = RIDES.flatMap((ride) => mendedHalls(ride, cards).map((hall) => `${ride} ${hall}`)).sort();
    const shown = [...whole.keys()].filter((hall) => (halls.includes(hall) ? mended : whole).get(hall)!.enormous === 2).sort();
    const expected = cards.map((card) => FELL_AT[card]).sort();
    return JSON.stringify([halls, shown]) === JSON.stringify([expected, expected]) ? [] : [{ cards, halls, shown }];
  });
  const changed = Object.values(FELL_AT).filter((hall) => JSON.stringify(mended.get(hall)!.rest) !== JSON.stringify(whole.get(hall)!.rest));
  expect({ wrong, changed }).toEqual({ wrong: [], changed: [] });
});

test("it is on the side of the scene before it, for there the picture of an upright phone turns, and the other post leaves it", () => {
  const wrong = Object.values(FELL_AT).filter((place) => {
    const [ride, hall] = [place.split(" ")[0] as RideId, Number(place.split(" ")[1])];
    const [mended] = plastersOf(plansOf(ride, () => ({ isMended: true }))[hall]!).map(({ matrix }) => matrix).filter((matrix) => isEnormous(matrix.getMaxScaleOnAxis()));
    // Of two scenes across from each other the first one has the picture.
    const [scene] = sightSides(ride).get(hall - 1) ?? [];
    return scene !== undefined && Math.sign(mended!.elements[12]!) !== scene;
  });
  expect(wrong).toEqual([]);
});

test("it takes nothing that its ride hasn't got already, so there is nothing more to be drawn", () => {
  const partsOf = (ride: RideId, isMended: boolean) => new Set(plansOf(ride, () => ({ isMended })).flatMap(({ placed }) => placed.map(({ part }) => part)));
  const more = RIDES.flatMap((ride) => [...partsOf(ride, true)].filter((part) => !partsOf(ride, false).has(part)).map((part) => `${ride}: ${part}`));
  expect(more).toEqual([]);
});

test("what is only worn has little plasters, less than half as long, so nobody takes one for the other", () => {
  const worn = RIDES.flatMap((ride) => plansOf(ride).flatMap(plasters));
  expect({ areMany: worn.length > 30, tooLong: worn.filter((metres) => metres > 0.45) }).toEqual({ areMany: true, tooLong: [] });
});

test("a card that was won in the room, or at the end of the line, mends no hall of a ride", () => {
  const elsewhere = CARDS.map(({ id }) => id).filter((id) => !(id in FELL_AT));
  const halls = RIDES.flatMap((ride) => mendedHalls(ride, elsewhere).filter((hall) => plansOf(ride)[hall]).map((hall) => `${ride} ${hall}`));
  expect({ elsewhere, halls }).toEqual({ elsewhere: ["tin", "rubber", "words", "stayed-up"], halls: [] });
});
