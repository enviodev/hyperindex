// The question in today's box: chosen by the date alone, so that everybody in the world has the same one, and
// answered from the days on the tape. Nothing here asks anybody anything, and no answer is written down.
import { Random } from "../engine/math.ts";
import { type AnyDay, type Calendar, dayAfter, daysSince, type Fact, inWords, loadCalendar, loadDay, signsFor, wagesFor, wasHard } from "./any-day.ts";

export const GOES = 3;
export interface Choice {
  /** What is written on the block. */
  word: string;
  picture?: ToldApart;
  /** What the machine says when that was wrong. It may help, and never tells. */
  hint: string;
}
/** What a kind of thing looks like on a block. */
export type ToldApart = "home-made-coin" | "new-robot" | "allow" | "cats" | "deposit-box" | "posted" | "parcel";
export interface TodaysQuestion {
  /** The day whose box it is, such as 2026-12-25. */
  today: string;
  shape: ShapeId;
  /** Above the question: the day it is about. */
  about: string;
  ask: string;
  /** Four of them, and only one is right. */
  choices: readonly Choice[];
  right: number;
  /** What the wheels stop at. */
  number: number;
  /** Things that people did in the eight boxes the machine reads for it. They fall into the jar. */
  things: number;
  /** One sentence, once it is over: what is true, and why it matters. */
  truth: string;
}

/** The tape, as far as a question needs it. */
export interface Tape {
  calendar: Calendar;
  day(day: string): Promise<AnyDay | null>;
}
export function openTape(folder?: string): Promise<Tape> {
  const days = new Map<string, Promise<AnyDay | null>>();
  return loadCalendar(folder).then((calendar) => ({
    calendar,
    day: (day) => {
      const known = days.get(day) ?? loadDay(day, folder);
      days.set(day, known);
      return known;
    },
  }));
}

type Asked = Pick<TodaysQuestion, "ask" | "choices" | "right" | "number" | "truth"> & { /** Where it isn't about one day alone. */ about?: string };
interface Found {
  /** The same day of the year as today, in a year that is over. */
  day: AnyDay;
  /** That day of the year in every year there is, the oldest first. Days that were hard for people aren't among them. */
  years(): Promise<AnyDay[]>;
  firsts: Calendar["firsts"];
  random: Random;
}
/** Null where the day has nothing to ask about in this way. */
type Shape = (found: Found) => Asked | null | Promise<Asked | null>;

// ---- What shapes are made of ----

const exactly = (count: number) => count.toLocaleString("en-US");
const yearOf = ({ day }: AnyDay) => Number(day.slice(0, 4));
/** The base fee has only been there since. After it, boxes are meant to be half full, and before it, they were filled up. */
const FARES_CHANGED = "2021-08-05";
/** Since then boxes have left by the clock. */
const CLOCK_STARTED = "2022-09-15";
const secondsFor = ({ level: { blocks } }: AnyDay) => Math.max(1, Math.round((((blocks.at(-1)!.time - blocks[0]!.time) / (blocks.length - 1)) * blocks.length) / 10) * 10);

/** Choices from the smallest to the biggest: whoever was wrong is told which way to go. */
function inOrder(words: readonly string[], right: number, { more, less }: { more: string; less: string }): Pick<Asked, "choices" | "right"> {
  return { choices: words.map((word, i) => ({ word, hint: i < right ? more : less })), right };
}
const NUMBERS = { more: "More than that.", less: "Not that many." };
/** About as many, and ten times as many or a tenth: nobody has to know, only to have a feeling for it. */
function sizes(count: number, random: Random, write = exactly): Pick<Asked, "choices" | "right"> {
  const about = Number(count.toPrecision(2));
  const right = random.int(0, Math.min(3, Math.floor(Math.log10(about))));
  return inOrder([0, 1, 2, 3].map((i) => write(Math.round(about * 10 ** (i - right)))), right, NUMBERS);
}
/** Some of them, and always this one. They stay in the order they had. */
function someOf<T>(all: readonly T[], keep: T, count: number, random: Random): T[] {
  const others = all.filter((one) => one !== keep);
  while (others.length >= count) others.splice(random.int(0, others.length - 1), 1);
  return all.filter((one) => one === keep || others.includes(one));
}
/** The one of four years that has the most of something. */
async function yearWithMost({ years, random }: Found, most: (day: AnyDay) => number): Promise<{ choices: AnyDay[]; right: number } | null> {
  const all = (await years()).filter((one) => most(one) > 0);
  if (all.length < 4) return null;
  const choices = someOf(all, all[random.int(0, all.length - 1)]!, 4, random);
  const best = Math.max(...choices.map(most));
  const right = choices.findIndex((one) => most(one) === best);
  // Two that are the same can't both be the one.
  return choices.filter((one) => most(one) === best).length === 1 ? { choices, right } : null;
}

