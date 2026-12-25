// Every word about a day somebody typed. The lines are the same whatever the day, so that they can be recorded:
// what differs is on the notes, in numbers.
import type { Note } from "../story/notes.ts";
import type { Line } from "../story/script.ts";
import type { Stretch } from "../world/line.ts";
import { type AnyDay, DAY_ONE, daysSince, type Fact, FACTS, famousRide, inWords, type Miss, wasHard } from "./any-day.ts";

const say = (...texts: string[]): Line[] => texts.map((text) => ["gm9", text]);

/** What is said, one of each by turns. Everything in `facts` is only said of days it is true of: see scripts/pack-days.ts. */
export const DAY_LINES = {
  arrives: say("There it is. One day, at lunchtime. Eight boxes.", "Here's your day. Eight boxes, at lunchtime."),
  /** When a link asks for a day that isn't there. */
  instead: {
    tooEarly: say("Your day was before the railway. So here's the very first one."),
    tooLate: say("Your day isn't here yet. This is the newest one."),
  } satisfies Record<Miss, Line[]>,
  lost: say("I couldn't find your day. Open the link again in a minute."),
  /** The railway opened in the afternoon, so nobody says anything about lunch. */
  firstOfAll: {
    arrives: say("The very first eight boxes. The paint's still wet."),
    leaves: say("Eight empty boxes. That's how it began."),
  },
  /** On a day that was hard for a great many people. See `wasHard`. */
  hard: {
    first: say("This was a hard day for a lot of people."),
    second: say("If it was a good day for you, that counts too."),
    leaves: say("That was that day. You can come back whenever you like."),
  },
  /** Sunday first, as the calendar of the computer has it, and all of them twice. */
  weekdays: say(
    "A Sunday. The notebook doesn't stop on Sundays.",
    "A Monday. The boxes were on time.",
    "It was a Tuesday. Nobody writes songs about Tuesdays.",
    "A Wednesday. It's the middle of the week.",
    "It was a Thursday. It was nearly the weekend.",
    "A Friday. Everybody was looking at the clock.",
    "A Saturday. The banks were shut. This wasn't.",
    "It was a Sunday. Somebody was cooking a big lunch.",
    "It was a Monday. Everybody was a bit sleepy.",
    "A Tuesday. Nobody remembers their Tuesdays.",
    "It was a Wednesday. Hardly anybody can spell it.",
    "A Thursday. It's bin day, somewhere.",
    "It was a Friday. \"We'll finish on Monday,\" they said.",
    "It was a Saturday. Somebody was cutting the grass.",
  ),
  /** By month and day. */
  holidays: {
    "01-01": say("New Year's Day. Nobody told the boxes."),
    "02-14": say("Valentine's Day. Not one of these says who it's from."),
    "02-29": say("The twenty-ninth of February. It comes once in four years."),
    "04-01": say("The first of April. Everything in here is true. I checked twice."),
    "10-31": say("Halloween. Nobody in here dressed up. I came as a radio."),
    "12-25": say("Christmas Day. Everything was shut. Except this."),
  } as Record<string, Line[]>,
  /** Days on which the rules changed, from the history on ethereum.org. */
  changes: {
    "2015-07-30": say("This is the first day there ever was. Eight boxes, and nothing in them."),
    "2016-03-14": say("Today they took down a sign. It said: this might not work."),
    "2017-10-16": say("Today the pay for a box went down, from five coins to three."),
    "2019-02-28": say("Today the pay for a box went down again, from three coins to two."),
    "2019-12-08": say("New rules today. The boxes didn't stop."),
    "2020-12-01": say("Today they started a second railway next door, to practise. They practised for nearly two years."),
    "2021-08-05": say("From today, part of every fare is burned. On purpose."),
    "2022-09-15": say("This morning they changed the engine while the train was moving. Nobody had to get off."),
    "2023-04-12": say("People had left deposits. From tonight, they can have them back."),
    "2024-03-13": say("From today, the railways next door send parcels here. After eighteen days they're gone."),
    "2025-05-07": say("The rules changed today. Nobody had to get off."),
    "2025-12-03": say("New rules tonight. The boxes kept coming."),
  } as Record<string, Line[]>,
  facts: {
    firstFailed: say("See the yellow sign? It's the first thing I found that didn't work."),
    firstDeploy: say("There's a new machine here. It's the first one I found."),
    firstToken: say("That's the first made-up coin I found. Just one. How nice."),
    firstApproval: say("Somebody told a machine that it may take their coins. It's the first time I found that."),
    firstKitty: say("A cartoon kitten! It's the first one I found."),
    firstStake: say("Somebody left a deposit, to help keep watch. It's the first one I found."),
    firstLetter: say("There's a sealed letter here. I don't know who it's for."),
    firstBlob: say("That's a parcel from the railway next door. In eighteen days it's gone."),
    dearestOfYear: say("This was the dearest lunchtime of the whole year."),
    cheapestOfYear: say("This was the cheapest lunchtime of the whole year."),
    busiestOfYear: say("This was the busiest lunchtime of the whole year."),
    quietestOfYear: say("This was the quietest lunchtime of the year. You can hear the wheels."),
    kittens: say("There are kittens being born in here!"),
    cats: say("There's a cartoon kitten in one of these boxes."),
    empty: say("Nobody did anything here. The boxes came anyway."),
    halfEmpty: say("A lot of these boxes went out empty. Like the last bus."),
    slow: say("The boxes are coming slowly today. You could butter some toast between two of them."),
    crammed: say("These are full. If you wanted to get in, you paid more.", "Full, full, full. Somebody sat on that one to shut it."),
    dear: say("It cost a lot that day. The stamp cost more than the present."),
    cheap: say("It cost nearly nothing to send something that day."),
    oneDoor: say("One in four of these went to the same machine."),
    pileUp: say("Look at the yellow signs. A lot didn't work that day."),
    newMachines: say("There are new machines everywhere. Nobody has checked them."),
    newPictures: say("People made more than a hundred pictures over lunch."),
    blobs: say("Those are parcels from the railway next door. In eighteen days they're gone."),
    steady: say("The boxes are half full. When they get fuller, it costs more.", "About half full. They leave room, in case everybody comes at once."),
  } satisfies Record<Fact, Line[]>,
  /** When there is nothing more to say about a day than that it was one. They are said on days that nobody has looked up, so they say nothing about what kind of day it was. */
  plain: say(
    "I don't know what the weather was. I know who paid whom.",
    "It was somebody's birthday. It isn't written down here.",
    "Nobody knew that anybody would ever look. Don't wave.",
    "Somebody did one of these with a sandwich in the other hand. I can't prove it.",
  ),
  leaves: say("That's the end of lunch. In a hundred years it'll still be written down."),
  /** Where there is a real ride about it. */
  leavesFamous: say("There's a whole ride about this day. One of those signs goes there."),
  /** At the end, once the date is lit. */
  signs: say("One of those signs makes a link to this day. Send it to somebody."),
  /** The same, to somebody who came by a friend's link. */
  yours: say("That was somebody else's day. One of those signs finds yours."),
};

