// The plot as a whole: how long it is, what is said twice, who is spoken of before anybody has met them, and what one takes home from each ride.
import { beforeAll, expect, test } from "vitest";
import { bookOf } from "../src/ride/hall-book.ts";
import { HIDDEN_GEMS } from "../src/story/hidden-gems.ts";
import type { Line } from "../src/story/script.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import { plot, type PlotLine, spokenIn, unplaced } from "./model/plot.ts";
import { evening, MEASURED, MOST_SECONDS } from "./model/shared-seconds.ts";
import { paperOnly } from "./paper-only.ts";
import { BOOKED } from "./shared/booked.ts";

let lines: PlotLine[] = [];
beforeAll(() => {
  paperOnly();
  lines = plot();
});

test("the evening is as long as it may be, and nobody makes it longer without saying so", () => {
  const { seconds, longer, unbooked } = evening(BOOKED, spokenIn(lines));
  // Its own line, so that whoever is over it reads who added what.
  expect(seconds, `Too long. Who made it longer:\n${longer.join("\n")}`).toBeLessThanOrEqual(MOST_SECONDS);
  // A recording is a few tenths longer or shorter than its letters say.
  expect(unbooked, "Seconds of speech that are in no file of test/shared/booked. If what was cut there was waiting and not words, its row says isWaiting: true").toBeLessThan(1);
});

test("the book knows when everything in the last two rooms is heard", () => {
  expect(unplaced()).toEqual([]);
});

/** A fault that is there today. It is let off as long as somebody says this, and not a day longer. */
interface LetOff {
  fault: string;
  asLongAs: string;
}
const letOff = (faults: readonly string[], known: readonly LetOff[], all: readonly PlotLine[]): string[] =>
  faults.filter((fault) => !known.some((one) => one.fault === fault && all.some(({ text }) => text === one.asLongAs)));

const wordsOf = (text: string): string[] => text.toLowerCase().replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(Boolean);
const RUN = 4;
/** Said again on purpose. The last two belong together: the last ride does what the first one did, and says twice that there is room for anybody. */
const ECHOES = ["hello this is the helpline", "it's probably nothing", "blockchain is probably nothing", "a notebook that nobody can", "hold the light on", "reads the whole notebook", "in the square hole", "the next box is"];
/** Every four words in a row that come twice, however often. */
function saidTwice(all: readonly PlotLine[]): string[] {
  const heard = new Set<string>();
  const twice = new Set<string>();
  for (const { text } of all) {
    const words = wordsOf(text);
    for (let i = 0; i + RUN <= words.length; i++) {
      const run = words.slice(i, i + RUN).join(" ");
      if (heard.has(run) && !ECHOES.some((echo) => echo.includes(run) || run.includes(echo))) twice.add(run);
      heard.add(run);
    }
  }
  return [...twice];
}

test("nothing is said twice in the same words, but for what is meant to be known again", () => {
  expect(letOff(saidTwice(lines), [
    { fault: "a fortune for a", asLongAs: "People paid a fortune for a picture. But can't anybody copy it?" },
    { fault: "fortune for a picture", asLongAs: "People paid a fortune for a picture. But can't anybody copy it?" },
    { fault: "this letter is sealed", asLongAs: "This letter is sealed. Will anybody find out whose it is?" },
    { fault: "can i help anybody", asLongAs: "This is the Helpline. I don't need your words any more. Can I help anybody?" },
  ], lines)).toEqual([]);
});

