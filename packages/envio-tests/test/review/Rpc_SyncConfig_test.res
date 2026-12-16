open Vitest

let scenario = extraRpc =>
  Rpc_Harness.scenario(
    ~port=1,
    ~extraRpc,
    ~events=`      - event: Transfer(address indexed from, address indexed to, uint256 value)`,
    ~handlers=`
import { indexer } from "envio";
indexer.onEvent({ contract: "Token", event: "Transfer" }, async () => {});`,
  )

describe("RPC sync options in config.yaml", () => {
  Async.it("names the config.yaml key of a backoff_multiplicative out of range", async t => {
    let error = await scenario(`
      backoff_multiplicative: 1.5`)->Scenario.startError
    t.expect(
      error->Option.map(message => message->String.includes("backoff_multiplicative")),
    ).toEqual(Some(true))
  })
  Async.it("names the config.yaml key of a zero initial_block_interval", async t => {
    let error = await scenario(`
      initial_block_interval: 0`)->Scenario.startError
    t.expect(
      error->Option.map(message => message->String.includes("initial_block_interval")),
    ).toEqual(Some(true))
  })
})
