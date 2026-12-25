// Every word about a day somebody typed. The lines are the same whatever the day, so that they can be recorded:
// what differs is on the notes, in numbers.
import type { Note } from "../story/notes.ts";
import type { Line } from "../story/script.ts";
import type { Stretch } from "../world/line.ts";
import { type AnyDay, DAY_ONE, daysSince, type Fact, FACTS, famousRide, inWords, type Miss, wasHard } from "./any-day.ts";

const say = (...texts: string[]): Line[] => texts.map((text) => ["gm9", text]);

/** What is said, one of each by turns. Everything in `facts` is only said of days it is true of: see scripts/pack-days.ts. */
export const DAY_LINES = {
  arrives: say("There it is. One day, about lunchtime. Eight boxes of it.", "Here's your day. The middle of it, anyway. Eight boxes, all in a row."),
  /** When a link asks for a day that isn't there. */
  instead: {
    tooEarly: say("You asked for a day before the railway. It was just a hill then. So here's the first one there is."),
    tooLate: say("Your day hasn't been put on tape yet. This is the newest one I've got. Try yours again in a bit."),
  } satisfies Record<Miss, Line[]>,
  lost: say("I couldn't find your day. The tape's jammed. Open the link again in a bit, and I'll have another look."),
  /** The railway opened in the afternoon, so nobody says anything about lunch. */
  firstOfAll: {
    arrives: say("Here it is. The very first eight boxes. The paint's still wet. Mind your sleeves."),
    leaves: say("And that's it started. Eight empty boxes. You'd never have guessed, would you?"),
  },
  /** On a day that was hard for a great many people. See `wasHard`. */
  hard: {
    first: say("It was a hard day for a lot of people, this one. So I'll keep my jokes in my pocket."),
    second: say("If it was a good day for you, that counts as well. It's the same day. There was room for both."),
    leaves: say("There. That was that day. It's still here, all of it. You can come back whenever you like."),
  },
  /** Sunday first, as the calendar of the computer has it, and all of them twice. */
  weekdays: say(
    "A Sunday. The notebook doesn't have those. It carries on.",
    "A Monday. People did them even then.",
    "It was a Tuesday. Nobody writes songs about those.",
    "A Wednesday. The middle shelf of the week.",
    "It was a Thursday. Nearly something.",
    "A Friday. You can hear them looking at the clock.",
    "A Saturday. The banks were shut. This wasn't.",
    "It was a Sunday. Somebody's got gravy on, somewhere. These still came.",
    "It's a Monday. Somebody had to have it.",
    "A Tuesday. You never hear anybody say they were born on one. Somebody must be.",
    "It was a Wednesday. Nobody can spell it. It still came round.",
    "A Thursday. It's bin day, somewhere.",
    "It was a Friday. Everybody says they'll finish it on Monday. The boxes don't.",
    "It was a Saturday. Somebody's cutting their grass. You can't hear it in here.",
  ),
  /** By month and day. */
  holidays: {
    "01-01": say("New Year's Day. The boxes didn't notice. They just went on counting."),
    "02-14": say("Valentine's Day. Forty letters and numbers, and not one of them says who from."),
    "02-29": say("The twenty-ninth of February. If that's your birthday, you've had hardly any. You look well on it."),
    "04-01": say("The first of April. Everything in here is true. I checked twice."),
    "10-31": say("Halloween. Nobody in here dressed up. The cat statue's always like that."),
    "12-25": say("Christmas Day. Everything was shut. Except this."),
  } as Record<string, Line[]>,
  /** Days on which the rules changed, from the history on ethereum.org. */
  changes: {
    "2015-07-30": say("This is the first day there ever was. Eight boxes, and nobody in them. Somebody had to go first. It was nobody."),
    "2016-03-14": say("They changed the rules today. This one's called Homestead. Until then it said on the door that it might not work."),
    "2017-10-16": say("Today the wages went down, from five ether to three. They called it Byzantium. You would, wouldn't you."),
    "2019-02-28": say("The wages go down again today, from three to two. That one's Constantinople. Somebody there had an atlas."),
    "2019-12-08": say("New rules today. Istanbul. That's Byzantium and Constantinople again. It's the same city three times. Nobody stopped them."),
    "2020-12-01": say("Today, next door, they started up a second railway with nothing on it. They were practising. It took them nearly two years."),
    "2021-08-05": say("From today, part of every fare gets burned. On purpose. They called it London."),
    "2022-09-15": say("This morning, while it was moving, they took the engine out and put a new one in. Nobody had to get off. These are its first few hours."),
    "2023-04-12": say("People had left deposits to help keep watch, with no way of getting them back. From tonight, they can. It was on a promise, all that time."),
    "2024-03-13": say("From today, the cheaper railways post their notes here, rolled up in a whale. Thrown out after eighteen days. I know people like that."),
    "2025-05-07": say("The rules changed today. This one's Pectra. That's Prague and a star, glued together. It took somebody a whole meeting."),
    "2025-12-03": say("New rules tonight. Fusaka. That's a star and Osaka, glued together. They've got a machine for it, I think."),
  } as Record<string, Line[]>,
  facts: {
    firstFailed: say("See the yellow sign? That's the first one I could find at any lunchtime. The first thing that didn't work. They got better at it."),
    firstDeploy: say("There's a new machine in here. It's the first one I could find at any lunchtime. Remember it fondly. There were a lot."),
    firstToken: say("That's the first made-up coin I could find at any lunchtime. Just the one. Isn't that nice. Just the one."),
    firstApproval: say("Somebody's given a machine permission to take their coins. It's the first I could find at any lunchtime. It'll be fine."),
    firstKitty: say("A kitten. It's the first one I could find that was born at lunchtime. Look at it. It's got no idea."),
    firstStake: say("The alarm clock's a deposit. Somebody's promised to stay up and keep watch. The first I could find at any lunchtime."),
    firstLetter: say("There's a sealed letter in here. The first I could find at any lunchtime. I don't know who it's for. That's the idea."),
    firstBlob: say("That whale's full of notes from a cheaper railway. It's the first I could find at any lunchtime. It'll be gone in eighteen days."),
    dearestOfYear: say("This was the dearest lunchtime of the whole year. You could have had an actual lunch."),
    cheapestOfYear: say("The cheapest lunchtime of the whole year, this. And hardly anybody knew. They never do."),
    busiestOfYear: say("No other lunch that year had this much in its eight boxes. I looked at every one of them. Well. I'd nothing on."),
    quietestOfYear: say("No other lunch that year had so little in its eight boxes. I like it. You can hear the wheels."),
    kittens: say("There's kittens being born in here. One after another. Nobody's told them it's lunchtime.", "Cartoon kittens. A whole litter of them, before pudding. I'm not going to name them."),
    cats: say("There's a kitten in one of these boxes. A cartoon one. Somebody paid for that, and I hope they still visit.", "One of these is a kitten being born. It's just a number, really. Don't tell it I said so."),
    empty: say("Nobody did anything in these. The box came anyway. That's the job, when you're a box."),
    halfEmpty: say("A lot of boxes went out with nothing in them, round about now. The railway runs anyway. That's what makes it a railway.", "They sent out plenty of empty boxes that day. Nobody minded. It's like the last bus.", "Quiet, isn't it? You could know everybody by name. If they'd had names."),
    slow: say("The boxes are coming slowly today. You could butter some toast between two of them.", "They're taking their time over the boxes. So would I."),
    crammed: say("These are full to the lid. If you wanted yours in, you paid a bit more than the last person. So did the next one.", "No room in these. There's a lot of people outside holding their coats.", "Full, and full, and full. Somebody's sat on that one to shut it."),
    dear: say("It was dear, that day. You'd pay more for the stamp than for the present.", "Look at the fares. People paid that. On purpose. With their own money."),
    cheap: say("It cost next to nothing to send something, that day. We used to dream of that. Then it came, and we moaned about the weather.", "It's cheap to get in. Under one of their little units. It used to be a hundred. Nobody rang to say thank you."),
    oneDoor: say("One in four of them went to the very same machine. There's thousands of machines. It's like chips.", "A good quarter of these are all for one machine. Popular. I'd ask what it does, but there's a queue."),
    pileUp: say("Mind the yellow signs. A lot of it didn't work, that day. They paid for the trying.", "Plenty of these went wrong. It just went \"no\", and kept the fare."),
    newMachines: say("Somebody's been busy. There's new machines all over the place. Nobody's checked them. They look so hopeful.", "Lots of new machines today. Everybody thinks theirs is the one. I used to have a bread maker."),
    newPictures: say("They were making pictures that day. More than a hundred, over lunch. You can have a look for free. Don't tell them.", "New pictures, straight off the press. Some of them are frogs, I expect. It's usually frogs."),
    blobs: say("The whales are full of notes from the cheaper railways. In eighteen days they get thrown out. Whales never mind.", "Plenty of whales about. They're post, really. Don't feed them."),
    steady: say("Half full, on the dot. When it's fuller than that, the fare goes up until somebody goes home. It's quite rude, but it works.", "Add them all up, and it's half full. That's on purpose. Somebody thought about it. I know. I was surprised.", "It's about half full in here. They leave the rest free, in case everybody comes at once. My mum did that with chairs.", "Half full. Or half empty. It's the same box. I've had that conversation.", "A bit too full, and the fare goes up. A bit too empty, and it comes down. So it's always about half. It's like a bath with somebody's foot on the tap."),
  } satisfies Record<Fact, Line[]>,
  /** When there is nothing more to say about a day than that it was one. They are said on days that nobody has looked up, so they say nothing about what kind of day it was. */
  plain: say(
    "I couldn't tell you what the weather was. But I can tell you who paid whom. Funny, what gets kept.",
    "Somebody in one of these was in a good mood. You can't see it. I just think somebody was.",
    "It's somebody's birthday, this. There's always one. I looked, and it isn't written down in here.",
    "Nobody in here knew that anybody would ever look. And here we are, looking. Don't wave.",
    "Somebody did one of these on their lunch break, with a sandwich in the other hand. I can't prove that.",
  ),
  leaves: say("And that's lunch. It's all still written down. Come back in a hundred years, and it'll say the same.", "There. That was somebody's day, that. It's still here. You can come back.", "That's it. Nobody can rub it out, you know. People have tried."),
  /** Where there is a real ride about it. */
  leavesFamous: say("Something happened on this day. There's a whole ride about it. One of the signs at the end goes there."),
  /** At the end, once the date is lit. */
  signs: say("One of those signs gives you a link with this day in it. It'd make somebody a nice present. It's lighter than a cake."),
  /** The same, to somebody who came by a friend's link. */
  yours: say("That one was somebody else's. One of those signs finds yours. You'll have one. Everybody's got one."),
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
    { hall: 0, note: { color: "blue", title: `DAY ${number(daysSince(day) + 1)}`, text: day === DAY_ONE ? "Of the whole railway. It can't walk yet. It can count, though." : `Of the whole railway. ${age === 0 ? "It wasn't even one yet." : `It was ${AGES[age] ?? age}.`} I worked it out on my fingers, and then on everybody else's.` } },
    { hall: 1, note: did === 0
      ? { color: "yellow", title: "0 THINGS", text: "Nobody did anything in these eight boxes. I checked behind them." }
      : { color: "yellow", title: `${number(did)} ${did === 1 ? "THING" : "THINGS"}`, text: "That's how many things people did in these eight boxes. I counted. Then I had a biscuit." } },
    ...(level.whale
      ? [{ hall: 2, note: { color: "pink", title: `${number(level.whale.ether)} ETH`, text: "Somebody sent this much in one go. I'd have sent it in two, in case one fell out." } } as const]
      : most > least
        ? [{ hall: 2, note: { color: "pink", title: `${number(most)} IN ONE BOX`, text: `That's the most in any of the eight. The least was ${number(least)}. It's not fair on the box.` } } as const]
        : []),
    { hall: 3, note: sinceYesterday
      ? { color: "green", title: `${number(sinceYesterday)} BOXES`, text: `That's how many came since lunch the day before. ${every} They don't stop for bedtime.` }
      : { color: "green", title: "HOW OFTEN", text: `${every} That's how often a new box came. They don't stop for bedtime.` } },
    { hall: 5, note: fee > 0
      ? { color: "pink", title: `${number((fee * GAS_TO_SEND) / 1e9)} ETH`, text: "What the ride cost if you wanted to send somebody money at lunch. It goes up when it's busy. Like taxis." }
      : { color: "pink", title: `${number(sent)} ETH`, text: "How much money went through these eight boxes. If you say it out loud, whisper." } },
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
export const DAY_SIGNS = { yours: "Now your day", another: "Another day", send: "Send this day to somebody", whole: "The whole ride", home: "Home", copied: "Copied. Now paste it.", shared: "Sent.", kept: "Not sent. It keeps." } as const;