/** What can turn up in a box, and what to call the first of them. */
const KINDS = {
  firstDeploy: { word: "New machine", picture: "new-robot", one: "new machine" },
  firstToken: { word: "Made-up coin", picture: "home-made-coin", one: "made-up coin" },
  firstApproval: { word: "Permission", picture: "allow", one: "permission to take somebody's coins" },
  firstKitty: { word: "Cartoon kitten", picture: "cats", one: "cartoon kitten" },
  firstStake: { word: "Locked-up coins", picture: "deposit-box", one: "promise to keep watch" },
  firstLetter: { word: "Sealed letter", picture: "posted", one: "sealed letter" },
  firstBlob: { word: "Vanishing parcel", picture: "parcel", one: "parcel that throws itself away" },
} as const satisfies Partial<Record<Fact, { word: string; picture: ToldApart; one: string }>>;
/** Days that a kind stays away for, before it counts as not there yet. */
const LONG_BEFORE = 180;

// ---- The questions ----

/**
 * THIS IS WHERE QUESTIONS LIVE. To add one, write it below: a function that gets a day off the tape and gives back what
 * to ask, or null if there is nothing to ask about that day. Work everything out from what is on the tape, and write no
 * answer down. Somebody who knows nothing about any of this has to be able to guess, and to know a little more
 * afterwards. Then put its name at the end of one of the two rows in `TURNS`, and run test/todays-question.test.ts,
 * which asks it on every day of three years.
 */
