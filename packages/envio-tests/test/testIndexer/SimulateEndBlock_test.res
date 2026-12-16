// Where a `process()` call with `simulate` and no endBlock stops: at the
// highest block its items reach, which config.yaml's endBlock bounds.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: simulate-end-block
contracts:
  - name: Gravatar
    events:
      - event: EmptyEvent()
chains:
  - id: 1
    start_block: 1
    end_block: 10
    contracts:
      - name: Gravatar
        address: "0x1111111111111111111111111111111111111111"
`,
  ~schema=`
type SimulateTestEvent {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Gravatar", event: "EmptyEvent" }, async ({ event, context }) => {
  context.SimulateTestEvent.set({ id: \`\${event.block.number}\` });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const emptyEvent = { contract: "Gravatar", event: "EmptyEvent" } as const;

describe("simulate end block", () => {
  it("runs every item up to config.endBlock", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: { 1: { simulate: [{ ...emptyEvent, block: { number: 4 } }, { ...emptyEvent, block: { number: 10 } }] } },
    });
    t.expect(await indexer.SimulateTestEvent.getAll()).toEqual([{ id: "4" }, { id: "10" }]);
  });

  it("rejects items past config.endBlock", async (t) => {
    const indexer = createTestIndexer();
    await t
      .expect(indexer.process({ chains: { 1: { simulate: [{ ...emptyEvent, block: { number: 20 } }] } } }))
      .rejects.toThrow(
        "Invalid block range for chain 1: the simulate items reach block 20, past config.endBlock (10). Give every item a block at most 10.",
      );
  });
});
`,
)
