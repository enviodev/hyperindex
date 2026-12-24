// Runs a player's indexer without Postgres, on envio's in-memory test indexer. It reads the chain
// in slices, so there is progress to show, and prints a line for each.
import { execFileSync } from "node:child_process";
import { answerColumn, ANSWER_ID } from "../shared/generate.ts";
import { pieceById, readPiece } from "../shared/pieces.ts";
import type { ChainProgress, IndexerProgress, IndexerSpec } from "../shared/types.ts";
import { gateVariable } from "./gate.ts";

const spec = JSON.parse(process.argv[2]!) as IndexerSpec;
const envio = process.argv[3]!;
const SLICES = 24;
const HEAD_POLL_MILLISECONDS = 3000;
const ROWS_MILLISECONDS = 1000;
const DOOR_MILLISECONDS = 500;

// The test indexer's own handles don't keep Node alive while it waits for a response.
setInterval(() => {}, 1000);

const wait = (milliseconds: number) => new Promise((done) => setTimeout(done, milliseconds));
/** From the gate, which is where the indexer reads too. */
const chainHeight = async (chainId: number): Promise<number> => (await (await fetch(`${process.env[gateVariable(chainId)]}/height`)).json() as { height: number }).height;
const report = (update: Partial<IndexerProgress>) => console.log(`@progress ${JSON.stringify(update)}`);

console.log("No Postgres found, so this run keeps its entities in memory.");
execFileSync(envio, ["codegen"], { stdio: "inherit" });

const { createTestIndexer } = (await import(import.meta.resolve("envio"))) as { createTestIndexer: () => any };
const indexer = createTestIndexer();

const chains: ChainProgress[] = [{ id: spec.chainId, startBlock: spec.startBlock, block: spec.startBlock, head: spec.endBlock ?? (await chainHeight(spec.chainId)), events: 0, isReady: false }];
for (const { id } of (spec.piece && pieceById(spec.piece)?.alsoChains) || []) {
  const head = await chainHeight(id);
  chains.push({ id, startBlock: head, block: head, head, events: 0, isReady: false });
}
const [main] = chains as [ChainProgress];

/** The test indexer lists what would be delivered instead of delivering it, so it is carried from here. */
const carried: Promise<void>[] = [];
async function carry(letter: Record<string, unknown>): Promise<void> {
  const door = process.env.ENVIO_DOOR_URL;
  if (!door) return;
  while (true) {
    const answer = await fetch(door, { method: "POST", body: JSON.stringify({ kind: "letter", ...letter }) }).catch(() => null);
    if (answer?.ok) return;
    await wait(DOOR_MILLISECONDS);
  }
}

async function reportRows(): Promise<void> {
  const found = await readPiece(spec, async ({ entity, orderBy, descending, limit }) => {
    const all: Record<string, any>[] = await indexer[entity].getAll();
    const way = descending ? -1 : 1;
    return all.sort((a, b) => (a[orderBy] < b[orderBy] ? -way : a[orderBy] > b[orderBy] ? way : 0)).slice(0, limit);
  });
  if (found) report(found);
}

let rowsReadAt = 0;
/** Reads some chains on to a block each. */
async function readTo(targets: { chain: ChainProgress; from: number; to: number }[]): Promise<void> {
  const result = await indexer.process({ chains: Object.fromEntries(targets.map(({ chain, from, to }) => [chain.id, { startBlock: from, endBlock: to }])) });
  for (const change of result.changes) {
    chains.find(({ id }) => id === change.chainId)!.events += change.eventsProcessed ?? 0;
    for (const { input } of change.effectCalls?.postman ?? []) carried.push(carry(input));
  }
  for (const { chain, to } of targets) chain.block = to;
  const answer = await indexer.Answer.get(ANSWER_ID);
  report({ events: chains.reduce((total, { events }) => total + events, 0), block: main.block, answer: String(answer?.[answerColumn(spec)] ?? 0), chains });
  if (Date.now() - rowsReadAt > ROWS_MILLISECONDS) {
    await reportRows();
    rowsReadAt = Date.now();
  }
}

const slice = Math.max(1, Math.ceil((main.head - main.startBlock + 1) / SLICES));
let next = main.startBlock;
report({ status: "indexing", endBlock: main.head });
while (next <= main.head) {
  const last = Math.min(main.head, next + slice - 1);
  await readTo([{ chain: main, from: next, to: last }]);
  next = last + 1;
}
for (const chain of chains) chain.isReady = true;
await reportRows();
if (spec.endBlock === undefined) {
  report({ status: "realtime", chains });
  while (true) {
    await wait(HEAD_POLL_MILLISECONDS);
    const targets = [];
    for (const chain of chains) {
      const head = await chainHeight(chain.id);
      if (head > chain.block) targets.push({ chain, from: chain.block + 1, to: head });
      chain.head = Math.max(chain.head, head);
    }
    if (targets.length === 0) continue;
    await readTo(targets);
    report({ endBlock: main.head });
  }
}
await Promise.all(carried);
process.exit(0);
