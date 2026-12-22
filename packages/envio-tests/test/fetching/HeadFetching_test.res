open Vitest

// Near the head a chain asks about each new block in one query: the dynamic
// contracts address-free, and the contracts listed in config.yaml by their
// addresses, in the same query. Contracts a factory registers in one block
// are caught up in one query, whatever their contracts.
let scenario = Scenario.make(
  ~configYaml=`
name: head-fetching
rollback_on_reorg: false
contracts:
  - name: Factory
    events:
      - event: "Created()"
  - name: Pair
    events:
      - event: "Swap()"
  - name: Token
    events:
      - event: "Minted()"
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Factory
        address: "0x00000000000000000000000000000000000000ff"
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  // The factory's registrations come from the scripted source's items.
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Factory", event: "Created" }, async () => {});
indexer.onEvent({ contract: "Pair", event: "Swap" }, async () => {});
indexer.onEvent({ contract: "Token", event: "Minted" }, async () => {});
`,
)

let factory = "0x00000000000000000000000000000000000000ff"
let address = n => `0x${n->Int.toString->String.padStart(40, "0")}`

type registerOps = {add: Address.t => unit}
type registerContext = {chain: {"Pair": registerOps, "Token": registerOps}}

// The factory creates a pair and its token in `blockNumber`.
let createdAt = (blockNumber, ~pair, ~token): ScriptedSource.itemMock => {
  blockNumber,
  logIndex: 0,
  contractRegister: async args => {
    let context = args.context->(Utils.magic: Internal.contractRegisterContext => registerContext)
    context.chain["Pair"].add(pair->Address.unsafeFromString)
    context.chain["Token"].add(token->Address.unsafeFromString)
  },
}

let upTo = (~items=[], ~knownHeight=?, block) => ScriptedSource.Respond({
  items,
  latestFetchedBlockNumber: block,
  ?knownHeight,
})

// Each query a step answers, as (fromBlock, toBlock, addresses, contracts
// fetched address-free), sorted so the order a partition lists them in
// doesn't matter.
let record = (asked: array<_>) =>
  (query: ScriptedSource.pendingItemsQuery) => {
    asked
    ->Array.push((
      query.fromBlock,
      query.toBlock,
      query->ScriptedSource.addresses->Array.map(Address.toString)->Array.toSorted(String.compare),
      (query->ScriptedSource.selection).clientFilteredContracts->Option.map(names =>
        names->Array.toSorted(String.compare)
      ),
    ))
    ->ignore
    true
  }

describe("Fetching at the head", () => {
  scenario->Scenario.it(
    "asks about a new block in one query, and catches up one block's registrations in one query",
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      sourceMock.resolveGetHeightOrThrow(300)
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 1,
          reply: upTo(~items=[createdAt(10, ~pair=address(1), ~token=address(2))], 300),
        },
      ])
      await sourceMock.expectItemsQueries([
        {fromBlock: 10, address: address(1), reply: upTo(300)},
        {fromBlock: 10, address: address(2), reply: upTo(300)},
      ])

      let asked = []
      sourceMock.resolveGetHeightOrThrow(301)
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 301,
          where: record(asked),
          reply: upTo(
            ~items=[createdAt(301, ~pair=address(3), ~token=address(4))],
            ~knownHeight=301,
            301,
          ),
        },
      ])
      await sourceMock.expectItemsQueries([
        {fromBlock: 301, toBlock: Bounded(301), where: record(asked), reply: upTo(301)},
      ])
      await indexer.getBatchWritePromise()

      sourceMock.resolveGetHeightOrThrow(302)
      await sourceMock.expectItemsQueries([
        {fromBlock: 302, where: record(asked), reply: upTo(~knownHeight=302, 302)},
      ])

      t.expect(
        (asked, sourceMock.pendingItemsQueries->Array.length),
        ~message="each head block is one query carrying the factory's address and fetching Pair and Token address-free; block 301's registrations are caught up in one query; nothing else is asked",
      ).toEqual((
        [
          (301, ScriptedSource.Unbounded, [factory], Some(["Pair", "Token"])),
          (301, ScriptedSource.Bounded(301), [address(3), address(4)], None),
          (302, ScriptedSource.Unbounded, [factory], Some(["Pair", "Token"])),
        ],
        0,
      ))
    },
  )
})

