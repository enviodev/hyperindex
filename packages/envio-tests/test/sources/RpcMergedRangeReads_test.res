open Vitest

// A backfill page on an RPC source reads the listed selections that share a
// filter with one merged eth_getLogs: one request whose answer covers every
// member's own filter, routed by the addresses each contract has. The
// provider's answer to a merged filter decides what the source does with the
// next one: a refusal of the filter's size turns the page back to one read per
// selection for good, while throttling only waits out the same merged read.
let rpcPort = 18751

let token = "0x1000000000000000000000000000000000000001"
let token2 = "0x2000000000000000000000000000000000000002"

let transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

let holder = "0x3000000000000000000000000000000000000003"

let event = (~blockNumber, ~logIndex=0, ~address): ServedEvmChain.log => {
  blockNumber,
  logIndex,
  address,
  topics: [transferTopic, holder->ServedEvmChain.addressTopic, holder->ServedEvmChain.addressTopic],
  data: blockNumber->ServedEvmChain.hex->ServedEvmChain.dropPrefix->ServedEvmChain.word,
}

type fault =
  | Honest
  // Answers any eth_getLogs whose filter carries more than one address with a
  // refusal of the filter's size, the way go-ethereum does.
  | FilterSizeRefusal
  // Throttles the next eth_getLogs whose filter carries more than one address,
  // and answers honestly after it.
  | RateLimitMergedOnce({mutable answers: int})
  // Refuses the next eth_getLogs whose filter carries more than one address
  // with a cap on the answer, and answers honestly after it.
  | ResultCapMergedOnce({mutable answers: int})

type chainState = {
  mutable fault: fault,
  mutable height: int,
  mutable logs: array<ServedEvmChain.log>,
}
let chain: chainState = {fault: Honest, height: 400, logs: []}

// Every eth_getLogs and eth_getBlockByNumber the provider was asked, a range
// read with the number of addresses its filter carried: `getLogs from-to aN`,
// or `getLogs block N aN` for a read by hash.
let calls: array<string> = []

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

let addressCount = filter =>
  switch filter->Dict.get("address") {
  | Some(JSON.Array(addresses)) => addresses->Array.length
  | _ => 0
  }

let rpcLog = (log: ServedEvmChain.log) => log->ServedEvmChain.rpcLog

let getLogs = (request, filter) => {
  let (fromBlock, toBlock) = switch filter->Dict.get("blockHash") {
  | Some(hash) =>
    let block = hash->ServedEvmChain.quantity
    (block, block)
  | None => (
      filter->Dict.getUnsafe("fromBlock")->ServedEvmChain.quantity,
      filter->Dict.getUnsafe("toBlock")->ServedEvmChain.quantity,
    )
  }
  let addresses = filter->addressCount
  calls
  ->Array.push(
    `getLogs ${fromBlock->Int.toString}-${toBlock->Int.toString} a${addresses->Int.toString}`,
  )
  ->ignore
  let matched = chain.logs->Array.filter(log => ServedEvmChain.rpcFilterMatches(filter, log))
  let error = (message: string) =>
    envelope(
      request,
      "error",
      JSON.Object(dict{"code": JSON.Number(-32602.), "message": JSON.String(message)}),
    )
  switch chain.fault {
  | FilterSizeRefusal if addresses > 1 =>
    error("exceed max addresses or topics per search position")
  | RateLimitMergedOnce(limit) if limit.answers > 0 && addresses > 1 => {
      limit.answers = limit.answers - 1
      envelope(
        request,
        "error",
        JSON.Object(
          dict{"code": JSON.Number(-32005.), "message": JSON.String("rate limit exceeded")},
        ),
      )
    }
  | ResultCapMergedOnce(cap) if cap.answers > 0 && addresses > 1 => {
      cap.answers = cap.answers - 1
      error("query returned more than 10000 results")
    }
  | _ => envelope(request, "result", JSON.Array(matched->Array.map(rpcLog)))
  }
}

let getServer = RpcE2eChain.serveDuringSuite(() =>
  MockRpcServer.start(~port=rpcPort, ~handler=body => {
    let request = body->JSON.parseOrThrow->JSON.Decode.object->Option.getOrThrow
    let params = request->Dict.getUnsafe("params")->JSON.Decode.array->Option.getOrThrow
    switch request->Dict.getUnsafe("method")->JSON.Decode.string->Option.getOrThrow {
    | "eth_getLogs" => (
        200,
        getLogs(request, params->Array.getUnsafe(0)->JSON.Decode.object->Option.getOrThrow),
      )
    | "eth_getBlockByNumber" =>
      let blockNumber = params->Array.getUnsafe(0)->ServedEvmChain.quantity
      calls->Array.push(`header ${blockNumber->Int.toString}`)->ignore
      let block = blockNumber->ServedEvmChain.rpcBlock(~logs=chain.logs)
      (200, envelope(request, "result", block))
    | "eth_blockNumber" => (
        200,
        envelope(request, "result", JSON.String(chain.height->ServedEvmChain.hex)),
      )
    | method => JsError.throwWithMessage(`Unexpected RPC method ${method}`)
    }
  })
)

let scenario = Scenario.make(
  // A real RPC source against a local server: its requests resolve on real I/O.
  ~virtualTime=false,
  ~configYaml=`
name: rpc-merged-range-reads
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
  - name: Token2
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1337
    rpc:
      url: ${ServedEvmChain.url(rpcPort)}
      for: sync
      polling_interval: 10
    start_block: 1
    max_reorg_depth: 5
    contracts:
      - name: Token
        address: "${token}"
      - name: Token2
        address: "${token2}"
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Seen.set({ id: \`a:\${event.block.number}-\${event.logIndex}\` });
});

indexer.onEvent({ contract: "Token2", event: "Transfer" }, async ({ event, context }) => {
  context.Seen.set({ id: \`b:\${event.block.number}-\${event.logIndex}\` });
});
`,
  // A real RPC source against a local server: its requests resolve on real I/O.
)

