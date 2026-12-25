import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, expect, test, vi } from "vitest";
import { packBlanket } from "../scripts/pack-blanket.ts";
import { type AnyDay, type Calendar, dayAfter, daysSince, HARD_DAYS } from "../src/together/any-day.ts";
import { type Blanket, cornerOf, dayFurther, dayNear, lastDay, placeAt, placeOf, ROWS, stripsOf, unfinished, WEEK, WOOLS, woolOf } from "../src/together/blanket.ts";
import { bestFactOf } from "../src/together/day-fact.ts";
import { blanketCloth, YARN } from "../src/world/blanket-cloth.ts";

const FOLDER = new URL("../public/data/days/", import.meta.url);
const read = (file: string) => readFileSync(new URL(file, FOLDER), "utf8");
const blanket = JSON.parse(read("blanket.json")) as Blanket;
const calendar = JSON.parse(read("calendar.json")) as Calendar;

beforeEach(() => void vi.unstubAllGlobals());

test("every day on the tape has a patch of its own, and every patch gives its day back", () => {
  const days = Array.from({ length: daysSince(calendar.to) + 1 }, (_, i) => dayAfter(i));
  const places = days.map(placeOf);
  const back = places.map((place) => dayNear(blanket, place));
  const byFinger = places.map((place) => {
    const { x, y } = cornerOf(place);
    return dayNear(blanket, placeAt(blanket, x + 0.99, y + 0.01));
  });
  expect({
    lost: days.filter((day, i) => back[i] !== day || byFinger[i] !== day || woolOf(blanket, i) === null), patches: new Set(places.map((place) => JSON.stringify(place))).size,
    isInside: places.every(({ strip, column, row }) => strip >= 0 && strip < stripsOf(blanket) && column >= 0 && column < WEEK && row >= 0 && row < ROWS), first: placeOf(blanket.from), last: lastDay(blanket),
    leapDays: ["2016-02-29", "2020-02-29", "2024-02-29"].map(placeOf), hasEveryWool: YARN.length === WOOLS,
  }).toEqual({
    lost: [], patches: days.length, isInside: true, first: { strip: 0, column: 3, row: 30 }, last: calendar.to,
    leapDays: [{ strip: 1, column: 0, row: 9 }, { strip: 5, column: 5, row: 8 }, { strip: 9, column: 3, row: 8 }], hasEveryWool: true,
  });
});

test("the blanket on the site is the one that the days beside it make", () => {
  expect(read("blanket.json")).toBe(packBlanket(new Map(readdirSync(FOLDER).map((file) => [file, read(file)]))));
});

test("a finger beside a year still finds its nearest day, and nobody gets off either end", () => {
  const some: Blanket = { from: "2015-07-30", wools: "0".repeat(daysSince("2017-01-04") + 1) };
  expect({
    aboveTheFirst: dayNear(some, { strip: 0, column: 2, row: 4 }), belowTheLast: dayNear(some, { strip: 2, column: 3, row: 40 }), leftOfIt: dayNear(some, { strip: 1, column: -3, row: 10.7 }), rightOfIt: dayNear(some, { strip: 1, column: 9, row: 10.2 }),
    before: dayFurther(some, "2015-07-31", -7), after: dayFurther(some, "2017-01-03", 7), overNewYear: dayFurther(some, "2015-12-31", 1),
    unfinished: { row: unfinished(some).row.x - cornerOf(placeOf("2017-01-04")).x, below: unfinished(some).below.y - unfinished(some).row.y },
  }).toEqual({
    aboveTheFirst: "2015-07-30", belowTheLast: "2017-01-04", leftOfIt: "2016-03-07", rightOfIt: "2016-03-13", before: "2015-07-30", after: "2017-01-04", overNewYear: "2016-01-01", unfinished: { row: 1, below: 1 },
  });
});

test("a day that was hard says what happened, and nothing funny", () => {
  const cheerful = (day: string) => ({ day, facts: ["kittens", "busiestOfYear"], counted: { sinceYesterday: 0, pace: 13, fee: 1, sent: 9999 }, level: { blocks: [], transactions: 9, whale: { block: 1, ether: 5000, tx: "" } } }) as unknown as AnyDay;
  const said = [...new Set(Object.keys(HARD_DAYS).map((day) => bestFactOf(cheerful(day))))].sort();
  expect(said).toEqual([
    "A bank had shut. People had to wait all weekend to hear about their money.",
    "A coin that was meant to stay worth one dollar didn't. Many people lost their savings.",
    "A company that looked after people's money stopped giving it back.",
    "A great deal of money was stolen. The people who lost it had done nothing wrong.",
    "A hard day for a great many people, all over the world.",
    "By accident, a lot of people's money got locked in for good.",
    "Prices fell very fast, and many people lost their savings.",
  ]);
});

test("without its file there is no blanket, and it is asked for again the next time", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const asked = vi.fn(async () => new Response("not found", { status: 404 }));
  vi.stubGlobal("fetch", asked);
  const got = [await blanketCloth(), await blanketCloth()];
  expect({ got, times: asked.mock.calls.length }).toEqual({ got: [null, null], times: 2 });
});
