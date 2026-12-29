open Vitest

// A provider that leaves out a field every transaction has would make a filter
// on it match nothing, and silently skip the transaction. The run stops and
// names the field instead.

let alice = "0x1111111111111111111111111111111111111111"
let bob = "0x2222222222222222222222222222222222222222"
let rpcPort = 18883
let height = 2

let transactions: array<ServedEvmChain.transaction> = [
  {blockNumber: 2, transactionIndex: 0, from: alice, to: bob},
]

let getResult = (~method, ~params) => {
  let result = ServedEvmChain.rpcResult(~logs=[], ~transactions, ~height, ~method, ~params)
  switch (method, result) {
  | ("eth_getBlockByNumber", JSON.Object(block)) =>
    switch block->Dict.get("transactions") {
    | Some(JSON.Array([JSON.Object(transaction)])) => transaction->Dict.delete("value")
    | _ => ()
    }
    result
  | _ => result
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
name: on-transaction-rpc-missing-field
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 1
    end_block: ${height->Int.toString}
    rpc:
      url: ${ServedEvmChain.url(rpcPort)}
      for: sync
    contracts:
      - name: Token
        address: "${bob}"
`,
  ~schema=`
type Sent {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onTransaction(
  {
    name: "large",
    where: () => ({ transaction: { value: { _gt: 5n } } }),
    fields: { transaction: ["hash"] },
  },
  async ({ transaction, context }) => {
    context.Sent.set({ id: transaction.hash });
  },
);
`,
)

describe("onTransaction over RPC on a transaction without a field", () => {
  Async.it("stops the run and names the field a filter needs", async t => {
    let errors = []
    let exited = ref(false)
    await scenario->Scenario.run(
      ~yamlSources=true,
      ~onError=errHandler =>
        errors
        ->Array.push(errHandler.exn->Utils.prettifyExn->(Utils.magic: exn => {"message": string}))
        ->ignore,
      ~onExit=() => exited := true,
      async (~indexer, ~source as _) => {
        for _ in 0 to 100 {
          if errors->Array.length === 0 && !exited.contents {
            await indexer.advanceTime(1000)
          }
        }
        let sent: array<{"id": string}> = await indexer.query("Sent")
        t.expect((errors->Array.map(error => error["message"]), sent)).toEqual((
          [
            "The indexer doesn't have data-sources which can continue fetching. The last one was disabled because the RPC response is missing the selected transaction field: value. Please double-check your RPC provider returns correct data.",
          ],
          [],
        ))
      },
    )
  })
})
