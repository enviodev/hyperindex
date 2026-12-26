open Vitest

// At its event's turn, a handler that reads context.isPreload is waited for in the early
// run in which that is true, also when memory has no room for what more events need: what
// that run reads is brought all the same.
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
      - event: SwapInTurn(uint256 row)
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

// The early run of the last event that reads asks for its row only once the event before
// is handled, and memory has long no room.
const lastRead = 64n;
let passOthers = () => {};
const frontPassedOthers = new Promise<void>((resolve) => (passOthers = resolve));
indexer.onEvent({ contract: "Registry", event: "SwapInTurn" }, async ({ event, context }) => {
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

describe("An event at its turn", () => {
  [
    ("its early run", "Swap"),
    ("its early run, which asks only then,", "SwapInTurn"),
  ]->Array.forEach(((run, event)) =>
    scenario->Scenario.it(
      `gets the rows ${run} waits for when memory has no room for more`,
      ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
      // Room for the rows of about a dozen events, and none for those already saved.
      ~inMemoryObjectsTarget=1,
      async (~t, ~indexer, ~source) => {
        let source = source(1)
        source.resolveGetHeightOrThrow(100)
        let respond = async (~indexer: IndexerRunner.t, ~fromBlock, items) => {
          await source.expectItemsQueries([
            {fromBlock, reply: Respond({items, latestFetchedBlockNumber: fromBlock + 3})},
          ])
          await indexer.getBatchWritePromise()
        }
        let seed = (~block, ~rows) => [item(~event="Seed", ~block, ~param="rows", ~value=rows)]
        await respond(~indexer, ~fromBlock=1, seed(~block=1, ~rows))
        // For storage alone to have the rows.
        let indexer = await indexer.restart()
        await respond(
          ~indexer,
          ~fromBlock=5,
          Array.fromInitializer(
            ~length=events,
            index => item(~event, ~block=5, ~logIndex=index, ~param="row", ~value=index),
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