const [LITTLE, MORE] = [2, 6].map((digits) => new Intl.NumberFormat("en-US", { maximumSignificantDigits: digits, maximumFractionDigits: 6 })) as [Intl.NumberFormat, Intl.NumberFormat];
const number = (value: number) => (value < 1 ? LITTLE : MORE).format(value >= 1000 ? Math.round(value) : value);
/** Gas that the simplest thing takes: sending somebody ether. */
const GAS_TO_SEND = 21_000;

const AGES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** Whole years since the railway opened, by its birthdays. */
const ageOn = (day: string) => Number(day.slice(0, 4)) - Number(DAY_ONE.slice(0, 4)) - Number(day.slice(5) < DAY_ONE.slice(5));

/** What the child counted. */
export function notesFor({ day, counted, level }: AnyDay): { hall: number; note: Note }[] {
  const { sinceYesterday, pace, fee, sent } = counted;
  const did = level.transactions;
  const every = `One every ${pace.toFixed(pace < 100 ? 1 : 0)} seconds.`;
  const age = ageOn(day);
  const inBoxes = level.blocks.map(({ transactions }) => transactions);
  const [most, least] = [Math.max(...inBoxes), Math.min(...inBoxes)];
  return [
    { hall: 0, note: { color: "blue", title: `DAY ${number(daysSince(day) + 1)}`, text: day === DAY_ONE ? "The railway is one day old." : `The railway was ${AGES[age] ?? age}.` } },
    { hall: 1, note: did === 0
      ? { color: "yellow", title: "0 THINGS", text: "Nobody did anything in these eight boxes. I checked behind them." }
      : { color: "yellow", title: `${number(did)} ${did === 1 ? "THING" : "THINGS"}`, text: "That's how many things people did here. I counted." } },
    ...(level.whale
      ? [{ hall: 2, note: { color: "pink", title: `${number(level.whale.ether)} ETH`, text: "Somebody sent this much in one go." } } as const]
      : most > least
        ? [{ hall: 2, note: { color: "pink", title: `${number(most)} IN ONE BOX`, text: `The fewest was ${number(least)}.` } } as const]
        : []),
    { hall: 3, note: sinceYesterday
      ? { color: "green", title: `${number(sinceYesterday)} BOXES`, text: `That's how many came since lunch the day before.` }
      : { color: "green", title: "HOW OFTEN", text: `${every} They don't stop for bedtime.` } },
    { hall: 5, note: fee > 0
      ? { color: "pink", title: `${number((fee * GAS_TO_SEND) / 1e9)} ETH`, text: "What it cost to send somebody money. When it's busy, it costs more." }
      : { color: "pink", title: `${number(sent)} ETH`, text: "That's how much money went through these eight boxes." } },
  ];
}

