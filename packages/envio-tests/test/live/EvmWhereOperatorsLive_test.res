// Live test against eth.hypersync.xyz: `where` conditions on transactions and
// events, the ones the server narrows by and the ones only checked here.

let _apiToken =
  TestEnv.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run the live EVM where operators test",
  )

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=EvmWhereOperatorsLive.configYaml(
    ~name="evm-where-operators-live",
    ~source="    hypersync_config:\n      url: https://eth.hypersync.xyz",
  ),
  ~schema=EvmWhereOperatorsLive.schema,
  ~handlers=EvmWhereOperatorsLive.handlers,
  ~test=EvmWhereOperatorsLive.test(~title="EVM where operators over live HyperSync"),
)
