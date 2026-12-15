open Vitest

// What a write keeps follows the schema's checkpoint sequence and, chain by
// chain, whether a rollback can still reach what that chain writes.
// `Chain::should_save_history` in `processing/chain.rs` answers the latter, see
// ThresholdBatchHistory_test.

let schema = `
type Counter {
  id: ID!
  count: BigInt!
}
`

let crossChainSchema =
  schema ++ `
type Total @crossChain {
  id: ID!
  count: BigInt!
}
`

let configYaml = (~extra="") =>
  `
name: history-policy
disable_default_cross_chain: true${extra}
contracts:
  - name: Counters
    events:
      - event: Bumped(uint256 amount)
chains:
  - id: 1
    start_block: 0
    max_reorg_depth: 200
    contracts:
      - name: Counters
        address: "0x1111111111111111111111111111111111111111"
  - id: 137
    start_block: 0
    max_reorg_depth: 200
    contracts:
      - name: Counters
        address: "0x1111111111111111111111111111111111111111"
`

let config = (~schema, ~extra="") =>
  InternalTestIndexer.fromUserApi(~configYaml=configYaml(~extra), ~schema).config

let chain1 = 1->ChainId.fromInt
let chain137 = 137->ChainId.fromInt

// Only chain 1 is still reachable by a rollback, as Rust decided it for a
// write under per-chain sequences. The decision itself is `decide_history`'s,
// tested in `processing/writing/tests.rs`.
let onlyChain1 = HistoryPolicy.fromRuntime([
  {chainId: chain1, shouldSaveHistory: true},
  {chainId: chain137, shouldSaveHistory: false},
])

describe("HistoryPolicy", () => {
  // One cross-chain entity makes any chain's rollback reach every chain's rows,
  // so the run counts one shared sequence.
  it("Shares one checkpoint sequence across chains only with a cross-chain entity", t => {
    t.expect((
      config(~schema).checkpointSequence,
      config(~schema=crossChainSchema).checkpointSequence,
    )).toEqual((PerChain, SharedAcrossChains))
  })

  // The policy is decided for every chain the run indexes, so a chain it
  // doesn't name is a bug, not a chain that quietly keeps nothing.
  it("Refuses a chain it was never decided for", t => {
    t->toThrowErrorEqual(
      () => onlyChain1->HistoryPolicy.forChain(999->ChainId.fromInt),
      "Internal error: no history decision for chain 999. The policy is decided for every chain the run indexes.",
    )
  })

  it("Keeps a cross-chain group's history once any chain's is kept", t => {
    t.expect((
      onlyChain1->HistoryPolicy.forScope(~scope=Chain(chain137)),
      onlyChain1->HistoryPolicy.forScope(~scope=CrossChain),
    )).toEqual((false, true))
  })
})
