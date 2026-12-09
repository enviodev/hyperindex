open Vitest

// A live page of Transfers is EvmTransfersLive_test; a page's query answered
// with a rejected token is the Rust test
// `live_a_rejected_token_fails_the_page_with_the_401`.

let testApiToken =
  IndexerEnv.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run HyperSyncClient tests",
  )

let makeSource = (~apiToken) =>
  TestSources.hyperSync(
    ~url="https://eth.hypersync.xyz",
    ~apiToken=Some(apiToken),
    ~chainBuffer=TestChainBuffer.forChain(
      ~onEventRegistrations=[],
      ~addressStore=TestAddresses.storeOf(~contracts=[]),
    ),
  )

describe("HyperSync client (live)", () => {
  Async.itWithOptions("getHeight returns a height past a mined block", {retry: 3}, async t => {
    let {result} = await makeSource(~apiToken=testApiToken).getHeight()

    t.expect(result->Result.map(height => height > 23_500_004)).toEqual(Ok(true))
  })
})

describe("HyperSync client with corrupted token", () => {
  Async.it("getHeight doesn't validate the token", async t => {
    // The edge deliberately stopped rejecting malformed tokens on /height and
    // the height SSE endpoints, so a token issue can't stall an indexer that
    // only polls the height. If that ever regresses, getHeight reports the 401
    // once and then retries it forever.
    let {result} = await makeSource(~apiToken="this-is-a-corrupted-token").getHeight()

    t.expect(result->Result.map(height => height > 0)).toEqual(Ok(true))
  })
})
