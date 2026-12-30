// One EVM chain's logs, served by a real local HyperSync server and a real
// local JSON-RPC server at once, so a config.yaml can point a chain at either
// and the whole indexer loop (query building, the request, decoding, routing)
// runs as it would against a provider. Both servers answer a query with the
// logs its filter matches, the way a provider does, so a filter the source
// failed to send shows up as rows the indexer should never have written.

type log = {
  blockNumber: int,
  logIndex: int,
  address: string,
  topics: array<string>,
  data?: string,
  // Defaults to the log index: every log its own transaction.
  transactionIndex?: int,
}

// A mined transaction. `to` absent is a contract creation, `status` defaults
// to 1 (succeeded).
type transaction = {
  blockNumber: int,
  transactionIndex: int,
  from: string,
  to?: string,
  input?: string,
  value?: bigint,
  status?: int,
  gasUsed?: bigint,
}

type servers = {hyperSync: MockHyperSyncServer.t, rpc: MockRpcServer.t}

// The config.yaml naming the servers' urls is parsed while vitest collects,
// before any hook runs, so the ports are fixed and unique to the file.
type t = {
  hyperSyncPort: int,
  rpcPort: int,
  height: int,
  mutable servers: option<servers>,
}

let url = port => `http://127.0.0.1:${port->Int.toString}`

let hex = n => "0x" ++ n->Int.toString(~radix=16)
let word = body => "0x" ++ body->String.padStart(64, "0")
let dropPrefix = s => s->String.slice(~start=2, ~end=s->String.length)

// An indexed address as the topic Solidity emits for it.
let addressTopic = address => address->String.toLowerCase->dropPrefix->word
let uintTopic = n => n->BigInt.toString(~radix=16)->word

let blockHash = blockNumber => blockNumber->Int.toString(~radix=16)->word
let transactionHashAt = (~blockNumber, ~transactionIndex) =>
  ("a" ++ blockNumber->Int.toString(~radix=16) ++ "0" ++ transactionIndex->Int.toString(~radix=16))
    ->word
let logTransactionIndex = (log: log) => log.transactionIndex->Option.getOr(log.logIndex)
let transactionHash = (log: log) =>
  transactionHashAt(~blockNumber=log.blockNumber, ~transactionIndex=log->logTransactionIndex)
let ownHash = (transaction: transaction) =>
  transactionHashAt(
    ~blockNumber=transaction.blockNumber,
    ~transactionIndex=transaction.transactionIndex,
  )

let hexBigInt = value => "0x" ++ value->BigInt.toString(~radix=16)

let hyperSyncTransaction = (transaction: transaction) => {
  let row = dict{
    "block_number": JSON.Number(transaction.blockNumber->Int.toFloat),
    "transaction_index": JSON.Number(transaction.transactionIndex->Int.toFloat),
    "hash": JSON.String(transaction->ownHash),
    "from": JSON.String(transaction.from),
    "input": JSON.String(transaction.input->Option.getOr("0x")),
    "value": JSON.String(transaction.value->Option.getOr(0n)->hexBigInt),
    "status": JSON.Number(transaction.status->Option.getOr(1)->Int.toFloat),
    "gas_used": JSON.String(transaction.gasUsed->Option.getOr(21000n)->hexBigInt),
  }
  switch transaction.to {
  | Some(to) => row->Dict.set("to", JSON.String(to))
  | None => ()
  }
  JSON.Object(row)
}

let hyperSyncChain = (~logs, ~transactions=[], ~height): MockHyperSyncServer.chain => {
  blocks: Array.fromInitializer(~length=height + 1, number => JSON.Object(
    dict{
      "number": JSON.Number(number->Int.toFloat),
      "timestamp": JSON.Number(number->Int.toFloat),
      "hash": JSON.String(number->blockHash),
    },
  )),
  transactions: transactions->Array.map(hyperSyncTransaction),
  logs: logs->Array.map((log: log) => {
    let row = dict{
      "block_number": JSON.Number(log.blockNumber->Int.toFloat),
      "log_index": JSON.Number(log.logIndex->Int.toFloat),
      "transaction_index": JSON.Number(log->logTransactionIndex->Int.toFloat),
      "address": JSON.String(log.address),
      "data": JSON.String(log.data->Option.getOr("0x")),
    }
    log.topics->Array.forEachWithIndex((topic, index) =>
      row->Dict.set(`topic${index->Int.toString}`, JSON.String(topic))
    )
    JSON.Object(row)
  }),
}

