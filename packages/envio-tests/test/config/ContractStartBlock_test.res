open Vitest

let scenario = Scenario.make(
  ~configYaml=`
name: contract-start-block
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 100
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        start_block: 50
        events:
          - event: "TestEvent()"
`,
  ~schema=`
type Gravatar {
  id: ID!
}
`,
)

describe("A contract starting below its chain", () => {
  Async.it("Refuses to start the indexer, naming the contract", async t => {
    let failure = try {
      await scenario->Scenario.run(
        ~sources=[{chain: 1337}],
        async (~indexer as _, ~source as _) => (),
      )
      None
    } catch {
    // The run appends where its logs went.
    | JsExn(exn) => exn->JsExn.message->Option.flatMap(msg => msg->String.split("\n")->Array.get(0))
    }
    t.expect(failure).toEqual(
      Some(`The start block for contract "Gravatar" is less than the chain start block. This is not supported yet.`),
    )
  })
})
