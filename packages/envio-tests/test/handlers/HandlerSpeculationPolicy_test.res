// A handler whose first runs are mostly not kept gets preload runs in later
// batches, which never count as the event's run, so even an event that would
// have been kept runs again.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: handler-speculation-policy
full_batch_size: 20
chains:
  - id: 1
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "FactoryEvent(address indexed contract, string testCase)"
`,
  ~schema=`
type Counter {
  id: ID!
  count: Int!
}
`,
  ~handlers=`
import { indexer } from "envio";

const state = globalThis as unknown as { runsById: Record<string, number> };

indexer.onEvent({ contract: "Gravatar", event: "FactoryEvent" }, async ({ event, context }) => {
  // One event per block.
  const id = String(event.block.number);
  state.runsById[id] = (state.runsById[id] ?? 0) + 1;
  if (event.params.testCase === "increment") {
    const counter = await context.Counter.get("shared");
    context.Counter.set({ id: "shared", count: (counter?.count ?? 0) + 1 });
  } else {
    context.Counter.set({ id, count: 1 });
  }
});
`,
  ~test=`
import { it } from "vitest";
import { createTestIndexer } from "envio";

const state = globalThis as unknown as { runsById: Record<string, number> };
const contract = "0x0000000000000000000000000000000000000001" as const;
// One block per event, so a batch can end between any two.
const simulate = (testCases: string[]) =>
  testCases.map((testCase, index) => ({
    contract: "Gravatar" as const,
    event: "FactoryEvent" as const,
    block: { number: index + 1 },
    params: { contract, testCase },
  }));

it("gives a conflicting handler preload runs from its next batch on", async (t) => {
  state.runsById = {};
  const indexer = createTestIndexer();

  // The first batch's 20 events each read the counter the one before wrote.
  await indexer.process({
    chains: { 1: { simulate: simulate([...Array(20).fill("increment"), "writeOnly"]) } },
  });

  t.expect({
    writeOnlyRuns: state.runsById["21"],
    counter: await indexer.Counter.get("shared"),
  }).toEqual({ writeOnlyRuns: 2, counter: { id: "shared", count: 20 } });
});
`,
)
