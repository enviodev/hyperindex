open Vitest

// A `where` that compares any address field with `chain.<Contract>.addresses`,
// the event's own contract or another, from a user's config.yaml and handler
// source to the rows the indexer writes. Router's addresses grow mid-run, and
// an address counts from the block that registered it. Chain 1 fetches over
// HyperSync and chain 2 over RPC, from the same served logs.

@module("viem") external toEventSelector: string => string = "toEventSelector"

let factory = "0x3333333333333333333333333333333333333333"
let token = "0x6666666666666666666666666666666666666666"
let configuredRouter = "0x4444444444444444444444444444444444444444"
let registeredRouter = "0x5555555555555555555555555555555555555555"
let alice = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"

let created = (~blockNumber): ServedEvmChain.log => {
  blockNumber,
  logIndex: 0,
  address: factory,
  topics: [toEventSelector("Created(address)"), registeredRouter->ServedEvmChain.addressTopic],
}

// `spender` isn't indexed, so it sits in the log's data.
let spent = (~blockNumber, ~logIndex=0, ~owner, ~spender): ServedEvmChain.log => {
  blockNumber,
  logIndex,
  transactionIndex: 0,
  address: token,
  topics: [toEventSelector("Spent(address,address)"), owner->ServedEvmChain.addressTopic],
  data: spender->ServedEvmChain.addressTopic,
}

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18881,
  ~rpcPort=18882,
  ~height=12,
  ~logs=[
    // Before the contractRegister adds the second router, so not yet its address.
    spent(~blockNumber=2, ~owner=registeredRouter, ~spender=registeredRouter),
    spent(~blockNumber=3, ~owner=configuredRouter, ~spender=configuredRouter),
    created(~blockNumber=5),
    spent(~blockNumber=8, ~owner=registeredRouter, ~spender=alice),
    spent(~blockNumber=9, ~owner=alice, ~spender=registeredRouter),
    spent(~blockNumber=10, ~owner=alice, ~spender=alice),
    spent(~blockNumber=11, ~owner=token, ~spender=token),
  ],
  ~transactions=[
    {blockNumber: 2, transactionIndex: 0, from: alice, to: registeredRouter},
    {blockNumber: 3, transactionIndex: 0, from: alice, to: configuredRouter},
    {blockNumber: 5, transactionIndex: 0, from: alice, to: factory},
    {blockNumber: 8, transactionIndex: 0, from: alice, to: token},
    // Creates a contract, so it has no `to`.
    {blockNumber: 9, transactionIndex: 0, from: alice},
    {blockNumber: 10, transactionIndex: 0, from: registeredRouter, to: registeredRouter},
    {blockNumber: 11, transactionIndex: 0, from: alice, to: token},
  ],
)

let cases = [
  ("transaction to", `{ transaction: { to: chain.Router.addresses } }`, [3, 10]),
  ("transaction from", `{ transaction: { from: { _in: chain.Router.addresses } } }`, [10]),
  ("data param", `{ params: { spender: chain.Router.addresses } }`, [3, 9]),
  ("indexed param", `{ params: { owner: chain.Router.addresses } }`, [3, 8]),
  ("own contract", `{ transaction: { to: chain.Token.addresses } }`, [8, 11]),
  ("own contract in data", `{ params: { spender: chain.Token.addresses } }`, [11]),
  (
    "two contracts",
    `{ params: { owner: chain.Router.addresses }, transaction: { to: chain.Token.addresses } }`,
    [8],
  ),
  (
    "every address field",
    `{ params: { spender: chain.Token.addresses, owner: chain.Token.addresses }, transaction: { to: chain.Token.addresses } }`,
    [11],
  ),
  (
    "either param",
    `{ params: [{ owner: chain.Router.addresses }, { spender: chain.Router.addresses }] }`,
    [3, 8, 9],
  ),
]

let scenario = Scenario.make(
  ~configYaml=`
name: on-event-where-contract-addresses
rollback_on_reorg: false
contracts:
  - name: Factory
    events:
      - event: Created(address indexed router)
  - name: Token
    events:
      - event: Spent(address indexed owner, address spender)
  - name: Router
    events:
      - event: Unhandled()
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[1],
      ~rpc=[2],
      ~contracts=`
      - name: Factory
        address: "${factory}"
      - name: Token
        address: "${token}"
      - name: Router
        address: "${configuredRouter}"`,
    )}
`,
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=ServedEvmChain.routedHandlers ++
  `
indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) =>
  context.chain.Router.add(event.params.router),
);
` ++
  cases
  ->Array.map(((name, where, _)) =>
    `
indexer.onEvent(
  { contract: "Token", event: "Spent", where: ({ chain }) => (${where}) },
  async ({ event, context }) => context.Routed.set(routed(event, "${name}")),
);
`
  )
  ->Array.join("") ++ `
// Starts Router's own events past the last block. An address of Router still
// counts from the block that registered it.
indexer.onEvent(
  { contract: "Router", event: "Unhandled", where: { block: { number: { _gte: 1000 } } } },
  async () => {},
);
`,
)

