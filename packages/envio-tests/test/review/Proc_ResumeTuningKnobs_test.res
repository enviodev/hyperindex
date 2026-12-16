// Migration_test.res: "What config.yaml owns but the database doesn't
// (sources, block lag, a contract's start block) is read on every start."
// `full_batch_size` (the knob the indexer-performance skill tells a user to
// tune) and `description` change nothing the database holds either, yet a
// restart after editing them is refused and the user is told to resync.

let schema = `
type Counter {
  id: ID!
  count: BigInt!
}
`

let deployment = (~extra="") =>
  Scenario.make(
    ~schema,
    ~configYaml=`
name: tuning${extra}
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Token
        address: ["0x0000000000000000000000000000000000000001"]
`,
  )

let deployed = deployment()

Vitest.describe("Resuming after editing a setting the database doesn't hold", () => {
  Migration.it(
    "Resumes when full_batch_size was tuned",
    ~deployed,
    ~edited=deployment(~extra="\nfull_batch_size: 1000"),
    ~expected=Resumed([1]),
  )

  Migration.it(
    "Resumes when the description was edited",
    ~deployed,
    ~edited=deployment(~extra="\ndescription: A better description"),
    ~expected=Resumed([1]),
  )
})
