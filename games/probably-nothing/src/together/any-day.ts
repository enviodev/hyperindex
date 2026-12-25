// One day of the real chain: eight blocks from about noon, out of `public/data/days`, as a very short ride.
import type { ChapterId } from "../../shared/chapters.ts";
import type { LevelBlock, LevelData, Target, TargetKind } from "../../shared/types.ts";
import type { RideId } from "./lamp-list.ts";

/** The day the railway opened. */
export const DAY_ONE = "2015-07-30";
const DAY_MILLISECONDS = 86_400_000;
/** Days since the first one. */
export const daysSince = (day: string): number => Math.round((Date.parse(day) - Date.parse(DAY_ONE)) / DAY_MILLISECONDS);
export const dayAfter = (days: number): string => new Date(Date.parse(DAY_ONE) + days * DAY_MILLISECONDS).toISOString().slice(0, 10);

/** The day a link asks for, if the calendar has it. Whether it is on the tape is for `nearestOnTape` to say. */
export function dayFrom(search: string): string | null {
  const given = new URLSearchParams(search).get("day");
  if (!given || !/^\d{4}-\d{2}-\d{2}$/.test(given)) return null;
  const time = Date.parse(given);
  // 31 February would otherwise be some day in March.
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === given ? given : null;
}
export interface Calendar {
  from: string;
  to: string;
  /** The first day on which each of these was in a box. */
  firsts: Record<FirstFact, string>;
}
export type Miss = "tooEarly" | "tooLate";
/** A day that isn't there is answered with the one next to it that is, and never without a word. */
export const nearestOnTape = (asked: string, { from, to }: Pick<Calendar, "from" | "to">): { day: string; miss: Miss | null } => (asked < from ? { day: from, miss: "tooEarly" } : asked > to ? { day: to, miss: "tooLate" } : { day: asked, miss: null });
/** What a friend gets. Anything after the address of the page, such as a lamp, isn't about the day. */
export const linkToDay = (address: string, day: string): string => `${address.replace(/[?#].*$/, "")}?day=${day}`;

const DAY_AND_MONTH = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long" });
/** On two lines: "12 May" and "2021". */
export const signsFor = (day: string): string[] => [DAY_AND_MONTH.format(new Date(day)), day.slice(0, 4)];
export const inWords = (day: string): string => signsFor(day).join(" ");

/** The address follows whoever was sent a day: to one of their own, or to no day at all, so that opening the page again doesn't start over at somebody else's. */
export function moveAddress(day: string | null): void {
  const address = new URL(location.href);
  if (!address.searchParams.has("day")) return;
  if (day) address.searchParams.set("day", day);
  else address.searchParams.delete("day");
  try {
    history.replaceState(history.state, "", address);
  } catch {
    // A page in a sandbox may not touch its address.
  }
}
/** What the terminal says about it, and the front door. Here and not with the other words, because the front door is to stay light. */
export const DAY_PAGE = {
  menu: "Any day at all",
  hint: "The day you were born into this",
  title: "WHICH DAY?",
  year: "Which year?",
  /** After the year, where there is a keyboard. */
  orType: "Or type it: day, month, year.",
  month: "Which month?",
  day: "And which day?",
  tooEarly: "The railway opened on 30 July 2015. Before that it's just a hill.",
  tooLate: "That one hasn't been put on tape yet.",
  stuck: "The calendar is stuck. Check your connection, and try again.",
  noSuchDay: "The calendar hasn't got that one.",
} as const;

// ---- What is on the tape ----

/** What can be true of a day. Each has its words in any-day-lines.ts, and scripts/pack-days.ts decides which are. */
export const FACTS = [
  "firstFailed", "firstDeploy", "firstToken", "firstApproval", "firstKitty", "firstStake", "firstLetter", "firstBlob",
  "dearestOfYear", "cheapestOfYear", "busiestOfYear", "quietestOfYear",
  "kittens", "cats", "empty", "halfEmpty", "slow", "crammed", "dear", "cheap", "oneDoor", "pileUp", "newMachines", "newPictures", "blobs", "steady",
] as const;
export type Fact = (typeof FACTS)[number];
export type FirstFact = Extract<Fact, `first${string}`>;

