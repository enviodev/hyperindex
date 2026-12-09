open Vitest

// The RPC source's height poll. A page and what each answer to it means are
// Rust tests in `sources/evm_rpc/source_tests.rs`.

let makeSource = (~url, ~headers=?) =>
  TestSources.rpc(
    ~url,
    ~headers?,
    ~chainBuffer=TestChainBuffer.forChain(
      ~onEventRegistrations=[],
      ~addressStore=TestAddresses.makeStore(),
    ),
    ~maxAddressesPerRequest=IndexerEnv.read().maxPartitionSize,
  )

let heightCall = (~reply, ~headers=?) =>
  MockRpcServer.expectCall(~method="eth_blockNumber", ~params=JSON.Array([]), ~reply, ~headers?)

let getHeightFailure = async (source: TestSources.t) =>
  switch (await source.getHeight()).result {
  | Ok(_) => None
  | Error(failure) => Some(failure)
  }

// The request a failed poll made still counts towards the source's metrics.
let getHeightErrorStats = async (source: TestSources.t) =>
  switch await source.getHeight() {
  | {result: Ok(_)} => []
  | {result: Error(_), requestStats} => requestStats->Array.map(({Source.method: m}) => m)
  }

describe("EvmRpcClient - getHeight via napi", () => {
  Async.it("Parses hex result and sends a JSON-RPC request", async t => {
    let height = await MockRpcServer.withScenario(
      ~name="getHeight request contract",
      ~calls=[heightCall(~reply=RpcResult(JSON.String("0x1b4")))],
      async mock => {
        let source = makeSource(~url=mock.url)
        let {result, requestStats} = await source.getHeight()
        (result, requestStats->Array.map(({Source.method: method}) => method))
      },
    )

    t.expect(height).toEqual((Ok(436), ["eth_blockNumber"]))
  })

  Async.it("Reports a JSON-RPC error with its provider code", async t => {
    let error = await MockRpcServer.withScenario(
      ~name="structured JSON-RPC error",
      ~calls=[
        heightCall(~reply=RpcError({code: -32005, message: "limited to a 1000 blocks range"})),
      ],
      async mock => {
        let source = makeSource(~url=mock.url)
        await getHeightFailure(source)
      },
    )

    t.expect(error).toEqual(
      Some(Backoff({message: "JSON-RPC error -32005: limited to a 1000 blocks range"})),
    )
  })

  Async.it("Counts the request a failed poll made", async t => {
    let methods = await MockRpcServer.withScenario(
      ~name="failed poll still counts its request",
      ~calls=[heightCall(~reply=RpcError({code: -32005, message: "boom"}))],
      async mock => {
        let source = makeSource(~url=mock.url)
        await getHeightErrorStats(source)
      },
    )

    t.expect(methods).toEqual(["eth_blockNumber"])
  })

  Async.it("Parses JSON-RPC error body even with a non-200 status", async t => {
    let error = await MockRpcServer.withScenario(
      ~name="JSON-RPC error under HTTP 429",
      ~calls=[
        heightCall(
          ~reply=RawHttp({
            status: 429,
            body: `{"jsonrpc":"2.0","id":1,"error":{"code":-32029,"message":"rate limited"}}`,
          }),
        ),
      ],
      async mock => {
        let source = makeSource(~url=mock.url)
        await getHeightFailure(source)
      },
    )

    t.expect(error).toEqual(
      Some(Backoff({message: "rate limited, JSON-RPC error -32029: rate limited"})),
    )
  })

  Async.it("Reports HTTP status and body snippet for a non-JSON response", async t => {
    let message = await MockRpcServer.withScenario(
      ~name="non-JSON upstream response",
      ~calls=[heightCall(~reply=RawHttp({status: 502, body: "upstream exploded"}))],
      async mock => {
        let source = makeSource(~url=mock.url)
        (await getHeightFailure(source))->Option.map(TestSources.failureMessage)
      },
    )

    t.expect(message->Option.getOr("no error")).toMatch(
      /invalid JSON-RPC response for eth_blockNumber \(HTTP 502 Bad Gateway\): .+; body: upstream exploded/,
    )
  })

  Async.it("Fails when the response has neither result nor error", async t => {
    let message = await MockRpcServer.withScenario(
      ~name="missing result and error",
      ~calls=[heightCall(~reply=RawHttp({status: 200, body: `{"jsonrpc":"2.0","id":1}`}))],
      async mock => {
        let source = makeSource(~url=mock.url)
        await getHeightFailure(source)
      },
    )

    t.expect(message).toEqual(
      Some(
        Backoff({
          message: "JSON-RPC response for eth_blockNumber (HTTP 200 OK) has neither result nor error",
        }),
      ),
    )
  })

  Async.it("Fails when getHeight result is null", async t => {
    let message = await MockRpcServer.withScenario(
      ~name="null height result",
      ~calls=[heightCall(~reply=RpcResult(JSON.Null))],
      async mock => {
        let source = makeSource(~url=mock.url)
        (await getHeightFailure(source))->Option.map(TestSources.failureMessage)
      },
    )

    t.expect(message->Option.getOr("no error")).toMatch(/parse eth_blockNumber result/)
  })

  Async.it("Sends configured custom headers with the request", async t => {
    await MockRpcServer.withScenario(
      ~name="custom RPC headers",
      ~calls=[
        heightCall(
          ~headers=Dict.fromArray([("authorization", "Bearer test-token")]),
          ~reply=RpcResult(JSON.String("0x1b4")),
        ),
      ],
      async mock => {
        let source = makeSource(
          ~url=mock.url,
          ~headers=Dict.fromArray([("Authorization", "Bearer test-token")]),
        )
        let {result} = await source.getHeight()
        t.expect(result).toEqual(Ok(436))
      },
    )
  })

  it("Rejects an invalid header value at construction with a clear error", t => {
    let message = try {
      let _ = makeSource(
        ~url="http://127.0.0.1:1",
        ~headers=Dict.fromArray([("Authorization", "Bearer bad\nvalue")]),
      )
      None
    } catch {
    | JsExn(e) => e->JsExn.message
    }
    t.expect(message->Option.getOr("no error")).toMatch(/invalid value for RPC header/)
  })
})
