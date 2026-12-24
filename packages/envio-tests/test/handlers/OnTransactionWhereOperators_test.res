open Vitest

// `indexer.onTransaction` `where` on every kind of transaction and block field,
// from a user's config.yaml and handler source to the rows the indexer writes.
// Chain 1 fetches over HyperSync and chain 2 over RPC, from the same served
// transactions. No handler lists the fields it filters by, so one the indexer
// fails to fetch for the filter is a row that's missing.

let alice = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
let bob = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
let carol = "0x3333333333333333333333333333333333333333"

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18871,
  ~rpcPort=18872,
  ~height=8,
  ~logs=[],
  ~transactions=[
    {
      blockNumber: 2,
      transactionIndex: 0,
      from: alice,
      to: bob,
      value: 5n,
      gasUsed: 100n,
      input: "0x1234",
    },
    {blockNumber: 4, transactionIndex: 0, from: bob, to: carol, value: 300n, gasUsed: 200n},
    {blockNumber: 4, transactionIndex: 1, from: alice, to: carol, value: 0n, gasUsed: 300n},
    // Creates a contract, so it has no `to`.
    {
      blockNumber: 6,
      transactionIndex: 0,
      from: alice,
      value: 1000000000000000000000000n,
      gasUsed: 100n,
    },
    {
      blockNumber: 7,
      transactionIndex: 0,
      from: bob,
      to: alice,
      value: 300n,
      gasUsed: 400n,
      status: 0,
    },
  ],
)

let (a, b, c, d, reverted) = ((2, 0), (4, 0), (4, 1), (6, 0), (7, 0))

// Each filter as a user writes it, and the block and index of the transactions
// it keeps.
let cases = [
  ("no condition", `{}`, [a, b, c, d]),
  ("no transaction condition", `{ transaction: {} }`, [a, b, c, d]),
  ("one address", `{ transaction: { from: "${alice}" } }`, [a, c, d]),
  ("address operator", `{ transaction: { to: { _in: ["${bob}", "${carol}"] } } }`, [a, b, c]),
  ("quantity range", `{ transaction: { value: { _gte: 5n, _lte: 300n } } }`, [a, b]),
  ("quantity past 64 bits", `{ transaction: { value: { _gt: 2n ** 64n } } }`, [d]),
  ("zero quantity", `{ transaction: { value: 0n } }`, [c]),
  ("receipt field", `{ transaction: { gasUsed: { _gt: 100n } } }`, [b, c]),
  ("bytes", `{ transaction: { input: "0x1234" } }`, [a]),
  ("transactionIndex", `{ transaction: { transactionIndex: { _gte: 1 } } }`, [c]),
  (
    "hash",
    `{ transaction: { hash: "${ServedEvmChain.transactionHashAt(
        ~blockNumber=4,
        ~transactionIndex=1,
      )}" } }`,
    [c],
  ),
  ("one status", `{ transaction: { status: 0 } }`, [reverted]),
  ("status range", `{ transaction: { status: { _gte: 0 } } }`, [a, b, c, d, reverted]),
  ("status and quantity", `{ transaction: { status: [0, 1], value: 300n } }`, [b, reverted]),
  ("block time", `{ block: { timestamp: { _gt: 2, _lt: 6 } } }`, [b, c]),
  ("block hash", `{ block: { hash: "${ServedEvmChain.blockHash(6)}" } }`, [d]),
  (
    "transaction and block",
    `{ transaction: { from: "${alice}", value: { _lt: 100n } }, block: { timestamp: { _gte: 3 } } }`,
    [c],
  ),
]

let scenario = Scenario.make(
  ~configYaml=`
name: on-transaction-where-operators
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[1],
      ~rpc=[2],
      ~contracts=`
      - name: Token
        address: "${carol}"`,
    )}
`,
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=`
import { indexer, type EvmTransaction } from "envio";

const fields = { transaction: ["transactionIndex"] } as const;
const route =
  (name: string) =>
  async ({ transaction, context }: { transaction: EvmTransaction<typeof fields>; context: any }) =>
    context.Routed.set({ id: \`\${context.chain.id}-\${transaction.block.number}-\${transaction.transactionIndex}-\${name}\` });

// Filtering by a field doesn't select it: only \`fields\` does.
indexer.onTransaction(
  {
    name: "reads",
    where: () => ({ transaction: { value: 5n }, block: { timestamp: 2 } }),
    fields,
  },
  async ({ transaction, context }) => {
    const { value, block } = transaction as any;
    await route("reads " + String(value) + " " + String(block.timestamp))({ transaction, context });
  },
);
` ++
  cases
  ->Array.map(((name, where, _)) =>
    `
indexer.onTransaction({ name: "${name}", where: () => (${where}), fields }, route("${name}"));
`
  )
  ->Array.join(""),
)

describe("onTransaction where", () => {
  Async.it(
    "runs a handler only on the transactions its filter matches, over HyperSync and RPC alike",
    async t =>
      await served->ServedEvmChain.run(
        scenario,
        async indexer =>
          t.expect(await indexer->ServedEvmChain.readRouted).toEqual(
            [1, 2]
            ->Array.flatMap(
              chainId =>
                [
                  ServedEvmChain.routed(~chainId, ~blockNumber=2, "reads undefined undefined"),
                  ...cases->Array.flatMap(
                    ((name, _, transactions)) =>
                      transactions->Array.map(
                        ((blockNumber, transactionIndex)) =>
                          ServedEvmChain.routed(
                            ~chainId,
                            ~blockNumber,
                            ~logIndex=transactionIndex,
                            name,
                          ),
                      ),
                  ),
                ],
            )
            ->ServedEvmChain.sorted,
          ),
      ),
  )
})
