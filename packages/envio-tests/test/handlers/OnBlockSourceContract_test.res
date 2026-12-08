open Vitest

// A block handler selecting fields is a selection on the block table, which a
// source fetches like the log table: the query asks for the blocks, and the
// source routes each to the handlers that run on it.

let minerAddress = "0x000000000000000000000000000000000000beef"
let blockHash = number => "0x" ++ number->Int.toString(~radix=16)->String.padStart(64, "b")

let parsed: InternalTestIndexer.parsed = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: on-block-source-contract
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
`,
  ~schema=`
type Account {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onBlock(
  {
    name: "headers",
    where: () => ({ block: { number: { _gte: 10, _every: 2 } } }),
    fields: { block: ["timestamp", "miner"] },
  },
  async ({ block }) => {
    block.timestamp;
    block.miner;
  },
);

indexer.onBlock(
  {
    name: "sparse",
    where: () => ({ block: { number: { _gte: 10, _every: 5000 } } }),
    fields: { block: ["miner"] },
  },
  async ({ block }) => {
    block.miner;
  },
);

indexer.onBlock(
  {
    name: "early",
    where: () => ({ block: { number: { _gte: 0, _lte: 5 } } }),
    fields: { block: ["miner"] },
  },
  async ({ block }) => {
    block.miner;
  },
);
`,
  ~registerHandlers=true,
)

let onBlockRegistrations = () => {
  let chainRegistrations: HandlerRegister.chainRegistrations =
    parsed.registrations()->Utils.Dict.dangerouslyGetNonOption("1")->Option.getOrThrow
  chainRegistrations.onBlockRegistrations
}

let named = name => onBlockRegistrations()->Array.filter(reg => reg.name === name)

// The items a chain running `onBlockRegistrations` builds over the response's
// range, its blocks joined in. Block handler items aren't in the page: a build
// generates them from the handlers' schedule.
let buildItems = async (response: Source.itemsPage, ~onBlockRegistrations, ~fromBlock=10) => {
  let buffer = ChainBuffer.makeForChain(
    ~ecosystem=Evm,
    ~onEventRegistrations=[],
    ~onBlockRegistrations,
    ~shouldChecksum=false,
    ~addressStore=TestAddresses.storeOf(~contracts=[], ~addresses=[]),
  )
  await response.page->TestChainBuffer.buildAll(
    ~buffer,
    ~context={
      chainId: 1->ChainId.fromInt,
      ecosystem: Evm,
      onEventRegistrations: [],
      onBlockRegistrations,
      onTransactionRegistrations: [],
    },
    ~fromBlock,
    ~maxBlock=response.latestFetchedBlockNumber,
  )
}

let makeHyperSyncSource = (~url) => {
  let addressStore = TestAddresses.storeOf(~contracts=[], ~addresses=[])
  let source = TestSources.hyperSync(
    ~url,
    ~chainBuffer=TestChainBuffer.forChain(
      ~onEventRegistrations=[],
      ~onBlockRegistrations=onBlockRegistrations(),
      ~addressStore,
    ),
  )
  (source, addressStore->TestAddresses.emptySet)
}

let fetchOutcome = (
  source: Source.t,
  ~addressSet,
  ~fromBlock=10,
  ~onBlockRegistrations=named("headers"),
  ~toBlock=Some(13),
  // Far below the head, where a page's blocks aren't checked one by one.
  ~knownHeight=1_000,
  ~reorgableFrom=None,
) =>
  source.getItems(
    ~fromBlock,
    ~toBlock,
    ~addressSet,
    ~reorgableFrom,
    ~knownHeight,
    ~isHeadFetching=false,
    ~partitionId="0",
    ~selection=FetchState.makeSelection(~onEventRegistrations=[], ~onBlockRegistrations),
    ~retry=0,
  )

let fetch = async (
  source,
  ~addressSet,
  ~fromBlock=?,
  ~onBlockRegistrations=?,
  ~toBlock=?,
  ~knownHeight=?,
  ~reorgableFrom=?,
) =>
  switch (
    await source->fetchOutcome(
      ~addressSet,
      ~fromBlock?,
      ~onBlockRegistrations?,
      ~toBlock?,
      ~knownHeight?,
      ~reorgableFrom?,
    )
  ).result {
  | Ok(page) => page
  | Error(failure) => JsError.throwWithMessage(failure->Source.failureMessage)
  }

let header = number =>
  JSON.parseOrThrow(
    `{"number":${number->Int.toString},"timestamp":${(1_700_000_000 + number)
        ->Int.toString},"hash":"${blockHash(number)}","miner":"${minerAddress}"}`,
  )

type blockView = {number: int, timestamp?: int, miner?: Address.t}

// What a block handler runs with, once the page's blocks are joined in.
let materializedBlocks = async (page: Source.itemsPage) => {
  let items = await page->buildItems(~onBlockRegistrations=named("headers"))
  items->Array.map(item =>
    switch item {
    | Internal.Block({onBlockRegistration, blockNumber, ?block}) => (
        onBlockRegistration.name,
        blockNumber,
        block->Option.map(block => block->(Utils.magic: Internal.eventBlock => blockView)),
      )
    | Internal.Event(_) | Internal.Transaction(_) =>
      JsError.throwWithMessage("Expected a block item")
    }
  )
}

let makeRpcSource = (~url) => {
  let addressStore = TestAddresses.storeOf(~contracts=[], ~addresses=[])
  let source = TestSources.rpc(
    ~url,
    ~syncConfig={
      initialBlockInterval: 100,
      intervalCeiling: 100,
      backoffMillis: 1,
      queryTimeoutMillis: 1_000,
    },
    ~maxAddressesPerRequest=IndexerEnv.read().maxPartitionSize,
    ~chainBuffer=TestChainBuffer.forChain(
      ~onEventRegistrations=[],
      ~onBlockRegistrations=onBlockRegistrations(),
      ~addressStore,
    ),
  )
  (source, addressStore->TestAddresses.emptySet)
}

let rpcBlock = number => {
  let hex = n => "0x" ++ n->Int.toString(~radix=16)
  JSON.parseOrThrow(
    `{"number":"${hex(number)}","timestamp":"${hex(1_700_000_000 + number)}","hash":"${blockHash(
        number,
      )}","parentHash":"${blockHash(number - 1)}","miner":"${minerAddress}"}`,
  )
}

