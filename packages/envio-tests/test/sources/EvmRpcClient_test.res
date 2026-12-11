open Vitest

// The RPC source's height poll, as an indexer whose config.yaml points a chain
// at a local JSON-RPC server sees it. A page and what each answer to it means
// are Rust tests in `sources/evm_rpc/source_tests.rs`.

let configYaml = (~url, ~rpcOptions="") =>
  `
name: evm-rpc-height
rollback_on_reorg: false
chains:
  - id: 1337
    start_block: 100
    rpc:
      url: ${url}
      for: sync${rpcOptions}
    contracts:
      - name: Token
        address: "${RpcE2eChain.contractAddress}"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`

// What a run shows of its first height poll: why it failed, as the retry line
// says, or the height it read, and the polls counted by then.
type heightPoll = {
  failure: option<string>,
  knownHeight: option<string>,
  polls: option<string>,
}

let isHeightRetryLine = (line: dict<JSON.t>) =>
  switch line->Dict.get("msg") {
  | Some(JSON.String(msg)) => msg->String.startsWith("Height retrieval from ")
  | _ => false
  }

let metricValue = async (indexer: IndexerRunner.t, name) =>
  (await indexer.metric(name))
  ->Array.find(({labels}) =>
    labels->Dict.get("method")->Option.mapOr(true, method => method === "eth_blockNumber")
  )
  ->Option.map(({value}) => value)

// Runs an indexer against a node answering every eth_blockNumber with `reply`
// until its first poll is answered, and hands the node's transcript back.
let firstHeightPoll = async (~reply, ~rpcOptions="") => {
  let mock = await MockRpcServer.startScenario(
    ~calls=[MockRpcServer.expectCall(~method="eth_blockNumber", ~reply, ~times=1000)],
  )
  let poll = ref(None)
  let run = async () => {
    let scenario = Scenario.make(
      ~configYaml=configYaml(~url=mock.url, ~rpcOptions),
      ~schema=RpcE2eChain.schema,
      ~handlers=RpcE2eChain.handlers,
    )
    await scenario->Scenario.run(~yamlSources=true, async (~indexer, ~source as _) => {
      let failure = () =>
        indexer.allLogsAsJson()
        ->Array.find(isHeightRetryLine)
        ->Option.flatMap(line => line->Dict.get("err"))
        ->Option.flatMap(JSON.Decode.string)
      await Scenario.waitUntil(
        () => failure()->Option.isSome || mock.requests->Array.length > 1,
        ~message="the first height poll to be answered",
      )
      poll :=
        Some({
          failure: failure(),
          knownHeight: await indexer->metricValue("envio_source_known_height"),
          polls: await indexer->metricValue("envio_source_request_total"),
        })
    })
  }
  switch await run() {
  | () => await mock.closeAsync()
  | exception exn =>
    await mock.closeAsync()
    throw(exn)
  }
  (poll.contents->Option.getOrThrow, mock.transcript())
}

let failedPoll = failure => {failure: Some(failure), knownHeight: None, polls: Some("1")}

describe("An RPC source's height poll", () => {
  Async.it("reads the height off eth_blockNumber", async t => {
    let (poll, _) = await firstHeightPoll(~reply=RpcResult(JSON.String("0x1b4")))
    t.expect(poll).toEqual({failure: None, knownHeight: Some("436"), polls: Some("1")})
  })

  // The failed poll's request still counts towards the source's metrics.
  Async.it("reports a JSON-RPC error with its provider code", async t => {
    let (poll, _) = await firstHeightPoll(
      ~reply=RpcError({code: -32005, message: "limited to a 1000 blocks range"}),
    )
    t.expect(poll).toEqual(
      failedPoll(`Backoff { message: "JSON-RPC error -32005: limited to a 1000 blocks range", backoff_millis: None, cause: None }`),
    )
  })

  Async.it("parses a JSON-RPC error body even with a non-200 status", async t => {
    let (poll, _) = await firstHeightPoll(
      ~reply=RawHttp({
        status: 429,
        body: `{"jsonrpc":"2.0","id":1,"error":{"code":-32029,"message":"rate limited"}}`,
      }),
    )
    t.expect(poll).toEqual(
      failedPoll(`Backoff { message: "rate limited, JSON-RPC error -32029: rate limited", backoff_millis: None, cause: None }`),
    )
  })

  Async.it("reports the HTTP status and a body snippet for a non-JSON response", async t => {
    let (poll, _) = await firstHeightPoll(~reply=RawHttp({status: 502, body: "upstream exploded"}))
    t.expect(poll).toEqual(
      failedPoll(`Backoff { message: "invalid JSON-RPC response for eth_blockNumber (HTTP 502 Bad Gateway): expected value at line 1 column 1; body: upstream exploded", backoff_millis: None, cause: None }`),
    )
  })

  Async.it("fails when the response has neither result nor error", async t => {
    let (poll, _) = await firstHeightPoll(
      ~reply=RawHttp({status: 200, body: `{"jsonrpc":"2.0","id":1}`}),
    )
    t.expect(poll).toEqual(
      failedPoll(`Backoff { message: "JSON-RPC response for eth_blockNumber (HTTP 200 OK) has neither result nor error", backoff_millis: None, cause: None }`),
    )
  })

  Async.it("fails when the height is null", async t => {
    let (poll, _) = await firstHeightPoll(~reply=RpcResult(JSON.Null))
    t.expect(poll).toEqual(
      failedPoll(`Backoff { message: "parse eth_blockNumber result: invalid type: null, expected a string at line 1 column 4", backoff_millis: None, cause: None }`),
    )
  })

  Async.it("sends the headers config.yaml sets", async t => {
    let (_, transcript) = await firstHeightPoll(
      ~reply=RpcResult(JSON.String("0x1b4")),
      ~rpcOptions=`
      headers:
        Authorization: Bearer test-token`,
    )
    t.expect(
      transcript->Array.filterMap(
        ({request}) =>
          request.method === "eth_blockNumber"
            ? Some(request.headers->MockRpcServer.getHeader("authorization"))
            : None,
      ),
    ).toEqual([Some("Bearer test-token")])
  })

  Async.it("stops at the start on a header value no request can carry", async t => {
    let scenario = Scenario.make(
      ~configYaml=configYaml(
        ~url="http://127.0.0.1:1",
        ~rpcOptions=`
      headers:
        Authorization: "Bearer bad\\nvalue"`,
      ),
      ~schema=RpcE2eChain.schema,
      ~handlers=RpcE2eChain.handlers,
    )
    t.expect(await scenario->Scenario.startError).toEqual(
      Some(`invalid value for RPC header "Authorization": failed to parse header value`),
    )
  })
})
