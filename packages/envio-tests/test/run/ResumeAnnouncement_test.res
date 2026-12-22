open Vitest

let scenario = Scenario.make(
  ~configYaml=`
name: resume-announcement
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
`,
  ~schema=`
type Tally {
  id: ID!
}
`,
)

let resumeLines = (indexer: IndexerRunner.t) =>
  indexer.infoAndAboveLogs()
  ->Array.map(entry => entry.msg)
  ->Array.filter(msg =>
    msg->String.toLowerCase->String.includes("resum") ||
      msg->String.includes("existing indexer storage")
  )

describe("Announcing a resume", () => {
  scenario->Scenario.it(
    "says once that it found the storage and resumes from it",
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      source(1337).setAutoHeight(100)
      let beforeResuming = indexer->resumeLines
      let resumed = await indexer.restart()

      t.expect(resumed->resumeLines->Array.slice(~start=beforeResuming->Array.length)).toEqual([
        "Found existing indexer storage.",
        "Successfully resumed indexing state! Continuing from the last checkpoint.",
      ])
    },
  )
})
