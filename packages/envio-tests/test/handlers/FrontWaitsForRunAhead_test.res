open Vitest

// A handler that reads context.isPreload is waited for in the run in which that is
// true, also when memory has no room for what more events need: what that run
// reads is brought all the same.
let events = 200
// More than memory keeps once they are saved.
let rows = 300

let registry = "0x0000000000000000000000000000000000000001"

let scenario = Scenario.make(
  ~configYaml=`
name: front-waits-for-run-ahead
rollback_on_reorg: false
contracts:
  - name: Registry
    events:
      - event: Seed(uint256 rows)
      - event: Swap(uint256 row)
      - event: SwapAfterFront(uint256 row)
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Registry
        address: "${registry}"
`,
  ~schema=`
type Pool {
  id: ID!
  token: String!
}

type Token {
  id: ID!
  symbol: String!
}

type Swap {
  id: ID!
  symbol: String!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Registry", event: "Seed" }, async ({ event, context }) => {
  for (let row = 0; row < Number(event.params.rows); row++) {
    context.Pool.set({ id: "pool" + row, token: "token" + row });
    context.Token.set({ id: "token" + row, symbol: "T" + row });
  }
});

indexer.onEvent({ contract: "Registry", event: "Swap" }, async ({ event, context }) => {
  const isPreload = context.isPreload;
  const pool = await context.Pool.getOrThrow("pool" + event.params.row);
  const token = await context.Token.getOrThrow(pool.token);
  if (isPreload) return;
  context.Swap.set({ id: String(event.params.row), symbol: token.symbol });
});

// A slice runs 64 events ahead. The last of the first one asks for its row after a
// second slice found no room, and the front passed whatever took it.
const lastRead = 64n;
let passOthers = () => {};
const frontPassedOthers = new Promise<void>((resolve) => (passOthers = resolve));
indexer.onEvent({ contract: "Registry", event: "SwapAfterFront" }, async ({ event, context }) => {
  const { row } = event.params;
  if (context.isPreload) {
    if (row === lastRead) await frontPassedOthers;
  } else if (row === lastRead - 1n) passOthers();
  if (row <= lastRead) await context.Pool.getOrThrow("pool" + row);
  context.Swap.set({ id: String(row), symbol: "T" + row });
});
`,
)

let item = (~event, ~block, ~logIndex=0, ~param, ~value): ScriptedSource.itemMock => {
  event: `Registry.${event}`,
  blockNumber: block,
  logIndex,
  params: Dict.fromArray([(param, value->BigInt.fromInt->(Utils.magic: bigint => unknown))]),
}

type swap = {id: string, symbol: string}

describe("The front", () => {
  [
    ("a run ahead", "Swap"),
    ("a run ahead that asks again once the front is there", "SwapAfterFront"),
  ]->Array.forEach(((run, event)) =>
    scenario->Scenario.it(
      `gets the rows ${run} waits for when memory has no room for more`,
      ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
      // Room for the rows of about a dozen events, and none for those already saved.
      ~inMemoryObjectsTarget=1,
      async (~t, ~indexer, ~source) => {
        let source = source(1)
        source.resolveGetHeightOrThrow(100)
        let respond = async (~fromBlock, ~others=[], items) => {
          await source.expectItemsQueries(
            Array.concat(
              [
                (
                  {
                    fromBlock,
                    reply: Respond({items, latestFetchedBlockNumber: fromBlock + 3}),
                  }: ScriptedSource.expectedItemsQuery
                ),
              ],
              others,
            ),
          )
          await indexer.getBatchWritePromise()
        }
        let seed = (~block, ~rows) => [item(~event="Seed", ~block, ~param="rows", ~value=rows)]
        await respond(~fromBlock=1, seed(~block=1, ~rows))
        // Each batch lets go of the saved rows of one entity.
        await respond(~fromBlock=5, seed(~block=5, ~rows=0))
        let others: array<ScriptedSource.expectedItemsQuery> = [
          {partitionId: "0", reply: LeavePending},
        ]
        await respond(~fromBlock=9, ~others, seed(~block=9, ~rows=0))
        await respond(
          ~fromBlock=13,
          ~others,
          Array.fromInitializer(
            ~length=events,
            index => item(~event, ~block=13, ~logIndex=index, ~param="row", ~value=index),
          ),
        )

        let swaps: array<swap> = await indexer.query("Swap")
        t.expect(
          swaps->Array.toSorted(
            (a, b) => Float.compare(a.id->Float.parseFloat, b.id->Float.parseFloat),
          ),
        ).toEqual(
          Array.fromInitializer(
            ~length=events,
            index => {
              id: index->Int.toString,
              symbol: `T${index->Int.toString}`,
            },
          ),
        )
      },
    )
  )
})
