open Vitest

// What a HyperSync source sends for a page and what each answer means are Rust
// tests in `sources/evm_hypersync/source_tests.rs`; the fields handlers read
// off a page are HyperSyncFieldSelectionServed_test.

describe("HyperSync source contract", () => {
  Async.it("reads the height off the server", async t => {
    let knownHeights = await MockHyperSyncServer.withServer(
      ~height=42,
      async server => {
        let scenario = Scenario.make(
          ~configYaml=`
name: hypersync-height
rollback_on_reorg: false
chains:
  - id: 1337
    start_block: 1
    hypersync_config:
      url: ${server->MockHyperSyncServer.url}
    contracts:
      - name: Token
        address: "${RpcE2eChain.contractAddress}"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
          ~schema=RpcE2eChain.schema,
          ~handlers=RpcE2eChain.handlers,
        )
        let knownHeights = ref([])
        await scenario->Scenario.run(
          ~yamlSources=true,
          async (~indexer, ~source as _) =>
            knownHeights := (await Scenario.firstKnownHeights(indexer)),
        )
        knownHeights.contents
      },
    )
    t.expect(knownHeights).toEqual([
      {value: "42", labels: dict{"chainId": "1337", "source": "HyperSync"}},
    ])
  })
})
