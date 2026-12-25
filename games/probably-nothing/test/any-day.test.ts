import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { type DayTaken, packDays, SIGNED_AS, signatureOf } from "../scripts/pack-days.ts";
import type { Target } from "../shared/types.ts";
import { type AnyDay, dayAfter, dayFrom, daysSince, dressOf, famousRide, FACTS, linkToDay, nearestOnTape, packThing, type PackedMonth, unpackDay, wasHard } from "../src/together/any-day.ts";
import { DAY_LINES, linesFor, notesFor, textWithDay } from "../src/together/any-day-lines.ts";
import { bestFactOf } from "../src/together/day-fact.ts";
import { DayPicker } from "../src/together/any-day-picker.ts";

const HASH = `0x${"ab12cd34".repeat(8)}`;
const NONE = { failed: 0, deploy: 0, blob: 0, token: 0, nft: 0, mint: 0, swap: 0, approval: 0, kitty: 0, stake: 0, letter: 0 };
const thing = (kind: Target["kind"], label: string, at: number | null) => ({ kind, label, at, tx: `${HASH}${at}` });
const taken = (day: string, targets: ReturnType<typeof thing>[], changes: Partial<DayTaken> = {}): DayTaken => ({
  day, noonBlock: 1000 + daysSince(day) * 100, window: { blocks: 101, seconds: 1400, empty: 0, fullness: 0.4, gasLimit: 1, baseFee: 0 }, sent: 1.23456, counts: NONE, doors: [], whale: null,
  blocks: [{ number: 5_000_000, hash: HASH, time: 1_600_000_000, fullness: 0.456, baseFee: 0, graffiti: "BUY SCAMCOIN www.example.com", transactions: 50, logs: 3, targets }],
  ...changes,
});
const unpacked = (files: Map<string, string>, day: string): AnyDay => unpackDay(JSON.parse(files.get(`${day.slice(0, 7)}.json`)!) as PackedMonth, day)!;

test("only a day that the calendar has is read out of a link", () => {
  expect(["?day=2021-05-12", "?lamp=1&day=2015-07-29", "?day=2021-02-31", "?day=2021-5-12", "?day=<script>", "", "?day="].map(dayFrom)).toEqual(["2021-05-12", "2015-07-29", null, null, null, null, null]);
});

test("a day that isn't on the tape is answered with the one next to it that is, and with why", () => {
  expect(["2009-01-03", "2021-05-12", "2027-03-01"].map((day) => nearestOnTape(day, { from: "2015-07-30", to: "2026-12-23" }))).toEqual([{ day: "2015-07-30", miss: "tooEarly" }, { day: "2021-05-12", miss: null }, { day: "2026-12-23", miss: "tooLate" }]);
});

test("a link to a day has the day in it and nothing else about whoever sent it", () => {
  expect(linkToDay("https://toy.example/play/?ref=me#lamps", "2021-05-12")).toBe("https://toy.example/play/?day=2021-05-12");
});

test("whoever gets a link is told which day it is before they open it", () => {
  expect([textWithDay("2021-05-12", "A cartoon kitten was born at lunchtime."), textWithDay("2022-05-12", "Many people lost their savings.")]).toEqual([
    "12 May 2021, on a toy railway. A cartoon kitten was born at lunchtime. All of it really happened:",
    "12 May 2022. Many people lost their savings. It's all still written down:",
  ]);
});