describe("onEvent where a field is one of a contract's addresses", () => {
  Async.it(
    "compares with the addresses registered by the log's block, over HyperSync and RPC alike",
    async t =>
      await served->ServedEvmChain.run(
        scenario,
        async indexer =>
          t.expect(await indexer->ServedEvmChain.readRouted).toEqual(
            [1, 2]
            ->Array.flatMap(
              chainId =>
                cases->Array.flatMap(
                  ((name, _, blocks)) =>
                    blocks->Array.map(
                      blockNumber => ServedEvmChain.routed(~chainId, ~blockNumber, name),
                    ),
                ),
            )
            ->ServedEvmChain.sorted,
          ),
      ),
  )
})

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: on-event-where-contract-addresses-errors
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, address spender)
  - name: Router
    events:
      - event: Swap()
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "${token}"
      - name: Router
        address: "${configuredRouter}"
`,
  ~schema=`
type Noop {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

// Never called: this only has to fail type-checking.
export const registerContractRegister = () =>
  indexer.contractRegister(
    {
      contract: "Token",
      event: "Transfer",
      // @ts-expect-error - a contractRegister runs before other contracts' addresses are known
      where: ({ chain }) => ({ params: { to: chain.Router.addresses } }),
    },
    async () => {},
  );
`,
  ~test=`
import { describe, it } from "vitest";
import { indexer } from "envio";

const errorOf = (
  where: unknown,
  { method = "onEvent", wildcard = false }: { method?: "onEvent" | "contractRegister"; wildcard?: boolean } = {},
) => {
  try {
    indexer[method](
      { contract: "Token", event: "Transfer", wildcard, where: where as any },
      async () => {},
    );
    return "no error";
  } catch (error) {
    return (error as Error).message.replace(/^.*?contract "Token"\\. /, "");
  }
};

describe("onEvent where a field is one of a contract's addresses", () => {
  it("refuses a comparison that would miss addresses or fetch the whole chain", (t) => {
    t.expect({
      contractRegister: errorOf(
        ({ chain }: any) => ({ transaction: { to: chain.Token.addresses } }),
        { method: "contractRegister" },
      ),
      wildcardIndexed: errorOf(({ chain }: any) => ({ params: { to: chain.Router.addresses } }), {
        wildcard: true,
      }),
      wildcardNotIndexed: errorOf(
        ({ chain }: any) => ({ params: { spender: chain.Router.addresses } }),
        { wildcard: true },
      ),
      ownIndexed: errorOf(({ chain }: any) => ({ params: { to: chain.Token.addresses } }), {
        method: "contractRegister",
        wildcard: true,
      }),
      amongOthers: errorOf(
        ({ chain }: any) => ({ transaction: { to: { _in: chain.Router.addresses, _eq: "${alice}" } } }),
      ),
      notAnAddress: errorOf(({ chain }: any) => ({ transaction: { hash: chain.Router.addresses } })),
    }).toEqual({
      contractRegister:
        "\\\`chain.Token.addresses\\\` can only filter a contractRegister by an indexed parameter, as the event's own contract. Compare the address in the handler instead.",
      wildcardIndexed:
        "A wildcard event can filter an indexed parameter only by its own contract's addresses, \\\`chain.Token.addresses\\\`: with another contract's it would fetch the event from the whole chain. Remove \\\`wildcard: true\\\`, or compare the address in the handler.",
      wildcardNotIndexed: "no error",
      ownIndexed: "no error",
      amongOthers:
        'The filter of the transaction field "to" can\\'t be used: \\\`chain.<Contract>.addresses\\\` can only be the one value of \\\`_in\\\`, with no other operator.',
      notAnAddress:
        'The filter of the transaction field "hash" can\\'t be used: \\\`chain.Router.addresses\\\` can only be compared with an address, and its type is bytes32.',
    });
  });
});
`,
)
