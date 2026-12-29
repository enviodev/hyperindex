// A promise that a handler keeps outside itself outlives the run of the indexer it was made in.
// The next call of process() starts another one, whose handlers may await it. A context kept that
// way would read and write the rows of the wrong indexer, so it is refused.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: test-indexer-kept-promise
chains:
  - id: 1
    start_block: 1
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: Transfer(uint256 value)
`,
  ~schema=`
type Setting {
  id: ID!
  value: Int!
}
type Seen {
  id: ID!
  setting: Int!
  price: Int!
}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const price = createEffect(
  { name: "price", input: S.string, output: S.number, rateLimit: false },
  async ({ input }) => input.length
);
let setting: Promise<{ value: number } | undefined> | undefined;
let priced: Promise<number> | undefined;
type Seen = { id: string; setting: number; price: number };
let keptContext: { Seen: { set: (seen: Seen) => void } } | undefined;
indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  if (event.params.value === 2n) {
    keptContext ??= context;
    keptContext.Seen.set({ id: "kept", setting: event.block.number, price: 0 });
    return;
  }
  setting ??= context.Setting.get("only");
  priced ??= context.effect(price, "abc");
  context.Seen.set({
    id: String(event.block.number),
    setting: (await setting)?.value ?? 0,
    price: await priced,
  });
});
`,
  ~test=`
import { it } from "vitest";
import { createTestIndexer } from "envio";

const handleBlock = (indexer: ReturnType<typeof createTestIndexer>, number: number, value: bigint) =>
  indexer.process({
    chains: {
      1: {
        startBlock: number,
        endBlock: number,
        simulate: [{ contract: "Token", event: "Transfer", params: { value }, block: { number } }],
      },
    },
  });

it("gives a later run what a promise kept from an earlier one has", async (t) => {
  const indexer = createTestIndexer();
  indexer.Setting.set({ id: "only", value: 7 });
  await handleBlock(indexer, 1, 1n);
  await handleBlock(indexer, 2, 1n);
  t.expect(await indexer.Seen.getAll()).toEqual(
    ["1", "2"].map((id) => ({ id, setting: 7, price: 3 }))
  );
});

it("refuses a context kept from an earlier run", async (t) => {
  const indexer = createTestIndexer();
  await handleBlock(indexer, 1, 2n);
  const failure = await handleBlock(indexer, 2, 2n).then(() => "none", (error) => error.message);
  t.expect([failure, await indexer.Seen.getAll()]).toEqual([
    "Impossible to use context.Seen of an earlier process() call. Use the context that the handler is called with, and don't keep it outside the handler.",
    [{ id: "kept", setting: 1, price: 0 }],
  ]);
});
`,
)
