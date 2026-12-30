open Vitest

// An event ahead of its turn reads by what a row held before an earlier event changed it. Storage may
// refuse such a value, along with whatever else the same query reads.
let scenario = (~name, ~handler, ~unsupported=[]) =>
  Scenario.make(
    ~unsupported,
    ~configYaml=`
name: ${name}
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
  rowNumber: Int! @index
}
type Numbered {
  id: Int!
}
type Found {
  id: ID!
  count: Int!
}
`,
    ~handlers=`
import { indexer } from "envio";

const gate: Promise<void> = (globalThis as any).refusedReadsGate.promise;
const pastWhatStorageTakes = 3_000_000_000;

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const block = event.block.number;
  // Storage alone knows whether it has other rows after the restart.
  if (block === 1) return void context.Numbered.set({ id: 1 });
  const findBoth = async (row: number) => {
    const [seats, sameSeats, number, sameNumber] = await Promise.all([
      context.Seat.getWhere({ rowNumber: { _eq: row } }),
      context.Seat.getWhere({ rowNumber: { _eq: row } }),
      context.Numbered.get(row),
      context.Numbered.get(row),
    ]);
    context.Found.set({
      id: String(block),
      count: seats.length + sameSeats.length + (number ? 1 : 0) + (sameNumber ? 1 : 0),
    });
  };
${handler}
});
`,
  )

let makeGate: unit => unit => unit = %raw(`() => {
  globalThis.refusedReadsGate = Promise.withResolvers();
  return globalThis.refusedReadsGate.resolve;
}`)
let releaseGate = ref(ignore)
let () = releaseGate := makeGate()

let sources: array<Scenario.sourceMock> = [
  {chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]},
]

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

// The events of two blocks, handled together after a restart.
let handleTwo = async (~indexer: IndexerRunner.t, ~source) => {
  await source->answer(~from=1, ~blocks=[1])
  await indexer.getBatchWritePromise()
  let indexer = await indexer.restart()
  await source->answer(~from=101, ~blocks=[102, 103])
  indexer
}

type found = {id: string, count: int}
let foundIn = async (indexer: IndexerRunner.t) => {
  let found: array<found> = await indexer.query("Found")
  found->Array.toSorted((x, y) => String.compare(x.id, y.id))
}

describe("What an event ahead of its turn reads by a value storage refuses", () => {
  // The gate opens once.
  scenario(
    ~name="refused-reads-twice",
    ~handler=`
  const input = await context.Seat.get("input");
  if (block === 102) {
    await gate;
    context.Seat.set({ id: "input", rowNumber: 5 });
    context.Numbered.set({ id: 5 });
  } else await findBoth(input?.rowNumber ?? pastWhatStorageTakes);`,
  )->Scenario.it("holds nothing up when it asked twice", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let indexer = await handleTwo(~indexer, ~source=source(1))
    await indexer.advanceTime(0)
    releaseGate.contents()
    await indexer.getBatchWritePromise()
    t.expect(await indexer->foundIn).toEqual([{id: "103", count: 4}])
  })

  scenario(
    ~name="refused-reads-of-others",
    ~handler=`
  const input = await context.Seat.get("input");
  await findBoth(block === 102 ? 7 : input?.rowNumber ?? pastWhatStorageTakes);
  if (block === 102) {
    context.Seat.set({ id: "input", rowNumber: 5 });
    context.Numbered.set({ id: 5 });
  }`,
  )->Scenario.it("takes nothing from the event at its turn", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let indexer = await handleTwo(~indexer, ~source=source(1))
    await indexer.getBatchWritePromise()
    t.expect(await indexer->foundIn).toEqual([{id: "102", count: 0}, {id: "103", count: 4}])
  })
})

describe("A read storage refuses at the turn of its event", () => {
  let failure: ref<option<ErrorHandling.t>> = ref(None)
  [
    ("by an id", "Numbered.get(pastWhatStorageTakes)", "Numbered where id = 3000000000"),
    (
      "by a filter",
      "Seat.getWhere({ rowNumber: { _gt: pastWhatStorageTakes } })",
      "Seat where rowNumber > 3000000000",
    ),
  ]->Array.forEach(((name, read, described)) =>
    scenario(
      ~name="refused-reads-at-turn",
      ~unsupported=[
        {
          backend: #clickhouse,
          reason: "ClickHouse finds no row by such a value, and refuses nothing",
        },
      ],
      ~handler=`
  await Promise.all([context.Numbered.get(2), context.Seat.getWhere({ rowNumber: { _gt: 1 } })]);
  if (block === 102) await context.${read};`,
    )->Scenario.it(
      `stops the indexer and names what it read ${name}`,
      ~sources,
      ~onError=error => failure := Some(error),
      async (~t, ~indexer, ~source) => {
        failure := None
        let _ = await handleTwo(~indexer, ~source=source(1))
        await Scenario.waitUntil(
          () => failure.contents->Option.isSome,
          ~message="storage to refuse the read",
        )
        t.expect(failure.contents->Option.map(({exn}) => exn->Utils.exnMessage)).toEqual(
          Some(
            Some(
              `Failed loading ${described}: value "3000000000" is out of range for type integer. Check the value the handler reads by, then restart the indexer.`,
            ),
          ),
        )
      },
    )
  )
})