// Pair is listed in config.yaml beside a static Oracle, sharing a partition
// that is still in flight when the factory first registers a Pair: that
// partition isn't split, and keeps both contracts' addresses.
let mixedScenario = Scenario.make(
  ~configYaml=`
name: head-fetching-mixed
rollback_on_reorg: false
contracts:
  - name: Pair
    events:
      - event: "Swap()"
  - name: Oracle
    events:
      - event: "Updated()"
  - name: Factory
    events:
      - event: "Created()"
  - name: Token
    events:
      - event: "Minted()"
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Pair
        address: "0x00000000000000000000000000000000000000ee"
      - name: Oracle
        address: "0x00000000000000000000000000000000000000aa"
      - name: Factory
        address: "0x00000000000000000000000000000000000000ff"
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Pair", event: "Swap" }, async () => {});
indexer.onEvent({ contract: "Oracle", event: "Updated" }, async () => {});
indexer.onEvent({ contract: "Factory", event: "Created" }, async () => {});
indexer.onEvent({ contract: "Token", event: "Minted" }, async () => {});
`,
)

let oracle = "0x00000000000000000000000000000000000000aa"

describe("Fetching at the head with a config partition that shares a dynamic contract", () => {
  mixedScenario->Scenario.it(
    "asks about a new block in one query",
    ~sources=[{chain: 1337}],
    ~maxAddrInPartition=2,
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      sourceMock.resolveGetHeightOrThrow(300)
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 1,
          address: factory,
          reply: upTo(~items=[createdAt(10, ~pair=address(1), ~token=address(2))], 300),
        },
        {fromBlock: 1, address: oracle, reply: LeavePending},
      ])
      await sourceMock.expectItemsQueries([
        {fromBlock: 1, address: oracle, reply: upTo(300)},
        {fromBlock: 10, address: address(1), reply: upTo(300)},
        {fromBlock: 10, address: address(2), reply: upTo(300)},
      ])

      let asked = []
      sourceMock.resolveGetHeightOrThrow(301)
      await sourceMock.expectItemsQueries([
        {fromBlock: 301, where: record(asked), reply: upTo(~knownHeight=301, 301)},
      ])
      await indexer.getBatchWritePromise()

      t.expect(
        (asked, sourceMock.pendingItemsQueries->Array.length),
        ~message="the factory's and the oracle's addresses go in the head query, Pair and Token are fetched address-free, and nothing else is asked",
      ).toEqual(([(301, ScriptedSource.Unbounded, [oracle, factory], Some(["Pair", "Token"]))], 0))
    },
  )
})

// A wildcard event gives the chain its address-free partition from the start,
// so a dynamic partition behind it at the head leaves a backfill to re-read.
let backfillScenario = Scenario.make(
  ~configYaml=`
name: head-fetching-backfill
rollback_on_reorg: false
contracts:
  - name: Factory
    events:
      - event: "Created()"
  - name: Oracle
    events:
      - event: "Updated()"
  - name: Pair
    events:
      - event: "Swap()"
  - name: Token
    events:
      - event: "Transfer()"
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Factory
        address: "0x00000000000000000000000000000000000000ff"
      - name: Oracle
        address: "0x00000000000000000000000000000000000000aa"
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Factory", event: "Created" }, async () => {});
indexer.onEvent({ contract: "Oracle", event: "Updated" }, async () => {});
indexer.onEvent({ contract: "Pair", event: "Swap" }, async () => {});
indexer.onEvent({ contract: "Token", event: "Transfer", wildcard: true }, async () => {});
`,
)

let pairCreatedAt = (blockNumber, pair): ScriptedSource.itemMock => {
  blockNumber,
  logIndex: 0,
  contractRegister: async args => {
    let context = args.context->(Utils.magic: Internal.contractRegisterContext => registerContext)
    context.chain["Pair"].add(pair->Address.unsafeFromString)
  },
}

