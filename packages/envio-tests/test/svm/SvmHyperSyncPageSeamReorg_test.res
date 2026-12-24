open Vitest

// A Solana chain served by a local HyperSync that leaves its last slot for
// another fork once the page holding it was read. The next page starts right
// after that slot, so only the parent its first block names shows the fork.
let port = 18818

let chain = [
  (10, "4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn"),
  (11, "8dhtQ9EWUwgJ539a1fRnpBsYPbVDpEbeBiTvhysAya3G"),
  (13, "DCKRkMLg7iWxWy8nN59Zw3MD3it3PKasv6WmBBPrvL33"),
  (14, "Aar2pvoLwXtJ6hG8E3Wk9Ln5rSgUY7EfamTTAzu4RBFR"),
]
let commonSlots = chain->Array.slice(~start=0, ~end=3)
let next = (15, "5AfRoKPDzDtLgZ9oUnLhbqWXqTjkPSZdkBJ7ywrsSyhx")

let server: ref<option<MockHyperSyncServer.t>> = ref(None)
Async.beforeAll(async () => server := Some(MockHyperSyncServer.make(~port)))
Async.afterAll(async () => server.contents->Option.forEach(MockHyperSyncServer.close))

/// Serves a chain of these slots, each built on the one before it.
let serve = slots => {
  let server = server.contents->Option.getOrThrow
  server->MockHyperSyncServer.serveSvmBlocks(
    slots->Array.mapWithIndex(((slot, blockhash), index) => {
      let (parentSlot, parentBlockhash) =
        slots
        ->Array.get(index - 1)
        ->Option.getOr((9, "7Q9Emr4uHh4YbL2zSPKQSBKZWbTxPuZ1vQyaS6tYKd5m"))
      JSON.Object(
        dict{
          "slot": JSON.Number(slot->Int.toFloat),
          "blockhash": JSON.String(blockhash),
          "parent_slot": JSON.Number(parentSlot->Int.toFloat),
          "parent_blockhash": JSON.String(parentBlockhash),
          "block_time": JSON.Number((1_700_000_000 + slot)->Int.toFloat),
        },
      )
    }),
  )
  let (head, _) = slots->Array.at(-1)->Option.getOrThrow
  server->MockHyperSyncServer.setHeight(head)
}

let scenario = Scenario.makeWithEnvironmentVariable(
  "ENVIO_API_TOKEN",
  Some(MockHyperSyncServer.apiToken),
  () =>
    Scenario.make(
      ~configYaml=`
name: svm-hypersync-page-seam-reorg
ecosystem: svm
chains:
  - id: solana
    start_slot: 10
    hypersync_config:
      url: ${ServedEvmChain.url(port)}
`,
      ~schema=`
type SlotSeen {
  id: ID!
  hash: String
}
`,
      ~handlers=`
import { indexer } from "envio";

indexer.onSlot({ name: "seen", fields: { block: ["hash"] } }, async ({ slot, block, context }) => {
  context.SlotSeen.set({ id: String(slot), hash: block?.hash });
});
`,
    ),
)

type slotSeen = {id: string, hash?: string}

type stored = array<(string, option<string>)>
type outcome = {before: stored, after: stored, reorgs: array<dict<JSON.t>>}

/// What is stored once the chain's first page was read and once it went on as
/// `continued`, and the reorgs logged on the way.
let indexAcross = async (~indexer: IndexerRunner.t, ~continued) => {
  let stored = async () => {
    let rows: array<slotSeen> = await indexer.query("SlotSeen")
    rows
    ->Array.map(({id, ?hash}) => (id, hash))
    ->Array.toSorted(((a, _), (b, _)) => String.compare(a, b))
  }
  let storedUpToHeadOf = async slots => {
    let (head, _) = slots->Array.at(-1)->Option.getOrThrow
    await Scenario.waitUntilAsync(async () => {
      await indexer.advanceTime(500)
      (await stored())->Array.some(((id, _)) => id === head->Int.toString)
    }, ~message=`slot ${head->Int.toString} to be stored`)
    await stored()
  }
  serve(chain)
  let before = await storedUpToHeadOf(chain)
  serve(continued)
  let after = await storedUpToHeadOf(continued)
  let reorgs = indexer.allLogsAsJson()->Array.filterMap(line =>
    switch line->Dict.get("msg") {
    | Some(JSON.String(msg)) if msg->String.startsWith("Blockchain reorg detected") =>
      Some(
        ["blockNumber", "indexedBlockHash", "receivedBlockHash"]
        ->Array.map(field => (field, line->Dict.get(field)->Option.getOr(JSON.Null)))
        ->Dict.fromArray,
      )
    | _ => None
    }
  )
  {before, after, reorgs}
}

/// Every slot from the start to the last of `slots`, one without a hash when
/// the chain skipped it.
let rowsOf = slots => {
  let (last, _) = slots->Array.at(-1)->Option.getOrThrow
  Array.fromInitializer(~length=last - 9, index => {
    let slot = 10 + index
    (
      slot->Int.toString,
      slots->Array.find(((produced, _)) => produced === slot)->Option.map(((_, hash)) => hash),
    )
  })
}

let itIndexes = (name, ~continued, ~reorgs) =>
  Async.it(name, async t =>
    await scenario->Scenario.run(~yamlSources=true, async (~indexer, ~source as _) =>
      t.expect(await indexAcross(~indexer, ~continued)).toEqual({
        before: rowsOf(chain),
        after: rowsOf(continued),
        reorgs,
      })
    )
  )

let reorgOfSlot14 = (~receivedBlockHash) =>
  dict{
    "blockNumber": JSON.Number(14.),
    "indexedBlockHash": JSON.String("Aar2pvoLwXtJ6hG8E3Wk9Ln5rSgUY7EfamTTAzu4RBFR"),
    "receivedBlockHash": receivedBlockHash,
  }

describe("The last slot of a Solana HyperSync page", () => {
  let replacement = "7EYnhQoR9YM3N7UoaKRoA44Uy8JeaZV3qyouov87awMs"
  itIndexes(
    "is rolled back when another block replaced it before the next page",
    ~continued=commonSlots->Array.concat([(14, replacement), next]),
    ~reorgs=[reorgOfSlot14(~receivedBlockHash=JSON.String(replacement))],
  )
  itIndexes(
    "is rolled back when the chain skipped it before the next page",
    ~continued=commonSlots->Array.concat([next]),
    ~reorgs=[reorgOfSlot14(~receivedBlockHash=JSON.Null)],
  )
  itIndexes(
    "stays when the chain skipped only slots after it",
    ~continued=chain->Array.concat([(17, "5AfRoKPDzDtLgZ9oUnLhbqWXqTjkPSZdkBJ7ywrsSyhx")]),
    ~reorgs=[],
  )
})
