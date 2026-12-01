open Vitest

// Near the head, an RPC source asks for the contracts listed in config.yaml in
// one eth_getLogs: every address and every event at once, instead of one
// request per contract. The answer can hold one contract's event from another
// contract's address; matching drops it. A block whose folded answer is over
// the provider's result cap is read again one request per contract. Further
// than 200 blocks from the head, each contract keeps its own request.

let rpcPort = 18795

let pool = "0x1111111111111111111111111111111111111111"
let minter = "0x2222222222222222222222222222222222222222"
let burner = "0x3333333333333333333333333333333333333333"
let zero = "0x0000000000000000000000000000000000000000"

let swap = "0x39fded47e0083893073674c7057018a2eeea09c81036ddad3666cdf954351f43"
let mint = "0x3c3284d117c92d0b1699230960384e794dcba184cc48ff114fe4fed20c9b0565"
let burn = "0xe22de1457cb61fb61b60176bc4235a9abd19466126b46692bc14fc573f099249"

let log = (~blockNumber, ~logIndex=0, ~address, sighash): ServedEvmChain.log => {
  blockNumber,
  logIndex,
  address,
  topics: [sighash, zero->ServedEvmChain.addressTopic],
}

let height = 300
// The first page reads blocks 1 to 150: more than 200 blocks from the head.
let intervalCeiling = 150
// More logs than this in one answer and the provider refuses it, the way
// providers cap eth_getLogs at 10,000 results.
let resultCap = 2

let logs = [
  log(~blockNumber=3, ~address=pool, swap),
  log(~blockNumber=5, ~address=minter, mint),
  log(~blockNumber=8, ~address=burner, burn),
  // A Swap from the minter's address: a folded request returns it, and no
  // handler may see it.
  log(~blockNumber=290, ~address=minter, swap),
  // Over the cap together, under it one contract at a time.
  log(~blockNumber=299, ~address=pool, swap),
  log(~blockNumber=299, ~logIndex=1, ~address=minter, mint),
  log(~blockNumber=299, ~logIndex=2, ~address=burner, burn),
]

// Every eth_getLogs the provider was asked, as `from-to events addresses
// outcome`.
let getLogsCalls: array<string> = []

let eventName = topic0 =>
  if topic0 == swap {
    "Swap"
  } else if topic0 == mint {
    "Mint"
  } else {
    "Burn"
  }

let addressName = address =>
  if address == pool {
    "pool"
  } else if address == minter {
    "minter"
  } else {
    "burner"
  }

let describeLogFilter = (filter: ServedEvmChain.logFilter) => {
  let names = (values, name) =>
    values->Array.map(name)->Array.toSorted(String.compare)->Array.join(",")
  `${filter.topics->Array.get(0)->Option.getOr([])->names(eventName)} ${filter.address->names(
      addressName,
    )}`
}

let envelope = (request, field, value) =>
  JSON.stringify(
    JSON.Object(
      Dict.fromArray([
        ("jsonrpc", JSON.String("2.0")),
        ("id", request->Dict.getUnsafe("id")),
        (field, value),
      ]),
    ),
  )

let _ = RpcE2eChain.serveDuringSuite(() =>
  MockRpcServer.start(~port=rpcPort, ~handler=body => {
    let request = body->JSON.parseOrThrow->JSON.Decode.object->Option.getOrThrow
    let params = request->Dict.getUnsafe("params")
    switch request->Dict.getUnsafe("method")->JSON.Decode.string->Option.getOrThrow {
    | "eth_getLogs" =>
      let filter =
        params
        ->JSON.Decode.array
        ->Option.getOrThrow
        ->Array.getUnsafe(0)
        ->JSON.Decode.object
        ->Option.getOrThrow
      let matched = logs->Array.filter(log => ServedEvmChain.rpcFilterMatches(filter, log))
      let capped = matched->Array.length > resultCap
      // A head block asked again by hash; a served block's hash is its number.
      let blocks = switch filter->Dict.get("blockHash") {
      | Some(hash) => `block ${hash->ServedEvmChain.quantity->Int.toString}`
      | None =>
        `${filter
          ->Dict.getUnsafe("fromBlock")
          ->ServedEvmChain.quantity
          ->Int.toString}-${filter
          ->Dict.getUnsafe("toBlock")
          ->ServedEvmChain.quantity
          ->Int.toString}`
      }
      getLogsCalls
      ->Array.push(
        `${blocks} ${filter->ServedEvmChain.logFilter->describeLogFilter} ${capped
            ? "capped"
            : "ok"}`,
      )
      ->ignore
      (
        200,
        capped
          ? envelope(
              request,
              "error",
              JSON.Object(
                dict{
                  "code": JSON.Number(-32005.),
                  "message": JSON.String(
                    `query returned more than ${resultCap->Int.toString} results`,
                  ),
                },
              ),
            )
          : envelope(request, "result", JSON.Array(matched->Array.map(ServedEvmChain.rpcLog))),
      )
    | method => (
        200,
        envelope(request, "result", ServedEvmChain.rpcResult(~logs, ~height, ~method, ~params)),
      )
    }
  })
)

