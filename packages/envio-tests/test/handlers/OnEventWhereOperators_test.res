open Vitest

// `indexer.onEvent` `where` operators on every event param a log can be tested
// on, indexed or not, from a user's config.yaml and handler source to the rows
// the indexer writes. Chain 1 fetches over HyperSync and chain 2 over RPC, from
// the same served logs. Neither can filter by a range or by a non-indexed
// param, so a filter the indexer fails to check itself is a row that shouldn't
// be there.

@module("viem") external toEventSelector: string => string = "toEventSelector"
@module("viem") external parseAbiParameters: string => unknown = "parseAbiParameters"
@module("viem")
external encodeAbiParameters: (
  unknown,
  (bigint, array<bigint>, string, bool, string, bigint),
) => string = "encodeAbiParameters"

let emitter = "0x3333333333333333333333333333333333333333"
let alice = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
let bob = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
// Longer than the word a string of this length would be cut at.
let longMemo = "a memo that takes more than one 32-byte word"
let maxUint256 = 115792089237316195423570985008687907853269984665640564039457584007913129639935n

let swapped = (
  ~logIndex,
  ~sender,
  ~id,
  ~amount,
  ~to,
  ~isExact,
  ~memo,
  ~fee,
): ServedEvmChain.log => {
  blockNumber: 5,
  logIndex,
  address: emitter,
  topics: [
    toEventSelector("Swapped(address,uint256,int256,uint256[2],address,bool,string,uint256)"),
    sender->ServedEvmChain.addressTopic,
    id->ServedEvmChain.uintTopic,
  ],
  data: encodeAbiParameters(
    parseAbiParameters("int256, uint256[2], address, bool, string, uint256"),
    (amount, [7n, 8n], to, isExact, memo, fee),
  ),
}

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18661,
  ~rpcPort=18662,
  ~height=12,
  ~logs=[
    swapped(
      ~logIndex=0,
      ~sender=alice,
      ~id=5n,
      ~amount=-10n,
      ~to=alice,
      ~isExact=true,
      ~memo="hello",
      ~fee=100n,
    ),
    swapped(
      ~logIndex=1,
      ~sender=bob,
      ~id=10n,
      ~amount=0n,
      ~to=bob,
      ~isExact=false,
      ~memo="",
      ~fee=1000n,
    ),
    swapped(
      ~logIndex=2,
      ~sender=alice,
      ~id=15n,
      ~amount=10n,
      ~to=bob,
      ~isExact=true,
      ~memo=longMemo,
      ~fee=maxUint256,
    ),
  ],
)

// Each filter as a user writes it, and the log indexes it keeps.
let cases = [
  ("indexed _gt", "{ id: { _gt: 10n } }", [2]),
  ("indexed _gte", "{ id: { _gte: 10n } }", [1, 2]),
  ("indexed _lt", "{ id: { _lt: 10n } }", [0]),
  ("indexed _lte", "{ id: { _lte: 10n } }", [0, 1]),
  ("indexed _eq", "{ id: { _eq: 10n } }", [1]),
  ("indexed _in", "{ id: { _in: [15n, 5n] } }", [0, 2]),
  ("indexed _in and _gt", "{ id: { _in: [5n, 15n], _gt: 5n } }", [2]),
  ("signed _lt", "{ amount: { _lt: 0n } }", [0]),
  ("signed range", "{ amount: { _gte: -10n, _lt: 10n } }", [0, 1]),
  ("address", `{ to: "${bob}" }`, [1, 2]),
  ("address _in", `{ to: { _in: ["${alice}"] } }`, [0]),
  ("bool", "{ isExact: true }", [0, 2]),
  ("string list", `{ memo: ["hello", "${longMemo}"] }`, [0, 2]),
  ("empty string", `{ memo: { _eq: "" } }`, [1]),
  ("after a dynamic param", "{ fee: { _gt: 1000n } }", [2]),
  ("indexed and not", `{ sender: "${alice}", fee: { _lte: 100n } }`, [0]),
  ("either", `[{ sender: "${bob}" }, { amount: { _gt: 0n } }]`, [1, 2]),
  ("empty list", "{ fee: [] }", [0, 1, 2]),
]

let scenario = Scenario.make(
  ~configYaml=`
name: on-event-where-operators
rollback_on_reorg: false
contracts:
  - name: Pool
    events:
      - event: Swapped(address indexed sender, uint256 indexed id, int256 amount, uint256[2] pair, address to, bool isExact, string memo, uint256 fee)
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[1],
      ~rpc=[2],
      ~contracts=`
      - name: Pool
        address: "${emitter}"`,
    )}
`,
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=ServedEvmChain.routedHandlers ++
  cases
  ->Array.map(((name, params, _)) =>
    `
indexer.onEvent(
  { contract: "Pool", event: "Swapped", where: { params: ${params} } },
  async ({ event, context }) => context.Routed.set(routed(event, "${name}")),
);
`
  )
  ->Array.join(""),
)

describe("onEvent where operators", () => {
  Async.it(
    "run a handler only on the logs its filter matches, over HyperSync and RPC alike",
    async t =>
      await served->ServedEvmChain.run(
        scenario,
        async indexer =>
          t.expect(await indexer->ServedEvmChain.readRouted).toEqual(
            [1, 2]
            ->Array.flatMap(
              chainId =>
                cases->Array.flatMap(
                  ((name, _, logIndexes)) =>
                    logIndexes->Array.map(
                      logIndex => ServedEvmChain.routed(~chainId, ~blockNumber=5, ~logIndex, name),
                    ),
                ),
            )
            ->ServedEvmChain.sorted,
          ),
      ),
  )
})