let getBlockCall = number =>
  MockRpcServer.expectCall(
    ~label=`block ${number->Int.toString}`,
    ~method="eth_getBlockByNumber",
    ~params=JSON.parseOrThrow(`["0x${number->Int.toString(~radix=16)}",false]`),
    ~reply=RpcResult(rpcBlock(number)),
  )

describe("A block handler selecting fields, fetched from an RPC", () => {
  // No log is asked for, and far below the head none of the blocks the
  // handler skips is read, the range's boundaries included.
  Async.it("reads the blocks the handler runs on, with its fields", async t => {
    let blocks = await MockRpcServer.withScenario(
      ~name="block handler page",
      ~calls=[10, 12]->Array.map(getBlockCall),
      async mock => {
        let (source, addressSet) = makeRpcSource(~url=mock.url)
        await (await source->fetch(~addressSet))->materializedBlocks
      },
    )

    t.expect(blocks).toEqual([
      (
        "headers",
        10,
        Some({
          number: 10,
          timestamp: 1_700_000_010,
          miner: minerAddress->Address.unsafeFromString,
        }),
      ),
      (
        "headers",
        12,
        Some({
          number: 12,
          timestamp: 1_700_000_012,
          miner: minerAddress->Address.unsafeFromString,
        }),
      ),
    ])
  })
})

