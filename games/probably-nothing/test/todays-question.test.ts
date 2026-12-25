import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { type Calendar, dayAfter, daysSince, type PackedMonth, unpackDay, wasHard } from "../src/together/any-day.ts";
import { questionFor, type Tape, type TodaysQuestion, TURNS } from "../src/together/todays-question.ts";

const FOLDER = new URL("../public/data/days/", import.meta.url);
const read = <T>(name: string) => JSON.parse(readFileSync(new URL(name, FOLDER), "utf8")) as T;
const months = new Map<string, PackedMonth>();
const asked = new Set<string>();
const tape: Tape = {
  calendar: read<Calendar>("calendar.json"),
  day: (day) => {
    asked.add(day);
    const name = `${day.slice(0, 7)}.json`;
    if (!months.has(name)) months.set(name, read<PackedMonth>(name));
    return Promise.resolve(unpackDay(months.get(name)!, day));
  },
};
/** Three years, with a 29 February among them. */
const FROM = "2026-07-30";
const DAYS = 1100;
const all: { today: string; question: TodaysQuestion | null }[] = [];
for (let i = 0; i < DAYS; i++) {
  const today = dayAfter(daysSince(FROM) + i);
  all.push({ today, question: await questionFor(today, tape) });
}

/** What the tape says to a question, worked out here a second time and from its words alone: which choice, and what the wheels have to stop at. */
async function answerFromTape({ shape, today, about, ask, choices }: TodaysQuestion): Promise<{ right: string; number: number }> {
  const on = async (year: string) => (await tape.day(`${year}${today.slice(4)}`))!;
  const nearest = (count: number) => choices.toSorted((a, b) => Math.abs(Math.log(Number.parseInt(a.word.replaceAll(",", ""), 10) / count)) - Math.abs(Math.log(Number.parseInt(b.word.replaceAll(",", ""), 10) / count)))[0]!.word;
  const most = async (score: (day: Awaited<ReturnType<typeof on>>) => number) => {
    const scored = await Promise.all(choices.map(async ({ word }) => ({ word, score: score(await on(word)) })));
    return scored.toSorted((a, b) => b.score - a.score)[0]!;
  };
  if (shape === "dearestLunch") {
    const { word } = await most(({ counted }) => counted.fee);
    return { right: word, number: Number(word) };
  }
  if (shape === "busiestLunch") {
    const { word, score } = await most(({ level }) => level.transactions);
    return { right: word, number: score };
  }
  if (shape === "whichYear") {
    const things = Number(/had ([\d,]+) things?/.exec(ask)![1]!.replaceAll(",", ""));
    const fitting = (await Promise.all(choices.map(async ({ word }) => ({ word, things: (await on(word)).level.transactions })))).filter((one) => one.things === things);
    return fitting.length === 1 ? { right: fitting[0]!.word, number: Number(fitting[0]!.word) } : { right: `${fitting.length} years`, number: 0 };
  }
  if (shape === "timesDearer") {
    const [dear, cheap] = await Promise.all([...ask.matchAll(/\b20\d\d\b/g)].map(([year]) => on(year)));
    const times = Math.round(dear!.counted.fee / cheap!.counted.fee);
    return { right: nearest(times), number: times };
  }
  const { counted, level } = await on(about.slice(-4));
  const { blocks } = level;
  const day = `${about.slice(-4)}${today.slice(4)}`;
  if (shape === "notThereYet") {
    const FACT = { "New machine": "firstDeploy", "Made-up coin": "firstToken", Permission: "firstApproval", "Cartoon kitten": "firstKitty", "Locked-up coins": "firstStake", "Sealed letter": "firstLetter", "Vanishing parcel": "firstBlob" } as const;
    const missing = choices.filter(({ word }) => tape.calendar.firsts[FACT[word as keyof typeof FACT]] > day);
    return missing.length === 1 ? { right: missing[0]!.word, number: Number(tape.calendar.firsts[FACT[missing[0]!.word as keyof typeof FACT]].slice(0, 4)) } : { right: `${missing.length} kinds`, number: 0 };
  }
  if (shape === "howFull") {
    const full = Math.round(blocks.reduce((sum, { fullness }) => sum + fullness, 0) * 12.5);
    return { right: full < 10 ? "Nearly empty" : full < 35 ? "A quarter full" : full < 60 ? "Half full" : "Full to the lid", number: full };
  }
  if (shape === "emptyBoxes") {
    const empty = blocks.filter(({ transactions }) => transactions === 0).length;
    return { right: empty === 8 ? "All 8" : String(empty), number: empty };
  }
  if (shape === "secondsApart") return { right: `${Math.round(counted.pace)} seconds`, number: Math.round(counted.pace) };
  if (shape === "wages") {
    const paid = day < "2017-10-17" ? 5 : day < "2019-03-01" ? 3 : 2;
    return { right: `${paid} ETH`, number: paid };
  }
  const number = { boxesInADay: counted.sinceYesterday, thingsAtLunch: level.transactions, coinsAtLunch: Math.round(counted.sent), boxNumber: blocks[0]!.number, biggestSend: level.whale?.ether ?? 0 }[shape];
  return { right: nearest(number), number };
}

test("every day of three years has one question, whose only right answer is what the tape says", async () => {
  const wrong: unknown[] = [];
  for (const { today, question } of all) {
    if (!question) {
      wrong.push([today, "no question"]);
      continue;
    }
    const { right, choices, number, today: its } = question;
    const fromTape = await answerFromTape(question);
    if (its !== today || choices.length !== 4 || new Set(choices.map(({ word }) => word)).size !== 4 || choices[right]?.word !== fromTape.right || number !== fromTape.number || !Number.isInteger(number) || number < 0) wrong.push([question, fromTape]);
  }
  expect(wrong).toEqual([]);
});

test("no two days running are alike, every shape has its turn, and all of it can be read", () => {
  const shapes = all.map(({ question }) => question!.shape);
  const words = all.flatMap(({ question }) => {
    const { ask, truth, choices } = question!;
    return [ask.length <= 80 && ask.endsWith("?"), truth.length <= 125 && truth.endsWith(".") && !/undefined|NaN|\. [A-Z]/.test(truth), choices.every(({ word, hint }) => word.length > 0 && word.length <= 16 && hint.length <= 30)];
  });
  expect({ alike: shapes.filter((shape, i) => shape === shapes[i + 1]), missing: TURNS.flat().filter((shape) => !shapes.includes(shape)), unreadable: words.filter((fits) => !fits) }).toEqual({ alike: [], missing: [], unreadable: [] });
});

test("nobody is asked for fun about a day that was hard for people, or about one that isn't over", () => {
  const newest = all.at(-1)!.today;
  expect({ hard: [...asked].filter(wasHard), early: [...asked].filter((day) => day >= newest) }).toEqual({ hard: [], early: [] });
});

test("everybody has the same question, whenever and however often they ask", async () => {
  const again = await Promise.all(all.slice(0, 40).map(({ today }) => questionFor(today, tape)));
  expect(again).toEqual(all.slice(0, 40).map(({ question }) => question));
});
