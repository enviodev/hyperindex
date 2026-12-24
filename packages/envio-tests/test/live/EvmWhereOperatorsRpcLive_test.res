// Live test against HyperRPC: the HyperSync live test's conditions and block,
// read through the RPC source instead.

let apiToken =
  TestEnv.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run the live EVM where operators RPC test",
  )

let _ = InternalTestIndexer.fromUserApi(
  ~env=dict{"ENVIO_API_TOKEN": apiToken},
  ~configYaml=EvmWhereOperatorsLive.configYaml(
    ~name="evm-where-operators-rpc-live",
    ~source="    rpc:\n      url: https://eth.rpc.hypersync.xyz/\${ENVIO_API_TOKEN}\n      for: sync",
  ),
  ~schema=EvmWhereOperatorsLive.schema,
  ~handlers=EvmWhereOperatorsLive.handlers,
  ~test=EvmWhereOperatorsLive.test(~title="EVM where operators over a live RPC"),
)