describe("A block handler with no block to read, fetched from an RPC", () => {
  // A final range needs no reorg observation, so a page holding no handler
  // block makes no request and answers up to the next block a handler runs on.
  Async.it("reads nothing up to the next handler block in a final range", async t => {
    let latestFetchedBlockNumber = await MockRpcServer.withScenario(
      ~name="final range without a handler block",
      ~calls=[],
      async mock => {
        let (source, addressSet) = makeRpcSource(~url=mock.url)

        (
          await source->fetch(
            ~addressSet,
            ~fromBlock=11,
            ~onBlockRegistrations=named("sparse"),
            ~toBlock=Some(20_000),
            ~knownHeight=20_000,
          )
        ).latestFetchedBlockNumber
      },
    )

    t.expect(latestFetchedBlockNumber).toEqual(5009)
  })

  // Every block that can still be reorged is the page's reorg observation, so
  // it is read even with no handler block on it. The range's first block is
  // below them, where no reorg reaches, so it is not.
  Async.it("still reads the reorgable blocks of a range", async t => {
    let latestFetchedBlockNumber = await MockRpcServer.withScenario(
      ~name="reorgable range without a handler block",
      ~calls=Array.fromInitializer(~length=11, i => 100 + i)->Array.map(getBlockCall),
      async mock => {
        let (source, addressSet) = makeRpcSource(~url=mock.url)

        (
          await source->fetch(
            ~addressSet,
            ~fromBlock=11,
            ~onBlockRegistrations=named("sparse"),
            ~toBlock=Some(20_000),
            ~knownHeight=20_000,
            ~reorgableFrom=Some(100),
          )
        ).latestFetchedBlockNumber
      },
    )

    t.expect(latestFetchedBlockNumber).toEqual(110)
  })
})

