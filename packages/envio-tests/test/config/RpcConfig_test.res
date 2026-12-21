open Vitest

let configYaml = (~rpcOption) =>
  `
name: rpc-config
contracts:
  - name: Counters
    events:
      - event: Bumped(uint256 amount)
chains:
  - id: 1
    start_block: 0
    rpc:
      url: https://rpc.example.test
      for: fallback
      ${rpcOption}
    contracts:
      - name: Counters
        address: "0x1111111111111111111111111111111111111111"
`

let schema = `
type Counter {
  id: ID!
}
`

let parseError = (~rpcOption) =>
  try {
    let _ = InternalTestIndexer.fromUserApi(~configYaml=configYaml(~rpcOption), ~schema)
    None
  } catch {
  | exn =>
    Some(exn->Utils.prettifyExn->(Utils.magic: exn => {"message": string})->(e => e["message"]))
  }

describe("rpc options", () => {
  it("Rejects fallback_stall_timeout, which has no effect", t => {
    t.expect((
      parseError(~rpcOption="fallback_stall_timeout: 30000"),
      parseError(~rpcOption=""),
    )).toEqual((
      Some(
        "`fallback_stall_timeout` on the rpc `https://rpc.example.test` of chain 1 has no effect: the indexer asks a fallback for its height by itself whenever no new block arrives. Remove it from config.yaml.",
      ),
      None,
    ))
  })
})
