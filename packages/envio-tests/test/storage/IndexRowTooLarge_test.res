open Vitest

// PostgreSQL refuses a value too large for an index on its column, and says so
// without naming the column, the entity or what to change. ENS names are one
// such value: nothing bounds a label's length, and a spam registration carrying
// a long one stopped an indexer at the head.

@scope("Math") @val external imul: (int, int) => int = "imul"

// Hex digits from a linear congruential generator. A repeated character would
// compress below the limit and be indexed after all.
let incompressible = length => {
  let state = ref(1)
  let digits = []
  for _ in 1 to length {
    state := imul(state.contents, 1103515245) + 12345
    digits
    ->Array.push(
      state.contents->Int.shiftRightUnsigned(16)->Int.bitwiseAnd(15)->Int.toString(~radix=16),
    )
    ->ignore
  }
  digits->Array.join("")
}

let longName = incompressible(24000)

let makeScenario = (~name, ~settings="") =>
  Scenario.make(
    ~configYaml=`
name: ${name}
${settings}chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
`,
    ~schema=`
type Domain {
  id: ID!
  name: String @index
}
`,
    ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Gravatar", event: "TestEvent" }, async ({ context }) => {
  context.Domain.set({ id: "spam", name: "${longName}" });
});
`,
    ~unsupported=[
      {
        backend: #clickhouse,
        reason: "the refusal is a Postgres index's row limit, and ClickHouse keeps the entity with no such index",
      },
    ],
  )

let scenario = makeScenario(~name="index-row-too-large")
// Its indexes are on each chain's partition rather than on the entity's table.
let perChainScenario = makeScenario(
  ~name="index-row-too-large-per-chain",
  ~settings="disable_default_cross_chain: true\n",
)

// Both fields are too large on chain 1337, where only `name` has an index:
// `alias` has one on chain 1 alone, from the getWhere run there.
let indexedOnOneChainScenario = Scenario.make(
  ~configYaml=`
name: index-row-too-large-one-chain
disable_default_cross_chain: true
contracts:
  - name: Gravatar
    events:
      - event: "TestEvent()"
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
`,
  ~schema=`
type Domain {
  id: ID!
  alias: String
  name: String @index
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Gravatar", event: "TestEvent" }, async ({ event, context }) => {
  if (event.chainId === 1) {
    await context.Domain.getWhere({ alias: { _eq: "short" } });
  } else {
    context.Domain.set({ id: "spam", alias: "${longName}", name: "${longName}" });
  }
});
`,
  ~unsupported=[
    {
      backend: #clickhouse,
      reason: "the refusal is a Postgres index's row limit, and ClickHouse keeps the entity with no such index",
    },
  ],
)

describe("An indexed String field given a value too large to index", () => {
  [
    (scenario, "Names the field, the entity and what to change when the write is refused"),
    (perChainScenario, "Names them for a per-chain entity too"),
  ]->Array.forEach(((scenario, name)) => {
    let refusal = Scenario.captureRefusal()

    scenario->Scenario.it(
      name,
      ~sources=[{chain: 1337, autoHeight: 100}],
      ~onError=refusal.onError,
      async (~t, ~indexer, ~source) => {
        let source = source(1337)
        await source.expectItemsQueries([
          {fromBlock: 1, reply: Respond({items: [], latestFetchedBlockNumber: 100})},
        ])
        await indexer.waitUntilReady()

        source.setAutoHeight(110)
        // The next poll is the one that learns the new head.
        await indexer.advanceTime(1000)
        await source.expectItemsQueries([
          {
            fromBlock: 101,
            reply: Respond({
              items: [{event: "Gravatar.TestEvent", blockNumber: 105, logIndex: 0}],
              latestFetchedBlockNumber: 110,
            }),
          },
        ])

        t.expect(await refusal.awaitStorageError()).toEqual(
          Some((
            `Failed to write Domain with id "spam": field "name" is 24000 bytes, over the 2704 bytes a PostgreSQL index can hold. The field is indexed by @index in schema.graphql or by a getWhere filter on it. Truncate the value in the handler, e.g. \`value.slice(0, 512)\`, or remove that index. Value: "${longName->String.slice(
                ~start=0,
                ~end=32,
              )}…"`,
            "index row requires 24016 bytes, maximum size is 8191",
          )),
        )
      },
    )
  })

  let refusal = Scenario.captureRefusal()

  indexedOnOneChainScenario->Scenario.it(
    "Skips a field that only another chain has an index on",
    ~sources=[{chain: 1, autoHeight: 100}, {chain: 1337, autoHeight: 100}],
    ~onError=refusal.onError,
    async (~t, ~indexer, ~source) => {
      await source(1).expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [{event: "Gravatar.TestEvent", blockNumber: 50, logIndex: 0}],
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      let source = source(1337)
      await source.expectItemsQueries([
        {fromBlock: 1, reply: Respond({items: [], latestFetchedBlockNumber: 100})},
      ])
      await indexer.waitUntilReady()

      source.setAutoHeight(110)
      // The next poll is the one that learns the new head.
      await indexer.advanceTime(1000)
      await source.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [{event: "Gravatar.TestEvent", blockNumber: 105, logIndex: 0}],
            latestFetchedBlockNumber: 110,
          }),
        },
      ])

      t.expect(
        (await refusal.awaitStorageError())->Option.map(
          ((message, _)) => message->String.split(",")->Array.getUnsafe(0),
        ),
      ).toEqual(Some(`Failed to write Domain with id "spam": field "name" is 24000 bytes`))
    },
  )

  let failure = ref(None)

  scenario->Scenario.it(
    "Names the index and what to change when the index can't be built over it",
    ~sources=[{chain: 1337, autoHeight: 100}],
    ~onError=errHandler => failure := Some(errHandler),
    async (~t, ~indexer as _, ~source) => {
      await source(1337).expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [{event: "Gravatar.TestEvent", blockNumber: 50, logIndex: 0}],
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      await Scenario.waitUntil(
        () => failure.contents->Option.isSome,
        ~message="the index build to fail",
        ~timeoutMs=15000.,
      )

      t.expect(
        failure.contents->Option.map(({exn}) =>
          (exn->Utils.prettifyExn->(Utils.magic: exn => {"message": string}))["message"]
        ),
      ).toEqual(
        Some(
          "Failed to build an index on \"Domain\"(\"name\"): a stored value is over the 2704 bytes a PostgreSQL index can hold. The field is indexed by @index in schema.graphql or by a getWhere filter on it. Truncate the value in the handler, e.g. `value.slice(0, 512)`, or remove that index.\nindex row requires 24016 bytes, maximum size is 8191",
        ),
      )
    },
  )
})
