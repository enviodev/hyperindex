open Vitest

// ENVIO_INDEXING_MAX_BUFFER_SIZE=0 is accepted at startup (it parses as a
// non-negative integer), and the chain then never sends a query: no error,
// no log line, the indexer just sits at its start block.
let scenario = Scenario.make(
  ~configYaml=`
name: fet-zero-buffer-size
rollback_on_reorg: false
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
`,
  ~schema=`
type Gravatar {
  id: ID!
  owner: String!
}
`,
)

describe("A buffer size of zero", () => {
  scenario->Scenario.it(
    "still fetches the chain",
    ~sources=[{chain: 1337}],
    ~targetBufferSize=0,
    async (~t as _, ~indexer as _, ~source) => {
      let sync = source(1337)
      sync.resolveGetHeightOrThrow(100)
      await sync.expectItemsQueries([{fromBlock: 1, reply: LeavePending}])
    },
  )
})
