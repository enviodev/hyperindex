import { S, createEffect, indexer } from "envio";

// No `mode`, so no `crossChain` option: the config's
// `disable_default_cross_chain: true` makes it per-chain, so `context.chain.id`
// is readable. Only an effect without `mode` follows that default.
export const chainLabel = createEffect(
  {
    name: "chainLabel",
    input: S.string,
    output: S.string,
    rateLimit: false,
  },
  async ({ input, context }) => `${input}@${context.chain.id}`,
);

// The same scope stated explicitly, as an effect with `mode` must.
export const chainLabelRead = createEffect(
  {
    name: "chainLabelRead",
    mode: "readWithSpeculativeInput",
    input: S.string,
    output: S.string,
    rateLimit: false,
    crossChain: false,
    timeout: { seconds: 10 },
    retry: {
      backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } },
      giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
    },
  },
  async ({ input, context }) => `${input}@${context.chain.id}`,
);

// Without `mode`, opted back into a single cache shared by every chain.
export const sharedLegacy = createEffect(
  {
    name: "sharedLegacy",
    input: S.string,
    output: S.string,
    rateLimit: false,
    crossChain: true,
  },
  async ({ input }) => input.toUpperCase(),
);

// Explicitly opted back into a single cache shared by every chain, so
// `context.chain` is unavailable here.
export const shared = createEffect(
  {
    name: "shared",
    mode: "readWithSpeculativeInput",
    input: S.string,
    output: S.string,
    rateLimit: false,
    crossChain: true,
    timeout: { seconds: 10 },
    retry: {
      backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } },
      giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
    },
  },
  async ({ input }) => input.toUpperCase(),
);

indexer.onEvent(
  { contract: "Counters", event: "Bumped" },
  async ({ event, context }) => {
    const counter = await context.Counter.get("total");
    context.Counter.set({
      id: "total",
      count: (counter?.count ?? 0n) + event.params.amount,
    });

    const global = await context.GlobalCounter.get("total");
    context.GlobalCounter.set({
      id: "total",
      count: (global?.count ?? 0n) + event.params.amount,
    });

    context.Label.set({
      id: await context.effect(chainLabel, "legacy"),
      value: await context.effect(sharedLegacy, "legacy"),
    });
    context.Label.set({
      id: await context.effect(chainLabelRead, "read"),
      value: await context.effect(shared, "read"),
    });
  },
);
