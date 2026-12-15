open Vitest

// A live page of Transfers is EvmTransfersLive_test; a page's query answered
// with a rejected token is the Rust test
// `live_a_rejected_token_fails_the_page_with_the_401`.

let testApiToken =
  IndexerEnv.Testing.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run HyperSyncClient tests",
  )

// USDC on Ethereum, from the head, with the API token a user's environment
// holds.
let scenario = (~apiToken) =>
  Scenario.makeWithEnvironmentVariable("ENVIO_API_TOKEN", Some(apiToken), () =>
    Scenario.make(
      ~configYaml=`
name: hypersync-height-live
rollback_on_reorg: false
chains:
  - id: 1
    start_block: latest
    hypersync_config:
      url: https://eth.hypersync.xyz
    contracts:
      - name: Token
        address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
      ~schema=RpcE2eChain.schema,
      ~handlers=RpcE2eChain.handlers,
    )
  )

// Whether each source's first known height is past a block Ethereum mined.
let headsPastMinedBlock = async (~apiToken) => {
  let heads = ref([])
  await scenario(~apiToken)->Scenario.run(
    ~yamlSources=true,
    // Real HyperSync: the head is whatever Ethereum mined.
    ~virtualTime=false,
    async (~indexer, ~source as _) =>
      heads :=
        (await Scenario.firstKnownHeights(indexer))->Array.map(({labels, value}) => (
          labels->Dict.get("source"),
          value->Int.fromString->Option.mapOr(false, height => height > 23_500_004),
        )),
  )
  heads.contents
}

describe("HyperSync client (live)", () => {
  Async.itWithOptions("reads a height past a mined block", {retry: 3}, async t => {
    t.expect(await headsPastMinedBlock(~apiToken=testApiToken)).toEqual([(Some("HyperSync"), true)])
  })
})

describe("HyperSync client with corrupted token", () => {
  Async.it("reads the height without validating the token", async t => {
    // The edge deliberately stopped rejecting malformed tokens on /height and
    // the height SSE endpoints, so a token issue can't stall an indexer that
    // only polls the height. If that ever regresses, the height poll reports
    // the 401 once and then retries it forever.
    t.expect(await headsPastMinedBlock(~apiToken="this-is-a-corrupted-token")).toEqual([
      (Some("HyperSync"), true),
    ])
  })
})