test("a day comes off the tape as the halls it went on as, without what a stranger wrote", () => {
  const day = "2020-10-02";
  const files = packDays([
    taken("2020-10-01", []),
    taken(day, [
      thing("eth", "Sent 1.5 ETH", 0), thing("token", "Transfer 2,000 USDT", 1), thing("token", "Transfer of 0x1234…abcd", 2), thing("approval", "Approved unlimited DAI. To a stranger.", 3),
      thing("nft", "Sold on NFT 0x1234…abcd #7", 4), thing("kitty", "Birth of Kitty #2,651", 5), thing("failed", "Reverted. Gas paid in full", 6), thing("eth", "Sent 1.0e-9 ETH", 7),
    ]),
  ]);
  expect(unpacked(files, day)).toEqual({
    day, facts: [], counted: { sinceYesterday: 100, pace: 14, fee: 0, sent: 1.23 },
    level: {
      chapter: "dyor", chainId: 1, chainName: "Ethereum", source: "recorded", recordedAt: "2020-10-02T12:00:00Z", milliseconds: 0, transactions: 50, logs: 0, whale: null,
      blocks: [{
        number: 5_000_000, hash: "0xab12cd34", time: 1_600_000_000, fullness: 0.46, baseFee: 0, graffiti: "", transactions: 50, logs: 0,
        targets: [
          { kind: "eth", label: "Sent 1.5 ETH", tx: "5000000, number 1" },
          { kind: "token", label: "Transfer 2,000 USDT", tx: "5000000, number 2" },
          { kind: "token", label: "Transfer of 0x1234…abcd", tx: "5000000, number 3" },
          { kind: "approval", label: "Approved unlimited DAI. To a stranger.", tx: "5000000, number 4" },
          { kind: "nft", label: "Passed on NFT 0x1234…abcd #7", tx: "5000000, number 5" },
          { kind: "kitty", label: "Birth of Kitty #2,651", tx: "5000000, number 6" },
          { kind: "failed", label: "Reverted. Gas paid in full", tx: "5000000, number 7" },
        ],
      }],
    },
  });
});

test("a tag refuses every name that nobody has looked at", () => {
  const isRefused = ([kind, label]: [Target["kind"], string]) => {
    try {
      packThing({ kind, label }, 0);
      return false;
    } catch {
      return true;
    }
  };
  const strange: [Target["kind"], string][] = [["token", "Transfer 5 FREE-MONEY.example"], ["mint", "Minted Rude Word #1"], ["nft", "Sold on claim-now.example #2"], ["eth", "Sent hello ETH"], ["approval", "Approved ALL of claim now.example/x"], ["boat", "Anything"] as never];
  expect(strange.map(isRefused)).toEqual(strange.map(() => true));
});

test("a block is only signed by somebody on the list", () => {
  expect(["ethermine-eu1", "Illuminate Dmocratize Dstribute", "beaverbuild.org", "visit evil.example", "", "\u0000geth go1.5"].map(signatureOf)).toEqual(["Ethermine", "Illuminate Democratize Distribute", "beaverbuild", "", "", ""]);
});

test("a first is only a first while no day before it is missing", () => {
  const withOne = { counts: { ...NONE, deploy: 1 } };
  const factsWith = (days: DayTaken[], day: string) => unpacked(packDays(days), day).facts;
  expect([
    factsWith([taken(dayAfter(0), []), taken(dayAfter(1), [], withOne)], dayAfter(1)),
    factsWith([taken(dayAfter(0), [], withOne), taken(dayAfter(1), [], withOne)], dayAfter(1)),
    factsWith([taken(dayAfter(0), []), taken(dayAfter(2), [], withOne)], dayAfter(2)),
  ]).toEqual([["firstDeploy"], [], []]);
});

test("GM-9 says what day it was, the rarest thing about it, and goodbye", () => {
  const day = "2017-12-25";
  const { level } = unpacked(packDays([taken(day, [])]), day);
  const said = linesFor({ day, facts: ["steady", "firstKitty"], counted: { sinceYesterday: 0, pace: 14, fee: 0, sent: 1 }, level });
  const turn = daysSince(day);
  expect(said).toEqual([
    { hall: 0, lines: [DAY_LINES.arrives[turn % 2], DAY_LINES.holidays["12-25"]![0]] },
    { hall: 2, lines: [DAY_LINES.facts.firstKitty[0]] },
    { hall: 4, lines: [DAY_LINES.facts.steady[turn % 5]] },
    { hall: 6, lines: [DAY_LINES.leaves[turn % 3]] },
  ]);
});