let rpcLog = (log: log) => JSON.Object(
  dict{
    "address": JSON.String(log.address),
    "topics": JSON.Array(log.topics->Array.map(topic => JSON.String(topic))),
    "data": JSON.String(log.data->Option.getOr("0x")),
    "blockNumber": JSON.String(log.blockNumber->hex),
    "blockHash": JSON.String(log.blockNumber->blockHash),
    "transactionHash": JSON.String(log->transactionHash),
    "transactionIndex": JSON.String(log->logTransactionIndex->hex),
    "logIndex": JSON.String(log.logIndex->hex),
    "removed": JSON.Boolean(false),
  },
)

let sameHex = (a, b) => a->String.toLowerCase === b->String.toLowerCase

// eth_getLogs' value matching: null matches anything, a list matches any of
// its members, and hex compares without regard to case.
let rpcValueMatches = (filterValue: JSON.t, actual: option<string>) =>
  switch (filterValue, actual) {
  | (JSON.Null, _) => true
  | (_, None) => false
  | (JSON.String(expected), Some(actual)) => sameHex(expected, actual)
  | (JSON.Array(expected), Some(actual)) =>
    expected->Array.some(value =>
      switch value {
      | JSON.String(expected) => sameHex(expected, actual)
      | _ => false
      }
    )
  | _ => false
  }

let quantity = json =>
  json
  ->JSON.Decode.string
  ->Option.flatMap(s => s->dropPrefix->Int.fromString(~radix=16))
  ->Option.getOrThrow(~message="expected a hex quantity")

@module("viem") external keccak256: string => string = "keccak256"

// The three bits of a block's 2048-bit logsBloom that `value` sets: the low 11
// bits of each of the first three byte pairs of its keccak256.
let bloomBits = value => {
  let hash = value->keccak256->dropPrefix
  let byteAt = index =>
    hash
    ->String.slice(~start=2 * index, ~end=2 * index + 2)
    ->Int.fromString(~radix=16)
    ->Option.getOrThrow(~message="expected a keccak256 byte")
  [0, 1, 2]->Array.map(pair =>
    Int.bitwiseAnd(Int.bitwiseOr(Int.shiftLeft(byteAt(2 * pair), 8), byteAt(2 * pair + 1)), 2047)
  )
}

// The logsBloom a node puts in the header of a block holding `logs`: every
// log's address and topics, each setting its three bits.
let logsBloom = (logs: array<log>) => {
  let bytes = Array.make(~length=256, 0)
  logs->Array.forEach((log: log) =>
    [log.address, ...log.topics]->Array.forEach(value =>
      value
      ->bloomBits
      ->Array.forEach(
        bit => {
          let index = 255 - bit / 8
          bytes->Array.setUnsafe(
            index,
            Int.bitwiseOr(bytes->Array.getUnsafe(index), Int.shiftLeft(1, bit - bit / 8 * 8)),
          )
        },
      )
    )
  )
  "0x" ++
  bytes->Array.map(byte => byte->Int.toString(~radix=16)->String.padStart(2, "0"))->Array.join("")
}

// `logs` are the block's own, which its logsBloom summarises.
let rpcBlock = (~logs=[], blockNumber) => JSON.Object(
  dict{
    "number": JSON.String(blockNumber->hex),
    "timestamp": JSON.String(blockNumber->hex),
    "hash": JSON.String(blockNumber->blockHash),
    "parentHash": JSON.String((blockNumber - 1)->Pervasives.max(0)->blockHash),
    "logsBloom": JSON.String(
      logs->Array.filter((log: log) => log.blockNumber == blockNumber)->logsBloom,
    ),
  },
)

