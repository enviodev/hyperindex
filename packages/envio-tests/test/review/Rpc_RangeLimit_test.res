open Vitest

let port = 18903
let transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

let scenario = (~endBlock) =>
  Rpc_Harness.scenario(
    ~port,
    ~endBlock,
    ~events=`      - event: Transfer(address indexed from, address indexed to, uint256 value)`,
    ~handlers=`
import { indexer } from "envio";
indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Seen.set({ id: \`\${event.block.number}\`, read: "1" });
});`,
  )

let hexInt = json =>
  json
  ->JSON.Decode.string
  ->Option.getOrThrow
  ->String.slice(~start=2)
  ->Int.fromString(~radix=16)
  ->Option.getOrThrow

// A provider that refuses any eth_getLogs wider than `maxRange` blocks with `message`.
let handler = (~maxRange, ~message, ~logBlock, ~height) =>
  body => {
    let request = body->JSON.parseOrThrow->JSON.Decode.object->Option.getOrThrow
    let method = request->Dict.getUnsafe("method")->JSON.Decode.string->Option.getOrThrow
    let params = request->Dict.getUnsafe("params")->JSON.Decode.array->Option.getOrThrow
    let ok = result => (
      200,
      JSON.stringify(
        JSON.Object(dict{"jsonrpc": JSON.String("2.0"), "id": JSON.Number(1.), "result": result}),
      ),
    )
    switch method {
    | "eth_chainId" => ok(JSON.String("0x1"))
    | "eth_blockNumber" => ok(JSON.String(height->Rpc_Harness.hex))
    | "eth_getBlockByNumber" => ok(Rpc_Harness.blockJson(params->Array.getUnsafe(0)->hexInt))
    | "eth_getLogs" =>
      let filter = params->Array.getUnsafe(0)->JSON.Decode.object->Option.getOrThrow
      let (fromBlock, toBlock) = switch filter->Dict.get("blockHash") {
      | Some(hash) => (hash->hexInt, hash->hexInt)
      | None => (
          filter->Dict.getUnsafe("fromBlock")->hexInt,
          filter->Dict.getUnsafe("toBlock")->hexInt,
        )
      }
      if toBlock - fromBlock + 1 > maxRange {
        (
          200,
          JSON.stringify(
            JSON.Object(
              dict{
                "jsonrpc": JSON.String("2.0"),
                "id": JSON.Number(1.),
                "error": JSON.Object(
                  dict{"code": JSON.Number(-32000.), "message": JSON.String(message)},
                ),
              },
            ),
          ),
        )
      } else {
        ok(
          JSON.Array(
            fromBlock <= logBlock && logBlock <= toBlock
              ? [
                  Rpc_Harness.logJson(
                    ~blockNumber=logBlock,
                    ~topics=[transfer, "22"->Rpc_Harness.word, "33"->Rpc_Harness.word],
                    ~data="5"->Rpc_Harness.word,
                  ),
                ]
              : [],
          ),
        )
      }
    | _ => JsError.throwWithMessage(`Unexpected RPC method ${method}`)
    }
  }

let ranges = (outcome: Rpc_Harness.outcome) =>
  outcome.requests
  ->Array.filter(body => body->String.includes("eth_getLogs") && body->String.includes("fromBlock"))
  ->Array.map(body => {
    let filter =
      body
      ->JSON.parseOrThrow
      ->JSON.Decode.object
      ->Option.getOrThrow
      ->Dict.getUnsafe("params")
      ->JSON.Decode.array
      ->Option.getOrThrow
      ->Array.getUnsafe(0)
      ->JSON.Decode.object
      ->Option.getOrThrow
    filter->Dict.getUnsafe("toBlock")->hexInt - filter->Dict.getUnsafe("fromBlock")->hexInt + 1
  })

let probe = (name, ~maxRange, ~message) =>
  Async.it(name, async t => {
    let outcome = await Rpc_Harness.run(
      ~port,
      ~advance=true,
      ~timeoutMs=20000.,
      scenario(~endBlock=9000),
      ~getResult=(~method as _, ~params as _) => JSON.Null,
      ~handler=handler(~maxRange, ~message, ~logBlock=8000, ~height=20000),
    )
    let widths = outcome->ranges
    t.expect((
      outcome.exited,
      outcome.rows->Array.map(((id, _)) => id),
      outcome.exited ? [] : widths->Array.slice(~start=0, ~end=12),
      outcome.exited ? [] : outcome.logs,
    )).toEqual((true, ["8000"], [], []))
  })

describe("An RPC provider limiting the eth_getLogs block range", () => {
  probe(
    "indexes past a bare \"block range too large\" from a provider whose limit is below 2000",
    ~maxRange=1000,
    ~message="block range too large",
  )
  probe(
    "indexes when the provider states a limit larger than what it serves",
    ~maxRange=500,
    ~message="eth_getLogs is limited to a 1000 blocks range",
  )
})
