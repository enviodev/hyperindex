// Who has which place on a ride. Whether that is true is measured in test/model/hall-book.check.ts.
import { readFileSync } from "node:fs";
import { beforeEach, expect, test } from "vitest";
import { CHAPTERS, MORNING_HALLS } from "../shared/chapters.ts";
import type { LevelData } from "../shared/types.ts";
import { APART, bookOf, type Entry, gapOf, isClaimed, isFree, NEW_THINGS, type NewThing, SAD } from "../src/ride/hall-book.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);

/** The boxes of a ride as they are shipped. */
function hashesOf(ride: RideId): string[] {
  const { blocks } = JSON.parse(readFileSync(new URL(`../public/data/level-${ride === "morning" ? "head" : ride}.json`, import.meta.url), "utf8")) as LevelData;
  return (ride === "morning" ? blocks.slice(-MORNING_HALLS) : blocks).map(({ hash }) => hash);
}
const books = (): { ride: RideId; halls: number; book: readonly Entry[] }[] => RIDES.map((ride) => ({ ride, halls: hashesOf(ride).length, book: bookOf(ride, { hashes: hashesOf(ride) }) }));
const told = ({ owner, hall, side, into: [from, to] }: Entry): string => `${owner} (hall ${hall}, ${["left", "middle", "right"][side + 1]}, ${from.toFixed(1)} to ${to.toFixed(1)} m)`;

/** The same thing goes on into the next hall. */
const goesOn = (one: Entry, other: Entry): boolean => one.owner === other.owner && one.hall !== other.hall;
/** A note for a job stands beside its tray, turned to it: the box round it is larger than it is. */
const isNoteOfJob = (one: Entry, other: Entry): boolean => [one, other].some(({ kind }) => kind === "job") && [one, other].some(({ owner }) => owner.startsWith("the note"));
const isOnePicture = (ride: RideId, one: Entry, other: Entry): boolean => [one, other].some(({ kind }) => kind === "print") && NEW_THINGS[ride].some(({ hall, withPrint }) => withPrint && one.hall === hall && other.hall === hall);
/** Pairs in one another's place. The way to a job is empty, and not a thing that something else could touch. */
function tooNear(ride: RideId, book: readonly Entry[]): string[] {
  const things = book.filter(({ kind, isLight }) => kind !== "approach" && !isLight);
  return things.flatMap((one, i) => things.slice(i + 1).filter((other) => gapOf(one, other) < APART && !goesOn(one, other) && !isNoteOfJob(one, other) && !isOnePicture(ride, one, other)).map((other) => `${ride}: ${told(one)} and ${told(other)}`));
}

test("nobody stands in anybody's place", () => {
  expect(books().flatMap(({ ride, book }) => tooNear(ride, book))).toEqual([]);
});

/** Halls in which nothing may be new, and why. */
function closed(ride: RideId, book: readonly Entry[]): Map<number, string> {
  const halls = new Map<number, string>();
  for (const { kind, hall } of book) if (kind === "job" || kind === "room" || kind === "mirror") halls.set(hall, kind);
  for (const hall of SAD[ride] ?? []) halls.set(hall, "sad");
  return halls;
}
/** What is wrong with the new things of a ride. */
function wrongWith(ride: RideId, things: readonly NewThing[], book: readonly Entry[], halls: number): string[] {
  const shut = closed(ride, book);
  const said = (thing: NewThing, why: string) => `${ride} ${thing.hall}, ${thing.what}: ${why}`;
  return things.flatMap((thing, i) => [
    ...(things.findIndex(({ hall }) => hall === thing.hall) === i ? [] : [said(thing, "it isn't the only new thing there")]),
    ...(shut.has(thing.hall) ? [said(thing, `that hall is ${shut.get(thing.hall)}`)] : []),
    ...(thing.hall === 0 && (thing.into[0] + thing.into[1]) / 2 < 7 ? [said(thing, "nobody looks there yet while the first line is said")] : []),
    ...(thing.hall >= halls || thing.into[0] < 0 || thing.into[1] > HALL_LENGTH ? [said(thing, "it is in no hall")] : []),
    // The wagon comes by, and who stands up in it is no taller than this.
    ...(thing.x[0] < 0.9 && thing.y[0] < 2.2 && !thing.isLight ? [said(thing, "the wagon would touch it")] : []),
    ...(!thing.isLight && book.some((entry) => entry.kind === "approach" && gapOf(thing, entry) < 0) ? [said(thing, "nothing stands so shortly before a job")] : []),
  ]);
}

test("a hall has one new thing at the most, and none where there is something to do, or where it is sad", () => {
  expect(books().flatMap(({ ride, halls, book }) => wrongWith(ride, NEW_THINGS[ride], book, halls))).toEqual([]);
});

