open Vitest

describe("HyperSync source - missing API token", () => {
  let chainBuffer = ChainBuffer.makeForChain(
    ~ecosystem=Ecosystem.Evm,
    ~onEventRegistrations=[],
    ~onBlockRegistrations=[],
    ~shouldChecksum=false,
    ~addressStore=AddressStore.make(~ecosystem=Ecosystem.Evm, ~contracts=[]),
  )

  let makeSources = (~rpcs) =>
    ChainSources.fromConfig(
      {
        chainId: 1,
        ecosystem: Evm,
        hyperSync: {
          url: "http://127.0.0.1:1",
          apiToken: None,
          httpReqTimeoutMillis: 5_000,
          serializationFormat: Json,
          enableQueryCaching: false,
          logFilter: "error",
        },
        rpcs,
        maxAddressesPerRequest: 5_000,
        userAgent: ChainSources.userAgent,
      },
      ~chainId=1->ChainId.fromInt,
      ~chainBuffer,
      ~logger=Logger.makeInMemory(),
    )

  it("Explains why HyperSync is used when the chain has RPCs", t => {
    t->toThrowErrorEqual(
      () =>
        makeSources(
          ~rpcs=[{url: "http://127.0.0.1:1", sourceFor: Source.Fallback, syncConfig: {}}],
        )->ignore,
      `An Envio API token is required for using HyperSync as a data-source.
Set the ENVIO_API_TOKEN environment variable in your .env file.
Learn more or get a free Envio API token at: https://envio.dev/app/api-tokens

Chain 1 uses HyperSync for historical sync because none of its RPCs is set to \`for: sync\` (an RPC without \`for\` is a fallback on this chain). To use RPC only, set \`for: sync\` on an RPC for every chain that would otherwise use HyperSync, and remove \`hypersync_config\` from those chains.`,
    )
  })

  it("Keeps the token instructions alone when the chain has no RPCs", t => {
    t->toThrowErrorEqual(
      () => makeSources(~rpcs=[])->ignore,
      `An Envio API token is required for using HyperSync as a data-source.
Set the ENVIO_API_TOKEN environment variable in your .env file.
Learn more or get a free Envio API token at: https://envio.dev/app/api-tokens`,
    )
  })
})
