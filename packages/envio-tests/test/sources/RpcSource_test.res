open Vitest

// What a page of an RPC source holds and asks for is the Rust tests in
// packages/cli/src/sources/evm_rpc/source_tests.rs, and what a handler reads
// off one is RpcFieldSelectionServed_test.

let testApiToken =
  IndexerEnv.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run RpcSource tests",
  )

let makeSource = (~url) =>
  TestSources.rpc(
    ~url,
    ~chainBuffer=TestChainBuffer.forChain(
      ~onEventRegistrations=[],
      ~addressStore=TestAddresses.makeStore(),
    ),
  )

describe("RpcSource - name", () => {
  it("Returns the name of the source including sanitized rpc url", t => {
    let source = makeSource(~url="https://eth.rpc.hypersync.xyz?api_key=123")
    t.expect(source.name).toBe("RPC (eth.rpc.hypersync.xyz)")
  })
})

describe("RpcSource - getHeight", () => {
  Async.itWithOptions("Returns the current height of the chain", {retry: 3}, async t => {
    let source = makeSource(~url=`https://eth.rpc.hypersync.xyz/${testApiToken}`)
    let height = switch (await source.getHeight()).result {
    | Ok(height) => height
    | Error(failure) => JsError.throwWithMessage(failure->TestSources.failureMessage)
    }
    t.expect({
      "aboveLowerBound": height > 21994218,
      "belowUpperBound": height < 30000000,
    }).toEqual({
      "aboveLowerBound": true,
      "belowUpperBound": true,
    })
  })
})