test("in the first halls of all there is the red ball, and one thing more", () => {
  expect(NEW_THINGS.genesis.filter(({ hall }) => hall <= 2).map(({ what }) => what)).toEqual(["the plant that they say is dead", "the red ball"]);
});

/** Stretches in which nothing was new, moving or said for over five seconds, when the rides were measured before all of this. */
const DEAD: readonly { ride: RideId; hall: number; because?: string }[] = [
  { ride: "genesis", hall: 7 }, { ride: "locks", hall: 3 }, { ride: "head", hall: 6 }, { ride: "weekend", hall: 2 },
  { ride: "jpegs", hall: 6, because: "the mirror is there" },
];
test("wherever it was dull for long there is something new, or a reason", () => {
  expect(DEAD.filter(({ ride, hall, because }) => (because ? !bookOf(ride).some((entry) => entry.hall === hall && entry.kind === "mirror") : !NEW_THINGS[ride].some((thing) => thing.hall === hall)))).toEqual([]);
});

/** Rides on which nobody loses anything. */
const ORDINARY = RIDES.filter((ride) => !["peg", "halt", "weekend"].includes(ride));
/** Seven shops, one after the other. Whoever looks at them doesn't look across. */
const fillsBothSides = ({ side, kind }: Entry): boolean => side === 0 || kind === "street";
test("no side of an ordinary ride is empty for more than two halls in a row", () => {
  const empty = books().filter(({ ride }) => ORDINARY.includes(ride)).flatMap(({ ride, halls, book }) => ([-1, 1] as const).flatMap((side) => {
    const isEmpty = Array.from({ length: halls }, (_, hall) => !book.some((entry) => entry.hall === hall && (entry.side === side || fillsBothSides(entry))));
    return isEmpty.flatMap((_, hall) => (hall >= 2 && isEmpty.slice(hall - 2, hall + 1).every(Boolean) ? [`${ride} ${side} halls ${hall - 2} to ${hall}`] : []));
  }));
  expect(empty).toEqual([]);
});

test("whoever asks is told what is claimed and what is free, and what is only planned claims nothing but its own place", () => {
  const book = bookOf("genesis");
  const lies = { hall: 0, side: -1, x: 1.8, radius: 0.2 } as const;
  const built = book.map((entry) => ({ ...entry, isBuilt: true }));
  expect({
    chapters: CHAPTERS.filter(({ id }) => id !== "dyor").every(({ id }) => bookOf(id).length > 0),
    scene: [isClaimed(book, 1), isClaimed(book, 1, 1), isClaimed(book, 1, -1), isClaimed(book, 1, 0)],
    job: [isClaimed(book, 4, -1), isClaimed(book, 5, 0)],
    planned: [isClaimed(book, 6, -1), isClaimed(built, 0, -1)],
    besideThePlant: [isFree(book, { ...lies, into: 5 }), isFree(book, { ...lies, into: 7.8 }), isFree(book, { ...lies, into: 7.1 }), isFree(book, { ...lies, into: 7 })],
    whereAJobIs: isFree(book, { ...lies, hall: 5, into: 12 }),
  }).toEqual({ chapters: true, scene: [true, true, false, false], job: [true, true], planned: [false, true], besideThePlant: [true, false, false, true], whereAJobIs: false });
});

test("the rules see what is wrong, and leave alone what is not", () => {
  const book = bookOf("dao");
  const thing: NewThing = { what: "a jar", hall: 1, side: -1, into: [6, 7], x: [1.5, 2], y: [0, 1] };
  const asEntry = (into: readonly [number, number]): Entry => ({ owner: "a jar", kind: "newThing", hall: 0, side: -1, into, x: [1.5, 2], y: [0, 1], needs: "side", asks: false, isLight: false, isBuilt: false });
  const toy = book.find(({ kind }) => kind === "artifact")!;
  const beside = (metres: number) => tooNear("dao", [toy, asEntry([toy.into[1] + metres, toy.into[1] + metres + 1])]).length;
  const wrong = (...things: NewThing[]) => wrongWith("dao", things, book, 8).length;
  expect({
    inIt: beside(-0.5), justTooNear: beside(APART / 1.2), farEnough: beside(APART * 1.25),
    alone: wrong(thing), twoInAHall: wrong(thing, thing), atAJob: wrong({ ...thing, hall: 4 }), beforeAJob: wrongWith("genesis", [{ ...thing, hall: 4, into: [11, 12] }], bookOf("genesis"), 8).length, onTheRails: wrong({ ...thing, x: [0.5, 1] }), beyondTheEnd: wrong({ ...thing, hall: 8 }),
  }).toEqual({ inIt: 1, justTooNear: 1, farEnough: 0, alone: 0, twoInAHall: 1, atAJob: 1, beforeAJob: 1, onTheRails: 1, beyondTheEnd: 1 });
});
