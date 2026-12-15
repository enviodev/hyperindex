open Vitest

// A write the connection drops under is written again, once: whether it went
// before anything was sent or while its COMMIT was on the way, the database
// ends up holding the batch exactly once and the indexer keeps going. Full
// history makes a second copy show: its rows are keyed by checkpoint.
let scenario = Scenario.make(
  ~configYaml=`
name: write-retry
save_full_history: true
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
    max_reorg_depth: 0
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Tally {
  id: ID!
}
`,
)

type tally = {id: string}
type tallyOps = {set: tally => unit}
type handlerContext = {@as("Tally") tally: tallyOps}

// The first batch write is answered with `fault`, every later one goes through.
let faultFirstWrite = (fault: Runtime.storageFault) => {
  let faulted = ref(false)
  async (call: Runtime.storageCall) =>
    switch call {
    | {operation: WriteBatch, phase: Before} if !faulted.contents =>
      faulted := true
      Some((fault, "connection reset by the test"))
    | _ => None
    }
}

let retriedOperations = (indexer: IndexerRunner.t) =>
  indexer.infoAndAboveLogs()->Array.filterMap(({msg, params}) =>
    msg == ConnectionRetry.lostConnectionMsg
      ? switch params->Dict.get("operation") {
        | Some(String(operation)) => Some(operation)
        | _ => None
        }
      : None
  )

let writeOneTally = async (~indexer: IndexerRunner.t, ~source: MockSource.t) => {
  source.resolveGetHeightOrThrow(100)
  await source.expectItemsQueries([
    {
      fromBlock: 1,
      reply: Respond({
        items: [
          {
            blockNumber: 10,
            logIndex: 0,
            handler: async args =>
              (args.context->(Utils.magic: Internal.handlerContext => handlerContext)).tally.set({
                id: "1",
              }),
          },
        ],
        latestFetchedBlockNumber: 100,
      }),
    },
  ])
  // Past the first retry's backoff, jitter included.
  await indexer.advanceTime(1_000)
  await indexer.waitUntilIdle()
}

// The checkpoints of the history rows, the entities, each chain's progress and
// what was retried.
let writtenOnce = async (indexer: IndexerRunner.t) => (
  (await (indexer.queryHistory("Tally"): promise<array<HistoryRow.t<tally>>>))->Array.map(row =>
    switch row {
    | Set({checkpointId}) | Delete({checkpointId}) => checkpointId
    }
  ),
  (await indexer.query("Tally"): array<tally>),
  (await indexer.queryChains())->Array.map(chain => chain.progressBlock),
  indexer->retriedOperations,
)

describe("A batch write the connection drops under", () => {
  scenario->Scenario.it(
    "is written again when nothing of it was sent",
    ~sources=[{chain: 1}],
    ~onStorageCall=faultFirstWrite(ConnectionLost),
    async (~t, ~indexer, ~source) => {
      await writeOneTally(~indexer, ~source=source(1))
      t.expect(await writtenOnce(indexer)).toEqual(([1n], [{id: "1"}], [100], ["batch write"]))
    },
  )

  // The COMMIT landed: the retry finds the batch's checkpoint stored and
  // writes nothing again, which a second insert of its rows would fail on.
  scenario->Scenario.it(
    "is taken as written when its COMMIT landed",
    ~sources=[{chain: 1}],
    ~onStorageCall=faultFirstWrite(CommitUncertain),
    async (~t, ~indexer, ~source) => {
      await writeOneTally(~indexer, ~source=source(1))
      t.expect(await writtenOnce(indexer)).toEqual(([1n], [{id: "1"}], [100], ["batch write"]))
    },
  )
})
