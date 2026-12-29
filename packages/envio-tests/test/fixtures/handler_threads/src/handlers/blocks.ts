import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMainThread, threadId } from "node:worker_threads";
import { createEffect, indexer, S } from "envio";

// What goes wrong on a worker thread.
const failure = isMainThread ? undefined : process.env.TEST_WORKER_FAILURE;
const isFirstWorker = threadId === 1;

if (failure === "loading on a worker") {
  process.chdir("..");
}
if (failure === "listening for a signal") {
  process.on("SIGTERM", () => {});
}
if (failure === "listening once for a signal") {
  process.once("SIGTERM", () => {});
}
if (process.env.TEST_LOADS_PACKAGE_WITH_SIGNALS && !isMainThread) {
  // @ts-expect-error It has no types.
  await import("closes-on-signal");
}
if (failure === "exiting as it loads") {
  process.exit(3);
}
if (failure === "taking all memory as it loads") {
  const taken: number[][] = [];
  for (;;) taken.push(new Array(500_000).fill(Math.random()));
}
if (failure === "loading twice" && !isFirstWorker) {
  // Holds the thread open.
  setInterval(() => console.log("the thread that failed to load goes on"), 100);
  throw new Error("this file loads once only");
}
if (failure === "loading on the second" && threadId === 2) {
  throw new Error("the service this file asks is down");
}
if (failure === "waiting" && !isFirstWorker) {
  // Asks again and again for a lock that the first thread never lets go.
  setInterval(() => {}, 100);
  await new Promise(() => {});
}
if (failure === "after loading" && !isFirstWorker) {
  // As a server does whose port the first thread already listens on.
  setTimeout(() => {
    throw new Error("the port is taken");
  }, 100);
}

const exitDirectory = process.env.TEST_EXIT_DIRECTORY;
if (exitDirectory) {
  process.on("exit", () => {
    writeFileSync(join(exitDirectory, `${threadId}`), "");
    console.log("closed connection 1");
    console.log("closed connection 2");
  });
}

// Takes memory until there is none left: at once, or with reads in between.
const [greedyChain, greedyBlock] = (process.env.TEST_GREEDY_BLOCK ?? "").split(":").map(Number);

const takeAllMemory = async (betweenSteps?: (step: number) => Promise<unknown>) => {
  const taken: number[][] = [];
  for (let step = 0; ; step++) {
    taken.push(new Array(500_000).fill(Math.random()));
    if (betweenSteps) await betweenSteps(step);
  }
};

const takeAllMemoryInBuffers = () => {
  const taken: Buffer[] = [];
  for (;;) taken.push(Buffer.alloc(1_000_000, 1));
};

const megabytesPerBlock = Number(process.env.TEST_MEGABYTES_PER_BLOCK ?? 0);

// A cache that never forgets, as a user's own may.
const kept: number[][] = [];

const countCall = createEffect(
  { name: "countCall", input: S.number, output: S.number, rateLimit: false },
  async ({ input }) => input,
);

if (process.env.TEST_DELIVERS) {
  createEffect(
    {
      name: "tell",
      mode: "durableDeliveryAfterCommit",
      crossChain: false,
      ordering: "unordered",
      input: S.number,
      rateLimit: false,
      timeout: { seconds: 10 },
      retry: { backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 5 } }, giveUpAfter: "never" },
    },
    async () => {},
  );
}

indexer.onBlock({ name: "every block" }, async ({ block, context }) => {
  if (block.number === 5) {
    if (failure === "unhandled rejection" && !context.isPreload) {
      void Promise.reject(new Error("nobody awaits this"));
    }
    // What logs in a preload is silent, its exit listeners too.
    if (failure === "one exits" && isFirstWorker && !context.isPreload) {
      process.exit(3);
    }
    if (failure?.startsWith("exit ")) {
      process.exit(Number(failure.slice("exit ".length)));
    }
  }
  const isBadHere = process.env.TEST_GREEDY_HOW !== "throws on the first thread" || isFirstWorker;
  const fitsNow = existsSync(process.env.TEST_GREEDY_UNTIL_FILE ?? "");
  if (context.chain.id === greedyChain && block.number === greedyBlock && !fitsNow && isBadHere) {
    if (process.env.TEST_GREEDY_HOW?.startsWith("throws")) {
      // Not to be left behind by the failed run.
      context.HandledBlock.set({ id: "half done", process: process.pid, thread: threadId });
      throw new Error(`block ${block.number} is bad`);
    }
    if (process.env.TEST_GREEDY_HOW === "saves a value of the wrong type") {
      context.HandledBlock.set({
        id: `${block.number}`,
        process: "none" as unknown as number,
        thread: threadId,
      });
      return;
    }
    // Nobody catches it, as when a handler fails before it awaits every call.
    void (async () => {
      for (let step = 0; ; step++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        await context.BlockCount.get(`beside ${step}`);
      }
    })();
    switch (process.env.TEST_GREEDY_HOW) {
      case "at once":
        await takeAllMemory();
      case "in buffers":
        takeAllMemoryInBuffers();
      // As the kernel does to a process that takes more than its container has.
      case "until the process is killed":
        process.kill(process.pid, "SIGKILL");
      default:
        await takeAllMemory((step) => context.BlockCount.get(`none ${step}`));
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

const rollbackThrowsOn = Number(process.env.TEST_ON_ROLLBACK_THROWS);
if (rollbackThrowsOn) {
  indexer.onRollback(async ({ context }) => {
    if (context.chain.id === rollbackThrowsOn && !existsSync(process.env.TEST_GREEDY_UNTIL_FILE ?? "")) {
      throw new Error("the rollback is bad");
    }
  });
}
