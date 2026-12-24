// Records eight blocks round about noon UTC of every day there has been, for `?day=2021-05-12`.
// First each day goes into `.cache/days`, so it can be stopped at any time and goes on where it was. Then they are packed
// into `public/data/days`, a file a month.
//
//   node scripts/record-days.ts              every day up to yesterday
//   node scripts/record-days.ts --every 32   only one day in 32, to see what it is like
//   node scripts/record-days.ts --pack       asks for nothing, and packs what is there
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { type DayTaken, packDays } from "./pack-days.ts";
import { DAY_ONE, dayAfter, daysSince } from "../src/together/any-day.ts";
import { type BlockRange, chainHeight, type RawBlock } from "../server/hypersync.ts";
import { buildLevel } from "../server/level.ts";

const ROOT = resolve(import.meta.dirname, "..");
const TAKEN = join(ROOT, ".cache", "days");
const PACKED = join(ROOT, "public", "data", "days");
const HALLS = 8;
/** Blocks looked over on either side of noon, for how the day was going: between two and a half and five hours in all. */
const LOOKED_OVER = 350;
/** In the first years most blocks were empty, so the eight are where something was going on, this close to noon. */
const CLOSE_TO_NOON = 60;
/** Less than a package of the smallest paid plan may ask: others use the same key. */
const REQUESTS_A_MINUTE = 90;
const AT_ONCE = 3;
const MOST_REFUSALS = 5;

const { values: options } = parseArgs({ options: { every: { type: "string", default: "1" }, pack: { type: "boolean", default: false } } });

/** The notes that toys are made from, by what is counted about them. */
const TOPICS = {
  transfer: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  approval: "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925",
  approvalForAll: "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31",
  swapV2: "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822",
  swapV3: "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67",
  kitty: "0x0a5311bd2a6608f08a180df2ee7c5946819a649b204b554bb8e39825b2c50ad5",
  stake: "0x649bbc62d0e31342afea4e5cd82d4049e7e1ee912fc0889aa790803be39038c5",
  letter: "0x29877766fa2bfe3b90008d6d92f965eca91cbc5757ed775740e460799fb92219",
};
const NOBODY = `0x${"0".repeat(64)}`;
/** Only what a toy is made from: neither who sent it nor what was in it. */
const FIELDS = {
  block: ["number", "hash", "timestamp", "gas_used", "gas_limit", "base_fee_per_gas", "miner", "extra_data"],
  transaction: ["block_number", "transaction_index", "hash", "to", "value", "status", "sighash", "contract_address", "type"],
  log: ["block_number", "transaction_index", "log_index", "address", "data", "topic0", "topic1", "topic3"],
};

class StopAsking extends Error {}
let asked = 0;
let bytes = 0;
let refusals = 0;
let nextAt = 0;
const wait = (milliseconds: number) => new Promise((done) => setTimeout(done, Math.max(0, milliseconds)));

