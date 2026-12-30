open Vitest

// A run may go on after another one of its event took its place. What it asks for then has no
// effect.
let item = (~event, ~block, ~logIndex=0, params): ScriptedSource.itemMock => {
  event: `Pool.${event}`,
  blockNumber: block,
  logIndex,
  params: params
  ->Array.map(((name, value)) => (name, value->(Utils.magic: string => unknown)))
  ->Dict.fromArray,
}

let sharingScenario = Scenario.make(
  ~configYaml=`
name: shared-promise
contracts:
  - name: Pool
    events:
      - event: Seed()
      - event: Count()
      - event: Read()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Pool
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Counter {
  id: ID!
  value: Int!
}

type Seen {
  id: ID!
  counted: Int!
  isFound: Boolean!
}
`,
  ~handlers=`
import { indexer } from "envio";

let noteReadStarted = () => {};
const readStarted = new Promise<void>((resolve) => (noteReadStarted = resolve));
let other: Promise<unknown> | undefined;

indexer.onEvent({ contract: "Pool", event: "Seed" }, async ({ context }) => {
  context.Counter.set({ id: "counter", value: 1 });
});

indexer.onEvent({ contract: "Pool", event: "Count" }, async ({ context }) => {
  await readStarted;
  context.Counter.set({ id: "counter", value: 2 });
});

// The early run asks for the other counter once the run after it took its place.
indexer.onEvent({ contract: "Pool", event: "Read" }, async ({ context }) => {
  const counted = (await context.Counter.getOrThrow("counter")).value;
  noteReadStarted();
  await new Promise((resolve) => setTimeout(resolve, counted === 1 ? 20 : 60));
  const found = await (other ??= context.Counter.get("other"));
  context.Seen.set({ id: "read", counted, isFound: found !== undefined });
});
`,
)

type seenCounter = {id: string, counted: int, isFound: bool}

describe("What an early run asks for once another took its place", () => {
  sharingScenario->Scenario.it(
    "still answers a run that awaits it",
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    // Real time: the runs wait for timers of their own.
    ~virtualTime=false,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(1)
      await source.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({items: [item(~event="Seed", ~block=1, [])], latestFetchedBlockNumber: 1}),
        },
      ])
      await indexer.getBatchWritePromise()
      // After the restart only storage knows whether there is another counter.
      let indexer = await indexer.restart()
      source.resolveGetHeightOrThrow(2)
      await source.expectItemsQueries([
        {
          fromBlock: 2,
          reply: Respond({
            items: [
              item(~event="Count", ~block=2, []),
              item(~event="Read", ~block=2, ~logIndex=1, []),
            ],
            latestFetchedBlockNumber: 2,
          }),
        },
      ])
      await indexer.getBatchWritePromise()

      let seen: array<seenCounter> = await indexer.query("Seen")
      t.expect(seen).toEqual([{id: "read", counted: 2, isFound: false}])
    },
  )
})
