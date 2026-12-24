// Every word about a day somebody typed. The lines are the same whatever the day, so that they can be recorded:
// what differs is on the notes, in numbers.
import type { Note } from "../story/notes.ts";
import type { Line } from "../story/script.ts";
import type { Stretch } from "../world/line.ts";
import { type AnyDay, daysSince, type Fact, FACTS, famousRide } from "./any-day.ts";

const say = (...texts: string[]): Line[] => texts.map((text) => ["gm9", text]);

/** What is said, one of each by turns. Everything in `facts` is only said of days it is true of: see scripts/pack-days.ts. */
export const DAY_LINES = {
  arrives: say("There it is. One day, about lunchtime. Eight boxes of it.", "Here's your day. The middle of it, anyway. Eight boxes, all in a row."),
  /** Sunday first, as the calendar of the computer has it. */
  weekdays: say(
    "A Sunday. The notebook doesn't have those. It carries on.",
    "A Monday. People did them even then.",
    "It was a Tuesday. Nobody writes songs about those.",
    "A Wednesday. The middle shelf of the week.",
    "It was a Thursday. Nearly something.",
    "A Friday. You can hear them looking at the clock.",
    "A Saturday. The banks were shut. This wasn't.",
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
    pileUp: say("Mind the yellow signs. A lot of it didn't work, that day. They paid for the trying.", "Plenty of these went wrong. Nobody was hurt. It just went \"no\", and kept the fare."),
    newMachines: say("Somebody's been busy. There's new machines all over the place. Nobody's checked them. They look so hopeful.", "Lots of new machines today. Everybody thinks theirs is the one. I used to have a bread maker."),
    newPictures: say("They were making pictures that day. More than a hundred, over lunch. You can have a look for free. Don't tell them.", "New pictures, straight off the press. Some of them are frogs, I expect. It's usually frogs."),
    blobs: say("The whales are full of notes from the cheaper railways. In eighteen days they get thrown out. Whales never mind.", "Plenty of whales about. They're post, really. Don't feed them."),
    steady: say("Half full, on the dot. When it's fuller than that, the fare goes up until somebody goes home. It's quite rude, but it works.", "Add them all up, and it's half full. That's on purpose. Somebody thought about it. I know. I was surprised."),
  } satisfies Record<Fact, Line[]>,
  /** When there is nothing more to say about a day than that it was one. */
  plain: say(
    "Nothing special about today. That's what everybody in here thought, too. And then they went and did all this.",
    "I couldn't tell you what the weather was. But I can tell you who paid whom. Funny, what gets kept.",
    "Somebody in one of these was in a good mood. You can't see it. I just think somebody was.",
    "It wasn't in the papers, this. It's only in here.",
    "Somebody did one of these on their lunch break, with a sandwich in the other hand. I can't prove that.",
  ),
  leaves: say("And that's lunch. A small day. They're mostly small days. It's all still written down.", "There. That was somebody's day, that. It's still here. You can come back.", "That's it. Nobody can rub it out, you know. Not even the boring ones."),
  /** Where there is a real ride about it. */
  leavesFamous: say("Something happened on this day. There's a whole ride about it. One of the signs at the end goes there."),
  /** At the end, once the date is lit. */
  signs: say("One of those signs gives you a link with this day in it. It'd make somebody a nice present. It's lighter than a cake."),
};

const number = (value: number) => (value >= 1000 ? Math.round(value) : value).toLocaleString("en-US", { maximumSignificantDigits: value < 1 ? 2 : 6, maximumFractionDigits: 6 });
/** Gas that the simplest thing takes: sending somebody ether. */
const GAS_TO_SEND = 21_000;

/** What the child counted. */
export function notesFor({ counted, level }: AnyDay): { hall: number; note: Note }[] {
  const { sinceYesterday, pace, fee, sent } = counted;
  const did = level.transactions;
  const every = `One every ${pace.toFixed(pace < 100 ? 1 : 0)} seconds.`;
  return [
    { hall: 1, note: did === 0
      ? { color: "yellow", title: "0 THINGS", text: "Nobody did anything in these eight boxes. I checked behind them." }
      : { color: "yellow", title: `${number(did)} ${did === 1 ? "THING" : "THINGS"}`, text: "That's how many things people did in these eight boxes. I counted. Then I had a biscuit." } },
    { hall: 3, note: sinceYesterday
      ? { color: "green", title: `${number(sinceYesterday)} BOXES`, text: `That's how many came since lunch the day before. ${every} They don't stop for bedtime.` }
      : { color: "green", title: "HOW OFTEN", text: `${every} That's how often a new box came. They don't stop for bedtime.` } },
    { hall: 5, note: fee > 0
      ? { color: "pink", title: `${number((fee * GAS_TO_SEND) / 1e9)} ETH`, text: "What the ride cost if you wanted to send somebody money at lunch. It goes up when it's busy. Like taxis." }
      : { color: "pink", title: `${number(sent)} ETH`, text: "How much money went through these eight boxes. If you say it out loud, whisper." } },
  ];
}

/** Halls in which something is said. There are eight. */
const SAID_IN = { arrives: 0, first: 2, second: 4, leaves: 6 };

/** What GM-9 says on the way: how it was, and the one or two things that make it that day and not another. */
export function linesFor({ day, facts }: AnyDay): { hall: number; lines: Line[] }[] {
  const turn = daysSince(day);
  const oneOf = (lines: readonly Line[]) => lines[turn % lines.length]!;
  const calendar = DAY_LINES.holidays[day.slice(5)] ?? [DAY_LINES.weekdays[new Date(day).getUTCDay()]!];
  const special = [
    ...(DAY_LINES.changes[day] ?? []),
    // They stand in the order of how seldom they are.
    ...FACTS.filter((fact) => facts.includes(fact)).map((fact) => oneOf(DAY_LINES.facts[fact])),
  ];
  const [first = oneOf(DAY_LINES.plain), second = first === oneOf(DAY_LINES.plain) ? null : oneOf(DAY_LINES.plain)] = special;
  return [
    { hall: SAID_IN.arrives, lines: [oneOf(DAY_LINES.arrives), calendar[0]!] },
    { hall: SAID_IN.first, lines: [first] },
    ...(second ? [{ hall: SAID_IN.second, lines: [second] }] : []),
    { hall: SAID_IN.leaves, lines: [oneOf(famousRide(day) ? DAY_LINES.leavesFamous : DAY_LINES.leaves)] },
  ];
}

/** Which way the line goes: once round a bend, a little down, and up again. */
export const DAY_WAY: Stretch[] = [{ halls: 1, turn: 0, climb: 0 }, { halls: 2, turn: 35, climb: -2 }, { halls: 3, turn: -45, climb: 1 }, { halls: 2, turn: 0, climb: 0 }];

/** On the signs at the end of the line, and what they say once one was pressed. */
export const DAY_SIGNS = { send: "Send this day to somebody", whole: "The whole ride", home: "Home", copied: "Copied. Now paste it.", shared: "Sent.", kept: "Not sent. It keeps." } as const;
/** On the terminal. */
export const DAY_PAGE = {
  menu: "Any day at all",
  hint: "The day you were born into this",
  title: "WHICH DAY?",
  year: "Which year? Or type it: day, month, year.",
  month: "Which month?",
  day: "And which day?",
  tooEarly: "The railway opened on 30 July 2015. Before that it's just a hill.",
  tooLate: "That one hasn't been put on tape yet.",
  stuck: "The calendar is stuck. Check your connection, and try again.",
  noSuchDay: "The calendar hasn't got that one.",
} as const;
