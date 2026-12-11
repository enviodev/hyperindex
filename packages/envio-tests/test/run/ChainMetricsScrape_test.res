open Vitest

// The per-chain readings the runtime takes from a chain's sources, address
// store and buffer, as a scrape renders them.
let scenario = Scenario.make(
  ~configYaml=`
name: chain-metrics-scrape
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Token
        address:
          - "0x0000000000000000000000000000000000000001"
          - "0x0000000000000000000000000000000000000002"
`,
)

let chainLabels = dict{"chainId": "1"}

let isPositive = (samples: array<IndexerRunner.metric>) =>
  samples->Array.map(({value}) => value->Float.fromString->Option.getOr(0.) > 0.)

describe("Chain metrics scrape", () => {
  scenario->Scenario.it(
    "reads the in-flight queries, addresses and held bytes of a chain mid-fetch",
    ~sources=[{chain: 1}],
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(1000)
      await mock.expectItemsQueries([
        {
          address: "0x0000000000000000000000000000000000000001",
          reply: Respond({
            items: [{blockNumber: 101, logIndex: 2}, {blockNumber: 103, logIndex: 1}],
            latestFetchedBlockNumber: 110,
          }),
        },
        {address: "0x0000000000000000000000000000000000000002", reply: LeavePending},
      ])
      // The next query of the partition that answered means its items are in
      // the buffer, held there by the partition still in flight.
      await mock.expectItemsQueries([
        {address: "0x0000000000000000000000000000000000000001", reply: LeavePending},
      ])

      t.expect((
        await indexer.metric("envio_indexing_concurrency"),
        await indexer.metric("envio_indexing_addresses"),
        await indexer.metric("envio_indexing_buffer_size"),
        (await indexer.metric("envio_indexing_buffer_bytes"))->isPositive,
        (await indexer.metric("envio_indexing_address_store_bytes"))->isPositive,
        (indexer.snapshot()->IndexerRunner.reported).chains->Array.map(
          chain => chain.poweredByHyperSync,
        ),
      )).toEqual((
        [{value: "2", labels: chainLabels}],
        [{value: "2", labels: chainLabels}],
        [{value: "2", labels: chainLabels}],
        [true],
        [true],
        [false],
      ))
    },
  )
})