let scenario = Scenario.make(
  ~configYaml=`
name: rpc-folded-logs-query
rollback_on_reorg: false
contracts:
  - name: Pool
    events:
      - event: Swap(address indexed from)
  - name: Minter
    events:
      - event: Mint(address indexed from)
  - name: Burner
    events:
      - event: Burn(address indexed from)
chains:
  - id: 1
    rpc:
      url: ${ServedEvmChain.url(rpcPort)}
      for: sync
      interval_ceiling: ${intervalCeiling->Int.toString}
    start_block: 1
    end_block: ${height->Int.toString}
    max_reorg_depth: 0
    contracts:
      - name: Pool
        address: "${pool}"
      - name: Minter
        address: "${minter}"
      - name: Burner
        address: "${burner}"
`,
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=ServedEvmChain.routedHandlers ++ `
indexer.onEvent({ contract: "Pool", event: "Swap" }, async ({ event, context }) =>
  context.Routed.set(routed(event, "Swap")),
);
indexer.onEvent({ contract: "Minter", event: "Mint" }, async ({ event, context }) =>
  context.Routed.set(routed(event, "Mint")),
);
indexer.onEvent({ contract: "Burner", event: "Burn" }, async ({ event, context }) =>
  context.Routed.set(routed(event, "Burn")),
);
`,
)

let startsAt = (call, block) => call->String.startsWith(`${block->Int.toString}-`)
let readsOnly299 = call => call->String.startsWith("299-299 ")

describe("An RPC source near the head", () => {
  Async.it(
    "asks for every listed contract in one eth_getLogs, one per contract further back or over the result cap",
    async t => {
      getLogsCalls->Utils.Array.clearInPlace
      let exited = ref(false)
      await scenario->Scenario.run(
        ~yamlSources=true,
        // A real RPC source against a local server: its requests resolve on real I/O.
        ~virtualTime=false,
        ~onExit=() => exited := true,
        async (~indexer, ~source as _) => {
          await Scenario.waitUntil(
            () => exited.contents,
            ~message="the chain to reach its end block",
            ~timeoutMs=20000.,
          )
          // A block asked again by hash, as `block N`, apart from the range reads.
          let (rechecks, calls) =
            getLogsCalls
            ->Array.toSorted(String.compare)
            ->Belt.Array.partition(call => call->String.startsWith("block "))
          let selectionOf = call =>
            call->String.split(" ")->Array.slice(~start=-3, ~end=-1)->Array.join(" ")
          t.expect(
            (
              rechecks
              ->Array.filter(
                call =>
                  call
                  ->String.split(" ")
                  ->Array.getUnsafe(1)
                  ->Int.fromString
                  ->Option.getOr(0) > intervalCeiling,
              )
              ->Array.map(selectionOf)
              ->Utils.Set.fromArray
              ->Utils.Set.toArray,
              calls->Array.filter(call => call->startsAt(1)),
              calls
              ->Array.filter(call => !(call->startsAt(1)) && !(call->readsOnly299))
              ->Array.map(selectionOf)
              ->Utils.Set.fromArray
              ->Utils.Set.toArray,
              calls->Array.filter(readsOnly299),
              await indexer->ServedEvmChain.readRouted,
            ),
            ~message="a head block is asked again by hash once for all three; the backfill page asks per contract; every page near the head asks once for all three; the capped block is asked again per contract; each handler sees only its own contract's logs",
          ).toEqual((
            ["Burn,Mint,Swap burner,minter,pool"],
            ["1-150 Burn burner ok", "1-150 Mint minter ok", "1-150 Swap pool ok"],
            ["Burn,Mint,Swap burner,minter,pool"],
            [
              "299-299 Burn burner ok",
              "299-299 Burn,Mint,Swap burner,minter,pool capped",
              "299-299 Mint minter ok",
              "299-299 Swap pool ok",
            ],
            [
              ServedEvmChain.routed(~chainId=1, ~blockNumber=3, "Swap"),
              ServedEvmChain.routed(~chainId=1, ~blockNumber=5, "Mint"),
              ServedEvmChain.routed(~chainId=1, ~blockNumber=8, "Burn"),
              ServedEvmChain.routed(~chainId=1, ~blockNumber=299, "Swap"),
              ServedEvmChain.routed(~chainId=1, ~blockNumber=299, ~logIndex=1, "Mint"),
              ServedEvmChain.routed(~chainId=1, ~blockNumber=299, ~logIndex=2, "Burn"),
            ]->ServedEvmChain.sorted,
          ))
        },
      )
    },
  )
})