describe("A block handler selecting fields, fetched from HyperSync", () => {
  // The range's last block runs no handler, yet the page has read it.
  Async.it("asks for every block in the range with the selected fields", async t => {
    let (queries, latestFetchedBlockNumber) = await MockHyperSyncServer.withServer(
      ~height=100,
      async server => {
        let (source, addressSet) = makeHyperSyncSource(~url=server->MockHyperSyncServer.url)
        server->MockHyperSyncServer.pushResponse({blocks: [10, 11, 12, 13]->Array.map(header)})
        let page = await source->fetch(~addressSet)
        (server->MockHyperSyncServer.takeQueries, page.latestFetchedBlockNumber)
      },
    )

    t.expect((queries, latestFetchedBlockNumber)).toEqual((
      [
        JSON.parseOrThrow(`{
        "from_block": 10,
        "to_block": 14,
        "include_all_blocks": true,
        "field_selection": {"block": ["hash", "miner", "number", "timestamp"]}
      }`),
      ],
      13,
    ))
  })

  // A selection with nothing to read in the range holds nothing there; on SVM,
  // a query selecting nothing would even return every instruction.
  Async.it("sends no query when no handler runs in the range", async t => {
    let (queries, latestFetchedBlockNumber) = await MockHyperSyncServer.withServer(
      ~height=100,
      async server => {
        let (source, addressSet) = makeHyperSyncSource(~url=server->MockHyperSyncServer.url)
        let page = await source->fetch(~addressSet, ~onBlockRegistrations=named("early"))
        (server->MockHyperSyncServer.takeQueries, (page.latestFetchedBlockNumber, page.knownHeight))
      },
    )

    // Asking nothing, the source learned no height of its own to report.
    t.expect((queries, latestFetchedBlockNumber)).toEqual(([], (13, None)))
  })

  // Over blocks that can still be reorged the page's hashes feed reorg
  // detection, so it is sent even with no handler block to read.
  Async.it("still sends a query over reorgable blocks when no handler runs in them", async t => {
    let queries = await MockHyperSyncServer.withServer(
      ~height=100,
      async server => {
        let (source, addressSet) = makeHyperSyncSource(~url=server->MockHyperSyncServer.url)
        server->MockHyperSyncServer.pushResponse({blocks: [10, 11, 12, 13]->Array.map(header)})
        let _ = await source->fetch(
          ~addressSet,
          ~onBlockRegistrations=named("early"),
          ~reorgableFrom=Some(10),
        )
        server->MockHyperSyncServer.takeQueries
      },
    )

    t.expect(queries).toEqual([
      JSON.parseOrThrow(`{
        "from_block": 10,
        "to_block": 14,
        "include_all_blocks": true,
        "field_selection": {"block": ["hash", "number", "timestamp"]}
      }`),
    ])
  })

  // Every block between two a handler runs on would cost more to read than a
  // request per handler block, so the page reads the one block and answers for
  // the gap up to the next.
  Async.it("reads a sparse handler's block alone and claims the gap after it", async t => {
    let (queries, page, items) = await MockHyperSyncServer.withServer(
      ~height=20_000,
      async server => {
        let (source, addressSet) = makeHyperSyncSource(~url=server->MockHyperSyncServer.url)
        server->MockHyperSyncServer.pushResponse({blocks: [header(10)]})
        let page = await source->fetch(
          ~addressSet,
          ~onBlockRegistrations=named("sparse"),
          ~toBlock=Some(20_000),
          ~knownHeight=20_000,
        )
        let items = await page->buildItems(~onBlockRegistrations=named("sparse"))
        (server->MockHyperSyncServer.takeQueries, page, items)
      },
    )

    t.expect((
      queries,
      page.latestFetchedBlockNumber,
      items->Array.map(
        item =>
          switch item {
          | Event({blockNumber}) | Block({blockNumber}) | Transaction({blockNumber}) => blockNumber
          },
      ),
    )).toEqual((
      [
        JSON.parseOrThrow(`{
        "from_block": 10,
        "to_block": 11,
        "include_all_blocks": true,
        "field_selection": {"block": ["hash", "miner", "number", "timestamp"]}
      }`),
      ],
      5009,
      [10],
    ))
  })

  // A single-block read leaves the claimed gap unread, so the next page could
  // not link to it. Where that gap can still be reorged, the page reads its
  // whole range instead, before the indexer is realtime as well as after.
  Async.it("reads a sparse handler's range whole once it reaches reorgable blocks", async t => {
    let (queries, latestFetchedBlockNumber) = await MockHyperSyncServer.withServer(
      ~height=20_000,
      async server => {
        let (source, addressSet) = makeHyperSyncSource(~url=server->MockHyperSyncServer.url)
        server->MockHyperSyncServer.pushResponse({
          blocks: [10, 5010, 10_010, 15_010]->Array.map(header),
          nextBlock: 20_001,
        })
        let page = await source->fetch(
          ~addressSet,
          ~onBlockRegistrations=named("sparse"),
          ~toBlock=Some(20_000),
          ~knownHeight=20_000,
          ~reorgableFrom=Some(19_800),
        )
        (server->MockHyperSyncServer.takeQueries, page.latestFetchedBlockNumber)
      },
    )

    t.expect((queries, latestFetchedBlockNumber)).toEqual((
      [
        JSON.parseOrThrow(`{
        "from_block": 10,
        "to_block": 20001,
        "include_all_blocks": true,
        "field_selection": {"block": ["hash", "miner", "number", "timestamp"]}
      }`),
      ],
      20_000,
    ))
  })

  // A query open to the head reads up to the height the chain knows, so the
  // gap a page claims never runs past it.
  Async.it("bounds an open-ended sparse page at the known height", async t => {
    let (queries, latestFetchedBlockNumber) = await MockHyperSyncServer.withServer(
      ~height=100,
      async server => {
        let (source, addressSet) = makeHyperSyncSource(~url=server->MockHyperSyncServer.url)
        server->MockHyperSyncServer.pushResponse({blocks: [header(10)]})
        let page = await source->fetch(
          ~addressSet,
          ~onBlockRegistrations=named("sparse"),
          ~toBlock=None,
          ~knownHeight=100,
        )
        (server->MockHyperSyncServer.takeQueries, page.latestFetchedBlockNumber)
      },
    )

    t.expect((queries, latestFetchedBlockNumber)).toEqual((
      [
        JSON.parseOrThrow(`{
        "from_block": 10,
        "to_block": 11,
        "include_all_blocks": true,
        "field_selection": {"block": ["hash", "miner", "number", "timestamp"]}
      }`),
      ],
      100,
    ))
  })

  // A chain whose end block is still ahead queries up to it.
  Async.it("bounds a sparse page ending past the head at the known height", async t => {
    let latestFetchedBlockNumber = await MockHyperSyncServer.withServer(
      ~height=100,
      async server => {
        let (source, addressSet) = makeHyperSyncSource(~url=server->MockHyperSyncServer.url)
        server->MockHyperSyncServer.pushResponse({blocks: [header(10)]})
        let page = await source->fetch(
          ~addressSet,
          ~onBlockRegistrations=named("sparse"),
          ~toBlock=Some(20_000),
          ~knownHeight=100,
        )
        page.latestFetchedBlockNumber
      },
    )

    t.expect(latestFetchedBlockNumber).toEqual(100)
  })

  // Every hash of a range that can still be reorged is kept for reorg
  // detection, so its page is read whole even for a sparse handler.
  Async.it("reads every block of a page reaching reorgable blocks", async t => {
    let queries = await MockHyperSyncServer.withServer(
      ~height=20_000,
      async server => {
        let (source, addressSet) = makeHyperSyncSource(~url=server->MockHyperSyncServer.url)
        server->MockHyperSyncServer.pushResponse({blocks: [10, 11, 12, 13]->Array.map(header)})
        let _ = await source->fetch(
          ~addressSet,
          ~onBlockRegistrations=named("sparse"),
          ~knownHeight=20_000,
          ~reorgableFrom=Some(13),
        )
        server->MockHyperSyncServer.takeQueries
      },
    )

    t.expect(queries).toEqual([
      JSON.parseOrThrow(`{
        "from_block": 10,
        "to_block": 14,
        "include_all_blocks": true,
        "field_selection": {"block": ["hash", "miner", "number", "timestamp"]}
      }`),
    ])
  })

  // A page reading every block for its handlers is bounded by its range, not
  // a block cap: a cap would differ between queries and defeat the server's
  // query cache. Open-ended, it ends where the handlers have run a page's
  // worth of times — every 2 blocks from block 10, 5,000 runs end at 10,009.
  Async.it("bounds an open-ended page reading every block by its range", async t => {
    let queries = await MockHyperSyncServer.withServer(
      ~height=100_000,
      async server => {
        let (source, addressSet) = makeHyperSyncSource(~url=server->MockHyperSyncServer.url)
        server->MockHyperSyncServer.pushResponse({
          blocks: [10, 11, 12, 13]->Array.map(header),
          nextBlock: 14,
        })
        let _ = await source->fetch(~addressSet, ~toBlock=None, ~knownHeight=100_000)
        server->MockHyperSyncServer.takeQueries
      },
    )

    t.expect(queries).toEqual([
      JSON.parseOrThrow(`{
        "from_block": 10,
        "to_block": 10010,
        "include_all_blocks": true,
        "field_selection": {"block": ["hash", "miner", "number", "timestamp"]}
      }`),
    ])
  })

  Async.it("routes the blocks the handler runs on, with its fields", async t => {
    let blocks = await MockHyperSyncServer.withServer(
      ~height=100,
      async server => {
        let (source, addressSet) = makeHyperSyncSource(~url=server->MockHyperSyncServer.url)
        server->MockHyperSyncServer.pushResponse({blocks: [10, 11, 12, 13]->Array.map(header)})
        await (await source->fetch(~addressSet))->materializedBlocks
      },
    )

    t.expect(blocks).toEqual([
      (
        "headers",
        10,
        Some({
          number: 10,
          timestamp: 1_700_000_010,
          miner: minerAddress->Address.unsafeFromString,
        }),
      ),
      (
        "headers",
        12,
        Some({
          number: 12,
          timestamp: 1_700_000_012,
          miner: minerAddress->Address.unsafeFromString,
        }),
      ),
    ])
  })

  // HyperSync returns every block of the range when asked to, so a missing one
  // is a bad answer — not a block the handler can skip.
  Async.it("rejects a page missing a block the handler runs on", async t => {
    let error = await MockHyperSyncServer.withServer(
      ~height=100,
      async server => {
        let (source, addressSet) = makeHyperSyncSource(~url=server->MockHyperSyncServer.url)
        server->MockHyperSyncServer.pushResponse({blocks: [10, 11, 13]->Array.map(header)})
        switch (await source->fetchOutcome(~addressSet)).result {
        | Ok(_) => None
        | Error(failure) => Some(failure)
        }
      },
    )

    t.expect(error).toEqual(
      Some(
        WrongSourceForQuery({
          message: "Source returned invalid data with missing required fields: block",
        }),
      ),
    )
  })
})
