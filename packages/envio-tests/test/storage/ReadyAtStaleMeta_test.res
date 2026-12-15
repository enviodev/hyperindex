open Vitest

// `ready_at` is committed by the finalization, while chain metadata is written
// on a throttle of its own, outside the batch the finalization flushes. A
// snapshot taken before the stamp can reach the database after it, and must
// not clear it.

let scenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: ready-at-stale-meta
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

let readyAt = async (indexer: IndexerRunner.t) =>
  (await indexer.queryChains())->Array.map(row => row.readyAt->Option.isSome)

// Stores each chain's metadata as a write would.
@send
external setChainMetaForTests: (StorageClient.t, array<Runtime.storedChainMeta>) => promise<unit> =
  "setChainMetaForTests"

describe("A chain metadata snapshot from before the indexer was ready", () => {
  // The last metadata a write stored before the indexer was ready, and
  // whether each chain read ready right after it was stored again behind the
  // ready stamp: a later write would stamp `ready_at` again and hide one that
  // cleared it.
  let beforeReady = ref(None)
  let readyAfterReplay = ref(None)
  let indexerRef = ref(None)
  scenario->Scenario.it(
    "lands after the ready stamp without clearing it",
    ~sources=[{chain: 1337}],
    ~onStorageCall=async call => {
      switch call {
      | {operation: SetChainMeta | WriteBatch, phase: Before, chainMeta}
        if chainMeta->Utils.Array.notEmpty && readyAfterReplay.contents->Option.isNone =>
        beforeReady := Some(chainMeta)
      | {operation: FinalizeBackfill, phase: After, error: ?None} =>
        switch (beforeReady.contents, indexerRef.contents) {
        | (Some(meta), Some(indexer: IndexerRunner.t)) =>
          let client = TestPgSchema.client(~pgSchema=indexer.pgSchema, ~config=indexer.config)
          await client->setChainMetaForTests(meta)
          await client->StorageClient.close
          readyAfterReplay := Some(await readyAt(indexer))
        | _ => ()
        }
      | _ => ()
      }
      None
    },
    async (~t, ~indexer, ~source) => {
      indexerRef := Some(indexer)
      let source = source(1337)
      source.resolveGetHeightOrThrow(100)
      await source.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Unbounded,
          reply: Respond({items: [], latestFetchedBlockNumber: 100}),
        },
      ])
      await indexer.waitUntilReady()

      t.expect(readyAfterReplay.contents).toEqual(Some([true]))
    },
  )
})
