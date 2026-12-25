// Turns the days that scripts/record-days.ts took into a file a month, and decides what is true of each.
import type { LevelBlock, LevelData, Target } from "../shared/types.ts";
import { packBlanket } from "./pack-blanket.ts";
import { DAY_ONE, dayAfter, daysSince, type Fact, FACTS, type PackedBlock, type PackedDay, type PackedMonth, packThing } from "../src/together/any-day.ts";

/** A day as it was taken. */
export interface DayTaken {
  day: string;
  noonBlock: number;
  /** Some hours round noon. */
  window: { blocks: number; seconds: number; empty: number; fullness: number; gasLimit: number; baseFee: number };
  /** Ether sent in the eight blocks. */
  sent: number;
  counts: Record<"failed" | "deploy" | "blob" | "token" | "nft" | "mint" | "swap" | "approval" | "kitty" | "stake" | "letter", number>;
  /** The contracts that were called most, and how often. */
  doors: [address: string, calls: number][];
  blocks: (Omit<LevelBlock, "targets"> & { targets: (Target & { at: number | null })[] })[];
  whale: LevelData["whale"];
}

/** A hall has eight places for things. */
const MOST_THINGS = 8;
/** Amounts too small for a child to read, sent mostly to be noticed. */
const DUST = /\de-\d+ /;
/** The first block with a base fee, and the first after which half full is ordinary. */
const LONDON = "2021-08-06";

