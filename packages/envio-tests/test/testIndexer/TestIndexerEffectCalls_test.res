// The effect calls a handler makes, as `createTestIndexer().process()` lists
// them under the block that made them.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: test-indexer-effect-calls
chains:
  - id: 1
    start_block: 1
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
  - id: 137
    start_block: 1
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
`,
  ~schema=`
type Probe {
  id: ID!
}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const timesFunctionRan = ((globalThis as any).timesFunctionRan ??= {}) as Record<string, number>;
const ran = (effectName: string) => {
  timesFunctionRan[effectName] = (timesFunctionRan[effectName] ?? 0) + 1;
};

const readOptions = {
  mode: "readWithSpeculativeInput",
  crossChain: false,
  rateLimit: false,
  timeout: { seconds: 30 },
  retry: {
    backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } },
    giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
  },
} as const;

const fetchTokenDetails = createEffect(
  { ...readOptions, name: "fetchTokenDetails", input: S.string, output: { decimals: S.number } },
  async ({ input }) => {
    ran("fetchTokenDetails");
    return { decimals: input === "a" ? 18 : 6 };
  }
);

const getPrice = createEffect(
  { name: "getPrice", input: S.string, output: S.number, rateLimit: false },
  async () => {
    ran("getPrice");
    return 100;
  }
);

const inner = createEffect(
  { ...readOptions, name: "inner", input: S.string, output: S.string },
  async ({ input }) => "inner-" + input
);

const outer = createEffect(
  { ...readOptions, name: "outer", input: S.string, output: S.string },
  async ({ input, context }) => "outer-" + (await context.effect(inner, input))
);

const failing = createEffect(
  { ...readOptions, name: "failing", input: S.string, output: S.string },
  async () => {
    throw new Error("Unavailable");
  }
);

const returnsNothing = createEffect(
  { ...readOptions, name: "returnsNothing", input: S.string, output: undefined },
  async () => undefined
);

// Returns undefined where its output schema wants a string.
const breaksOutputSchema = createEffect(
  { ...readOptions, name: "breaksOutputSchema", input: S.string, output: S.string },
  async () => undefined as unknown as string
);

// Named after an Object.prototype key.
const constructorEffect = createEffect(
  { ...readOptions, name: "constructor", input: S.string, output: S.string },
  async ({ input }) => input
);

// A Date has no cache key, so a call throws before it starts.
const unhashable = createEffect(
  { ...readOptions, name: "unhashable", input: S.unknown, output: S.string },
  async () => "never"
);

// Sent after commit by a running indexer; the test indexer only lists the call.
const notifySwap = createEffect(
  {
    name: "notifySwap",
    mode: "durableDeliveryAfterCommit",
    crossChain: false,
    ordering: "unordered",
    input: S.string,
    rateLimit: false,
    timeout: { seconds: 30 },
    retry: {
      backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } },
      giveUpAfter: "never",
    },
  },
  async () => {
    ran("notifySwap");
  }
);

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  switch (event.params.value) {
    case 1n:
      await Promise.all([
        context.effect(fetchTokenDetails, "a"),
        context.effect(fetchTokenDetails, "a"),
        context.effect(fetchTokenDetails, "b"),
        context.effect(getPrice, "a"),
      ]);
      return;
    case 2n:
      return;
    case 3n:
      // Skips the preload pass, so outer's function runs in the handler's run.
      if (context.isPreload) return;
      await context.effect(outer, "x");
      return;
    case 4n:
      try {
        await context.effect(failing, "x");
      } catch {}
      await context.effect(returnsNothing, "x");
      return;
    case 5n: {
      await context.effect(getPrice, "once");
      const failOnce = (globalThis as any).failOnce as { pending: boolean };
      if (failOnce.pending && !context.isPreload) {
        failOnce.pending = false;
        throw new Error("Handler failed");
      }
      return;
    }
    case 6n:
      await context.effect(getPrice, String(context.chain.id));
      return;
    case 7n:
      try {
        context.effect(unhashable, new Date(0));
      } catch {}
      await context.effect(constructorEffect, "x");
      return;
    case 8n:
      try {
        const output = await context.effect(breaksOutputSchema, "x");
        (globalThis as any).breaksOutputSchemaResult = { output };
      } catch (error) {
        (globalThis as any).breaksOutputSchemaResult = { error: (error as Error).message };
      }
      return;
    case 9n:
      context.effect(notifySwap, "swap");
      return;
  }
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer, TestHelpers } from "envio";

const { Addresses } = TestHelpers;

const transfer = (value: bigint, blockNumber: number) => ({
  contract: "Token" as const,
  event: "Transfer" as const,
  params: { from: Addresses.mockAddresses[1], to: Addresses.defaultAddress, value },
  block: { number: blockNumber },
});

