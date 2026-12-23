open Vitest

// An event handler's `where.block.number` upper bound ends its download: a
// query stops at the next end among the handlers it asks for, and later ones
// leave the ended handlers out. A chain no handler has anything left on goes on
// following its head, or finishes at its end_block.

let factory = "0x00000000000000000000000000000000000000ff"
let address = n => `0x${n->Int.toString->String.padStart(40, "0")}`

let scenario = (~handlers, ~chainOptions="", ~maxReorgDepth=0, ~pairAddress=?, ~factoryAddress=?) =>
  Scenario.make(
    ~configYaml=`
name: event-end-block
rollback_on_reorg: ${maxReorgDepth > 0 ? "true" : "false"}
contracts:
  - name: Factory
    events:
      - event: "Created()"
      - event: "Closed()"
  - name: Pair
    events:
      - event: "Swap()"
      - event: "Sync()"
  - name: Token
    events:
      - event: "Transfer()"
      - event: "Approval()"
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 0
    max_reorg_depth: ${maxReorgDepth->Int.toString}${chainOptions === ""
        ? ""
        : "\n    " ++ chainOptions}
    contracts:
      - name: Token
      - name: Pair${pairAddress->Option.mapOr("", address => `\n        address: "${address}"`)}
      - name: Factory${factoryAddress->Option.mapOr("", address =>
        `\n        address: "${address}"`
      )}
`,
    ~schema=`
type Seen {
  id: ID!
  times: Int!
}
`,
    ~handlers=`
import { indexer } from "envio";

type SeenStore = {
  get: (id: string) => Promise<{ times: number } | undefined>;
  set: (seen: { id: string; times: number }) => void;
};
const seen = async (context: { Seen: SeenStore }, id: string) =>
  context.Seen.set({ id, times: ((await context.Seen.get(id))?.times ?? 0) + 1 });
${handlers}
`,
  )

// A handler of every log of the event, whichever contract emits it.
let onAny = (event, ~number="{}") => {
  let (contract, name) =
    event->String.split(".")->(parts => (parts->Array.getUnsafe(0), parts->Array.getUnsafe(1)))
  `
indexer.onEvent(
  { contract: "${contract}", event: "${name}", wildcard: true, where: { block: { number: ${number} } } },
  async ({ event, context }) => seen(context, \`${name}@\${event.block.number}\`),
);`
}

let onListed = (event, ~number="{}") =>
  onAny(event, ~number)->String.replace("wildcard: true", "wildcard: false")

type asked = {
  fromBlock: int,
  toBlock: ScriptedSource.toBlock,
  for_: array<string>,
}

let asked = (query: ScriptedSource.pendingItemsQuery) => {
  let {events, blockHandlers} = query->ScriptedSource.selection
  {
    fromBlock: query.fromBlock,
    toBlock: query.toBlock,
    for_: [
      ...events
      ->Array.map(event => event.eventName)
      ->Array.filter(name => name !== ScriptedSource.scriptedEventName),
      ...blockHandlers,
    ]->Array.toSorted(String.compare),
  }
}

let ask = (fromBlock, toBlock, for_) => {fromBlock, toBlock, for_}

// Answers every query from a chain whose head is `head` and whose `logs` name
// an event and a block, until nothing more is asked, and returns the queries.
let answer = async (
  ~indexer,
  ~source: ScriptedSource.t,
  ~head,
  ~logs: array<ScriptedSource.itemMock>=[],
) => {
  let queries = []
  await Scenario.answerUntilSettled(~indexer, ~source, () =>
    source.pendingItemsQueries
    ->Array.copy
    ->Array.forEach(query => {
      queries->Array.push(query->asked)->ignore
      let last = switch query.toBlock {
      | Bounded(toBlock) => Pervasives.min(toBlock, head)
      | Unbounded => head
      }
      let {events} = query->ScriptedSource.selection
      let names = events->Array.map(event => `${event.contractName}.${event.eventName}`)
      let addresses = query->ScriptedSource.addresses->Array.map(Address.toString)
      // Near the head a registered contract is asked for without its addresses.
      let addressFree = (query->ScriptedSource.selection).clientFilteredContracts->Option.getOr([])
      let isAskedFor = (log: ScriptedSource.itemMock) =>
        switch log {
        | {event, srcAddress} =>
          names->Array.includes(event) &&
            (addresses->Array.includes(srcAddress) ||
              addressFree->Array.some(contract => event->String.startsWith(contract ++ ".")))
        | {event} => names->Array.includes(event)
        | _ => true
        }
      (query->ScriptedSource.control).respond({
        items: logs->Array.filter(
          log => log.blockNumber >= query.fromBlock && log.blockNumber <= last && log->isAskedFor,
        ),
        latestFetchedBlockNumber: last,
        knownHeight: head,
      })
    })
  )
  queries
}