const SHAPES = {
  boxesInADay({ day: { counted: { sinceYesterday } }, random }) {
    if (sinceYesterday === 0) return null;
    return { ask: "How many boxes set off in one whole day?", ...sizes(sinceYesterday, random), number: sinceYesterday, truth: `${exactly(sinceYesterday)} in a day, about one every ${Math.round(86_400 / sinceYesterday)} seconds, and there has never been a day without any.` };
  },
  async whichYear({ day, years, random }) {
    const { transactions } = day.level;
    const all = await years();
    // Only one of them may fit.
    const others = all.filter((other) => other.level.transactions !== transactions);
    if (others.length < 3) return null;
    const choices = someOf(all.filter((one) => one.day === day.day || others.includes(one)).map(yearOf), yearOf(day), 4, random);
    const things = transactions === 1 ? "1 thing" : `${exactly(transactions)} things`;
    return { about: signsFor(day.day)[0]!, ask: `Lunchtime. Eight boxes had ${things} in them. Which year was it?`, ...inOrder(choices.map(String), choices.indexOf(yearOf(day)), { more: "Later than that.", less: "Earlier than that." }), number: yearOf(day), truth: `It was ${yearOf(day)}, and anybody can still look up everything that was in those boxes, because no box is ever thrown away.` };
  },
  async dearestLunch(found) {
    const four = await yearWithMost(found, ({ counted: { fee } }) => fee);
    if (!four) return null;
    const { choices, right } = four;
    const dearest = choices[right]!;
    const cheapest = choices.reduce((least, one) => (one.counted.fee < least.counted.fee ? one : least));
    const times = Math.round(dearest.counted.fee / cheapest.counted.fee);
    if (times < 2) return null;
    return { about: signsFor(found.day.day)[0]!, ask: "The same lunch in four years. When did a seat cost the most?", choices: choices.map((one) => ({ word: String(yearOf(one)), hint: "It was cheaper then." })), right, number: yearOf(dearest), truth: `In ${yearOf(dearest)} a seat cost ${exactly(times)} times as much as in ${yearOf(cheapest)}: the more people want to go, the dearer it gets.` };
  },
  howFull({ day: { day, level: { blocks } } }) {
    const full = Math.round((blocks.reduce((sum, { fullness }) => sum + fullness, 0) / blocks.length) * 100);
    const words = ["Nearly empty", "A quarter full", "Half full", "Full to the lid"];
    const right = [0, 25, 50, 100].findIndex((mark) => Math.abs(full - mark) <= 9);
    if (right < 0 || full === 0) return null;
    const truth = day >= FARES_CHANGED ? `${full} out of 100, and that's on purpose: with room to spare, hardly anybody has to wait.` : right === 3 ? `${full} out of 100, and when no more fits in, whoever pays the most goes first.` : `${full} out of 100, because hardly anybody had heard of it yet.`;
    if (day < FARES_CHANGED && right > 0 && right < 3) return null;
    return { ask: "How full were the boxes at lunch?", ...inOrder(words, right, { more: "Fuller than that.", less: "Emptier than that." }), number: full, truth };
  },
  coinsAtLunch({ day, random }) {
    const sent = Math.round(day.counted.sent);
    if (sent < 10) return null;
    return { ask: "ETH is the railway's own coin. How many went by in eight boxes?", ...sizes(sent, random), number: sent, truth: `${exactly(sent)} ETH in about ${secondsFor(day)} seconds, and it would have been the same on a Sunday, or at night.` };
  },
  notThereYet({ day: { day }, firsts, random }) {
    const kinds = Object.keys(KINDS) as (keyof typeof KINDS)[];
    const later = kinds.filter((kind) => daysSince(firsts[kind]) - daysSince(day) >= LONG_BEFORE);
    const there = kinds.filter((kind) => firsts[kind] <= day);
    if (later.length === 0 || there.length < 3) return null;
    const kind = later[random.int(0, later.length - 1)]!;
    const choices = someOf([...someOf(there, there[random.int(0, there.length - 1)]!, 3, random), kind], kind, 4, random);
    // The newest is always last in the list, and that would tell.
    choices.splice(random.int(0, 3), 0, choices.pop()!);
    return { ask: "One of these hadn't turned up on our tape yet. Which one?", choices: choices.map((one) => ({ word: KINDS[one].word, picture: KINDS[one].picture, hint: "We had those already." })), right: choices.indexOf(kind), number: Number(firsts[kind].slice(0, 4)), truth: `Our first ${KINDS[kind].one} is from ${inWords(firsts[kind])}: people keep finding new things to put in a box.` };
  },
  boxNumber({ day: { level: { blocks: [first] } }, random }) {
    const { number } = first!;
    return { ask: "How many boxes had ever set off by then?", ...sizes(number, random), number, truth: `It was number ${exactly(number)}, and each box is tied to the one before, so nobody can slip one in later.` };
  },

  secondsApart({ day: { day, counted: { pace } }, random }) {
    const seconds = Math.round(pace);
    // Some of the first were quicker than anybody could say.
    if (seconds < 5) return null;
    const words = someOf(["1 second", `${seconds} seconds`, "3 minutes", "20 minutes", "1 hour", "1 day"], `${seconds} seconds`, 4, random);
    const truth = day > CLOCK_STARTED ? `About ${seconds} seconds, by the clock: each time somebody's name is drawn, and it's their turn to send one.` : `About ${seconds} seconds, but never quite: computers all over the world raced to guess a number, and the winner sent it.`;
    return { ask: "How long did it take for the next box to set off?", ...inOrder(words, words.indexOf(`${seconds} seconds`), { more: "Longer than that.", less: "Quicker than that." }), number: seconds, truth };
  },
  async busiestLunch(found) {
    const four = await yearWithMost(found, ({ level }) => level.transactions);
    if (!four) return null;
    const { choices, right } = four;
    const { transactions } = choices[right]!.level;
    return { about: signsFor(found.day.day)[0]!, ask: "The same lunch in four years. Which was the busiest?", choices: choices.map((one) => ({ word: String(yearOf(one)), hint: `Only ${exactly(one.level.transactions)} things that year.` })), right, number: transactions, truth: `${exactly(transactions)} things in eight boxes in ${yearOf(choices[right]!)}, and every computer that keeps a copy checked each of them.` };
  },
  thingsAtLunch({ day, random }) {
    const { transactions } = day.level;
    if (transactions < 10) return null;
    return { ask: "How many things did people do in eight boxes?", ...sizes(transactions, random), number: transactions, truth: `${exactly(transactions)} things in about ${secondsFor(day)} seconds, all in one order, so nobody can spend the same coin twice.` };
  },
  emptyBoxes({ day: { level: { blocks } }, random }) {
    const empty = blocks.filter(({ transactions }) => transactions === 0).length;
    if (empty === 0) return null;
    const words = someOf([0, 1, 2, 3, 4, 5, 6, 7, 8].filter((count) => count % 2 === empty % 2), empty, 4, random);
    return { ask: "Eight boxes set off. How many had nothing in them?", ...inOrder(words.map((count) => (count === 0 ? "None" : count === 8 ? "All 8" : String(count))), words.indexOf(empty), NUMBERS), number: empty, truth: `${empty} of 8 ${empty === 1 ? "was" : "were"} empty and went anyway, because every box makes the ones before it harder to change.` };
  },
  wages({ day: { day, level: { blocks: [first] } } }) {
    const paid = wagesFor(first!.number);
    if (paid === null || day >= CLOCK_STARTED) return null;
    const coins = [2, 3, 5, 50];
    return { ask: "ETH is the railway's own coin. How many did somebody get for making one box?", ...inOrder(coins.map((count) => `${count} ETH`), coins.indexOf(paid), NUMBERS), number: paid, truth: `${paid} ETH, brand new each time: that's how new coins come into the world, and the pay has got smaller since.` };
  },
  biggestSend({ day: { level: { whale } }, random }) {
    if (!whale) return null;
    return { ask: "ETH is the railway's own coin. How many did somebody send in one go?", ...sizes(whale.ether, random), number: whale.ether, truth: `${exactly(whale.ether)} ETH: everybody can see that it went, and nobody can see from a box who sent it, or why.` };
  },
  async timesDearer({ day, years, random }) {
    const all = (await years()).filter(({ counted: { fee } }) => fee > 0);
    const [dearest, cheapest] = [-1, 1].map((way) => all.toSorted((a, b) => way * (a.counted.fee - b.counted.fee))[0]);
    const times = dearest && cheapest ? Math.round(dearest.counted.fee / cheapest.counted.fee) : 0;
    if (times < 3) return null;
    return { about: signsFor(day.day)[0]!, ask: `A seat cost more in ${yearOf(dearest!)} than in ${yearOf(cheapest!)}. How many times as much?`, ...sizes(times, random, (count) => `${exactly(count)} times`), number: times, truth: `${exactly(times)} times as much: nobody sets the price, it goes up when boxes are crowded and down when they aren't.` };
  },
} satisfies Record<string, Shape>;
export type ShapeId = keyof typeof SHAPES;

