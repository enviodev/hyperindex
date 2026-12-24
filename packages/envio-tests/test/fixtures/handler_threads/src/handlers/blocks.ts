import { isMainThread, threadId } from "node:worker_threads";
import { createEffect, indexer, S } from "envio";

// What goes wrong on the threads beside the main one.
const failure = isMainThread ? undefined : process.env.TEST_WORKER_FAILURE;

if (failure === "loading") {
  throw new Error("this file loads on the main thread only");
}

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
    if (failure === "exit") {
      process.exit(3);
    }
    if (failure === "memory") {
      const kept: number[][] = [];
      for (;;) {
        kept.push(new Array(100_000).fill(Math.random()));
      }
    }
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
