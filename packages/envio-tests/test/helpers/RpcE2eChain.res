// A tiny EVM chain served over JSON-RPC, for tests that run the whole indexer
// loop against a real HTTP server rather than a mocked source. It synthesizes
// just enough of `eth_getLogs`, `eth_getBlockByNumber` and `eth_blockNumber`
// for the RPC source to page a range and observe its block hashes.

let contractAddress = "0x1111111111111111111111111111111111111111"
let transferSighash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

let sender = Envio.TestHelpers.Addresses.mockAddresses->Array.getUnsafe(2)
let recipient = Envio.TestHelpers.Addresses.mockAddresses->Array.getUnsafe(1)

let hex = n => "0x" ++ n->Int.toString(~radix=16)
let dropPrefix = s => s->String.slice(~start=2, ~end=s->String.length)
let padded = body => "0x" ++ body->String.padStart(64, "0")
let addressTopic = address => address->Address.toString->dropPrefix->padded

let blockHash = blockNumber => blockNumber->hex->dropPrefix->padded

// Distinct per block, and distinct from that block's hash, so nothing collapses
// two transfers into one.
let transactionHash = blockNumber => ("a" ++ blockNumber->Int.toString(~radix=16))->padded

// A transfer of `value` at `logIndex` in `blockNumber`. `sighash` names a
// different event on the same contract; it defaults to Transfer.
type transfer = {blockNumber: int, value: int, logIndex: int, sighash?: string}

// `extraFields` is spliced in as raw JSON, so a chain can serve a field beyond
// the four the reorg check needs. Blocks carry those four and nothing else by
// default, which is what makes a `field_selection` naming any other block field
// a field the provider will not return.
let blockJson = (blockNumber, ~extraFields="") =>
  JSON.parseOrThrow(
    `{"number":"${blockNumber->hex}","timestamp":"${blockNumber->hex}","hash":"${blockNumber->blockHash}","parentHash":"${(blockNumber - 1)
        ->blockHash}"${extraFields}}`,
  )

// `logBlockTimestamp` is the `blockTimestamp` a log of the block carries, as
// most nodes since geth 1.16 add it; without one the log has none. It is JSON,
// so a chain can send a value of the wrong type.
let logJson = ({blockNumber, value, logIndex, ?sighash}, ~logBlockTimestamp=_ => None) =>
  JSON.parseOrThrow(
    `{"address":"${contractAddress}","topics":["${sighash->Option.getOr(
        transferSighash,
      )}","${sender->addressTopic}","${recipient->addressTopic}"],"data":"${value
      ->hex
      ->dropPrefix
      ->padded}","blockNumber":"${blockNumber->hex}","transactionHash":"${blockNumber->transactionHash}","transactionIndex":"0x0","blockHash":"${blockNumber->blockHash}","logIndex":"${logIndex->hex}"${switch blockNumber->logBlockTimestamp {
      | Some(timestamp) => `,"blockTimestamp":${timestamp->JSON.stringify}`
      | None => ""
      }},"removed":false}`,
  )

let hexParam = json => {
  let quantity = json->JSON.Decode.string->Option.getOrThrow(~message="expected a hex quantity")
  quantity
  ->dropPrefix
  ->Int.fromString(~radix=16)
  ->Option.getOrThrow(~message="expected a parsable hex quantity")
}

// The `result` this chain answers a JSON-RPC method with. `receiptFor` is the
// chain's receipt for a transaction hash; without one the chain serves no
// receipts, which is what a selection reading only log-derived fields expects.
let resultFor = (
  ~transfers,
  ~height,
  ~blockFields=_ => "",
  ~logBlockTimestamp=?,
  ~receiptFor=?,
  ~method,
  ~params,
) => {
  let arg = i => params->JSON.Decode.array->Option.getOrThrow->Array.getUnsafe(i)
  switch method {
  | "eth_blockNumber" => JSON.String(height->hex)
  | "eth_getBlockByNumber" =>
    let blockNumber = arg(0)->hexParam
    blockNumber->blockJson(~extraFields=blockNumber->blockFields)
  | "eth_getTransactionReceipt" =>
    switch receiptFor {
    | Some(receiptFor) =>
      receiptFor(arg(0)->JSON.Decode.string->Option.getOrThrow(~message="expected a hash"))
    | None => JsError.throwWithMessage("This chain serves no receipts")
    }
  | "eth_getLogs" =>
    let filter = arg(0)->JSON.Decode.object->Option.getOrThrow
    // A block's hash is its number, so a read by hash is a one-block range.
    let (fromBlock, toBlock) = switch filter->Dict.get("blockHash") {
    | Some(hash) => (hash->hexParam, hash->hexParam)
    | None => (
        filter->Dict.getUnsafe("fromBlock")->hexParam,
        filter->Dict.getUnsafe("toBlock")->hexParam,
      )
    }
    JSON.Array(
      transfers
      ->Array.filter(({blockNumber}) => blockNumber >= fromBlock && blockNumber <= toBlock)
      ->Array.map(transfer => transfer->logJson(~logBlockTimestamp?)),
    )
  | _ => JsError.throwWithMessage(`Unexpected RPC method ${method}`)
  }
}

