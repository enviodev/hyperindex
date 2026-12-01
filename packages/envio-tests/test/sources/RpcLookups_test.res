open Vitest

// An RPC page reads its range's logs; the block and transaction fields its
// events select are looked up apart, so a lookup that fails is asked again on
// its own, and the logs it serves are not read twice.

let token = "0x1111111111111111111111111111111111111111"
let miner = "0x9999999999999999999999999999999999999999"
let rpcPort = 18781
let height = 1000

let logs: array<ServedEvmChain.log> = [
  {
    blockNumber: 10,
    logIndex: 0,
    address: token,
    topics: [
      RpcE2eChain.transferSighash,
      ServedEvmChain.addressTopic(token),
      ServedEvmChain.addressTopic(token),
    ],
    data: ServedEvmChain.word("1"),
  },
]

let calls: dict<int> = Dict.make()
let blockTenAnswers = ref(0)

let getResult = (~method, ~params) => {
  calls->Dict.set(method, calls->Dict.get(method)->Option.getOr(0) + 1)
  switch ServedEvmChain.rpcResult(~logs, ~height, ~method, ~params) {
  | JSON.Object(block) if method == "eth_getBlockByNumber" =>
    if block->Dict.get("number") == Some(JSON.String("0xa")) {
      blockTenAnswers := blockTenAnswers.contents + 1
    }

    // The first read of block 10 reaches a node that doesn't have it yet.
    if blockTenAnswers.contents == 1 && block->Dict.get("number") == Some(JSON.String("0xa")) {
      JSON.Null
    } else {
      block->Dict.set("miner", JSON.String(miner))
      JSON.Object(block)
    }
  | result => result
  }
}

let server = ref(None)
Async.beforeAll(async () =>
  server := Some(await MockRpcServer.makeWithParams(~port=rpcPort, ~getResult))
)
Async.afterAll(async () =>
  switch server.contents {
  | Some(server) => await server.closeAsync()
  | None => ()
  }
)

let scenario = Scenario.make(
  ~configYaml=`
name: rpc-lookups
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 1
    end_block: 20
    rpc:
      url: ${ServedEvmChain.url(rpcPort)}
      for: sync
    contracts:
      - name: Token
        address: "${token}"
`,
  ~schema=`
type Seen {
  id: ID!
  miner: String!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent(
  { contract: "Token", event: "Transfer", fields: { block: ["miner"] } },
  async ({ event, context }) => {
    context.Seen.set({ id: String(event.block.number), miner: event.block.miner.toLowerCase() });
  },
);
`,
)

type seen = {id: string, miner: string}

describe("An RPC page's block lookup", () => {
  Async.it("is asked again on its own when it fails, without reading the logs again", async t => {
    let exited = ref(false)
    await scenario->Scenario.run(
      ~yamlSources=true,
      ~onExit=() => exited := true,
      async (~indexer, ~source as _) => {
        // Real time: the RPC server answers off the indexer's clock, and the
        // retries wait on it.
        for _ in 0 to 600 {
          if !exited.contents {
            await indexer.advanceTime(1000)
            await Utils.delay(5)
          }
        }
        let seen: array<seen> = await indexer.query("Seen")
        t.expect((
          exited.contents,
          calls->Dict.get("eth_getLogs"),
          blockTenAnswers.contents,
          seen,
        )).toEqual((true, Some(1), 2, [{id: "10", miner}]))
      },
    )
  })
})
