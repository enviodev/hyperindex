// What comes back from ride to ride: often enough to be known again, never two at once, and never where people lost their savings.
import { expect, test } from "vitest";
import { NEW_THINGS } from "../src/ride/hall-book.ts";
import { RUNNING_GAGS, type RunningGag, WIRE } from "../src/story/running-gags.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";

const gags = Object.entries<RunningGag>(RUNNING_GAGS);
/** Grandad's last card and the plant in flower are one picture. */
const TOGETHER = "morning 6";

/** Rides without a gag between two that have it, by the ride it comes back in. */
function waits({ halls }: RunningGag): Record<string, number> {
  const rides = RIDES.flatMap((ride, i) => (halls[ride] === undefined ? [] : [{ ride, i }]));
  return Object.fromEntries(rides.slice(1).map(({ ride, i }, before) => [ride, i - rides[before]!.i - 1]));
}

test("there are four, and each of them is known by the first ride, comes back in time, and ends in the last", () => {
  expect({
    names: ["wire", ...Object.keys(RUNNING_GAGS)],
    tooLate: gags.flatMap(([name, gag]) => Object.entries(waits(gag)).flatMap(([ride, without]) => (without > gag.mostWithout ? [`${name}: ${without} rides without it before ${ride}`] : []))),
    first: gags.filter(([, { halls }]) => halls[WIRE.from] === undefined).map(([name]) => name),
    last: gags.filter(([, { halls }]) => halls[WIRE.to] === undefined).map(([name]) => name),
    ofGrandad: RUNNING_GAGS.grandad.mostWithout,
  }).toEqual({ names: ["wire", "grandad", "snail", "plant"], tooLate: [], first: [], last: [], ofGrandad: 2 });
});

test("each stands where the book of halls has it, nowhere else, never two in a hall, and none in peg", () => {
  const inTheBook = (gag: RunningGag) => RIDES.flatMap((ride) => NEW_THINGS[ride].filter(({ what }) => gag.called.test(what)).map(({ hall }) => `${ride} ${hall}`));
  const inTheTable = (gag: RunningGag) => RIDES.flatMap((ride) => (gag.halls[ride] === undefined ? [] : [`${ride} ${gag.halls[ride]}`]));
  const all = gags.flatMap(([, gag]) => inTheTable(gag));
  expect({
    book: gags.map(([name, gag]) => [name, inTheBook(gag)]),
    twice: [...new Set(all.filter((place, i) => all.indexOf(place) !== i))],
    peg: all.filter((place) => place.startsWith("peg" satisfies RideId)),
  }).toEqual({ book: gags.map(([name, gag]) => [name, inTheTable(gag)]), twice: [TOGETHER], peg: [] });
});