describe("Effect calls in result.changes", () => {
  it("lists every call of the handler's run under its block, grouped by effect", async (t) => {
    const timesFunctionRan = (globalThis as any).timesFunctionRan as Record<string, number>;
    for (const key of Object.keys(timesFunctionRan)) delete timesFunctionRan[key];
    const indexer = createTestIndexer();

    const result = await indexer.process({
      chains: { 1: { startBlock: 1, endBlock: 2, simulate: [transfer(1n, 1), transfer(2n, 2)] } },
    });

    t.expect({ changes: result.changes, timesFunctionRan }).toEqual({
      changes: [
        {
          block: 1,
          chainId: 1,
          eventsProcessed: 1,
          effectCalls: {
            fetchTokenDetails: [
              { input: "a", output: { decimals: 18 } },
              { input: "a", output: { decimals: 18 } },
              { input: "b", output: { decimals: 6 } },
            ],
            getPrice: [{ input: "a", output: 100 }],
          },
        },
        { block: 2, chainId: 1, eventsProcessed: 1 },
      ],
      timesFunctionRan: { fetchTokenDetails: 2, getPrice: 1 },
    });
  });

  // toStrictEqual: a delivery returns nothing, so its call has no output key.
  it("lists a delivery's input without running its function", async (t) => {
    const timesFunctionRan = (globalThis as any).timesFunctionRan as Record<string, number>;
    for (const key of Object.keys(timesFunctionRan)) delete timesFunctionRan[key];
    const indexer = createTestIndexer();

    const result = await indexer.process({
      chains: { 1: { startBlock: 1, endBlock: 1, simulate: [transfer(9n, 1)] } },
    });

    t.expect({ changes: result.changes, timesFunctionRan }).toStrictEqual({
      changes: [{ block: 1, chainId: 1, eventsProcessed: 1, effectCalls: { notifySwap: [{ input: "swap" }] } }],
      timesFunctionRan: {},
    });
  });

  it("lists only the handler's call, not one made inside another effect", async (t) => {
    const indexer = createTestIndexer();

    const result = await indexer.process({
      chains: { 1: { startBlock: 1, endBlock: 1, simulate: [transfer(3n, 1)] } },
    });

    t.expect(result.changes).toEqual([
      {
        block: 1,
        chainId: 1,
        eventsProcessed: 1,
        effectCalls: { outer: [{ input: "x", output: "outer-inner-x" }] },
      },
    ]);
  });

  // toStrictEqual: an output of undefined is a key, a failed call has none.
  it("lists a failed call without an output, and one that returned nothing with it", async (t) => {
    const indexer = createTestIndexer();

    const result = await indexer.process({
      chains: { 1: { startBlock: 1, endBlock: 1, simulate: [transfer(4n, 1)] } },
    });

    t.expect(result.changes).toStrictEqual([
      {
        block: 1,
        chainId: 1,
        eventsProcessed: 1,
        effectCalls: {
          failing: [{ input: "x" }],
          returnsNothing: [{ input: "x", output: undefined }],
        },
      },
    ]);
  });

  // https://github.com/enviodev/hyperindex/pull/1948#discussion_r4874002057
  // https://github.com/enviodev/hyperindex/pull/1948#discussion_r4874002064
  it("lists a call that threw before it started, and an effect named after an Object key", async (t) => {
    const indexer = createTestIndexer();

    const result = await indexer.process({
      chains: { 1: { startBlock: 1, endBlock: 1, simulate: [transfer(7n, 1)] } },
    });

    // toEqual: toStrictEqual compares each object's \`constructor\`, the very key here.
    t.expect(result.changes).toEqual([
      {
        block: 1,
        chainId: 1,
        eventsProcessed: 1,
        effectCalls: {
          unhashable: [{ input: new Date(0) }],
          constructor: [{ input: "x", output: "x" }],
        },
      },
    ]);
  });

  // Not the desired behaviour, only today's: the output schema parses cached
  // rows alone, so the function's own return reaches the handler unchecked.
  // Reconsider in a follow-up that checks the return against the schema; the
  // call would then fail and its entry have no output. Update this case then.
  // toStrictEqual: tells a missing output from one set to undefined.
  it("lists the output the handler got, even one its schema does not allow (current behaviour, to reconsider)", async (t) => {
    const indexer = createTestIndexer();

    const result = await indexer.process({
      chains: { 1: { startBlock: 1, endBlock: 1, simulate: [transfer(8n, 1)] } },
    });

    t.expect({ handlerGot: (globalThis as any).breaksOutputSchemaResult, changes: result.changes }).toStrictEqual({
      handlerGot: { output: undefined },
      changes: [
        {
          block: 1,
          chainId: 1,
          eventsProcessed: 1,
          effectCalls: { breaksOutputSchema: [{ input: "x", output: undefined }] },
        },
      ],
    });
  });

  it("lists each chain's calls under its own block when one process() runs two chains", async (t) => {
    const indexer = createTestIndexer();

    const result = await indexer.process({
      chains: {
        1: { startBlock: 1, endBlock: 1, simulate: [transfer(6n, 1)] },
        137: { startBlock: 1, endBlock: 1, simulate: [transfer(6n, 1)] },
      },
    });

    t.expect(result.changes).toEqual([
      { block: 1, chainId: 1, eventsProcessed: 1, effectCalls: { getPrice: [{ input: "1", output: 100 }] } },
      { block: 1, chainId: 137, eventsProcessed: 1, effectCalls: { getPrice: [{ input: "137", output: 100 }] } },
    ]);
  });

  it("drops the calls of a process() that failed", async (t) => {
    (globalThis as any).failOnce = { pending: true };
    const indexer = createTestIndexer();

    const error = await indexer
      .process({ chains: { 1: { startBlock: 1, endBlock: 1, simulate: [transfer(5n, 1)] } } })
      .catch((error: Error) => error.message);
    const result = await indexer.process({
      chains: { 1: { startBlock: 1, endBlock: 1, simulate: [transfer(5n, 1)] } },
    });

    t.expect({ error, changes: result.changes }).toEqual({
      error: "Handler failed",
      changes: [
        { block: 1, chainId: 1, eventsProcessed: 1, effectCalls: { getPrice: [{ input: "once", output: 100 }] } },
      ],
    });
  });
});
`,
)