/** Everybody knows these before the game begins. */
const EVERYDAY = ["world", "whole world", "sun", "end", "same", "rest", "prices", "price", "lights", "next night", "radio", "money", "answer", "first", "handle until", "years", "story", "very first payment", "first payment", "electricity", "house", "gold label", "window"];
/** Where one meets what is spoken of with "the": in words that somebody has said, or in a picture. Plurals and "...'s" count as the thing itself. */
const INTRODUCED: Record<string, { said: string } | { seen: `${RideId} ${number}` } | "in the room"> = {
  telephone: "in the room", train: "in the room", door: "in the room", stove: "in the room", blanket: "in the room", "wooden machine": "in the room", lock: "in the room",
  helpline: { said: "This is the Helpline." },
  light: { said: "Look at something, and we stop." },
  "key to": { said: "your twelve secret words" }, words: { said: "your twelve secret words" }, "twelve words": { said: "your twelve secret words" },
  "new coins": { said: "Somebody makes new money" }, "dearest pizzas": { said: "buy two pizzas" }, coins: { said: "Somebody makes new money" },
  "square block": { seen: "genesis 5" }, "square hole": { seen: "genesis 5" }, box: { said: "Each box in here is one page." }, "next box": { said: "Each box in here is one page." },
  notebook: { said: "This is a blockchain: a notebook" }, "whole notebook": { said: "This is a blockchain: a notebook" }, boss: { said: "with no bank and no boss" },
  club: { said: "In 2016 a club said" }, jar: { said: "puts its money in one jar" }, rules: { seen: "dao 2" }, ball: { seen: "dao 4" }, trick: { seen: "dao 4" }, robbery: { said: "somebody took almost a third" },
  cat: { said: "cartoon cats" }, envelope: { seen: "kitties 4" },
  yam: { seen: "defi 5" }, lemons: { seen: "defi 5" }, machine: { said: "A machine sets the price." },
  picture: { said: "for a picture" }, stamp: { seen: "jpegs 5" }, game: { said: "in a computer game" },
  "big coin": { seen: "peg 5" }, "neighbour's lamp": { seen: "merge 1" }, battery: { seen: "merge 5" }, lamp: { seen: "merge 5" }, wheels: { said: "Hungry wheels" }, "new way": { said: "They changed how the notebook works" },
  ducks: { seen: "halt 2" }, "new shop": { seen: "halt 2" }, shop: { said: "This shop kept people's coins" }, "duck's string": { seen: "halt 6" },
  bank: { said: "a bank breaks" }, "shut bank": { seen: "weekend 1" }, "digital dollar": { said: "a coin falls with it" }, dollars: { said: "For every coin there's a real dollar" }, coin: { said: "For every coin there's a real dollar" },
  quiet: { said: "Hold the light on a thing" }, neighbour: { seen: "letters 1" }, curtain: { seen: "letters 2" }, letter: { seen: "letters 5" }, wire: { seen: "letters 5" }, receipt: { seen: "head 10" },
  shed: { seen: "locks 5" }, whistle: { seen: "locks 5" }, "telephone's plug": "in the room", plug: "in the room", halls: { said: "Somebody makes new money" },
  "lady with the jar": { seen: "peg 1" }, "man with the ticket": { seen: "halt 2" }, ticket: { seen: "halt 2" }, form: { said: "a very long form" },
};
/** Names, and who or what says them first. Days and months need nobody. */
const NAMES = ["GM-9", "Helpline", "Yam", "Yams", "Barbara", "Kevin", "Ines", "Tokyo", "Grandad"];
const DATES = /^(?:January|February|March|April|May|June|July|August|September|October|November|December|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|Spring)$/;