describe("Fetching at the head with a config partition over the address cap", () => {
  backfillScenario->Scenario.it(
    "keeps the address-free backfill running when the factory registers at the head",
    ~sources=[{chain: 1337}],
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      // Held so the chain learns of block 301 before it has processed anything:
      // what it processed sizes the queries it sends side by side.
      let holdProcessing = ScriptedSource.Gate.make()
      let firstPair = {
        ...pairCreatedAt(10, address(1)),
        ScriptedSource.handler: _ => holdProcessing.wait(),
      }
      sourceMock.resolveGetHeightOrThrow(300)
      await sourceMock.expectItemsQueries([
        {fromBlock: 1, address: factory, reply: upTo(~items=[firstPair], 300)},
        {fromBlock: 1, address: oracle, reply: upTo(300)},
        {fromBlock: 1, reply: upTo(300)},
      ])
      await sourceMock.expectItemsQueries([{fromBlock: 10, address: address(1), reply: upTo(250)}])
      await sourceMock.expectItemsQueries([
        {fromBlock: 251, address: address(1), reply: LeavePending},
      ])

      // At the head the factory folds into ChainWide, which then holds its one
      // address; the oracle's partition doesn't fit and keeps its own query.
      // Pair's partition is retired with its query in flight, leaving 251 to
      // 300 to re-read address-free.
      sourceMock.resolveGetHeightOrThrow(301)
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 301,
          address: factory,
          reply: upTo(~items=[pairCreatedAt(301, address(2))], 301),
        },
        {fromBlock: 301, address: oracle, reply: LeavePending},
        {fromBlock: 251, toBlock: Bounded(300), reply: LeavePending},
        {fromBlock: 251, address: address(1), reply: LeavePending},
      ])
      await sourceMock.expectItemsQueries([
        {fromBlock: 301, toBlock: Bounded(301), address: address(2), reply: LeavePending},
        {fromBlock: 301, address: oracle, reply: LeavePending},
        {fromBlock: 251, toBlock: Bounded(300), reply: LeavePending},
        {fromBlock: 251, address: address(1), reply: LeavePending},
      ])
      holdProcessing.release()
      await indexer.getBatchWritePromise()

      t.expect(
        sourceMock.pendingItemsQueries->Array.map(query => (query.fromBlock, query.toBlock)),
        ~message="the registration at 301 adds its catch-up and asks for 251 to 300 no second time",
      ).toEqual([
        (251, ScriptedSource.Unbounded),
        (251, ScriptedSource.Bounded(300)),
        (301, ScriptedSource.Unbounded),
        (301, ScriptedSource.Bounded(301)),
      ])
    },
  )
})

// https://github.com/enviodev/hyperindex/issues/1922
// The last backfill page reaches the head with a factory event and reports a
// newer head. Head fetching would fetch the contracts it registers
// address-free from their block, so it waits while that block is further
// behind the head than the head fetching distance.
describe("Entering head fetching with contractRegister still to run", () => {
  let lastBackfillPage = async (sourceMock: ScriptedSource.t, ~createdAtBlock) => {
    sourceMock.resolveGetHeightOrThrow(300)
    await sourceMock.expectItemsQueries([
      {
        fromBlock: 1,
        reply: upTo(
          ~items=[createdAt(createdAtBlock, ~pair=address(1), ~token=address(2))],
          ~knownHeight=301,
          300,
        ),
      },
    ])
  }

  scenario->Scenario.it(
    "waits while the event is far behind the head",
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      await sourceMock->lastBackfillPage(~createdAtBlock=10)
      await sourceMock.expectItemsQueries([
        {fromBlock: 10, address: address(1), reply: LeavePending},
        {fromBlock: 10, address: address(2), reply: LeavePending},
        {fromBlock: 301, address: factory, reply: LeavePending},
      ])
      await indexer.getBatchWritePromise()

      t.expect(
        sourceMock->ItemsQueryView.ClientFiltered.pendingQueries,
        ~message="the new contracts are fetched by their addresses from block 10, and nothing address-free",
      ).toEqual([
        {
          partitionId: "0",
          fromBlock: 301,
          toBlock: Unbounded,
          addresses: [factory],
          clientFilteredContracts: None,
        },
        {
          partitionId: "1",
          fromBlock: 10,
          toBlock: Unbounded,
          addresses: [address(1)],
          clientFilteredContracts: None,
        },
        {
          partitionId: "2",
          fromBlock: 10,
          toBlock: Unbounded,
          addresses: [address(2)],
          clientFilteredContracts: None,
        },
      ])
    },
  )

  scenario->Scenario.it(
    "starts when the event is within the head fetching distance",
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      await sourceMock->lastBackfillPage(~createdAtBlock=250)
      await sourceMock.expectItemsQueries([
        {fromBlock: 250, reply: LeavePending},
        {fromBlock: 301, reply: LeavePending},
      ])
      await indexer.getBatchWritePromise()

      t.expect(
        sourceMock->ItemsQueryView.ClientFiltered.pendingQueries,
        ~message="the chain fetches at the head, and the new contracts address-free from block 250; the query to 301 was in flight before they were registered",
      ).toEqual([
        {
          partitionId: "0",
          fromBlock: 301,
          toBlock: Unbounded,
          addresses: [factory],
          clientFilteredContracts: None,
        },
        {
          partitionId: "1",
          fromBlock: 250,
          toBlock: Unbounded,
          addresses: [factory],
          clientFilteredContracts: Some(["Pair", "Token"]),
        },
      ])
    },
  )
})