type seen = {id: string}

let seenIds = async (indexer: IndexerRunner.t) => {
  let rows: array<seen> = await indexer.query("Seen")
  rows->Array.map(row => row.id)->Array.toSorted(String.compare)
}

let waitForSeen = async (indexer: IndexerRunner.t, id, ~timeoutMs=10_000.) => {
  let deadline = Date.now() +. timeoutMs
  while !((await indexer->seenIds)->Array.includes(id)) {
    if Date.now() > deadline {
      JsError.throwWithMessage(
        `Timed out waiting for ${id} to be indexed. Indexed: ${(await indexer->seenIds)->Array.join(
            ", ",
          )}`,
      )
    }
    await Utils.delay(10)
  }
}

// Indexes `logs` up to `height` with the provider answering the way `fault`
// says, then runs `body`. `height` sits far past the backfill start, so a
// page below the head-200 window reads only range ends and event blocks,
// merged, and one page's reads are its range's.
let run = async (~fault, ~height=400, ~logs, ~waitFor, body) => {
  let _ = getServer()
  chain.fault = Honest
  chain.height = height
  chain.logs = logs
  calls->Utils.Array.clearInPlace
  await scenario->Scenario.run(~yamlSources=true, async (~indexer, ~source as _) => {
    chain.fault = fault
    await indexer->waitForSeen(waitFor, ~timeoutMs=10_000.)
    await Utils.delay(500)
    await body(~indexer)
  })
}

describe("RPC merged range reads", () => {
  Async.it("reads a backfill range of two contracts with one merged eth_getLogs", async t => {
    await run(
      ~fault=Honest,
      ~logs=[event(~blockNumber=3, ~address=token), event(~blockNumber=5, ~address=token2)],
      ~waitFor="b:5-0",
      async (~indexer) => {
        t.expect((
          await indexer->seenIds,
          calls->Array.filter(call => call->String.startsWith("getLogs 1-")),
        )).toEqual((
          ["a:3-0", "b:5-0"],
          // One request for the whole range for both contracts; two would
          // be the own reads the page is replacing.
          ["getLogs 1-394 a2"],
        ))
      },
    )
  })

  Async.it("routes each contract's logs to its handler only, exactly once", async t => {
    await run(
      ~fault=Honest,
      ~logs=[
        event(~blockNumber=3, ~address=token),
        event(~blockNumber=3, ~logIndex=1, ~address=token2),
      ],
      ~waitFor="b:3-1",
      async (~indexer) => {
        t.expect(await indexer->seenIds).toEqual([
          // The same event signature on both contracts in one merged
          // answer: each handler runs on its own contract's log alone.
          "a:3-0",
          "b:3-1",
        ])
      },
    )
  })

  Async.it(
    "reads the selections on their own from then on once the provider refuses a merged filter's size",
    async t => {
      await run(
        ~fault=FilterSizeRefusal,
        ~logs=[event(~blockNumber=3, ~address=token), event(~blockNumber=5, ~address=token2)],
        ~waitFor="b:5-0",
        async (~indexer) => {
          t.expect((
            await indexer->seenIds,
            calls->Array.filter(call => call->String.startsWith("getLogs 1-")),
            indexer.allLogsAsJson()->Array.filterMap(
              line =>
                switch (line->Dict.get("level"), line->Dict.get("msg")) {
                | (Some(String("warn")), Some(String(msg)))
                  if msg->String.includes("several log selections") =>
                  Some(msg)
                | _ => None
                },
            ),
          )).toEqual((
            ["a:3-0", "b:5-0"],
            [
              // The refused merged read, then the fallback: each selection's
              // own read, which the provider serves - one address each.
              "getLogs 1-394 a2",
              "getLogs 1-394 a1",
              "getLogs 1-394 a1",
            ],
            [
              "The RPC provider refused one eth_getLogs for several log selections, so each selection is read on its own.",
            ],
          ))
        },
      )
    },
  )

  Async.it("waits out a provider throttling a merged read and asks the same one again", async t => {
    await run(
      ~fault=RateLimitMergedOnce({answers: 1}),
      ~logs=[event(~blockNumber=3, ~address=token), event(~blockNumber=5, ~address=token2)],
      ~waitFor="b:5-0",
      async (~indexer) => {
        t.expect((
          await indexer->seenIds,
          calls
          ->Array.filter(call => call->String.startsWith("getLogs 1-"))
          ->Array.toSorted(String.compare),
        )).toEqual((
          ["a:3-0", "b:5-0"],
          // The throttled read is returned unchanged, so the page's retry
          // asks the range the same way; none is read per selection.
          ["getLogs 1-394 a2", "getLogs 1-394 a2"],
        ))
      },
    )
  })

  Async.it("keeps the merged read after a provider caps its answer once", async t => {
    await run(
      ~fault=ResultCapMergedOnce({answers: 1}),
      ~logs=[event(~blockNumber=3, ~address=token), event(~blockNumber=5, ~address=token2)],
      ~waitFor="b:5-0",
      async (~indexer) => {
        t.expect((
          await indexer->seenIds,
          calls
          ->Array.filter(call => call->String.startsWith("getLogs 1-"))
          ->Array.toSorted(String.compare),
        )).toEqual((
          // The capped answer is returned unchanged, narrowing the page's
          // range through its retry, and the read stays merged.
          ["a:3-0", "b:5-0"],
          ["getLogs 1-315 a2", "getLogs 1-394 a2"],
        ))
      },
    )
  })
})
