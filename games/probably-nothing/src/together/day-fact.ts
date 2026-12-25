// The one thing worth telling somebody about a day: under the date at the end of its line, and in the text that goes with a link to it.
import { type AnyDay, type Fact, HARD_DAYS, type Hardship } from "./any-day.ts";

/** What happened, on days that a great many people remember for something bad. Nobody is named, and nothing is funny. */
const HARD: Record<Hardship, string> = {
  world: "A hard day for a great many people, all over the world.",
  theft: "A great deal of money was stolen. The people who lost it had done nothing wrong.",
  accident: "By accident, a lot of people's money got locked in for good.",
  fall: "Prices fell very fast, and many people lost their savings.",
  dollar: "A coin that was meant to stay worth one dollar didn't. Many people lost their savings.",
  shut: "A company that looked after people's money stopped giving it back.",
  bank: "A bank had shut. People had to wait all weekend to hear about their money.",
};
/** Days on which the rules changed, from the history on ethereum.org, and what two of the real rides are about. */
const HAPPENED: Record<string, string> = {
  "2015-07-30": "The railway's very first day. All eight boxes were empty.",
  "2015-08-07": "The first day that anybody could send anything.",
  "2016-03-14": "The day they took down the sign that said it might not work.",
  "2016-07-20": "The day most people agreed to undo a robbery.",
  "2017-10-16": "The day the pay for making a box fell from 5 ETH to 3.",
  "2017-12-05": "So many cartoon kittens were being born that everybody else had to queue.",
  "2019-02-28": "The day the pay for making a box fell from 3 ETH to 2.",
  "2019-12-08": "The day the rules changed, and the boxes never stopped.",
  "2020-12-01": "The day a second railway opened next door, to practise.",
  "2021-08-05": "The first day that part of every fare was burned, on purpose.",
  "2022-09-15": "The day they changed the engine while it was moving.",
  "2023-04-12": "The day the people who keep watch could have their deposits back.",
  "2024-03-13": "The first day of parcels that throw themselves away after 18 days.",
  "2025-05-07": "The day the rules changed, and nobody had to get off.",
  "2025-12-03": "The day the rules changed again, and the boxes kept coming.",
};
const FIRSTS: Partial<Record<Fact, string>> = {
  firstFailed: "thing to go wrong",
  firstDeploy: "new machine",
  firstToken: "made-up coin",
  firstApproval: "machine allowed to take somebody's coins",
  firstKitty: "cartoon kitten",
  firstStake: "promise to stay up and keep watch",
  firstLetter: "sealed letter",
  firstBlob: "parcel that throws itself away",
};

const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 });
const exactly = (count: number) => count.toLocaleString("en-US");
/** Gas that sending somebody ether takes. */
const GAS_TO_SEND = 21_000;
const fareIn = (fee: number) => `${number.format(Number(((fee * GAS_TO_SEND) / 1e9).toPrecision(2)))} ETH`;

/** ETH that somebody has to send in one go for it to be written on a board. */
const A_WHALE = 1000;
/** ETH through eight boxes that is more than on most days. */
const A_LOT = 2400;
const NEARLY_FULL = 0.9;
/** Fewer things than this in eight boxes, and they aren't squeezed. */
const A_CROWD = 500;

/** How long it took for all of them to come, in words. */
function timeFor(blocks: AnyDay["level"]["blocks"]): string {
  const seconds = ((blocks.at(-1)!.time - blocks[0]!.time) / (blocks.length - 1)) * blocks.length;
  return seconds < 95 ? `${Math.round(seconds / 10) * 10} seconds` : `${Math.round(seconds / 60)} minutes`;
}

/** The first of these that is true of a day, in the order of how seldom they are. */
export function bestFactOf({ day, facts, counted: { sent, fee }, level: { blocks, transactions, whale } }: AnyDay): string {
  const hard = HARD_DAYS[day];
  if (hard) return HARD[hard];
  if (HAPPENED[day]) return HAPPENED[day];
  const is = (fact: Fact) => facts.includes(fact);
  const year = day.slice(0, 4);
  const first = facts.find((fact) => FIRSTS[fact]);
  if (first) return `The first ${FIRSTS[first]} of any lunchtime on the tape.`;
  if (is("dearestOfYear")) return `The dearest lunchtime of all ${year}. Sending money cost ${fareIn(fee)}.`;
  if (is("cheapestOfYear")) return `The cheapest lunchtime of all ${year}. Sending money cost next to nothing.`;
  if (is("busiestOfYear")) return `The busiest lunchtime of all ${year}: ${exactly(transactions)} things in eight boxes.`;
  if (transactions === 0) return "Eight boxes went out with nothing in them. They went anyway.";
  if (is("quietestOfYear")) return `The quietest lunchtime of all ${year}. You could hear the wheels.`;
  if (whale && whale.ether >= A_WHALE) return `Somebody sent ${number.format(whale.ether)} ETH, all in one go. That's money.`;
  if (is("kittens")) return "A whole litter of cartoon kittens was born at lunchtime.";
  if (is("newMachines")) return "At least 20 new machines were built over lunch.";
  if (is("pileUp")) return "More than 1 in 10 things went wrong at lunch. They had to pay all the same.";
  if (is("oneDoor")) return "1 in every 4 things at lunch, or more, went to the very same machine.";
  const time = timeFor(blocks);
  if (is("newPictures")) return `At least 100 new pictures were made in about ${time}.`;
  if (sent >= A_LOT) return `${number.format(sent)} ETH went by in about ${time}. That's money.`;
  if (is("cats")) return "A cartoon kitten was born at lunchtime.";
  if (is("crammed") && transactions >= A_CROWD && blocks.reduce((sum, { fullness }) => sum + fullness, 0) / blocks.length >= NEARLY_FULL) return `${exactly(transactions)} things were squeezed into eight boxes. The lids only just shut.`;
  if (is("halfEmpty")) return "Around lunch, more than 1 box in 3 went out empty. They went anyway.";
  return transactions === 1 ? `Somebody did one thing in about ${time}. It's still written down.` : `People did ${exactly(transactions)} things in about ${time}. It's all still written down.`;
}
