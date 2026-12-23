open Vitest

// `indexer.onEvent` and `indexer.contractRegister` `where` on the transaction
// and the block a log is in, from a user's config.yaml and handler source to
// the rows the indexer writes. Chain 1 fetches over HyperSync and chain 2 over
// RPC, from the same served logs. No handler lists the fields it filters by,
// so one the indexer fails to fetch for the filter is a row that's missing.

@module("viem") external toEventSelector: string => string = "toEventSelector"

let factory = "0x3333333333333333333333333333333333333333"
let childOfAlice = "0x4444444444444444444444444444444444444444"
let childOfBob = "0x5555555555555555555555555555555555555555"
let alice = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
let bob = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

let created = (~blockNumber, ~logIndex, ~transactionIndex, ~child): ServedEvmChain.log => {
  blockNumber,
  logIndex,
  transactionIndex,
  address: factory,
  topics: [toEventSelector("Created(address)"), child->ServedEvmChain.addressTopic],
}

let used = (~blockNumber, ~child): ServedEvmChain.log => {
  blockNumber,
  logIndex: 0,
  address: child,
  topics: [toEventSelector("Used()")],
}

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18671,
  ~rpcPort=18672,
  ~height=12,
  ~logs=[
    created(~blockNumber=2, ~logIndex=0, ~transactionIndex=0, ~child=childOfAlice),
    created(~blockNumber=4, ~logIndex=0, ~transactionIndex=0, ~child=childOfBob),
    created(~blockNumber=4, ~logIndex=1, ~transactionIndex=0, ~child=childOfBob),
    created(~blockNumber=4, ~logIndex=2, ~transactionIndex=1, ~child=childOfAlice),
    // The one log of its block, which the contractRegister's filter rejects.
    created(~blockNumber=5, ~logIndex=0, ~transactionIndex=0, ~child=childOfBob),
    created(~blockNumber=6, ~logIndex=0, ~transactionIndex=0, ~child=childOfAlice),
    used(~blockNumber=8, ~child=childOfAlice),
    used(~blockNumber=9, ~child=childOfBob),
  ],
  ~transactions=[
    {
      blockNumber: 2,
      transactionIndex: 0,
      from: alice,
      to: factory,
      value: 5n,
      gasUsed: 100n,
      input: "0x1234",
    },
    {blockNumber: 4, transactionIndex: 0, from: bob, to: factory, value: 300n, gasUsed: 200n},
    {blockNumber: 4, transactionIndex: 1, from: alice, to: bob, value: 0n, gasUsed: 300n},
    {blockNumber: 5, transactionIndex: 0, from: bob, to: factory, value: 1n, gasUsed: 100n},
    // Creates a contract, so it has no `to`.
    {
      blockNumber: 6,
      transactionIndex: 0,
      from: alice,
      value: 1000000000000000000000000n,
      gasUsed: 100n,
      status: 0,
    },
    {blockNumber: 8, transactionIndex: 0, from: bob, to: childOfAlice},
    {blockNumber: 9, transactionIndex: 0, from: bob, to: childOfBob},
  ],
)

let (a, b0, b1, c, e, d) = ((2, 0), (4, 0), (4, 1), (4, 2), (5, 0), (6, 0))

