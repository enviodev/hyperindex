open Vitest

// What a page of an RPC source holds and asks for is the Rust tests in
// packages/cli/src/sources/evm_rpc/source_tests.rs, and what a handler reads
// off one is RpcFieldSelectionServed_test.

let testApiToken =
  IndexerEnv.Testing.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run RpcSource tests",
  )

// USDC on Ethereum, from the head, over HyperRPC with the token in the url's
// path. A key in the query is the Rust test
// `an_rpc_source_is_named_by_its_host_alone`.
let scenario = Scenario.make(
  ~configYaml=`
name: rpc-height-live
rollback_on_reorg: false
chains:
  - id: 1
    start_block: latest
    rpc:
      url: https://eth.rpc.hypersync.xyz/${testApiToken}
      for: sync
    contracts:
      - name: Token
        address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
  ~schema=RpcE2eChain.schema,
  ~handlers=RpcE2eChain.handlers,
)

describe("RpcSource (live)", () => {
  Async.itWithOptions(
    "names the source by the url's host alone and reads the chain's height",
    {retry: 3},
    async t => {
      let heads = ref([])
      await scenario->Scenario.run(
        ~yamlSources=true,
        // Real HyperRPC: the head is whatever Ethereum mined.
        ~virtualTime=false,
        async (~indexer, ~source as _) =>
          heads :=
            (await Scenario.firstKnownHeights(indexer))->Array.map(
              ({labels, value}) => (
                labels->Dict.get("source"),
                value
                ->Int.fromString
                ->Option.mapOr(false, height => height > 21994218 && height < 30000000),
              ),
            ),
      )
      t.expect(heads.contents).toEqual([(Some("RPC (eth.rpc.hypersync.xyz)"), true)])
    },
  )
})
