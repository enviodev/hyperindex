import { isMainThread, threadId } from "node:worker_threads";
import { createEffect, indexer, S } from "envio";

// What goes wrong on the threads beside the main one.
const failure = isMainThread ? undefined : process.env.TEST_WORKER_FAILURE;

if (failure === "loading") {
  // Holds the thread open.
  setInterval(() => console.log("the thread that failed to load goes on"), 100);
  throw new Error("this file loads on the main thread only");
}
if (failure === "waiting") {
  // Asks again and again for a lock that the main thread never lets go.
  setInterval(() => {}, 100);
  await new Promise(() => {});
}
if (failure === "after loading") {
  // As a server does whose port the main thread already listens on.
  setTimeout(() => {
    throw new Error("the port is taken");
  }, 100);
}

// Takes memory until there is none left, whichever thread it is on: at once, or
// with reads in between.
const [greedyChain, greedyBlock] = (process.env.TEST_GREEDY_BLOCK ?? "").split(":").map(Number);

const takeAllMemory = async (betweenSteps?: (step: number) => Promise<unknown>) => {
  const taken: number[][] = [];
  for (let step = 0; ; step++) {
    taken.push(new Array(500_000).fill(Math.random()));
    if (betweenSteps) await betweenSteps(step);
  }
};

const [waitingChain, waitingBlock] = (process.env.TEST_WAITS_FOR_HOLD_AT ?? "").split(":").map(Number);

const isAnyChainOnHold = async () => {
  const response = await fetch(`http://127.0.0.1:${process.env.ENVIO_INDEXER_PORT}/metrics`);
  return /^envio_progress_on_hold\{.*\} 1$/m.test(await response.text());
};

const megabytesPerBlock = Number(process.env.TEST_MEGABYTES_PER_BLOCK ?? 0);

// A cache that never forgets, as a user's own may.
const kept: number[][] = [];

const countCall = createEffect(
  { name: "countCall", input: S.number, output: S.number, rateLimit: false },
  async ({ input }) => input,
);

indexer.onBlock({ name: "every block" }, async ({ block, context }) => {
  if (block.number === 5) {
    if (failure === "handler") {
      throw new Error("block 5 is bad");
    }
    if (failure?.startsWith("exit ")) {
      process.exit(Number(failure.slice("exit ".length)));
    }
    if (failure === "memory") {
      await takeAllMemory();
    }
  }
  if (context.chain.id === greedyChain && block.number === greedyBlock) {
    // Nobody catches it, as when a handler fails before it awaits every call.
    void (async () => {
      for (let step = 0; ; step++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        await context.BlockCount.get(`beside ${step}`);
      }
    })();
    await takeAllMemory(
      process.env.TEST_GREEDY_AT_ONCE ? undefined : (step) => context.BlockCount.get(`none ${step}`),
    );
  }
  if (context.chain.id === waitingChain && block.number === waitingBlock) {
    while (!(await isAnyChainOnHold())) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  // Held at once by every block of a batch.
  if (megabytesPerBlock > 0 && context.isPreload) {
    const held = Array.from({ length: megabytesPerBlock }, () => new Array(131_072).fill(Math.random()));
    await new Promise((resolve) => setTimeout(resolve, 20));
    held.length = 0;
  }
  // Keeps a thread busy for seconds with a few thousand blocks.
  if (process.env.TEST_SLOW_CALLS && block.number % 5 === 0) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  if (process.env.TEST_KEEPS_EVERYTHING) {
    kept.push(new Array(4_000).fill(Math.random()));
  }
  await context.effect(countCall, block.number);
  context.HandledBlock.set({
    id: `${block.number}`,
    process: process.pid,
    thread: threadId,
  });
  const count = await context.BlockCount.getOrCreate({ id: "handled", blocks: 0 });
  context.BlockCount.set({ ...count, blocks: count.blocks + 1 });
});