// Each filter as a user writes it, and the block and log index of the logs it
// keeps.
let cases = [
  ("address", `{ transaction: { from: "${alice}" } }`, [a, c, d]),
  ("address list", `{ transaction: { from: ["${alice}", "${bob}"] } }`, [a, b0, b1, c, e, d]),
  ("empty list", `{ transaction: { from: [] } }`, [a, b0, b1, c, e, d]),
  // A contract creation has no `to` to compare, so no filter on it matches.
  ("nullable", `{ transaction: { to: { _in: ["${factory}", "${bob}"] } } }`, [a, b0, b1, c, e]),
  ("quantity range", `{ transaction: { value: { _gte: 5n, _lte: 300n } } }`, [a, b0, b1]),
  ("quantity past 64 bits", `{ transaction: { value: { _gt: 2n ** 64n } } }`, [d]),
  ("zero quantity", `{ transaction: { value: 0n } }`, [c]),
  ("receipt field", `{ transaction: { gasUsed: { _gt: 100n } } }`, [b0, b1, c]),
  ("number field", `{ transaction: { status: 1 } }`, [a, b0, b1, c, e]),
  ("bytes", `{ transaction: { input: "0x1234" } }`, [a]),
  ("transactionIndex", `{ transaction: { transactionIndex: { _gte: 1 } } }`, [c]),
  ("block time", `{ block: { timestamp: { _gt: 2, _lt: 6 } } }`, [b0, b1, c, e]),
  ("block hash", `{ block: { hash: "${ServedEvmChain.blockHash(4)}" } }`, [b0, b1, c]),
  (
    "start block and time",
    `{ block: { number: { _gte: 4 }, timestamp: { _lt: 6 } } }`,
    [b0, b1, c, e],
  ),
  (
    "all three",
    `{
      params: [{ child: "${childOfAlice}" }, { child: "${childOfBob}" }],
      transaction: { from: "${alice}", to: ["${factory}", "${bob}"] },
      block: { timestamp: { _gte: 3 } },
    }`,
    [c],
  ),
  (
    "a param and a transaction field",
    `{ params: { child: "${childOfBob}" }, transaction: { from: "${alice}" } }`,
    [],
  ),
]

let scenario = Scenario.make(
  ~configYaml=`
name: on-event-where-joined-rows
rollback_on_reorg: false
contracts:
  - name: Factory
    events:
      - event: Created(address indexed child)
  - name: Child
    events:
      - event: Used()
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[1],
      ~rpc=[2],
      ~contracts=`
      - name: Factory
        address: "${factory}"
      - name: Child`,
    )}
`,
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=ServedEvmChain.routedHandlers ++
  `
indexer.contractRegister(
  { contract: "Factory", event: "Created", where: { transaction: { from: "${alice}" } } },
  async ({ event, context }) => context.chain.Child.add(event.params.child),
);
indexer.onEvent({ contract: "Child", event: "Used" }, async ({ event, context }) =>
  context.Routed.set(routed(event, "Used")),
);
// Filtering by a field doesn't select it: only \`fields\` does.
indexer.onEvent(
  {
    contract: "Factory",
    event: "Created",
    fields: { transaction: ["hash"] },
    where: { transaction: { value: 5n } },
  },
  async ({ event, context }) =>
    context.Routed.set(
      routed(event, "reads " + event.transaction.hash + " " + String((event.transaction as any).value)),
    ),
);
` ++
  cases
  ->Array.map(((name, where, _)) =>
    `
indexer.onEvent(
  { contract: "Factory", event: "Created", where: ${where} },
  async ({ event, context }) => context.Routed.set(routed(event, "${name}")),
);
`
  )
  ->Array.join(""),
)

describe("onEvent where on the transaction and the block of a log", () => {
  Async.it(
    "runs a handler only on the logs its filter matches, over HyperSync and RPC alike",
    async t =>
      await served->ServedEvmChain.run(
        scenario,
        async indexer =>
          t.expect(await indexer->ServedEvmChain.readRouted).toEqual(
            [1, 2]
            ->Array.flatMap(
              chainId =>
                [
                  ServedEvmChain.routed(~chainId, ~blockNumber=8, "Used"),
                  ServedEvmChain.routed(
                    ~chainId,
                    ~blockNumber=2,
                    `reads ${ServedEvmChain.transactionHashAt(
                        ~blockNumber=2,
                        ~transactionIndex=0,
                      )} undefined`,
                  ),
                  ...cases->Array.flatMap(
                    ((name, _, logs)) =>
                      logs->Array.map(
                        ((blockNumber, logIndex)) =>
                          ServedEvmChain.routed(~chainId, ~blockNumber, ~logIndex, name),
                      ),
                  ),
                ],
            )
            ->ServedEvmChain.sorted,
          ),
      ),
  )
})