// A filter naming a `blockHash` (EIP-234) asks for that one block instead of a
// range.
let rpcFilterMatches = (filter: dict<JSON.t>, log: log) => {
  let inRange = switch filter->Dict.get("blockHash") {
  | Some(JSON.String(hash)) => sameHex(hash, log.blockNumber->blockHash)
  | _ =>
    log.blockNumber >= filter->Dict.getUnsafe("fromBlock")->quantity &&
      log.blockNumber <= filter->Dict.getUnsafe("toBlock")->quantity
  }
  let addressMatches = switch filter->Dict.get("address") {
  | None => true
  | Some(value) => rpcValueMatches(value, Some(log.address))
  }
  let topicsMatch = switch filter->Dict.get("topics") {
  | None => true
  | Some(JSON.Array(constraints)) =>
    constraints->Array.everyWithIndex((value, index) =>
      rpcValueMatches(value, log.topics->Array.get(index))
    )
  | Some(_) => false
  }
  inRange && addressMatches && topicsMatch
}

// A transaction as `eth_getTransactionByHash` and a full block's
// `transactions` spell it.
let rpcTransaction = (transaction: transaction) => {
  let object = dict{
    "blockNumber": JSON.String(transaction.blockNumber->hex),
    "blockHash": JSON.String(transaction.blockNumber->blockHash),
    "transactionIndex": JSON.String(transaction.transactionIndex->hex),
    "hash": JSON.String(transaction->ownHash),
    "from": JSON.String(transaction.from),
    "to": switch transaction.to {
    | Some(to) => JSON.String(to)
    | None => JSON.Null
    },
    "input": JSON.String(transaction.input->Option.getOr("0x")),
    "value": JSON.String(transaction.value->Option.getOr(0n)->hexBigInt),
    "gas": JSON.String("0x5208"),
    "nonce": JSON.String(transaction.transactionIndex->hex),
    "type": JSON.String("0x0"),
  }
  JSON.Object(object)
}

let rpcReceipt = (transaction: transaction) => JSON.Object(
  dict{
    "blockNumber": JSON.String(transaction.blockNumber->hex),
    "blockHash": JSON.String(transaction.blockNumber->blockHash),
    "transactionIndex": JSON.String(transaction.transactionIndex->hex),
    "transactionHash": JSON.String(transaction->ownHash),
    "from": JSON.String(transaction.from),
    "to": switch transaction.to {
    | Some(to) => JSON.String(to)
    | None => JSON.Null
    },
    "status": JSON.String(transaction.status->Option.getOr(1)->hex),
    "gasUsed": JSON.String(transaction.gasUsed->Option.getOr(21000n)->hexBigInt),
    "cumulativeGasUsed": JSON.String(transaction.gasUsed->Option.getOr(21000n)->hexBigInt),
    "effectiveGasPrice": JSON.String("0x1"),
    "logsBloom": JSON.String("0x" ++ String.repeat("0", 512)),
    "type": JSON.String("0x0"),
  },
)

let findByHash = (transactions: array<transaction>, hash) =>
  transactions->Array.find(transaction => sameHex(transaction->ownHash, hash))

let rpcResult = (~logs, ~transactions=[], ~height, ~method, ~params) => {
  let arg = i => params->JSON.Decode.array->Option.getOrThrow->Array.getUnsafe(i)
  let byHash = (hash, render) =>
    switch transactions->findByHash(hash->JSON.Decode.string->Option.getOrThrow) {
    | Some(transaction) => render(transaction)
    | None => JSON.Null
    }
  switch method {
  | "eth_chainId" => JSON.String("0x1")
  | "eth_blockNumber" => JSON.String(height->hex)
  | "eth_getBlockByNumber" =>
    let blockNumber = arg(0)->quantity
    switch (rpcBlock(~logs, blockNumber), arg(1)) {
    | (JSON.Object(block), JSON.Boolean(true)) =>
      block->Dict.set(
        "transactions",
        JSON.Array(
          transactions
          ->Array.filter(transaction => transaction.blockNumber == blockNumber)
          ->Array.toSorted((a, b) => Int.compare(a.transactionIndex, b.transactionIndex))
          ->Array.map(rpcTransaction),
        ),
      )
      JSON.Object(block)
    | (block, _) => block
    }
  | "eth_getTransactionByHash" => arg(0)->byHash(rpcTransaction)
  | "eth_getTransactionReceipt" => arg(0)->byHash(rpcReceipt)
  | "eth_getLogs" =>
    let filter = arg(0)->JSON.Decode.object->Option.getOrThrow
    JSON.Array(logs->Array.filter(log => rpcFilterMatches(filter, log))->Array.map(rpcLog))
  | _ => JsError.throwWithMessage(`Unexpected RPC method ${method}`)
  }
}