const saidOn = (day: string, facts: AnyDay["facts"], changes = {}) => linesFor({ day, facts, counted: { sinceYesterday: 0, pace: 14, fee: 0, sent: 1 }, level: unpacked(packDays([taken(day, [])]), day).level }, changes);

test("on a day that was hard for a great many people there are no jokes, whatever its boxes had in them", () => {
  const { first, second, leaves } = DAY_LINES.hard;
  const gentle = [{ hall: 0, lines: [DAY_LINES.arrives[1]] }, { hall: 2, lines: first }, { hall: 4, lines: second }, { hall: 6, lines: leaves }];
  // The DAO, both days of Parity, the crash of May 2021, Terra, FTX and the seventh of October.
  const days = ["2016-06-17", "2017-07-19", "2017-11-06", "2021-05-19", "2022-05-12", "2022-11-11", "2023-10-07"];
  expect(days.map((day) => saidOn(day, ["cheapestOfYear", "newPictures"]))).toEqual(days.map(() => gentle));
});

test("nothing that can be said on any day claims to know what kind of day it was", () => {
  const { plain, arrives, leaves, weekdays } = DAY_LINES;
  const claims = /papers|special|small day|boring|dull|nothing happened|ordinary|good day|quiet day/i;
  expect([...plain, ...arrives, ...leaves, ...weekdays].filter(([, text]) => claims.test(text))).toEqual([]);
});

test("the first day of all opens in the afternoon, and somebody new is taught the lamp instead of the weekday", () => {
  const { firstOfAll, changes, instead } = DAY_LINES;
  const lesson = DAY_LINES.lost[0]!;
  expect([saidOn("2015-07-30", []).map(({ lines }) => lines[0]), saidOn("2018-03-07", ["steady", "cheap"], { miss: "tooLate", lesson }).slice(0, -1)]).toEqual([
    [firstOfAll.arrives[0], changes["2015-07-30"]![0], expect.anything(), firstOfAll.leaves[0]],
    [{ hall: 0, lines: [instead.tooLate[0], lesson] }, { hall: 3, lines: [DAY_LINES.facts.cheap[daysSince("2018-03-07") % 2]] }],
  ]);
});

test("the notes count one thing as one thing, and give the fare once there is one", () => {
  const day = "2022-01-10";
  const { level } = unpacked(packDays([taken(day, [])]), day);
  const notes = notesFor({ day, facts: [], counted: { sinceYesterday: 6432, pace: 13.4, fee: 100, sent: 1 }, level: { ...level, transactions: 1 } });
  expect(notes.map(({ hall, note }) => [hall, note.title])).toEqual([[0, "DAY 2,357"], [1, "1 THING"], [3, "6,432 BOXES"], [5, "0.0021 ETH"]]);
});

test("a day can be pressed or typed, and one that isn't there is refused in words", () => {
  const chosen: string[] = [];
  const picker = new DayPicker({ last: "2026-12-23", hasKeys: true, onChosen: (day) => chosen.push(day) });
  const press = (label: string) => picker.cells.find((cell) => cell.label === label)!.press?.();
  const type = (keys: string) => {
    for (const key of keys) picker.key(key);
    return picker.problem;
  };
  for (const label of ["2015", "July", "29", "30"]) press(label);
  const problems = ["12052021", "3/5/2021", "31022021", "29072015", "24122026"].map(type);
  expect({ chosen, problems }).toEqual({
    chosen: ["2015-07-30", "2021-05-12", "2021-05-03"],
    problems: ["", "", "The calendar hasn't got that one.", "The railway opened on 30 July 2015. Before that it's just a hill.", "That one hasn't been put on tape yet."],
  });
});

