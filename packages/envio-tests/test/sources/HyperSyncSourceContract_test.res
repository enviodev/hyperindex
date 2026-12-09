open Vitest

// What a HyperSync source sends for a page and what each answer means are Rust
// tests in `sources/evm_hypersync/source_tests.rs`; the fields handlers read
// off a page are HyperSyncFieldSelectionServed_test.

describe("HyperSync source contract", () => {
  Async.it("reads the height off the server", async t => {
    let height = await MockHyperSyncServer.withServer(
      ~height=42,
      async server => {
        let source = TestSources.hyperSync(
          ~url=server->MockHyperSyncServer.url,
          ~chainBuffer=TestChainBuffer.forChain(
            ~onEventRegistrations=[],
            ~addressStore=TestAddresses.storeOf(~contracts=[]),
          ),
        )
        (await source.getHeight()).result
      },
    )
    t.expect(height).toEqual(Ok(42))
  })
})
