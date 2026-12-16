open Vitest

let port = 18904
let transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

describe("An RPC url serving another chain than config.yaml's chain id", () => {
  // config.yaml says chain 1; the provider answers eth_chainId with 2.
  Async.it("is refused rather than indexed as chain 1", async t => {
    let outcome = await Rpc_Harness.run(
      ~port,
      ~advance=true,
      ~timeoutMs=5000.,
      Rpc_Harness.scenario(
        ~port,
        ~events=`      - event: Transfer(address indexed from, address indexed to, uint256 value)`,
        ~handlers=`
import { indexer } from "envio";
indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Seen.set({ id: \`\${event.chainId}-\${event.logIndex}\`, read: "1" });
});`,
      ),
      ~getResult=(~method, ~params as _) =>
        switch method {
        | "eth_chainId" => JSON.String("0x2")
        | "net_version" => JSON.String("2")
        | "eth_blockNumber" => JSON.String("0x64")
        | "eth_getLogs" =>
          JSON.Array([
            Rpc_Harness.logJson(
              ~topics=[transfer, "22"->Rpc_Harness.word, "33"->Rpc_Harness.word],
              ~data="5"->Rpc_Harness.word,
            ),
          ])
        | "eth_getBlockByNumber" => Rpc_Harness.blockJson(100)
        | _ => JsError.throwWithMessage(`Unexpected RPC method ${method}`)
        },
    )
    t.expect((
      outcome.rows->Array.map(((id, _)) => id),
      outcome.requests->Array.some(body => body->String.includes("eth_chainId")),
    )).toEqual(([], true))
  })
})