/** One day the first row has its turn and the next day the second, so what is asked on two days running is never alike. */
export const TURNS: readonly [readonly ShapeId[], readonly ShapeId[]] = [
  ["boxesInADay", "whichYear", "howFull", "dearestLunch", "coinsAtLunch", "notThereYet", "boxNumber"],
  ["thingsAtLunch", "secondsApart", "busiestLunch", "wages", "emptyBoxes", "timesDearer", "biggestSend"],
];

/** The date where the clock is at zero: a new box comes for everybody at the same moment. */
export const todayFor = (now: Date): string => now.toISOString().slice(0, 10);

/** The question for a date. Null only if the tape has no earlier year for it. */
export async function questionFor(today: string, { calendar, day }: Tape): Promise<TodaysQuestion | null> {
  const [first, now] = [calendar.from, calendar.to].map((end) => Number(end.slice(0, 4))) as [number, number];
  const theirs = Number(today.slice(0, 4));
  const dates = Array.from({ length: Math.min(now, theirs - 1) - first + 1 }, (_, i) => `${first + i}${today.slice(4)}`).filter((date) => date >= calendar.from && date <= calendar.to && !wasHard(date) && dayAfter(daysSince(date)) === date);
  const years = async () => (await Promise.all(dates.map(day))).filter((one) => one !== null);
  const since = daysSince(today);
  const row = TURNS[since % 2 === 0 ? 0 : 1];
  const turn = Math.floor(since / 2);
  // A step further each time round, so that a shape doesn't keep its day of the week.
  const from = turn + Math.floor(turn / row.length);
  const start = new Random(`today ${today}`).int(0, dates.length - 1);
  // One that has to stand in is as far as can be from its own turn, before and after.
  const standIns = row.map((_, i) => i).sort((a, b) => Math.abs(a - row.length / 2) - Math.abs(b - row.length / 2)).filter((i) => i > 0);
  for (const i of [0, ...standIns]) {
    const shape = row[(from + i) % row.length]!;
    for (let j = 0; j < dates.length; j++) {
      const found = await day(dates[(start + j) % dates.length]!);
      if (!found) continue;
      const asked = await (SHAPES[shape] as Shape)({ day: found, years, firsts: calendar.firsts, random: new Random(`${today} ${shape}`) });
      if (asked) return { today, shape, about: inWords(found.day), things: found.level.transactions, ...asked };
    }
  }
  return null;
}