// Both servers, for a file's whole suite.
let serveDuringSuite = (~hyperSyncPort, ~rpcPort, ~height, ~logs, ~transactions=[]) => {
  let served = {hyperSyncPort, rpcPort, height, servers: None}
  Vitest.Async.beforeAll(async () => {
    let hyperSync = MockHyperSyncServer.make(~height, ~port=hyperSyncPort)
    hyperSync->MockHyperSyncServer.serveChain(hyperSyncChain(~logs, ~transactions, ~height))
    let rpc = await MockRpcServer.makeWithParams(~port=rpcPort, ~getResult=(~method, ~params) =>
      rpcResult(~logs, ~transactions, ~height, ~method, ~params)
    )
    served.servers = Some({hyperSync, rpc})
  })
  Vitest.Async.afterAll(async () =>
    switch served.servers {
    | Some({hyperSync, rpc}) =>
      hyperSync->MockHyperSyncServer.close
      await rpc.closeAsync()
    | None => ()
    }
  )
  served
}

let servers = served =>
  served.servers->Option.getOrThrow(~message="the served chain was never started")

// config.yaml `chains:` entries fetching from the served HyperSync or RPC
// server, each stopping at the served height. `contracts` is the `contracts:`
// list every chain gets, indented to sit under it.
// `rpcOptions` are more `rpc:` keys, indented to sit under it.
let chainsYaml = (served, ~hyperSync, ~rpc, ~contracts, ~rpcOptions="") => {
  let chain = (id, source) =>
    `
  - id: ${id->Int.toString}
    start_block: 1
    end_block: ${served.height->Int.toString}${source}
    contracts:${contracts}`
  Array.concat(
    hyperSync->Array.map(id =>
      chain(
        id,
        `
    hypersync_config:
      url: ${url(served.hyperSyncPort)}`,
      )
    ),
    rpc->Array.map(id =>
      chain(
        id,
        `
    rpc:
      url: ${url(served.rpcPort)}
      for: sync${rpcOptions}`,
      )
    ),
  )->Array.join("")
}

// A log filter as either source sent it: the range start, and per filter the
// addresses and the topic values at each position, lowercased and sorted so
// the assertion doesn't depend on the order a source lists them in.
type logFilter = {address: array<string>, topics: array<array<string>>}
type query = {fromBlock: int, filters: array<logFilter>}

let normalize = values => values->Array.map(String.toLowerCase)->Array.toSorted(String.compare)

let strings = json =>
  switch json {
  | JSON.String(value) => [value]
  | JSON.Array(values) => values->Array.filterMap(JSON.Decode.string)
  | _ => []
  }

let logFilter = (filter: dict<JSON.t>) => {
  address: filter->Dict.get("address")->Option.mapOr([], strings)->normalize,
  topics: switch filter->Dict.get("topics") {
  | Some(JSON.Array(positions)) => positions->Array.map(position => position->strings->normalize)
  | _ => []
  },
}

// Drains the HyperSync queries received so far, oldest first.
let takeHyperSyncQueries = served =>
  (served->servers).hyperSync
  ->MockHyperSyncServer.takeQueries
  ->Array.map(query => {
    let query = query->JSON.Decode.object->Option.getOrThrow
    {
      fromBlock: query
      ->Dict.get("from_block")
      ->Option.flatMap(JSON.Decode.float)
      ->Option.getOr(0.)
      ->Float.toInt,
      filters: switch query->Dict.get("logs") {
      | Some(JSON.Array(selections)) =>
        selections->Array.map(selection =>
          selection->JSON.Decode.object->Option.getOrThrow->logFilter
        )
      | _ => []
      },
    }
  })

