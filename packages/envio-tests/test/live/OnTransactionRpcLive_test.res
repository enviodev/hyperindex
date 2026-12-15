// Live test against HyperRPC: the HyperSync live test's handler, block and
// expected rows, read through the RPC source instead, receipts included. What
// the RPC source requests is pinned against a mock node in
// OnTransactionWire_test.

let apiToken =
  IndexerEnv.Testing.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run the live onTransaction RPC test",
  )

let _ = InternalTestIndexer.fromUserApi(
  ~env=dict{"ENVIO_API_TOKEN": apiToken},
  ~configYaml=`
name: on-transaction-rpc-live
chains:
  - id: 1
    rpc:
      url: https://eth.rpc.hypersync.xyz/\${ENVIO_API_TOKEN}
      for: sync
    start_block: ${OnTransactionLive.block->Int.toString}
    end_block: ${OnTransactionLive.block->Int.toString}
`,
  ~schema=OnTransactionLive.schema,
  ~handlers=OnTransactionLive.handlers,
  ~test=OnTransactionLive.test(~title="onTransaction over a live RPC"),
)