/** One question, when it is its turn. Refused, everybody waits as long as they are told to, and after a few of those it is over. */
async function ask(query: { from_block: number; to_block: number; [part: string]: unknown }): Promise<{ data: Partial<Pick<BlockRange, "blocks" | "transactions" | "logs">>[]; next_block: number }> {
  for (let failures = 0; ; ) {
    const at = Math.max(Date.now(), nextAt);
    nextAt = at + 60_000 / REQUESTS_A_MINUTE;
    await wait(at - Date.now());
    if (refusals >= MOST_REFUSALS) throw new StopAsking("HyperSync asked for less, more than once. Run this again tomorrow: it goes on from here.");
    asked++;
    let trouble: string;
    try {
      const response = await fetch("https://1.hypersync.xyz/query", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${process.env["ENVIO_API_TOKEN"]}` },
        body: JSON.stringify(query),
        signal: AbortSignal.timeout(60_000),
      });
      if (response.ok) {
        const text = await response.text();
        bytes += text.length;
        return JSON.parse(text);
      }
      trouble = String(response.status);
      if (response.status === 401 || response.status === 403) throw new StopAsking("ENVIO_API_TOKEN isn't taken any more. Get a fresh one, and run this again.");
      if (response.status === 429) {
        refusals++;
        const seconds = Math.min(300, Math.max(5, Number(response.headers.get("x-ratelimit-reset")) || 60));
        console.log(`Told to wait ${seconds} s.`);
        nextAt = Math.max(nextAt, Date.now() + seconds * 1000);
        continue;
      }
    } catch (error) {
      if (error instanceof StopAsking) throw error;
      trouble = (error as Error).name;
    }
    if (++failures === 4) throw new StopAsking(`HyperSync has trouble of its own (${trouble}). Run this again later: it goes on from here.`);
    nextAt = Math.max(nextAt, Date.now() + 5000 * 2 ** failures);
  }
}

/** Every page of an answer. */
async function askAll(query: { from_block: number; to_block: number; [part: string]: unknown }): Promise<BlockRange> {
  const range: BlockRange = { blocks: [], transactions: [], logs: [], archiveHeight: 0, milliseconds: 0 };
  for (let next = query.from_block; next < query.to_block; ) {
    const page = await ask({ ...query, from_block: next });
    for (const { blocks = [], transactions = [], logs = [] } of page.data) {
      for (const block of blocks) range.blocks.push(block);
      for (const transaction of transactions) range.transactions.push(transaction);
      for (const log of logs) range.logs.push(log);
    }
    if (page.next_block <= next) break;
    next = page.next_block;
  }
  const known = new Map(range.blocks.map((block) => [block.number, block]));
  range.blocks = [...known.values()].sort((a, b) => a.number - b.number);
  return range;
}

const timeOf = ({ timestamp }: RawBlock) => Number(timestamp);
const noonOf = (day: string) => Date.parse(`${day}T12:00:00Z`) / 1000;

/** Blocks whose time is known, from which any other can be guessed. */
class Clock {
  private readonly known: [number: number, time: number][] = [];
  learn(number: number, time: number): void {
    const at = this.known.findIndex(([other]) => other >= number);
    if (at < 0) this.known.push([number, time]);
    else if (this.known[at]![0] !== number) this.known.splice(at, 0, [number, time]);
  }
  guess(time: number): number {
    const after = Math.min(this.known.length - 1, Math.max(1, this.known.findIndex(([, other]) => other >= time)));
    const [[fromNumber, fromTime], [toNumber, toTime]] = [this.known[after - 1]!, this.known[after]!];
    return Math.round(fromNumber + ((time - fromTime) / (toTime - fromTime)) * (toNumber - fromNumber));
  }
}

/** The run of blocks that has the fewest empty ones, and of those the one closest to noon. */
function pickRun(blocks: RawBlock[], noon: number): number {
  const isEmpty = blocks.map(({ gas_used }) => Number(gas_used) === 0);
  let best = { from: 0, score: Infinity };
  for (let from = 0; from + HALLS <= blocks.length; from++) {
    const away = Math.abs(from + HALLS / 2 - noon);
    if (away > CLOSE_TO_NOON) continue;
    const score = isEmpty.slice(from, from + HALLS).filter(Boolean).length * 1000 + away;
    if (score < best.score) best = { from, score };
  }
  return blocks[best.from]!.number;
}

async function take(day: string, clock: Clock, height: number): Promise<DayTaken> {
  const noon = noonOf(day);
  let window: RawBlock[] = [];
  let first = -1;
  for (let attempt = 0; first < 0; attempt++) {
    if (attempt === 8) throw new Error(`Noon of ${day} can't be found.`);
    // Block 0 was written by hand, and says it is from 1970.
    const middle = Math.min(height - LOOKED_OVER, Math.max(1 + LOOKED_OVER, clock.guess(noon)));
    const query = { from_block: middle - LOOKED_OVER, to_block: middle + LOOKED_OVER, include_all_blocks: true, field_selection: { block: ["number", "timestamp", "gas_used", "gas_limit", "base_fee_per_gas"] } };
    window = (await askAll(query)).blocks;
    clock.learn(window[0]!.number, timeOf(window[0]!));
    clock.learn(window.at(-1)!.number, timeOf(window.at(-1)!));
    // The railway opened in the afternoon.
    if (day === DAY_ONE) first = 0;
    else {
      const at = window.findIndex((block) => timeOf(block) >= noon);
      // Near an edge there is nothing to choose from.
      if (at >= CLOSE_TO_NOON * 2 && at <= window.length - CLOSE_TO_NOON * 2) first = at;
    }
  }
  const from = pickRun(window, first);
  const range = await askAll({ from_block: from, to_block: from + HALLS, include_all_blocks: true, transactions: [{}], logs: [{ topics: [Object.values(TOPICS)] }], field_selection: FIELDS });
  const level = buildLevel(range, { chapter: "day", chainId: 1, chainName: "Ethereum", source: "recorded" });
  const indexOf = new Map<string, number>(range.transactions.map(({ hash, transaction_index }) => [hash, transaction_index]));
  const doors = new Map<string, number>();
  let sent = 0;
  for (const { to, sighash, value } of range.transactions) {
    sent += Number(BigInt(value) / 10n ** 12n) / 1e6;
    if (to && sighash && sighash !== "0x") doors.set(to.toLowerCase(), (doors.get(to.toLowerCase()) ?? 0) + 1);
  }
  const fees = window.map(({ base_fee_per_gas }) => Number(base_fee_per_gas ?? 0) / 1e9).sort((a, b) => a - b);
  const middleOf = (sorted: number[]) => sorted[sorted.length >> 1]!;
  const seen = (...topics: string[]) => range.logs.filter(({ topic0 = "0x" }) => topics.includes(topic0)).length;
  return {
    day,
    noonBlock: window[first]!.number,
    window: {
      blocks: window.length,
      seconds: timeOf(window.at(-1)!) - timeOf(window[0]!),
      empty: window.filter(({ gas_used }) => Number(gas_used) === 0).length,
      fullness: window.reduce((sum, { gas_used }) => sum + Number(gas_used), 0) / window.reduce((sum, { gas_limit }) => sum + Number(gas_limit), 0),
      gasLimit: Number(window.at(-1)!.gas_limit),
      baseFee: middleOf(fees),
    },
    sent,
    counts: {
      failed: range.transactions.filter(({ status }) => status === 0).length,
      deploy: range.transactions.filter(({ contract_address }) => contract_address).length,
      blob: range.transactions.filter(({ type }) => type === 3).length,
      token: range.logs.filter(({ topic0, topic3 }) => topic0 === TOPICS.transfer && !topic3).length,
      nft: range.logs.filter(({ topic0, topic3 }) => topic0 === TOPICS.transfer && topic3).length,
      mint: range.logs.filter(({ topic0, topic1, topic3 }) => topic0 === TOPICS.transfer && topic3 && topic1 === NOBODY).length,
      swap: seen(TOPICS.swapV2, TOPICS.swapV3),
      approval: seen(TOPICS.approval, TOPICS.approvalForAll),
      kitty: seen(TOPICS.kitty),
      stake: seen(TOPICS.stake),
      letter: seen(TOPICS.letter),
    },
    doors: [...doors].sort((a, b) => b[1] - a[1]).slice(0, 5),
    blocks: level.blocks.map((block) => ({ ...block, targets: block.targets.map((target) => ({ ...target, at: indexOf.get(target.tx) ?? null })) })),
    whale: level.whale,
  };
}

const fileOf = (day: string) => join(TAKEN, `${day}.json`);
function keep(taken: DayTaken): void {
  writeFileSync(`${fileOf(taken.day)}.part`, JSON.stringify(taken));
  renameSync(`${fileOf(taken.day)}.part`, fileOf(taken.day));
}

async function record(every: number): Promise<void> {
  if (!process.env["ENVIO_API_TOKEN"]) throw new Error("This needs ENVIO_API_TOKEN: the key for HyperSync.");
  mkdirSync(TAKEN, { recursive: true });
  const height = await chainHeight(1);
  const clock = new Clock();
  // The first block, and the merge: before it blocks came whenever they were found.
  clock.learn(1, 1_438_269_988);
  clock.learn(15_537_394, 1_663_224_179);
  const { blocks: [newest] } = await askAll({ from_block: height - 100, to_block: height - 99, include_all_blocks: true, field_selection: { block: ["number", "timestamp"] } });
  clock.learn(newest!.number, timeOf(newest!));
  for (const name of readdirSync(TAKEN).filter((file) => file.endsWith(".json"))) {
    const { noonBlock, blocks, day } = JSON.parse(readFileSync(join(TAKEN, name), "utf8")) as DayTaken;
    if (day !== DAY_ONE) clock.learn(noonBlock, noonOf(day));
    else clock.learn(blocks[0]!.number, blocks[0]!.time);
  }
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const last = daysSince(yesterday);
  // Far apart first and then between, so that it covers all the years however far it gets.
  const order = new Set<number>();
  for (let stride = 32; stride >= every; stride /= 2) for (let index = 0; index <= last; index += stride) order.add(index);
  const waiting = [...order].map(dayAfter).filter((day) => !existsSync(fileOf(day)));
  console.log(`${order.size} days, ${waiting.length} of them still to do.`);
  const started = Date.now();
  let done = 0;
  const worker = async () => {
    for (let day = waiting.shift(); day; day = waiting.shift()) {
      keep(await take(day, clock, height));
      if (++done % 50 === 0) console.log(`${done} done, ${waiting.length} to go, ${asked} questions, ${Math.round(bytes / 1e6)} MB, ${Math.round((Date.now() - started) / 60_000)} min`);
    }
  };
  const results = await Promise.allSettled(Array.from({ length: AT_ONCE }, worker));
  const failure = results.find((result) => result.status === "rejected");
  if (failure) {
    console.error((failure.reason as Error).message);
    process.exitCode = 1;
  }
}

if (!options.pack) await record(Number(options.every));
const taken = readdirSync(TAKEN).filter((file) => file.endsWith(".json")).sort().map((name) => JSON.parse(readFileSync(join(TAKEN, name), "utf8")) as DayTaken);
const files = packDays(taken);
mkdirSync(PACKED, { recursive: true });
let total = 0;
for (const [name, content] of files) {
  total += content.length;
  writeFileSync(join(PACKED, name), content);
}
console.log(`${taken.length} days in ${files.size} files, ${(total / 1e6).toFixed(2)} MB.`);
