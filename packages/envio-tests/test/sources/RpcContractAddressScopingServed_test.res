open Vitest

// Two contracts declare the same event over a real RPC source: ContractA
// filters it on `from`, ContractB on nothing but the signature, so B's request
// is a superset of A's and its answer carries a log holding A's filtered value.
// Only the address each request names keeps that log off ContractA.

let addressA = "0x00000000000000000000000000000000000000a1"
let addressB = "0x00000000000000000000000000000000000000b1"
let filteredSender = "0x000000000000000000000000000000000000000a"
let receiver = "0x00000000000000000000000000000000000000bb"
let transferSighash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

let transfer = (~address, ~logIndex): ServedEvmChain.log => {
  blockNumber: 10,
  logIndex,
  address,
  topics: [
    transferSighash,
    filteredSender->ServedEvmChain.addressTopic,
    receiver->ServedEvmChain.addressTopic,
  ],
  data: 1n->ServedEvmChain.uintTopic,
}

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18709,
  ~rpcPort=18710,
  ~height=20,
  ~logs=[transfer(~address=addressA, ~logIndex=2), transfer(~address=addressB, ~logIndex=3)],
)

let scenario = Scenario.make(
  ~configYaml=`
name: rpc-contract-address-scoping
rollback_on_reorg: false
contracts:
  - name: ContractA
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
  - name: ContractB
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[],
      ~rpc=[1],
      ~contracts=`
      - name: ContractA
        address: "${addressA}"
      - name: ContractB
        address: "${addressB}"`,
    )}
`,
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=ServedEvmChain.routedHandlers ++
  `
indexer.onEvent(
  { contract: "ContractA", event: "Transfer", where: { params: { from: "${filteredSender}" } } },
  async ({ event, context }) => context.Routed.set(routed(event, "ContractA")),
);
indexer.onEvent({ contract: "ContractB", event: "Transfer" }, async ({ event, context }) =>
  context.Routed.set(routed(event, "ContractB")),
);
`,
)

// Every filter the requests sent, once each, whatever ranges they covered.
let sentFilters = (queries: array<ServedEvmChain.query>) => {
  let byKey: dict<ServedEvmChain.logFilter> = Dict.make()
  queries->Array.forEach(query =>
    query.filters->Array.forEach(filter =>
      byKey->Dict.set(JSON.stringifyAny(filter)->Option.getOrThrow, filter)
    )
  )
  byKey
  ->Dict.valuesToArray
  ->Array.toSorted((a, b) => String.compare(a.address->Array.join(","), b.address->Array.join(",")))
}

describe("Two contracts declaring one event over RPC", () => {
  Async.it("ask for each contract's filter with only that contract's addresses", async t =>
    await served->ServedEvmChain.run(
      scenario,
      async indexer =>
        t.expect((
          served->ServedEvmChain.takeRpcQueries->sentFilters,
          await indexer->ServedEvmChain.readRouted,
        )).toEqual((
          [
            {
              ServedEvmChain.address: [addressA],
              topics: [[transferSighash], [filteredSender->ServedEvmChain.addressTopic]],
            },
            {address: [addressB], topics: [[transferSighash]]},
          ],
          [
            ServedEvmChain.routed(~chainId=1, ~blockNumber=10, ~logIndex=2, "ContractA"),
            ServedEvmChain.routed(~chainId=1, ~blockNumber=10, ~logIndex=3, "ContractB"),
          ],
        )),
    )
  )
})