const orderOf = ({ ride, hall }: { ride: RideId; hall: number }): number => RIDES.indexOf(ride) * 100 + hall;
/** The first line in whose hall, or behind it, one is. */
function firstBeside(place: string, all: readonly PlotLine[]): number {
  const [ride, hall] = place.split(" ") as [RideId, string];
  return all.findIndex((line) => line.hall !== null && orderOf({ ride: line.ride, hall: line.hall }) >= orderOf({ ride, hall: Number(hall) }));
}
function spokenOfTooSoon(all: readonly PlotLine[]): { neverMet: string[]; tooSoon: string[]; strangers: string[] } {
  const wrong = { neverMet: new Set<string>(), tooSoon: new Set<string>(), strangers: new Set<string>() };
  for (const [i, { text }] of all.entries()) {
    for (const [, after] of text.matchAll(/\bthe ([\w' -]+)/gi)) {
      const words = after!.toLowerCase();
      const isOf = (thing: string) => new RegExp(`^${thing}(?:s|'s)?(?![\\w'])`).test(words);
      if (EVERYDAY.some(isOf)) continue;
      const thing = Object.keys(INTRODUCED).filter(isOf).sort((one, other) => other.length - one.length)[0];
      if (!thing) {
        wrong.neverMet.add(after!.split(" ").slice(0, 2).join(" "));
        continue;
      }
      const where = INTRODUCED[thing]!;
      const met = where === "in the room" ? 0 : "seen" in where ? firstBeside(where.seen, all) : all.findIndex(({ text: earlier }) => earlier.toLowerCase().includes(where.said.toLowerCase()));
      if (met < 0 || met > i) wrong.tooSoon.add(`the ${thing}: ${text}`);
    }
    for (const [, name] of text.matchAll(/(?<=[a-z,'] )([A-Z][\w-]+)/g)) if (!NAMES.includes(name!) && !DATES.test(name!)) wrong.strangers.add(name!);
  }
  return { neverMet: [...wrong.neverMet], tooSoon: [...wrong.tooSoon], strangers: [...wrong.strangers] };
}

test("nothing is spoken of as if it were known before it was met", () => {
  const { neverMet, tooSoon, strangers } = spokenOfTooSoon(lines);
  const BANK = "Friday, March 2023. The bank has broken, and the digital dollar falls.";
  expect({ neverMet, tooSoon: letOff(tooSoon, [
    { fault: `the bank: ${BANK}`, asLongAs: BANK },
    { fault: `the digital dollar: ${BANK}`, asLongAs: BANK },
    { fault: "the bank: Monday. The bank is open. The digital dollar is worth a dollar again.", asLongAs: BANK },
    { fault: "the digital dollar: Monday. The bank is open. The digital dollar is worth a dollar again.", asLongAs: BANK },
  ], lines), strangers }).toEqual({ neverMet: [], tooSoon: [], strangers: [] });
});

/**
 * Who is meant by he, she, it or they at the beginning of a sentence: a word of the line itself or of the two before it, or somebody whom one sees
 * in the hall in which it is said.
 */
const PRONOUNS: Record<string, { said: string } | { seen: string }> = {
  "They are the key": { said: "words" }, "They're still the dearest": { said: "pizzas" }, "It reads the whole": { said: "machine" }, "They really did.": { said: "vote" },
  "It has paid twice.": { said: "machine" }, "It's still writing": { said: "paid" }, "He only wants to send": { seen: "a duck with an envelope, in the queue of cats" },
  "He waits under a bucket": { seen: "a duck under a bucket" }, "He says he always": { seen: "the same duck, on a ladder" }, "He never asked.": { said: "dog" }, "He bought this land": { seen: "a duck on a square of lawn" },
  "She's saving": { seen: "a duck with a jar" }, "It was like that": { said: "coin" }, "She has just put": { said: "Barbara" }, "They really did that": { said: "wheels" },
  "They changed how": { seen: "ducks holding their breath round the switch" }, "It worked!": { seen: "the same ducks, cheering" }, "He has his duck back": { seen: "a duck at the counter" },
  "He has nothing to hide.": { seen: "a duck behind glass" }, "He'd still like": { said: "hide" }, "It has caught up": { said: "it" },
  "She pays with": { seen: "a duck with a loaf of bread" }, "It took years": { said: "digital dollar" }, "It says please wait": { said: "waiting" }, "It had read it all": { said: "It says" },
  "He doesn't read": { said: "robot" }, "It takes six people": { said: "wheel" }, "They've brought": { said: "all" }, "It wrote down": { said: "you" },
};
/** Whether there is anything to see where it is said. */
const isShown = ({ ride, hall }: PlotLine): boolean => bookOf(ride).some((entry) => entry.hall === hall && ["scene", "room", "street", "job"].includes(entry.kind));
function whoIsMeant(all: readonly PlotLine[]): { nobodySays: string[]; nobodyThere: string[] } {
  const wrong = { nobodySays: [] as string[], nobodyThere: [] as string[] };
  for (const [i, line] of all.entries()) {
    let before = all.slice(Math.max(0, i - 2), i).map(({ text }) => text).join(" ");
    for (const sentence of line.text.split(/(?<=[.?!:])\s+/)) {
      // What GM-9 always says means everything and nothing.
      if (/^(?:He|She|It|They)\b/.test(sentence) && sentence !== "It's probably nothing.") {
        const who = Object.entries(PRONOUNS).find(([start]) => sentence.startsWith(start))?.[1];
        if (!who) wrong.nobodySays.push(sentence);
        else if ("said" in who ? !before.toLowerCase().includes(who.said.toLowerCase()) : !isShown(line)) wrong.nobodyThere.push(sentence);
      }
      before += ` ${sentence}`;
    }
  }
  return wrong;
}

test("whoever is called he, she, it or they was just named, or stands there", () => {
  expect(whoIsMeant(lines)).toEqual({ nobodySays: [], nobodyThere: [] });
});

/** What one can take home from each ride, and in which hall it is said beside a scene or a job, or which tag says it. */
const HABITS: Partial<Record<RideId, { habit: string; says: RegExp } | { habit: string; tag: string }>> = {
  genesis: { habit: "What is sent stays sent.", says: /Now it stays in there/ },
  dao: { habit: "A machine does what its rules say, so read them.", says: /pays first, and writes it down later/ },
  kitties: { habit: "A busy day costs more. Pay it, or wait.", says: /You paid more than the cat/ },
  defi: { habit: "A price that jumps up jumps down.", says: /Now they went up\. He says he always knew it/ },
  jpegs: { habit: "A signature can take everything.", says: /If you sign, he takes everything/ },
  peg: { habit: "Ask what holds a promise up.", says: /What holds it up\?/ },
  merge: { habit: "When the notebook changes, you have to do nothing.", tag: "Swap your old coins now!" },
  halt: { habit: "Keep your own.", says: /If somebody else keeps your duck, you only have a string/ },
  weekend: { habit: "A coin is as safe as what is behind it.", says: /For every coin there's a real dollar/ },
  letters: { habit: "Everybody can read it.", says: /The neighbour reads what you earn/ },
  head: { habit: "Read the receipt.", says: /doesn't read the receipt either/ },
  locks: { habit: "Nobody who helps you needs your twelve words.", says: /Nobody who helps you needs your twelve words/ },
};
/** There until the tag for merge is written, which puts its own right. */
const OLD_TAG_OF_MERGE = "From two chains, now one";
function withoutAHabit(all: readonly PlotLine[], tags: string): string[] {
  return RIDES.filter((ride) => ride !== "morning").filter((ride) => {
    const shown = HABITS[ride];
    if (!shown) return true;
    if ("tag" in shown) return !tags.includes(shown.tag) && !tags.includes(OLD_TAG_OF_MERGE);
    return !all.some((line) => line.ride === ride && !line.isAside && shown.says.test(line.text) && isShown(line));
  });
}

test("every ride shows one thing that keeps somebody's money safe", () => {
  expect(withoutAHabit(lines, JSON.stringify(HIDDEN_GEMS))).toEqual([]);
});

test("the book sees what is wrong, and leaves alone what is not", () => {
  /** The plot, with one more line said at the end of the first ride. */
  const withLine = ([who, text]: Line): PlotLine[] => lines.toSpliced(lines.findIndex(({ ride }) => ride === "dao"), 0, { place: "ride", ride: "genesis", hall: 7, who, text, seconds: 3, isAside: false });
  const over = (adds: number) => evening({ somebody: { seconds: [{ where: "peg", adds, why: "a song" }] } }, spokenIn(lines)).seconds > MOST_SECONDS;
  /** Somebody has cut nine seconds, and somebody else says three more without booking them. */
  const behindACut = (cut: { isWaiting?: true }, spoken: number) => Math.round(evening({ somebody: { seconds: [{ where: "peg", adds: -9, why: "shorter", ...cut }] } }, MEASURED.spoken + spoken).unbooked);
  const more = <T>(rule: (all: readonly PlotLine[]) => T, text: string, count: (found: T) => number): number => count(rule(withLine(["gm9", text]))) - count(rule(lines));
  const metTooSoon = ({ neverMet, tooSoon, strangers }: ReturnType<typeof spokenOfTooSoon>) => neverMet.length + tooSoon.length + strangers.length;
  const meant = ({ nobodySays, nobodyThere }: ReturnType<typeof whoIsMeant>) => nobodySays.length + nobodyThere.length;
  expect({
    aMinuteMore: over(60), aSecondMore: over(1.2), almostNothing: over(0.3), aMinuteLess: over(-60),
    // A line of three seconds that is in no file, and one that is.
    unbooked: evening({}, MEASURED.spoken + 3).unbooked, booked: evening({ somebody: { seconds: [{ where: "peg", adds: 3, why: "a song" }] } }, MEASURED.spoken + 3).unbooked,
    behindShorterWords: behindACut({}, -9 + 3), behindLessWaiting: behindACut({ isWaiting: true }, 3), onlyLessWaiting: behindACut({ isWaiting: true }, 0),
    fourAgain: more(saidTwice, "Somebody makes new money again.", (runs) => runs.length), threeAgain: more(saidTwice, "Somebody makes new coins.", (runs) => runs.length),
    lemons: more(spokenOfTooSoon, "Look at the lemons.", metTooSoon), dragon: more(spokenOfTooSoon, "Look at the dragon, says Bob.", metTooSoon), box: more(spokenOfTooSoon, "Look at the box.", metTooSoon),
    he: more(whoIsMeant, "He never asked.", meant), she: more(whoIsMeant, "She sings.", meant),
    noReceipt: withoutAHabit(lines.filter(({ text }) => !text.includes("receipt")), OLD_TAG_OF_MERGE),
    noTag: withoutAHabit(lines, ""),
  }).toEqual({
    aMinuteMore: true, aSecondMore: true, almostNothing: false, aMinuteLess: false, unbooked: 3, booked: 0, behindShorterWords: 3, behindLessWaiting: 3, onlyLessWaiting: 0, fourAgain: 1, threeAgain: 0,
    lemons: 1, dragon: 2, box: 0, he: 1, she: 1, noReceipt: ["head"], noTag: ["merge"],
  });
});
