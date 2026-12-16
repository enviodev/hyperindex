// Effects called from handlers under createTestIndexer. Each test states what a
// handler author expects from `context.effect`.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: hnd-effects
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: Case(string name)
`,
  ~schema=`
type Result {
  id: ID!
  values: [String!]!
}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const read = {
  mode: "readWithSpeculativeInput",
  crossChain: false,
  rateLimit: false,
  timeout: { seconds: 5 },
  retry: {
    backoff: { initial: { milliseconds: 1 }, factor: 1, max: { milliseconds: 1 } },
    giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
  },
} as const;

// Two effects defined under one name, as after copying an effect to a second
// handler file and changing its function.
const symbolOf = createEffect({ ...read, name: "tokenInfo", input: S.string, output: S.string }, async ({ input }) => "symbol of " + input);
const ownerOf = createEffect({ ...read, name: "tokenInfo", input: S.string, output: S.string }, async ({ input }) => "owner of " + input);

const joined = createEffect({ ...read, name: "joined", input: S.array(S.string), output: S.string }, async ({ input }) => input.join("|"));
const typeOf = createEffect({ ...read, name: "typeOf", input: S.union([S.string, S.bigint]), output: S.string }, async ({ input }) => typeof input);

const path = createEffect({ ...read, name: "path", input: S.string, output: S.array(S.string) }, async () => ["a", "b", "c"]);

const limited = createEffect(
  { ...read, name: "limited", input: S.string, output: S.string, rateLimit: { calls: 0, per: "second" } },
  async ({ input }) => input
);

indexer.onEvent({ contract: "Token", event: "Case" }, async ({ event, context }) => {
  const values: string[] = [];
  switch (event.params.name) {
    case "sameName":
      values.push(await context.effect(symbolOf, "0xabc"), await context.effect(ownerOf, "0xabc"));
      break;
    case "inputWithQuotes":
      values.push(await context.effect(joined, ['a","b']), await context.effect(joined, ["a", "b"]));
      break;
    case "bigintAndString":
      values.push(await context.effect(typeOf, "5"), await context.effect(typeOf, 5n));
      break;
    case "takeLast": {
      // The output type is string[], so taking the last element off is allowed.
      const hops = await context.effect(path, "route");
      values.push(hops.pop() ?? "none");
      break;
    }
    case "rateLimitZero":
      values.push(await context.effect(limited, "x"));
      break;
  }
  context.Result.set({ id: event.params.name, values });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const valuesOf = async (name: string) => {
  const indexer = createTestIndexer();
  await indexer.process({ chains: { 1: { simulate: [{ contract: "Token", event: "Case", params: { name } }] } } });
  return (await indexer.Result.getOrThrow(name)).values;
};

describe("Effects called from a handler", () => {
  it("runs each of two effects that share a name with its own function", async (t) => {
    t.expect(await valuesOf("sameName")).toEqual(["symbol of 0xabc", "owner of 0xabc"]);
  });

  it("tells apart two inputs whose strings differ only by quotes and commas", async (t) => {
    t.expect(await valuesOf("inputWithQuotes")).toEqual(['a","b', "a|b"]);
  });

  it("tells a bigint input from the string of its digits", async (t) => {
    t.expect(await valuesOf("bigintAndString")).toEqual(["string", "bigint"]);
  });

  it("hands the handler's run the output its function returned, whatever its preload run did to it", async (t) => {
    t.expect(await valuesOf("takeLast")).toEqual(["c"]);
  });

  it("refuses or finishes an effect limited to 0 calls instead of waiting forever", async (t) => {
    const outcome = await Promise.race([
      valuesOf("rateLimitZero").then(
        () => "finished",
        () => "rejected"
      ),
      // Real time: bounds an effect call that would otherwise wait forever.
      new Promise((resolve) => setTimeout(() => resolve("still waiting after 3s"), 3000)),
    ]);
    t.expect(outcome).not.toBe("still waiting after 3s");
  });
});
`,
)
