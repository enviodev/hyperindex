open Vitest

// `envio start --chain` hands the runtime the public config with the selected
// chains under `isolatedChains`. The config narrows to them without touching the
// contract mapping, whose ids have to keep matching the ones the migration
// stored.

let perChainSchema = `
type Counter {
  id: ID!
  count: BigInt!
}
`

let crossChainSchema = `
type Counter {
  id: ID!
  count: BigInt!
}
type GlobalCounter @crossChain {
  id: ID!
  count: BigInt!
}
`

let configYaml = `
name: isolated-config
disable_default_cross_chain: true
contracts:
  - name: Counters
    events:
      - event: Bumped(uint256 amount)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Counters
        address: "0x1111111111111111111111111111111111111111"
  - id: 137
    start_block: 0
    contracts:
      - name: Counters
        address: "0x2222222222222222222222222222222222222222"
`

let parse = (~schema, ~isolatedChains=?) =>
  Config.Testing.fromUserApi(~schema, ~command={isolatedChains: ?isolatedChains}, configYaml)

let chainIds = (config: Config.t) => config.chainMap->ChainMap.keys->Array.map(ChainId.toString)

describe("Isolated config", () => {
  it("Narrows to the selected chains and keeps the contract mapping whole", t => {
    let whole = parse(~schema=perChainSchema)
    let isolated = parse(~schema=perChainSchema, ~isolatedChains=[137->ChainId.fromInt])
    t.expect((
      (whole.isolated, whole->chainIds),
      (
        isolated.isolated,
        isolated->chainIds,
        isolated.defaultChain->Option.map(chain => chain.id->ChainId.toString),
        isolated.contractMapping->ContractMapping.names ==
          whole.contractMapping->ContractMapping.names,
      ),
    )).toEqual(((false, ["1", "137"]), (true, ["137"], Some("137"), true)))
  })

  // Naming every chain is still an isolated run: it needs the database the
  // migration built rather than initializing one of its own.
  it("Is isolated even when the selection names every chain", t => {
    let config = parse(
      ~schema=perChainSchema,
      ~isolatedChains=[1->ChainId.fromInt, 137->ChainId.fromInt],
    )
    t.expect((config.isolated, config->chainIds)).toEqual((true, ["1", "137"]))
  })

  it("Rejects a chain the config doesn't declare", t => {
    t->toThrowErrorEqual(
      () => parse(~schema=perChainSchema, ~isolatedChains=[42->ChainId.fromInt]),
      "No chain with id 42 found in config.yaml",
    )
  })

  // The user-facing rejection is the CLI's; this is the same rule as an
  // invariant for a payload that skipped it.
  it("Rejects a schema that shares entities across chains", t => {
    t->toThrowErrorEqual(
      () => parse(~schema=crossChainSchema, ~isolatedChains=[1->ChainId.fromInt]),
      "Only a schema whose entities are all per-chain can be split across processes. Shared across chains: GlobalCounter.",
    )
  })
})

describe("A split run's worker config", () => {
  // `envio dev` keeps the run up once every chain has reached its end block, so
  // the console it serves stays whole. A worker that read the run as a plain
  // `envio start` would exit there and take its chains out of that console.
  it("Keeps a dev run a dev run in the process that drives part of it", t => {
    let workerConfig = Config.Testing.fromUserApi(
      ~schema=perChainSchema,
      ~command={isolatedChains: [1->ChainId.fromInt], isDev: true},
      configYaml,
    )

    t.expect((
      workerConfig.isDev,
      workerConfig.isolated,
      workerConfig.chainMap->ChainMap.keys,
    )).toStrictEqual((true, true, [1->ChainId.fromInt]))
  })
})