// The schema and handler source both files share: one entity per log, keyed by
// the log's own coordinates, so a dropped log shows up as a missing entity
// rather than a wrong total.
let schema = `
type Transfer {
  id: ID!
  to: String!
  value: BigInt!
}
`

let handlers = `
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Transfer.set({
    id: \`\${event.block.number}-\${event.logIndex}\`,
    to: event.params.to,
    value: event.params.value,
  });
});
`

// `blockJson` above serves only the fields the reorg check needs, so any
// `fieldSelection` naming a block field is a field the provider will not return.
let configYaml = (~name, ~url, ~extraRpc="", ~fieldSelection="") =>
  `
name: ${name}
rollback_on_reorg: false${fieldSelection}
chains:
  - id: 1337
    start_block: 100
    rpc:
      url: ${url}
      for: sync${extraRpc}
    contracts:
      - name: Token
        address: "${contractAddress}"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`

// Run one mock RPC server for a file's whole suite. The fixtures are parsed
// while vitest collects, before any hook runs, so the url has to be known ahead
// of the server — which is why each file names its own fixed port.
let serveDuringSuite = (start: unit => promise<MockRpcServer.t>) => {
  let server: ref<option<MockRpcServer.t>> = ref(None)
  Vitest.Async.beforeAll(async () => server := Some(await start()))
  Vitest.Async.afterAll(async () =>
    switch server.contents {
    | Some(started) => await started.closeAsync()
    | None => ()
    }
  )
  () => server.contents->Option.getOrThrow(~message="the mock RPC server was never started")
}

// The wire traffic a test asserts on: each request as its method, with an
// eth_getLogs carrying the range it asked for, sorted so concurrent block reads
// do not make the assertion depend on completion order.
let callSummary = (mock: MockRpcServer.t) =>
  mock.requests
  ->Array.map(body => {
    let request = body->JSON.parseOrThrow->JSON.Decode.object->Option.getOrThrow
    let method = request->Dict.getUnsafe("method")->JSON.Decode.string->Option.getOrThrow
    switch method {
    | "eth_getLogs" =>
      let filter =
        request
        ->Dict.getUnsafe("params")
        ->JSON.Decode.array
        ->Option.getOrThrow
        ->Array.getUnsafe(0)
        ->JSON.Decode.object
        ->Option.getOrThrow
      switch filter->Dict.get("blockHash") {
      | Some(hash) => `eth_getLogs block ${hash->hexParam->Int.toString}`
      | None =>
        `eth_getLogs ${filter->Dict.getUnsafe("fromBlock")->JSON.stringify}-${filter
          ->Dict.getUnsafe("toBlock")
          ->JSON.stringify}`
      }
    | _ => method
    }
  })
  ->Array.toSorted(String.compare)

// The eth_getLogs ranges in the order they were asked for. Pages are sequential,
// so unlike the concurrent block reads their order is meaningful: it shows how a
// failed page narrows the ones that follow it. A block asked for again by its
// hash is no range.
let logRanges = (mock: MockRpcServer.t) =>
  mock.requests->Array.filterMap(body => {
    let request = body->JSON.parseOrThrow->JSON.Decode.object->Option.getOrThrow
    switch request->Dict.getUnsafe("method")->JSON.Decode.string {
    | Some("eth_getLogs") =>
      let filter =
        request
        ->Dict.getUnsafe("params")
        ->JSON.Decode.array
        ->Option.getOrThrow
        ->Array.getUnsafe(0)
        ->JSON.Decode.object
        ->Option.getOrThrow
      let field = name => filter->Dict.get(name)->Option.flatMap(JSON.Decode.string)
      switch (field("fromBlock"), field("toBlock")) {
      | (Some(fromBlock), Some(toBlock)) => Some(`${fromBlock}-${toBlock}`)
      | _ => None
      }
    | _ => None
    }
  })

// The blocks read with eth_getBlockByNumber, ascending, a block read twice
// listed twice. Pages are read concurrently, so the request order depends on
// timing. A slow page can be retried, so only a run whose pages all answer at
// once can assert on repeats.
let blocksRead = (mock: MockRpcServer.t) =>
  mock.requests
  ->Array.filterMap(body => {
    let request = body->JSON.parseOrThrow->JSON.Decode.object->Option.getOrThrow
    switch request->Dict.getUnsafe("method")->JSON.Decode.string {
    | Some("eth_getBlockByNumber") =>
      request
      ->Dict.getUnsafe("params")
      ->JSON.Decode.array
      ->Option.getOrThrow
      ->Array.getUnsafe(0)
      ->hexParam
      ->Some
    | _ => None
    }
  })
  ->Array.toSorted(Int.compare)

// The blocks read with eth_getBlockByNumber, each once and ascending: which
// blocks are read does not depend on timing.
let distinctBlocksRead = (mock: MockRpcServer.t) =>
  mock->blocksRead->Set.fromArray->Set.values->Iterator.toArray->Array.toSorted(Int.compare)