/** Halls in which something is said. There are eight. After a lesson the first thing waits for a hall, or it would cut the lesson short. */
const SAID_IN = { arrives: 0, first: 2, firstAfterLesson: 3, second: 4, leaves: 6 };
/** Why this day, if it isn't the one that was asked for, and what somebody has to be told who has never held the lamp. */
export interface Arrival {
  miss?: Miss | null;
  lesson?: Line | null;
}

/** What GM-9 says on the way: how it was, and the one or two things that make it that day and not another. */
export function linesFor({ day, facts, level }: AnyDay, { miss = null, lesson = null }: Arrival = {}): { hall: number; lines: Line[] }[] {
  const turn = daysSince(day);
  const oneOf = (lines: readonly Line[]) => lines[turn % lines.length]!;
  const isHard = wasHard(day);
  const weekday = new Date(day).getUTCDay() + 7 * (Math.floor(turn / 7) % 2);
  const isFirstOfAll = day === DAY_ONE;
  const opening = miss ? DAY_LINES.instead[miss][0]! : isFirstOfAll ? DAY_LINES.firstOfAll.arrives[0]! : isHard ? DAY_LINES.arrives[1]! : oneOf(DAY_LINES.arrives);
  // One thing at a time: whoever is learning the lamp doesn't need to know that it was a Tuesday.
  const calendar = lesson || miss || isHard || isFirstOfAll ? [] : (DAY_LINES.holidays[day.slice(5)] ?? [DAY_LINES.weekdays[weekday]!]);
  const special = isHard
    ? [DAY_LINES.hard.first[0]!, DAY_LINES.hard.second[0]!]
    : [
        ...(DAY_LINES.changes[day] ?? []),
        // They stand in the order of how seldom they are.
        ...FACTS.filter((fact) => facts.includes(fact)).map((fact) => oneOf(DAY_LINES.facts[fact])),
        // These are about somebody, and here there has to be one.
        ...(level.transactions > 0 ? [oneOf(DAY_LINES.plain)] : []),
      ];
  const [first, second] = special;
  const leaves = famousRide(day) ? DAY_LINES.leavesFamous : isFirstOfAll ? DAY_LINES.firstOfAll.leaves : isHard ? DAY_LINES.hard.leaves : DAY_LINES.leaves;
  return [
    { hall: SAID_IN.arrives, lines: [opening, ...(lesson ? [lesson] : []), ...calendar] },
    ...(first ? [{ hall: lesson ? SAID_IN.firstAfterLesson : SAID_IN.first, lines: [first] }] : []),
    ...(second && !lesson ? [{ hall: SAID_IN.second, lines: [second] }] : []),
    { hall: SAID_IN.leaves, lines: [oneOf(leaves)] },
  ];
}
/** What GM-9 says once the wagon has stopped. */
export const farewellFor = (day: string, isSomebodyElses: boolean): Line[] => (isSomebodyElses ? DAY_LINES.yours : famousRide(day) || wasHard(day) ? [] : DAY_LINES.signs);
/** What goes with a link, for whoever gets it. `fact` is from day-fact.ts. */
export const textWithDay = (day: string, fact: string): string => (wasHard(day) ? `${inWords(day)}. ${fact} It's all still written down:` : `${inWords(day)}, on a toy railway. ${fact} All of it really happened:`);

/** Which way the line goes: once round a bend, a little down, and up again. */
export const DAY_WAY: Stretch[] = [{ halls: 1, turn: 0, climb: 0 }, { halls: 2, turn: 35, climb: -2 }, { halls: 3, turn: -45, climb: 1 }, { halls: 2, turn: 0, climb: 0 }];

/** On the signs at the end of the line, and what they say once one was pressed. */
export const DAY_SIGNS = { yours: "Now your day", another: "Another day", send: "Send this day to somebody", whole: "The whole ride", home: "Home", copied: "Copied. Now paste it.", shared: "Sent.", kept: "Not sent. It's still here." } as const;
