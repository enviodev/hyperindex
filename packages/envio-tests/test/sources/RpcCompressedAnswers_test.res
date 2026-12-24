open Vitest

// Which RPC answers are asked for compressed. Unpacking costs CPU for every
// answer, so only the ones that grow with what a block or a range holds are
// worth it: logs and blocks with their transactions in full. A block's header,
// a transaction and a receipt are read one by one, thousands to a page.

let alice = "0x1111111111111111111111111111111111111111"
let bob = "0x2222222222222222222222222222222222222222"
let token = "0x3333333333333333333333333333333333333333"

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18821,
  ~rpcPort=18822,
  ~height=50,
  ~logs=[
    {
      blockNumber: 5,
      logIndex: 0,
      address: token,
      topics: [
        "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
        ServedEvmChain.addressTopic(alice),
        ServedEvmChain.addressTopic(bob),
      ],
      data: ServedEvmChain.uintTopic(7n),
    },
  ],
  ~transactions=[
    {blockNumber: 5, transactionIndex: 0, from: alice, to: token, input: "0xabcd", gasUsed: 30000n},
  ],
)

let scenario = Scenario.make(
  ~configYaml=`
name: rpc-compressed-answers
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[],
      ~rpc=[1, 2],
      ~contracts=`
      - name: Token
        address: "${token}"`,
    )}
`,
  ~schema=`
type Run {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

// Chain 1 reads logs, then the header, transaction and receipt each needs.
indexer.onEvent(
  {
    contract: "Token",
    event: "Transfer",
    where: ({ chain }) => chain.id === 1,
    fields: { block: ["parentHash"], transaction: ["input", "gasUsed"] },
  },
  async ({ event, context }) =>
    context.Run.set({
      id: \`event \${event.block.parentHash.slice(-1)} \${event.transaction.input} \${event.transaction.gasUsed}\`,
    }),
);
// Chain 2 reads blocks with their transactions in full.
indexer.onTransaction(
  { name: "alice", where: ({ chain }) => chain.id === 2 && { transaction: { from: ["${alice}"] } } },
  async ({ transaction, context }) =>
    context.Run.set({ id: \`transaction \${transaction.block.number}\` }),
);
`,
)

type run = {id: string}

let readOf = body => {
  let request = body->JSON.parseOrThrow->JSON.Decode.object->Option.getOrThrow
  let method = request->Dict.getUnsafe("method")->JSON.Decode.string->Option.getOrThrow
  switch (method, request->Dict.getUnsafe("params")) {
  | ("eth_getBlockByNumber", JSON.Array([_, JSON.Boolean(true)])) => `${method} in full`
  | _ => method
  }
}

describe("RPC answers", () => {
  Async.it("are asked for compressed only where they can be large", async t => {
    await served->ServedEvmChain.run(
      scenario,
      async indexer => {
        let runs: array<run> = await indexer.query("Run")
        let {requests, requestHeaders} = (served->ServedEvmChain.servers).rpc
        let acceptedEncodings =
          requests
          ->Array.mapWithIndex(
            (body, index) => {
              let encoding =
                requestHeaders
                ->Array.getUnsafe(index)
                ->MockRpcServer.getHeader("accept-encoding")
                ->Option.getOr("plain")
              `${body->readOf}: ${encoding}`
            },
          )
          ->Set.fromArray
          ->Set.toArray
          ->Array.toSorted(String.compare)

        t.expect((
          runs->Array.map(run => run.id)->Array.toSorted(String.compare),
          acceptedEncodings,
        )).toEqual((
          ["event 4 0xabcd 30000", "transaction 5"],
          [
            "eth_blockNumber: plain",
            "eth_getBlockByNumber in full: gzip",
            "eth_getBlockByNumber: plain",
            "eth_getLogs: gzip",
            "eth_getTransactionByHash: plain",
            "eth_getTransactionReceipt: plain",
          ],
        ))
      },
    )
  })
})
