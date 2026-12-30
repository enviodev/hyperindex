open Vitest

// `where.block.number` of `indexer.onEvent` and `contractRegister` takes the
// same `NumberRange` as `indexer.onBlock`: a start, an end and an interval.
// Chain 1 fetches over HyperSync and chain 2 over RPC, from the same served
// logs. An event's upper bound also ends its download: no query past it asks
// for the event.

let ledger = "0x1111111111111111111111111111111111111111"
// Its config.yaml start_block is 5.
let late = "0x2222222222222222222222222222222222222222"
let child = n => `0x${"c"->String.repeat(38)}${n->Int.toString->String.padStart(2, "0")}`

// Every event has a log in every block, at its own log index.
type event = {
  contract: string,
  name: string,
  sighash: string,
  range: string,
  blocks: array<int>,
  // The last block a query may ask for it at.
  until: int,
}

let height = 30
let every = (~from, ~to_, interval) =>
  Array.fromInitializer(~length=(to_ - from) / interval + 1, i => from + i * interval)

@module("viem") external sighash: string => string = "toEventSelector"

let event = (~contract="Ledger", name, range, blocks, ~until=height) => {
  contract,
  name,
  sighash: sighash(`event ${name}()`),
  range,
  blocks,
  until,
}

let events = [
  event("Lte", "{ _lte: 12 }", every(~from=1, ~to_=12, 1), ~until=12),
  event("Lt", "{ _lt: 12 }", every(~from=1, ~to_=11, 1), ~until=11),
  event("Gt", "{ _gt: 25 }", every(~from=26, ~to_=height, 1)),
  event("Between", "{ _gte: 8, _lt: 15 }", every(~from=8, ~to_=14, 1), ~until=14),
  // Every operator holds, so the narrowest of two bounds on one side does.
  event(
    "Narrowest",
    "{ _gte: 8, _gt: 9, _lte: 20, _lt: 15 }",
    every(~from=10, ~to_=14, 1),
    ~until=14,
  ),
  event("OneBlock", "{ _gte: 17, _lte: 17 }", [17], ~until=17),
  // The chain starts at block 1.
  event("EveryFromChainStart", "{ _every: 10 }", [1, 11, 21]),
  event("EveryFromStart", "{ _gt: 2, _every: 10, _lte: 23 }", [3, 13, 23], ~until=23),
  // Ends with the chain at the latest.
  event("PastTheChain", "{ _lte: 1000 }", every(~from=1, ~to_=height, 1)),
  event("Everything", "{}", every(~from=1, ~to_=height, 1)),
  // An end alone keeps the contract's start_block, which no interval counts
  // from.
  event(~contract="Late", "LateLte", "{ _lte: 12 }", every(~from=5, ~to_=12, 1), ~until=12),
  event(~contract="Late", "LateEvery", "{ _every: 10 }", [11, 21]),
]

let created = sighash("event Created(address)")
let childEvent = sighash("event Moved()")

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18721,
  ~rpcPort=18722,
  ~height,
  ~logs=every(~from=1, ~to_=height, 1)->Array.flatMap(blockNumber =>
    [
      ...events->Array.mapWithIndex((event, logIndex): ServedEvmChain.log => {
        blockNumber,
        logIndex,
        address: event.contract === "Late" ? late : ledger,
        topics: [event.sighash],
      }),
      {
        blockNumber,
        logIndex: 100,
        address: ledger,
        topics: [created, child(blockNumber)->ServedEvmChain.addressTopic],
      },
      {blockNumber, logIndex: 101, address: child(blockNumber), topics: [childEvent]},
    ]
  ),
)

let declared = contract =>
  events
  ->Array.filter(event => event.contract === contract)
  ->Array.map(event => `\n      - event: ${event.name}()`)
  ->Array.join("")

let scenario = Scenario.make(
  ~configYaml=`
name: on-event-where-block-range
rollback_on_reorg: false
contracts:
  - name: Ledger
    events:${declared("Ledger")}
      - event: Created(address indexed child)
  - name: Late
    events:${declared("Late")}
  - name: Child
    events:
      - event: Moved()
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[1],
      ~rpc=[2],
      ~contracts=`
      - name: Ledger
        address: "${ledger}"
      - name: Late
        address: "${late}"
        start_block: 5
      - name: Child`,
    )}
`,
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=ServedEvmChain.routedHandlers ++
  events
  ->Array.map(event =>
    `
indexer.onEvent(
  { contract: "${event.contract}", event: "${event.name}", where: { block: { number: ${event.range} } } },
  async ({ event, context }) => context.Routed.set(routed(event, "${event.name}")),
);`
  )
  ->Array.join("") ++ `
// Registers the children of blocks 4 and 8, while the handler of the same
// event, whose range is another, runs on blocks 1 to 3.
indexer.contractRegister(
  { contract: "Ledger", event: "Created", where: { block: { number: { _gte: 4, _lte: 9, _every: 4 } } } },
  async ({ event, context }) => context.chain.Child.add(event.params.child),
);
indexer.onEvent(
  { contract: "Ledger", event: "Created", where: { block: { number: { _lte: 3 } } } },
  async ({ event, context }) => context.Routed.set(routed(event, "Created")),
);
indexer.onEvent({ contract: "Child", event: "Moved" }, async ({ event, context }) =>
  context.Routed.set(routed(event, "Moved")),
);
`,
)

let expectedRows =
  [1, 2]
  ->Array.flatMap(chainId =>
    [
      ...events->Array.flatMapWithIndex((event, logIndex) =>
        event.blocks->Array.map(
          blockNumber => ServedEvmChain.routed(~chainId, ~blockNumber, ~logIndex, event.name),
        )
      ),
      ...[1, 2, 3]->Array.map(blockNumber =>
        ServedEvmChain.routed(~chainId, ~blockNumber, ~logIndex=100, "Created")
      ),
      ...[4, 8]->Array.map(blockNumber =>
        ServedEvmChain.routed(~chainId, ~blockNumber, ~logIndex=101, "Moved")
      ),
    ]
  )
  ->ServedEvmChain.sorted

// The last block a source was asked for each event at.
let lastAsked = queries =>
  [...events->Array.map(event => (event.name, event.sighash)), ("Created", created)]
  ->Array.map(((name, sighash)) => (
    name,
    queries
    ->ServedEvmChain.askingFor(~sighash)
    ->Array.reduce(0, (last, query) => Pervasives.max(last, query.toBlock)),
  ))
  ->Dict.fromArray

describe("onEvent where block range", () => {
  Async.it("runs on the blocks of the range, and asks for none past its end", async t =>
    await served->ServedEvmChain.run(
      scenario,
      async indexer => {
        let expectedLast = Dict.fromArray(
          [...events->Array.map(event => (event.name, event.until)), ("Created", 9)],
        )
        t.expect((
          await indexer->ServedEvmChain.readRouted,
          served->ServedEvmChain.takeHyperSyncQueries->lastAsked,
          served->ServedEvmChain.takeRpcQueries->lastAsked,
        )).toEqual((expectedRows, expectedLast, expectedLast))
      },
    )
  )
})
