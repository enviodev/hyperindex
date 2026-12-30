open Vitest

// Batches that are ready back to back still give the event loop a turn between
// them. A batch's storage write commits in an I/O callback: without the turn,
// batches built ahead ran in one chain of promise continuations, the commits
// waited behind all of them, writes grew several times larger, and the
// in-memory store held every uncommitted change meanwhile.

let scenario = Scenario.make(
  ~configYaml=`
name: write-between-batches
full_batch_size: 1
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
        address: "0x0000000000000000000000000000000000000001"
`,
)

describe("Event loop turns between batches", () => {
  scenario->Scenario.it(
    "Runs the event loop's callbacks between two batches",
    ~sources=[{chain: 1}],
    async (~t, ~indexer as _, ~source) => {
      let mock = source(1)
      // Each handler schedules a callback for the event loop's next turn and
      // records how many of those the batches before it let run.
      let callbacksRun = ref(0)
      let callbacksSeen = []
      mock.resolveGetHeightOrThrow(1000)
      await mock.expectItemsQueries([
        {
          reply: Respond({
            items: [10, 20, 30, 40]->Array.map(
              (blockNumber): ScriptedSource.itemMock => {
                blockNumber,
                logIndex: 0,
                handler: async _ => {
                  callbacksSeen->Array.push(callbacksRun.contents)->ignore
                  NodeJs.setImmediate(() => callbacksRun := callbacksRun.contents + 1)
                },
              },
            ),
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      // The first write may be over before the last batch ran.
      await Scenario.waitUntil(
        () => callbacksSeen->Array.length === 4,
        ~message="all four batches to run",
      )

      t.expect(callbacksSeen).toEqual([0, 1, 2, 3])
    },
  )
})