/** Who may sign a block, and as what. The rest wrote something that nobody has read, so it isn't shown. */
const SIGNATURES: [RegExp, string][] = [
  [/^\W*(?:ppye[- ]*)?(?:.*\b)?ethermine/i, "Ethermine"],
  [/ethpool/i, "Ethpool"],
  [/sparkpool|^eth-pro-hz/i, "SparkPool"],
  [/七彩神仙鱼/, "七彩神仙鱼"],
  [/nanopool/i, "Nanopool"],
  [/dwarfpool/i, "DwarfPool"],
  [/ethfans/i, "EthFans"],
  [/hiveon/i, "Hiveon"],
  [/2miners/i, "2Miners"],
  [/poolin\.com/i, "Poolin"],
  [/beepool/i, "BeePool"],
  [/uupool/i, "UUPool"],
  [/panda_?pool/i, "PandaPool"],
  [/^geth|^gethgo/i, "Geth"],
  [/^parity/i, "Parity"],
  [/^nethermind/i, "Nethermind"],
  [/^besu/i, "Besu"],
  [/^erigon/i, "Erigon"],
  [/buildernet/i, "BuilderNet"],
  [/beaverbuild/i, "beaverbuild"],
  [/titan ?\(|titanbuilder/i, "Titan"],
  [/rsync/i, "rsync"],
  [/builder0x69/i, "builder0x69"],
  [/quasar\.win/i, "Quasar"],
  [/made on the moon by blocknative/i, "Made on the moon by Blocknative"],
  [/illuminate dmocra?tize dstribute|illuminate dmocrtz dstrib/i, "Illuminate Democratize Distribute"],
  [/flashbots/i, "Flashbots"],
  [/dao-?hard-?fork/i, "dao-hard-fork"],
];
export const SIGNED_AS: ReadonlySet<string> = new Set(["", ...SIGNATURES.map(([, name]) => name)]);
export const signatureOf = (graffiti: string): string => SIGNATURES.find(([pattern]) => pattern.test(graffiti))?.[1] ?? "";

/** Not swaps or pictures: the earliest of those left no mark that this looks for, so a first among the rest would be a lie. */
const FIRSTS = { failed: "firstFailed", deploy: "firstDeploy", token: "firstToken", approval: "firstApproval", kitty: "firstKitty", stake: "firstStake", letter: "firstLetter", blob: "firstBlob" } as const satisfies Partial<Record<keyof DayTaken["counts"], Fact>>;
const DAYS_IN_A_YEAR = 365;

function groupedBy(all: DayTaken[], nameOf: (day: string) => string): Map<string, DayTaken[]> {
  const groups = new Map<string, DayTaken[]>();
  for (const taken of all) {
    const name = nameOf(taken.day);
    groups.set(name, [...(groups.get(name) ?? []), taken]);
  }
  return groups;
}
const peopleIn = ({ blocks }: DayTaken) => blocks.reduce((sum, { transactions }) => sum + transactions, 0);

/** What is true of each day, among all of them. */
export function factsOf(all: DayTaken[]): Map<string, Fact[]> {
  const facts = new Map<string, Fact[]>(all.map(({ day }) => [day, []]));
  // "First" is only true if every day before it was looked at.
  const unbroken = all.filter(({ day }, index) => daysSince(day) === index);
  for (const [kind, fact] of Object.entries(FIRSTS) as [keyof typeof FIRSTS, Fact][]) {
    const first = unbroken.find(({ counts }) => counts[kind] > 0);
    if (first) facts.get(first.day)!.push(fact);
  }
  const years = groupedBy(all, (day) => day.slice(0, 4));
  for (const days of years.values()) {
    if (days.length < DAYS_IN_A_YEAR) continue;
    /** Two days that share a place haven't got it. */
    const most = (fact: Fact, score: (taken: DayTaken) => number) => {
      const best = Math.max(...days.map(score));
      const holders = days.filter((taken) => score(taken) === best);
      if (holders.length === 1) facts.get(holders[0]!.day)!.push(fact);
    };
    if (days.every(({ window }) => window.baseFee > 0)) {
      most("dearestOfYear", ({ window }) => window.baseFee);
      most("cheapestOfYear", ({ window }) => -window.baseFee);
    }
    most("busiestOfYear", peopleIn);
    most("quietestOfYear", (taken) => -peopleIn(taken));
  }
  for (const taken of all) {
    const { day, window, counts, doors } = taken;
    const people = peopleIn(taken);
    const busiest = doors[0]?.[1] ?? 0;
    const isTrue: Partial<Record<Fact, boolean>> = {
      kittens: counts.kitty >= 8,
      cats: counts.kitty > 0 && counts.kitty < 8,
      empty: people === 0,
      halfEmpty: people > 0 && window.empty / window.blocks > 1 / 3,
      slow: window.seconds / (window.blocks - 1) >= 18,
      crammed: day < LONDON && window.fullness >= 0.95,
      dear: window.baseFee >= 80,
      cheap: window.baseFee > 0 && window.baseFee < 1,
      oneDoor: people >= 100 && busiest / people >= 0.25,
      pileUp: people >= 100 && counts.failed / people >= 0.12,
      newMachines: counts.deploy >= 20,
      newPictures: counts.mint >= 100,
      blobs: counts.blob >= 12,
      steady: day > LONDON && Math.abs(window.fullness - 0.5) < 0.01,
    };
    facts.get(day)!.push(...FACTS.filter((fact) => isTrue[fact]));
  }
  return facts;
}

const rounded = (value: number, digits: number) => Number(value.toPrecision(digits));

function packDay(taken: DayTaken, before: DayTaken | undefined, facts: Fact[], signatures: string[]): PackedDay {
  const { noonBlock, window, sent, whale } = taken;
  let last = taken.blocks[0]!.time;
  const blocks = taken.blocks.map(({ hash, time, fullness, baseFee, graffiti, transactions, targets }): PackedBlock => {
    const signature = signatureOf(graffiti);
    if (!signatures.includes(signature)) signatures.push(signature);
    const later = time - last;
    last = time;
    // Wages are worked out from the block when it is unpacked.
    const things = targets.filter(({ kind, label }) => kind !== "reward" && !DUST.test(label)).slice(0, MOST_THINGS).map((target) => packThing(target, target.at!));
    return [hash.slice(2, 10), later, Math.round(fullness * 100), rounded(baseFee, 3), signatures.indexOf(signature), transactions, things.join("|")];
  });
  const whaleAt = whale && taken.blocks.flatMap(({ targets }) => targets).find(({ tx }) => tx === whale.tx)?.at;
  return [
    taken.blocks[0]!.number,
    taken.blocks[0]!.time,
    facts.map((fact) => FACTS.indexOf(fact)),
    [before ? noonBlock - before.noonBlock : 0, rounded(window.seconds / (window.blocks - 1), 3), rounded(window.baseFee, 3), rounded(sent, 3)],
    blocks,
    whale && whaleAt != null ? [whale.block, Math.round(whale.ether), whaleAt] : 0,
  ];
}

/** The files of all the months, by name. */
export function packDays(all: DayTaken[]): Map<string, string> {
  const facts = factsOf(all);
  const known = new Map(all.map((taken) => [taken.day, taken]));
  const files = new Map<string, string>();
  for (const [name, days] of groupedBy(all, (day) => day.slice(0, 7))) {
    const month: PackedMonth = { signatures: [""], days: {} };
    for (const taken of days) {
      // The first noon wasn't one: the railway opened in the afternoon.
      const yesterday = taken.day > dayAfter(1) ? known.get(dayAfter(daysSince(taken.day) - 1)) : undefined;
      month.days[taken.day.slice(8)] = packDay(taken, yesterday, facts.get(taken.day)!, month.signatures);
    }
    files.set(`${name}.json`, JSON.stringify(month));
  }
  const newest = all.at(-1);
  if (newest) {
    const firsts = Object.fromEntries(Object.values(FIRSTS).flatMap((fact) => all.filter(({ day }) => facts.get(day)!.includes(fact)).map(({ day }) => [fact, day])));
    files.set("calendar.json", JSON.stringify({ from: DAY_ONE, to: newest.day, firsts }));
    files.set("blanket.json", packBlanket(files));
  }
  return files;
}