test("every day on the tape has eight halls, nothing strange on a tag, and something to say", () => {
  const folder = new URL("../public/data/days/", import.meta.url);
  const calendar = JSON.parse(readFileSync(new URL("calendar.json", folder), "utf8")) as { from: string; to: string };
  const signatures = new Set<string>();
  const wrong: string[] = [];
  const days: string[] = [];
  let bytes = 0;
  for (const name of readdirSync(folder).filter((file) => /^\d/.test(file)).sort()) {
    const text = readFileSync(new URL(name, folder), "utf8");
    bytes += Buffer.byteLength(text);
    const month = JSON.parse(text) as PackedMonth;
    for (const signature of month.signatures) signatures.add(signature);
    for (const date of Object.keys(month.days).sort()) {
      const day = `${name.slice(0, 7)}-${date}`;
      const found = unpackDay(month, day)!;
      days.push(day);
      const isWhole = found.level.blocks.length === 8 && notesFor(found).length >= 4 && new Set(linesFor(found).flatMap(({ lines }) => lines)).size === linesFor(found).flatMap(({ lines }) => lines).length && found.facts.every((fact) => FACTS.includes(fact)) && linesFor(found).length >= 3 && !!dressOf(day).look;
      const isPlain = found.level.blocks.every(({ targets }) => targets.every(({ label }) => !/https?:|www\.|\.(com|org|io|xyz|net)\b|undefined/i.test(label)));
      if (!isWhole || !isPlain || !found.level.blocks[0]!.time.toString().match(/^\d{10}$/) || new Date(found.level.blocks[0]!.time * 1e3).toISOString().slice(0, 10) !== day) wrong.push(day);
    }
  }
  expect({ wrong, days: days.length, last: days.at(-1), isSmall: bytes < 12e6, unread: [...signatures].filter((name) => !SIGNED_AS.has(name)), famous: days.filter(famousRide).length, hard: days.filter(wasHard).length }).toEqual({
    wrong: [], days: daysSince(calendar.to) + 1, last: calendar.to, isSmall: true, unread: [], famous: 10, hard: 32,
  });
});

/** Every day there is, off the tape. */
function* everyDay(): Generator<AnyDay> {
  const folder = new URL("../public/data/days/", import.meta.url);
  for (const name of readdirSync(folder).filter((file) => /^\d/.test(file)).sort()) {
    const month = JSON.parse(readFileSync(new URL(name, folder), "utf8")) as PackedMonth;
    for (const date of Object.keys(month.days).sort()) yield unpackDay(month, `${name.slice(0, 7)}-${date}`)!;
  }
}

test("under every date stands one thing that fits on the board, and on the hard days it is plain", () => {
  const wrong: string[] = [];
  const kinds = new Map<string, number>();
  const hard = new Set<string>();
  for (const found of everyDay()) {
    const fact = bestFactOf(found);
    const isHard = wasHard(found.day);
    if (isHard) hard.add(fact);
    if (!/^[A-Z0-9].{15,88}\.$/.test(fact) || /undefined|NaN|\b0 /.test(fact) || /[\u2014]/.test(fact) || !textWithDay(found.day, fact).includes(fact)) wrong.push(`${found.day} ${fact}`);
    const kind = isHard ? "hard" : fact.replace(/[\d.,]+/g, "#");
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  const days = [...kinds.values()].reduce((sum, count) => sum + count, 0);
  // No sentence is on more than a third of them, or two friends would compare theirs and find the same.
  const isMixed = [...kinds.values()].every((count) => count < days / 3);
  expect({ wrong, days, isMixed, hard: [...hard].sort() }).toEqual({
    wrong: [], days: daysSince((JSON.parse(readFileSync(new URL("../public/data/days/calendar.json", import.meta.url), "utf8")) as { to: string }).to) + 1, isMixed: true,
    hard: [
      "A bank had shut. People had to wait all weekend to hear about their money.",
      "A coin that was meant to stay worth one dollar didn't. Many people lost their savings.",
      "A company that looked after people's money stopped giving it back.",
      "A great deal of money was stolen. The people who lost it had done nothing wrong.",
      "A hard day for a great many people, all over the world.",
      "By accident, a lot of people's money got locked in for good.",
      "Prices fell very fast, and many people lost their savings.",
    ],
  });
});