let log = (event, blockNumber, ~srcAddress=?): ScriptedSource.itemMock => {
  event,
  blockNumber,
  logIndex: 0,
  ?srcAddress,
}

// A log whose contractRegister adds `pair`.
let creates = (blockNumber, pair): ScriptedSource.itemMock => {
  blockNumber,
  logIndex: 1,
  contractRegister: async args => {
    let context =
      args.context->(
        Utils.magic: Internal.contractRegisterContext => {
          "chain": {"Pair": {"add": Address.t => unit}},
        }
      )
    context["chain"]["Pair"]["add"](pair->Address.unsafeFromString)
  },
}

type seen = {id: string, times: int}
let seen = async (indexer: IndexerRunner.t) =>
  (await indexer.query("Seen"): array<seen>)
  ->Array.map(({id, times}) => (id, times))
  ->Array.toSorted(((a, _), (b, _)) => String.compare(a, b))

let progress = async (indexer: IndexerRunner.t) =>
  (await indexer.metric("envio_progress_block"))->Array.map(({value}) => value)

let sources: array<Scenario.sourceMock> = [
  {chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]},
]

describe("An event handler's upper bound", () => {
  scenario(
    ~handlers=onAny("Token.Transfer", ~number="{ _lte: 500 }") ++ onAny("Token.Approval"),
  )->Scenario.it("splits the queries it shares with a handler that goes on", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let source = source(1337)
    source.setAutoHeight(1000)
    let queries = await answer(
      ~indexer,
      ~source,
      ~head=1000,
      ~logs=[log("Token.Transfer", 500), log("Token.Approval", 501), log("Token.Approval", 1000)],
    )
    await indexer.waitUntilIdle()
    t.expect((queries, await seen(indexer), await progress(indexer))).toEqual((
      [ask(0, Bounded(500), ["Approval", "Transfer"]), ask(501, Unbounded, ["Approval"])],
      [("Approval@1000", 1), ("Approval@501", 1), ("Transfer@500", 1)],
      ["1000"],
    ))
  })

  scenario(
    ~handlers=onAny("Token.Transfer", ~number="{ _lte: 100 }") ++
    onAny("Token.Approval", ~number="{ _gte: 500, _lt: 601 }"),
  )->Scenario.it(
    "leaves the gap to the next handler's start, and what follows, unread",
    ~sources,
    async (~t, ~indexer, ~source) => {
      let source = source(1337)
      source.setAutoHeight(1000)
      let queries = await answer(
        ~indexer,
        ~source,
        ~head=1000,
        ~logs=[log("Token.Transfer", 100), log("Token.Approval", 600)],
      )
      await indexer.advanceTime(5_000)
      let atFirstHead = await progress(indexer)
      source.setAutoHeight(1200)
      await indexer.advanceTime(5_000)
      let afterNewBlocks = await answer(~indexer, ~source, ~head=1200)
      t.expect((
        queries,
        afterNewBlocks,
        atFirstHead,
        await progress(indexer),
        await seen(indexer),
      )).toEqual((
        [ask(0, Bounded(100), ["Transfer"]), ask(500, Bounded(600), ["Approval"])],
        [],
        ["1000"],
        ["1200"],
        [("Approval@600", 1), ("Transfer@100", 1)],
      ))
    },
  )

  let exited = ref(false)
  scenario(
    ~handlers=onAny("Token.Transfer", ~number="{ _lte: 100 }"),
    ~chainOptions="end_block: 800",
  )->Scenario.it(
    "lets the chain finish at its end_block",
    ~sources,
    ~onExit=() => exited := true,
    async (~t, ~indexer, ~source) => {
      let source = source(1337)
      source.setAutoHeight(1000)
      let queries = await answer(~indexer, ~source, ~head=1000, ~logs=[log("Token.Transfer", 7)])
      await indexer.advanceTime(5_000)
      t.expect((queries, exited.contents, await progress(indexer), await seen(indexer))).toEqual((
        [ask(0, Bounded(100), ["Transfer"])],
        true,
        ["800"],
        [("Transfer@7", 1)],
      ))
    },
  )

  scenario(
    ~handlers=onAny("Token.Transfer", ~number="{ _lte: 1500 }"),
  )->Scenario.it("holds across restarts, before it and past it", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let source = source(1337)
    source.setAutoHeight(1000)
    let logs = [log("Token.Transfer", 900), log("Token.Transfer", 1400)]
    let first = await answer(~indexer, ~source, ~head=1000, ~logs)
    await indexer.waitUntilIdle()
    source.setAutoHeight(2000)
    let resumed = await indexer.restart()
    let second = await answer(~indexer=resumed, ~source, ~head=2000, ~logs)
    await resumed.advanceTime(5_000)
    source.setAutoHeight(2500)
    let past = await resumed.restart()
    let third = await answer(~indexer=past, ~source, ~head=2500, ~logs)
    await past.advanceTime(5_000)
    t.expect((first, second, third, await progress(past), await seen(past))).toEqual((
      [ask(0, Bounded(1500), ["Transfer"])],
      [ask(1001, Bounded(1500), ["Transfer"])],
      [],
      ["2500"],
      [("Transfer@1400", 1), ("Transfer@900", 1)],
    ))
  })

  scenario(
    ~handlers=onAny("Token.Transfer", ~number="{ _lte: 299 }") ++ onAny("Token.Approval"),
    ~maxReorgDepth=200,
  )->Scenario.it("asks again up to it after a reorg below it", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let source = source(1337)
    source.resolveGetHeightOrThrow(300)
    let _ = await answer(
      ~indexer,
      ~source,
      ~head=300,
      ~logs=[log("Token.Transfer", 280), log("Token.Transfer", 299), log("Token.Approval", 300)],
    )
    await indexer.waitUntilIdle()
    let beforeReorg = await seen(indexer)
    await Scenario.reorgAbove(
      ~indexer,
      ~source,
      ~head=300,
      ~validUpTo=250,
      ~refetched=[log("Token.Transfer", 290)],
    )
    t.expect((beforeReorg, await seen(indexer))).toEqual((
      [("Approval@300", 1), ("Transfer@280", 1), ("Transfer@299", 1)],
      [("Transfer@290", 1)],
    ))
  })

  // The bound is the handler's, so a sibling of the same contract goes on, and
  // a contract registered past the bound is asked for its sibling's logs alone.
  scenario(
    ~handlers=onListed("Pair.Swap", ~number="{ _lte: 400 }") ++
    onListed("Pair.Sync", ~number="{ _lte: 600 }"),
  )->Scenario.it(
    "bounds the contracts registered before it and past it",
    ~sources=[{chain: 1337, scriptedEventContract: "Factory", isWildcard: true}],
    async (~t, ~indexer, ~source) => {
      let source = source(1337)
      source.setAutoHeight(1000)
      let queries = await answer(
        ~indexer,
        ~source,
        ~head=1000,
        ~logs=[
          creates(10, address(1)),
          creates(450, address(2)),
          creates(700, address(3)),
          ...[1, 2, 3]->Array.flatMap(
            n =>
              [100, 400, 401, 500, 600, 601, 800]->Array.flatMap(
                blockNumber => [
                  log("Pair.Swap", blockNumber, ~srcAddress=address(n)),
                  {...log("Pair.Sync", blockNumber, ~srcAddress=address(n)), logIndex: 2 + n},
                ],
              ),
          ),
        ],
      )
      await indexer.waitUntilIdle()
      let ofPairs = queries->Array.filter(query => query.for_->Utils.Array.notEmpty)
      t.expect((
        ofPairs->Array.filter(
          query =>
            query.for_->Array.includes("Swap")
              ? query.toBlock !== Bounded(400)
              : switch query.toBlock {
                | Bounded(toBlock) => toBlock > 600
                | Unbounded => true
                },
        ),
        await seen(indexer),
        await progress(indexer),
      )).toEqual((
        [],
        [
          ("Swap@100", 1),
          ("Swap@400", 1),
          ("Sync@100", 1),
          ("Sync@400", 1),
          ("Sync@401", 1),
          ("Sync@500", 2),
          ("Sync@600", 2),
        ],
        ["1000"],
      ))
    },
  )

  // Each is still stored, but keeps no partition for the rest of the run.
  scenario(
    ~handlers=onListed("Pair.Swap", ~number="{ _lte: 400 }"),
  )->Scenario.it(
    "holds one partition for all the contracts registered past it, however far apart",
    ~sources=[{chain: 1337, scriptedEventContract: "Factory", isWildcard: true}],
    async (~t, ~indexer, ~source) => {
      let source = source(1337)
      source.setAutoHeight(200_000)
      let queries = await answer(
        ~indexer,
        ~source,
        ~head=200_000,
        ~logs=[1, 2, 3, 4]->Array.map(n => creates(n * 40_000, address(n))),
      )
      await indexer.waitUntilIdle()
      let partitions = await indexer.metric("envio_indexing_partitions")
      t.expect((
        queries->Array.filter(query => query.for_->Array.includes("Swap")),
        partitions->Array.map(({value}) => value),
      )).toEqual(([], ["2"]))
    },
  )

  // Near the head every handler's query folds into one. It starts at the head
  // even when the wildcard one it folds into ended long before.
  scenario(
    ~handlers=onAny("Token.Transfer", ~number="{ _lte: 100 }") ++ onListed("Pair.Swap"),
    ~pairAddress=factory,
  )->Scenario.it("reads nothing again when the chain reaches its head", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let source = source(1337)
    source.setAutoHeight(50_000)
    let backfill = await answer(~indexer, ~source, ~head=50_000)
    await indexer.waitUntilIdle()
    source.setAutoHeight(50_001)
    await indexer.advanceTime(5_000)
    let atHead = await answer(
      ~indexer,
      ~source,
      ~head=50_001,
      ~logs=[log("Pair.Swap", 50_001, ~srcAddress=factory)],
    )
    await indexer.waitUntilIdle()
    t.expect((
      backfill
      ->Array.filter(query => query.for_->Array.includes("Transfer"))
      ->Array.map(query => query.toBlock),
      atHead,
      await seen(indexer),
      await progress(indexer),
    )).toEqual(([Bounded(100)], [ask(50_001, Unbounded, ["Swap"])], [("Swap@50001", 1)], ["50001"]))
  })

  // Pair's partition folds away at the head, though it ended long before, and
  // brings no block of its past back.
  scenario(
    ~handlers=onAny("Token.Transfer") ++ onListed("Pair.Swap", ~number="{ _lte: 100 }"),
    ~factoryAddress=factory,
  )->Scenario.it(
    "reads nothing again when a contract that ended joins the query at the head",
    ~sources=[{chain: 1337, scriptedEventContract: "Factory"}],
    async (~t, ~indexer, ~source) => {
      let source = source(1337)
      source.setAutoHeight(50_000)
      let logs = [creates(10, address(1)), log("Pair.Swap", 100, ~srcAddress=address(1))]
      let _ = await answer(~indexer, ~source, ~head=50_000, ~logs)
      await indexer.waitUntilIdle()
      source.setAutoHeight(50_001)
      await indexer.advanceTime(5_000)
      let atHead = await answer(~indexer, ~source, ~head=50_001, ~logs)
      await indexer.waitUntilIdle()
      t.expect((atHead, await seen(indexer), await progress(indexer))).toEqual((
        [ask(50_001, Unbounded, ["Transfer"])],
        [("Swap@100", 1)],
        ["50001"],
      ))
    },
  )

  scenario(
    ~handlers=onListed("Pair.Swap", ~number="{ _lte: 995 }"),
    ~factoryAddress=factory,
    ~maxReorgDepth=200,
  )->Scenario.it(
    "asks again for a registered contract after a reorg at the head below it",
    ~sources=[
      {
        chain: 1337,
        methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes],
        scriptedEventContract: "Factory",
      },
    ],
    async (~t, ~indexer, ~source) => {
      let source = source(1337)
      source.resolveGetHeightOrThrow(1000)
      let _ = await answer(
        ~indexer,
        ~source,
        ~head=1000,
        ~logs=[creates(10, address(1)), log("Pair.Swap", 980, ~srcAddress=address(1))],
      )
      await indexer.waitUntilIdle()
      source.resolveGetHeightOrThrow(1001)
      let _ = await answer(~indexer, ~source, ~head=1001)
      await indexer.waitUntilIdle()
      let beforeReorg = await seen(indexer)
      await Scenario.reorgAbove(
        ~indexer,
        ~source,
        ~head=1001,
        ~validUpTo=950,
        ~refetched=[log("Pair.Swap", 990, ~srcAddress=address(1))],
      )
      t.expect((beforeReorg, await seen(indexer))).toEqual(([("Swap@980", 1)], [("Swap@990", 1)]))
    },
  )

  scenario(
    ~handlers=`
indexer.onBlock(
  { name: "Stamps", where: () => ({ block: { number: { _lte: 200, _every: 100 } } }), fields: { block: ["timestamp"] } },
  async ({ block, context }) => seen(context, \`Stamps@\${block.number}\`),
);`,
  )->Scenario.it("ends the download of an onBlock handler's fields too", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let source = source(1337)
    source.setAutoHeight(1000)
    let queries = await answer(~indexer, ~source, ~head=1000)
    await indexer.advanceTime(5_000)
    t.expect((queries, await progress(indexer))).toEqual((
      [ask(0, Bounded(200), ["Stamps"])],
      ["1000"],
    ))
  })
})