// Drains the eth_getLogs requests received so far, oldest first. RPC sends one
// filter per request, so a request reads as a query with a single filter.
let takeRpcQueries = served => {
  let {rpc} = served->servers
  let requests = rpc.requests->Array.copy
  rpc.requests->Utils.Array.clearInPlace
  requests->Array.filterMap(body => {
    let request = body->JSON.parseOrThrow->JSON.Decode.object->Option.getOrThrow
    switch request->Dict.get("method") {
    | Some(JSON.String("eth_getLogs")) =>
      let filter =
        request
        ->Dict.getUnsafe("params")
        ->JSON.Decode.array
        ->Option.getOrThrow
        ->Array.getUnsafe(0)
        ->JSON.Decode.object
        ->Option.getOrThrow
      // A served block's hash is its number, so a one-block read by hash
      // starts where that number says.
      let fromBlock = switch filter->Dict.get("fromBlock") {
      | Some(fromBlock) => fromBlock
      | None => filter->Dict.getUnsafe("blockHash")
      }
      Some({fromBlock: fromBlock->quantity, filters: [filter->logFilter]})
    | _ => None
    }
  })
}

// Runs `scenario` until every chain reaches its `end_block`, which is when
// everything served has been indexed, then `body`. The queries an earlier run
// left on the servers are dropped first, so `body` reads only this run's.
let run = async (served, scenario, ~clientFilterAddressThreshold=?, body) => {
  let _ = served->takeHyperSyncQueries
  let _ = served->takeRpcQueries
  let exited = ref(false)
  await scenario->Scenario.run(
    ~yamlSources=true,
    ~clientFilterAddressThreshold?,
    ~onExit=() => exited := true,
    async (~indexer, ~source as _) => {
      await Scenario.waitUntil(
        () => exited.contents,
        ~message="every chain to reach its end block",
        ~timeoutMs=20000.,
      )
      await body(indexer)
    },
  )
}

// Each handler writes one Routed row per log it is given, keyed by the log and
// a name for the handler, so the rows say which handler saw which log.
let routedSchema = `
type Routed {
  id: ID!
}
`

let routedHandlers = `
import { indexer } from "envio";

type Routable = { chainId: number; block: { number: number }; logIndex: number };
const routed = (event: Routable, name: string) => ({
  id: \`\${event.chainId}-\${event.block.number}-\${event.logIndex}-\${name}\`,
});
`

let routed = (~chainId, ~blockNumber, ~logIndex=0, name) =>
  `${chainId->Int.toString}-${blockNumber->Int.toString}-${logIndex->Int.toString}-${name}`

let sorted = ids => ids->Array.toSorted(String.compare)

type routedRow = {id: string}

let readRouted = async (indexer: IndexerRunner.t) => {
  let rows: array<routedRow> = await indexer.query("Routed")
  rows->Array.map(row => row.id)->sorted
}

@module("viem") external toEventSelector: string => string = "toEventSelector"

// One `event` with a number for a param in block 1, and `count` of another from block 2 on, whose
// params count up from `firstValue`.
let logsAfterSeed = (~address, ~seed, ~event, ~count, ~perBlock, ~firstValue=0): array<log> => {
  let log = (~blockNumber, ~logIndex, ~event, ~value): log => {
    blockNumber,
    logIndex,
    address,
    topics: [toEventSelector(`event ${event}(uint256)`)],
    data: value->BigInt.fromInt->uintTopic,
  }
  [
    log(~blockNumber=1, ~logIndex=0, ~event="Seed", ~value=seed),
    ...Array.fromInitializer(~length=count, index =>
      log(
        ~blockNumber=2 + index / perBlock,
        ~logIndex=mod(index, perBlock),
        ~event,
        ~value=firstValue + index,
      )
    ),
  ]
}

type growing = {mutable logs: array<log>, mutable height: int}

// The logs and height an RPC server answers with while the suite runs, for a test to change.
let growDuringSuite = (~port) => {
  let chain = {logs: [], height: 1}
  let _ = RpcE2eChain.serveDuringSuite(() =>
    MockRpcServer.makeWithParams(~port, ~getResult=(~method, ~params) =>
      rpcResult(~logs=chain.logs, ~height=chain.height, ~method, ~params)
    )
  )
  chain
}
