open Vitest

// Once the chain fetches at the head, an RPC source asks for the contracts
// listed in config.yaml in one eth_getLogs: every address and every event at
// once, instead of one request per contract. It switches when the planner
// does, on a new head. The answer can hold one contract's event from another
// contract's address; matching drops it. A block whose folded answer is over
// the provider's result cap is read again one request per contract.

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

// The backfill ends at the first head. Its second page, 151 to 300, is within
// 200 blocks of it, but the chain only fetches at the head once it learns the
// next head, 302.
let firstHead = 300
let nextHead = 302
let intervalCeiling = 150
// More logs than this in one answer and the provider refuses it, the way
// providers cap eth_getLogs at 10,000 results.
let resultCap = 2

let logs = [
  log(~blockNumber=3, ~address=pool, swap),
  log(~blockNumber=5, ~address=minter, mint),
  log(~blockNumber=290, ~address=burner, burn),
  // Over the cap together, under it one contract at a time.
  log(~blockNumber=301, ~address=pool, swap),
  log(~blockNumber=301, ~logIndex=1, ~address=minter, mint),
  log(~blockNumber=301, ~logIndex=2, ~address=burner, burn),
  // A Swap from the minter's address: the folded request returns it, and no
  // handler may see it.
  log(~blockNumber=302, ~address=minter, swap),
  log(~blockNumber=302, ~logIndex=1, ~address=burner, burn),
]

let rpcHeight = ref(firstHead)

// Whether the minter's own read of block 301, once the folded block is read
// per contract, is answered by a node that doesn't have the block yet.
let minterReadLags = ref(false)

// Every eth_getLogs the provider was asked, as `from-to events addresses
// outcome`, or `block N ...` for a head block asked again by hash.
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
      let laggingRead =
        minterReadLags.contents &&
        filter->Dict.get("fromBlock")->Option.map(ServedEvmChain.quantity) === Some(301) &&
        filter->Dict.get("toBlock")->Option.map(ServedEvmChain.quantity) === Some(301) &&
        (filter->ServedEvmChain.logFilter).address == [minter]
      if laggingRead {
        minterReadLags := false
      }
      let matched = laggingRead ? [] : matched
      let capped = matched->Array.length > resultCap
      // A served block's hash is its number.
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
        envelope(
          request,
          "result",
          ServedEvmChain.rpcResult(~logs, ~height=rpcHeight.contents, ~method, ~params),
        ),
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
      polling_interval: 10
    start_block: 1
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

let waitForRouted = async (indexer, id) => {
  let deadline = Date.now() +. 10_000.
  while !((await indexer->ServedEvmChain.readRouted)->Array.includes(id)) {
    if Date.now() > deadline {
      JsError.throwWithMessage(`Timed out waiting for ${id} to be indexed`)
    }
    await Utils.delay(10)
  }
}

// The eth_getLogs ranges asked since the last take, sorted: a block's reads go
// out at once. Head blocks asked again by hash are left out.
let takeRangeCalls = () => {
  let calls =
    getLogsCalls
    ->Array.filter(call => !(call->String.startsWith("block ")))
    ->Array.toSorted(String.compare)
  getLogsCalls->Utils.Array.clearInPlace
  calls
}

describe("An RPC source at the head", () => {
  Async.it(
    "asks for every listed contract in one eth_getLogs once the chain fetches at the head",
    async t => {
      getLogsCalls->Utils.Array.clearInPlace
      rpcHeight := firstHead
      await scenario->Scenario.run(
        ~yamlSources=true,
        // A real RPC source against a local server: its requests resolve on real I/O.
        ~virtualTime=false,
        async (~indexer, ~source as _) => {
          let lastBlock = id =>
            ServedEvmChain.routed(~chainId=1, ~blockNumber=nextHead, ~logIndex=1, id)
          await indexer->waitForRouted(ServedEvmChain.routed(~chainId=1, ~blockNumber=290, "Burn"))
          await indexer.waitUntilReady()
          let backfill = takeRangeCalls()

          rpcHeight := nextHead
          await indexer->waitForRouted(lastBlock("Burn"))
          let head = takeRangeCalls()

          t.expect(
            (backfill, head, await indexer->ServedEvmChain.readRouted),
            ~message="the backfill asks per contract, its last page within 200 blocks of the head included; from the next head on, one request for all three, read again per contract on the capped block; each handler sees only its own contract's logs",
          ).toEqual((
            [
              "1-150 Burn burner ok",
              "1-150 Mint minter ok",
              "1-150 Swap pool ok",
              "151-300 Burn burner ok",
              "151-300 Mint minter ok",
              "151-300 Swap pool ok",
            ],
            [
              "301-301 Burn burner ok",
              "301-301 Burn,Mint,Swap burner,minter,pool capped",
              "301-301 Mint minter ok",
              "301-301 Swap pool ok",
              "301-302 Burn,Mint,Swap burner,minter,pool capped",
              "302-302 Burn,Mint,Swap burner,minter,pool ok",
            ],
            [
              ServedEvmChain.routed(~chainId=1, ~blockNumber=3, "Swap"),
              ServedEvmChain.routed(~chainId=1, ~blockNumber=5, "Mint"),
              ServedEvmChain.routed(~chainId=1, ~blockNumber=290, "Burn"),
              ServedEvmChain.routed(~chainId=1, ~blockNumber=301, "Swap"),
              ServedEvmChain.routed(~chainId=1, ~blockNumber=301, ~logIndex=1, "Mint"),
              ServedEvmChain.routed(~chainId=1, ~blockNumber=301, ~logIndex=2, "Burn"),
              lastBlock("Burn"),
            ]->ServedEvmChain.sorted,
          ))
        },
      )
    },
  )

  // https://github.com/enviodev/hyperindex/pull/1907#discussion_r4768909839
  Async.it(
    "asks a contract's read again by hash when a lagging node answered it after the folded block was split",
    async t => {
      getLogsCalls->Utils.Array.clearInPlace
      rpcHeight := firstHead
      minterReadLags := true
      await scenario->Scenario.run(
        ~yamlSources=true,
        // A real RPC source against a local server: its requests resolve on real I/O.
        ~virtualTime=false,
        async (~indexer, ~source as _) => {
          await indexer->waitForRouted(ServedEvmChain.routed(~chainId=1, ~blockNumber=290, "Burn"))
          await indexer.waitUntilReady()
          getLogsCalls->Utils.Array.clearInPlace

          rpcHeight := nextHead
          await indexer->waitForRouted(
            ServedEvmChain.routed(~chainId=1, ~blockNumber=nextHead, ~logIndex=1, "Burn"),
          )
          let rechecks = getLogsCalls->Array.filter(call => call->String.startsWith("block 301 "))

          t.expect(
            (
              rechecks,
              (await indexer->ServedEvmChain.readRouted)->Array.includes(
                ServedEvmChain.routed(~chainId=1, ~blockNumber=301, ~logIndex=1, "Mint"),
              ),
            ),
            ~message="the minter's own read of 301 came back empty from a lagging node while the pool's and the burner's held logs, so 301 is asked again by hash for the minter alone, and its Mint is indexed",
          ).toEqual((["block 301 Mint minter ok"], true))
        },
      )
    },
  )
})
