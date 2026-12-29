// A promise that a handler keeps outside itself outlives the run of the indexer it was made in.
// The next call of process() starts another one, whose handlers may await it.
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
indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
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

it("gives a later run what a promise kept from an earlier one has", async (t) => {
  const indexer = createTestIndexer();
  indexer.Setting.set({ id: "only", value: 7 });
  const handleBlock = (number: number) =>
    indexer.process({
      chains: {
        1: {
          startBlock: number,
          endBlock: number,
          simulate: [
            { contract: "Token", event: "Transfer", params: { value: 1n }, block: { number } },
          ],
        },
      },
    });
  await handleBlock(1);
  await handleBlock(2);
  t.expect(await indexer.Seen.getAll()).toEqual(
    ["1", "2"].map((id) => ({ id, setting: 7, price: 3 }))
  );
});
`,
)