/** Numbers of the day, for the notes beside the line. */
export interface Counted {
  /** Blocks since noon of the day before, or 0 if that isn't known. */
  sinceYesterday: number;
  /** Seconds from one block to the next, over some hours round noon. */
  pace: number;
  /** Their base fee in gwei, the middle one. 0 before there was any. */
  fee: number;
  /** Ether sent in the eight blocks. */
  sent: number;
}
/** [first block, its time, facts, [since yesterday, pace, fee, sent], blocks, whale]. Short, because there are thousands. */
export type PackedDay = [number, number, number[], [number, number, number, number], PackedBlock[], [block: number, ether: number, index: number] | 0];
/** [hash, seconds since the one before, % full, base fee, who signed it, transactions, things]. The hash is its first 8 digits: enough to recognise it. */
export type PackedBlock = [string, number, number, number, number, number, string];
export interface PackedMonth {
  signatures: string[];
  days: Record<string, PackedDay>;
}

/** The kinds of thing on this tape, by the letter that stands for them. */
const LETTERS = { e: "eth", t: "token", m: "mint", n: "nft", a: "approval", s: "swap", k: "kitty", d: "deploy", f: "failed", p: "stake", b: "blob", l: "letter" } as const satisfies Record<string, TargetKind>;
type Letter = keyof typeof LETTERS;
const letterOf = Object.fromEntries(Object.entries(LETTERS).map(([letter, kind]) => [kind, letter])) as Record<(typeof LETTERS)[Letter], Letter>;
const HEX = /0x([0-9a-f]{4})…([0-9a-f]{4})/;
/** Every label a thing can have. What isn't in here can't be on the tape, so nothing a stranger wrote gets through. */
const LABELS: Record<Letter, { words: RegExp; label(detail: string): string }> = {
  e: { words: /^Sent ([\d.,BM]+|a ridiculous number of|[\d.]+e-\d+) ETH$/, label: (amount) => `Sent ${amount} ETH` },
  t: { words: /^Transfer (?:of )?((?:[\d.,BM]+|a ridiculous number of|[\d.]+e-\d+) (?:USDT|USDC|DAI|WETH|WBTC|LINK|UNI|YAM|COMP|SNX|YFI|AMPL|APE|stETH|SHIB|PEPE|DAO|EOS)|0x[0-9a-f]{4}…[0-9a-f]{4})$/, label: (what) => (what.startsWith("0x") ? `Transfer of ${what}` : `Transfer ${what}`) },
  m: { words: /^Minted (.+)$/, label: (which) => `Minted ${which}` },
  n: { words: /^Sold on (.+)$/, label: (which) => `Passed on ${which}` },
  a: { words: /^Approved (unlimited [\w…]+)\. To a stranger\.$|^Approval on ([\w…]+)$|^Approved ALL of ([\w …]+)$/, label: (what) => (what.startsWith("unlimited ") ? `Approved ${what}. To a stranger.` : what.startsWith("ALL ") ? `Approved ALL of ${what.slice(4)}` : `Approval on ${what}`) },
  s: { words: /^Swap on Uniswap V([23])$/, label: (version) => `Swap on Uniswap V${version}` },
  k: { words: /^Birth of Kitty #([\d,]+)$/, label: (id) => `Birth of Kitty #${id}` },
  d: { words: /^Deployed (0x[0-9a-f]{4}…[0-9a-f]{4})\. Unaudited$/, label: (address) => `Deployed ${address}. Unaudited` },
  f: { words: /^Reverted\. Gas paid in full$()/, label: () => "Reverted. Gas paid in full" },
  // Later on it could be more than 32, or less, and could be had back.
  p: { words: /^Deposit 32 ETH, no refunds$()/, label: () => "A deposit, to help keep watch" },
  b: { words: /^Blob\. Expires in 18 days$()/, label: () => "Blob. Expires in 18 days" },
  l: { words: /^Sealed\. ([0-9a-f]*)…$/, label: (seal) => `Sealed. ${seal}…` },
};
const NAMED = /^(?:Otherdeed|Bored Ape|Mutant Ape|CryptoKitty|ENS name|Uniswap V3 position|NFT 0x[0-9a-f]{4}…[0-9a-f]{4}) #\d+…?$/;

/** A thing on the tape: its letter, where in its block it was, and what its label needs. Throws at words it doesn't know. */
export function packThing({ kind, label }: Pick<Target, "kind" | "label">, index: number): string {
  const letter = letterOf[kind as keyof typeof letterOf];
  const found = letter && LABELS[letter].words.exec(label);
  if (!found) throw new Error(`"${label}" is not something a tag may say.`);
  let detail = found.slice(1).find((part) => part !== undefined) ?? "";
  if (label.startsWith("Approved ALL of ")) detail = `ALL ${detail}`;
  if ((letter === "m" || letter === "n") && !NAMED.test(detail)) throw new Error(`"${label}" has a name that nobody has looked at.`);
  return `${letter}${index}${detail && ` ${detail.replace(HEX, "$1$2").replace(/^NFT /, "~")}`}`;
}
function unpackThing(packed: string, block: number): Target {
  const [, letter, index, detail = ""] = /^([a-z])(\d+)(?: (.*))?$/.exec(packed)!;
  const whole = detail.replace(/^~/, "NFT ").replace(/^((?:unlimited |ALL |NFT )?)([0-9a-f]{4})([0-9a-f]{4})(?= #|$)/, "$10x$2…$3");
  const { label } = LABELS[letter as Letter];
  // Not its hash: that would be most of the tape. A block and a place in it find it as well.
  return { kind: LETTERS[letter as Letter], label: label(letter === "l" ? detail : whole), tx: `${block}, number ${Number(index) + 1}` };
}

const MADE_BY_WORK_UNTIL = 15_537_394;
/** What Ethereum paid for making a block, before Byzantium, before Constantinople and after. Null once blocks were no longer made by work. */
export const wagesFor = (block: number): number | null => (block < 4_370_000 ? 5 : block < 7_280_000 ? 3 : block < MADE_BY_WORK_UNTIL ? 2 : null);

export interface AnyDay {
  day: string;
  facts: Fact[];
  counted: Counted;
  level: LevelData;
}
export function unpackDay(month: PackedMonth, day: string): AnyDay | null {
  const packed = month.days[day.slice(8)];
  if (!packed) return null;
  let [number, time] = packed;
  const [, , facts, [sinceYesterday, pace, fee, sent], packedBlocks, whale] = packed;
  const blocks = packedBlocks.map(([hash, later, percent, baseFee, signature, transactions, things]): LevelBlock => {
    time += later;
    const graffiti = month.signatures[signature]!;
    const targets = things ? things.split("|").map((thing) => unpackThing(thing, number)) : [];
    const wages = wagesFor(number);
    if (wages !== null && transactions < 40) targets.unshift({ kind: "reward", label: graffiti ? `Wages, ${wages} ETH. Signed "${graffiti}"` : `Wages for a box: ${wages} ETH`, tx: `${number}` });
    const block = { number, hash: `0x${hash}`, time, fullness: percent / 100, baseFee, graffiti, transactions, logs: 0, targets };
    number++;
    return block;
  });
  // In the first hall somebody is saying what day it is.
  const isMet = whale !== 0 && whale[0] > packed[0];
  return {
    day,
    facts: facts.map((fact) => FACTS[fact]!),
    counted: { sinceYesterday, pace, fee, sent },
    level: {
      chapter: "dyor", chainId: 1, chainName: "Ethereum", source: "recorded", recordedAt: `${day}T12:00:00Z`, milliseconds: 0,
      transactions: blocks.reduce((sum, { transactions }) => sum + transactions, 0), logs: 0, blocks,
      whale: isMet ? { block: whale[0], ether: whale[1], tx: `${whale[0]}, number ${whale[2] + 1}` } : null,
    },
  };
}

/** Null for a day after the last one recorded. */
export async function loadDay(day: string, folder = "./data/days"): Promise<AnyDay | null> {
  const response = await fetch(`${folder}/${day.slice(0, 7)}.json`);
  // A host may answer with its front page instead of saying that there is nothing.
  if (!response.ok || !response.headers.get("content-type")?.includes("json")) return null;
  return unpackDay((await response.json()) as PackedMonth, day);
}

/** The first and the last day on the tape. */
export async function loadCalendar(folder = "./data/days"): Promise<Calendar> {
  return (await fetch(`${folder}/calendar.json`)).json();
}

// ---- Which halls it is dressed as ----

/** The looks of the real rides, in the years when they happened, and the sun of one where it shines. */
const YEARS: { until: string; look: ChapterId; sun: ChapterId }[] = [
  { until: "2016-07-01", look: "genesis", sun: "genesis" },
  { until: "2017-06-01", look: "dao", sun: "genesis" },
  { until: "2018-06-01", look: "kitties", sun: "kitties" },
  { until: "2020-06-01", look: "dyor", sun: "dyor" },
  { until: "2021-08-05", look: "defi", sun: "kitties" },
  // Not the theatre that jpegs has: its curtains let too little sun in for a day that may be somebody's birthday.
  { until: "2022-09-15", look: "weekend", sun: "genesis" },
  { until: "2024-01-01", look: "merge", sun: "genesis" },
  { until: "9999", look: "head", sun: "genesis" },
];
export const dressOf = (day: string): { look: ChapterId; sun: ChapterId } => {
  const { look, sun } = YEARS.find(({ until }) => day < until)!;
  return { look, sun };
};

/** Days that a real ride is about. Where that would give the story away, there is none. */
const FAMOUS: Record<string, RideId> = {
  "2015-08-07": "genesis",
  "2016-07-20": "dao",
  "2017-12-05": "kitties",
  "2020-08-11": "defi",
  "2022-05-01": "jpegs",
  "2022-05-10": "peg",
  "2022-09-15": "merge",
  "2022-11-08": "halt",
  "2023-03-11": "weekend",
  "2023-07-10": "letters",
};
export const famousRide = (day: string): RideId | null => FAMOUS[day] ?? null;

/**
 * Days that were hard for a great many people, on this railway or outside it. Nobody jokes on those, and nothing cheerful
 * is said about them. The first list has what is known by its date around the world. It can't be complete, so no
 * other line may say that a day was small, dull or good.
 */
const HARD_FOR_THE_WORLD = ["2015-11-13", "2019-03-15", "2020-03-11", "2022-02-24", "2023-02-06", "2023-10-07"];
export type Hardship = "world" | "theft" | "accident" | "fall" | "dollar" | "shut" | "bank";
const HARD_ON_THE_RAILWAY: [Hardship, string[]][] = [
  // The DAO is emptied and the wallets of Parity are robbed. Then the largest thefts: Poly Network, Wormhole, Ronin, Nomad, Euler, WazirX, Bybit, Balancer, KelpDAO.
  ["theft", ["2016-06-17", "2017-07-19", "2021-08-10", "2022-02-02", "2022-03-23", "2022-08-01", "2023-03-13", "2024-07-18", "2025-02-21", "2025-11-03", "2026-04-18"]],
  // The wallets of Parity are frozen for good.
  ["accident", ["2017-11-06"]],
  // Prices fall within hours, and take people's savings with them.
  ["fall", ["2020-03-12", "2020-03-13", "2021-05-19", "2022-06-12", "2025-10-10"]],
  // Terra.
  ["dollar", ["2022-05-09", "2022-05-10", "2022-05-11", "2022-05-12", "2022-05-13"]],
  // Celsius and FTX.
  ["shut", ["2022-06-13", "2022-11-08", "2022-11-11"]],
  // The weekend of the bank.
  ["bank", ["2023-03-11"]],
];
/** Each of them, and what made it one. */
export const HARD_DAYS: Readonly<Record<string, Hardship>> = Object.fromEntries([["world", HARD_FOR_THE_WORLD] as const, ...HARD_ON_THE_RAILWAY].flatMap(([why, days]) => days.map((day) => [day, why])));
export const wasHard = (day: string): boolean => day in HARD_DAYS;
