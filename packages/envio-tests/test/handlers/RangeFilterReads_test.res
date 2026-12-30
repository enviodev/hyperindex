open Vitest

// Events that each read by a range that no other event reads by.
let proxyPort = 18978
let proxy = PostgresOutage.serveDuringSuite(~port=proxyPort)

let scenario = Scenario.make(
  ~unsupported=[{backend: #clickhouse, reason: "The reads held up here are those from Postgres"}],
  ~configYaml=`
name: range-filter-reads
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Seat {
  id: ID!
  row: Int! @index
}
type Mark {
  id: ID!
  value: Int!
}
`,
  // The second event of the last three first leaves a mark on what the one before it is yet to
  // change. Once that is there it waits for an effect, and then leaves another. The third reads it.
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const gates = ((globalThis as any).rangeFilterGates = {
  first: (Promise as any).withResolvers(),
  second: (Promise as any).withResolvers(),
});
const wait = createEffect(
  { name: "wait", input: S.string, output: S.string, rateLimit: false },
  async ({ input }) => {
    await (gates as any)[input].promise;
    return input;
  }
);

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  switch (event.block.number) {
    case 2:
      context.Seat.set({ id: "seat", row: 7 });
      context.Mark.set({ id: "first", value: 0 });
      return;
    case 102:
      await context.effect(wait, "first");
      context.Mark.set({ id: "first", value: 1 });
      return;
    case 103: {
      const first = await context.Mark.get("first");
      if (first?.value === 1) await context.effect(wait, "second");
      context.Mark.set({ id: "second", value: first?.value ?? 0 });
      return;
    }
    case 104: {
      const second = await context.Mark.get("second");
      const seats = await context.Seat.getWhere({ row: { _gt: 5 } });
      context.Mark.set({ id: "found", value: (second?.value ?? 0) * 10 + seats.length });
    }
  }
});
`,
)

let openGate: string => unit = %raw(`(name) => globalThis.rangeFilterGates[name].resolve()`)

let answer = async (source: ScriptedSource.t, ~from, ~blocks) => {
  source.resolveGetHeightOrThrow(300)
  await source.expectItemsQueries([
    {
      fromBlock: from,
      reply: Respond({
        items: blocks->Array.map((blockNumber): ScriptedSource.itemMock => {
          event: "Token.Transfer",
          blockNumber,
          logIndex: 0,
        }),
        latestFetchedBlockNumber: from + 99,
      }),
    },
  ])
}

type mark = {id: string, value: int}

describe("The rows a range matches", () => {
  scenario->Scenario.it(
    "are read once though the event that asked has to wait for another when they come",
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    ~postgresPort=proxyPort,
    async (~t, ~indexer, ~source) => {
      let proxy = proxy()
      await source(1)->answer(~from=1, ~blocks=[2])
      await indexer.getBatchWritePromise()
      let indexer = await indexer.restart()
      proxy.holdFilterReads(~table="Seat")
      await source(1)->answer(~from=101, ~blocks=[102, 103, 104])
      await Scenario.waitUntil(() => proxy.readsHeld() > 0, ~message="the range to be asked for")
      openGate("first")
      await indexer.advanceTime(0)
      proxy.letReadsGo()
      await indexer.advanceTime(0)
      openGate("second")
      await indexer.getBatchWritePromise()
      let marks: array<mark> = await indexer.query("Mark")
      let reads =
        (await indexer.metric("envio_storage_load_total"))->Array.filterMap(
          ({labels, value}) =>
            labels->Dict.get("operation")->Option.getOr("")->String.startsWith("Seat.getWhere")
              ? Some(value)
              : None,
        )
      t.expect((marks->Array.find(({id}) => id === "found"), reads)).toEqual((
        Some({id: "found", value: 11}),
        ["1"],
      ))
    },
  )
})
