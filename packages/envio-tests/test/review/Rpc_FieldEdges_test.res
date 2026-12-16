open Vitest

let port = 18901
let sighash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
let topics = [sighash, "22"->Rpc_Harness.word, "33"->Rpc_Harness.word]

let scenarioWith = fields =>
  Rpc_Harness.scenario(
    ~port,
    ~events=`      - event: Transfer(address indexed from, address indexed to, uint256 value)`,
    ~handlers=`
import { indexer } from "envio";
${Rpc_Harness.stringifyHandler}
indexer.onEvent(
  { contract: "Token", event: "Transfer", fields: ${fields} },
  async ({ event, context }) => {
    const { block: _, ...transaction } = (event as any).transaction;
    context.Seen.set({ id: \`\${event.logIndex}\`, read: show({ block: event.block, transaction }) });
  },
);
`,
  )

let run = async (~fields, ~block="", ~transaction="{}", ~receipt="{}", ~advance=false) =>
  await Rpc_Harness.run(~port, ~advance, scenarioWith(fields), ~getResult=(~method, ~params as _) =>
    switch method {
    | "eth_chainId" => JSON.String("0x1")
    | "eth_blockNumber" => JSON.String("0x64")
    | "eth_getLogs" => JSON.Array([Rpc_Harness.logJson(~topics, ~data="5"->Rpc_Harness.word)])
    | "eth_getBlockByNumber" => Rpc_Harness.blockJson(100, ~extra=block)
    | "eth_getTransactionByHash" => transaction->JSON.parseOrThrow
    | "eth_getTransactionReceipt" => receipt->JSON.parseOrThrow
    | _ => JsError.throwWithMessage(`Unexpected RPC method ${method}`)
    }
  )

let seen = (outcome: Rpc_Harness.outcome) => (
  outcome.exited,
  outcome.rows->Array.map(((_, read)) => read),
  outcome.exited ? [] : outcome.logs,
)

describe("A selected field the RPC provider spells non-canonically", () => {
  let probe = (name, ~fields, ~block="", ~transaction="{}", ~receipt="{}", expected) =>
    Async.it(name, async t => {
      let outcome = await run(~fields, ~block, ~transaction, ~receipt, ~advance=true)
      t.expect(outcome->seen).toEqual((true, [JSON.parseOrThrow(expected)], []))
    })
  probe(
    "reads a block nonce sent as the quantity 0x0",
    ~fields=`{ block: ["nonce"] }`,
    ~block=`,"nonce":"0x0"`,
    `{"block":{"number":100,"nonce":"0n"},"transaction":{}}`,
  )
  probe(
    "reads a receipt status sent as 0x01",
    ~fields=`{ transaction: ["status"] }`,
    ~receipt=`{"status":"0x01"}`,
    `{"block":{"number":100},"transaction":{"status":1}}`,
  )
})
