open Vitest

// Review: an entity whose id is an Object.prototype member name, read after a
// restart, when it is in Postgres and no longer in memory.
let scenario = Scenario.make(
  ~configYaml=`
name: hnd-object-key-ids-restart
rollback_on_reorg: true
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 200
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        start_block: 1000000
        events:
          - event: "TestEvent()"
`,
  ~schema=`
type Name {
  id: ID!
  runs: Int!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Gravatar", event: "TestEvent" }, async () => {});

indexer.onBlock(
  {
    name: "names",
    where: () => ({ block: { number: { _gte: 51, _every: 100 } } }),
    fields: { block: ["timestamp"] },
  },
  async ({ context }) => {
    for (const id of ["alice", "constructor", "toString", "__proto__"]) {
      const runs = ((await context.Name.get(id))?.runs ?? 0) + 1;
      context.Name.set({ id, runs });
    }
  },
);
`,
)

type name = {id: string, runs: int}

let handlerBlocks = (~upTo) =>
  Array.fromInitializer(~length=(upTo - 51) / 100 + 1, i => {
    let blockNumber = 51 + i * 100
    let block: ScriptedSource.blockMock = {
      blockNumber,
      blockFields: dict{"timestamp": (1000 + blockNumber)->(Utils.magic: int => unknown)},
    }
    block
  })

// Answers every pending query from a chain whose head is `head`, recording
// where the block handler's partition asked to start.
let answerUpTo = async (~indexer, ~source: ScriptedSource.t, ~head, ~fromBlocks: array<int>) =>
  await Scenario.answerUntilSettled(~indexer, ~source, () => {
    source.pendingItemsQueries
    ->Array.copy
    ->Array.forEach(query => {
      let toBlock = switch query.toBlock {
      | Bounded(toBlock) => Pervasives.min(toBlock, head)
      | Unbounded => head
      }
      if query.partitionId === "0" {
        fromBlocks->Array.push(query.fromBlock)->ignore
      }
      (query->ScriptedSource.control).respond({
        items: [],
        blocks: query.partitionId === "0"
          ? handlerBlocks(~upTo=head)->Array.filter(
              block => block.blockNumber >= query.fromBlock && block.blockNumber <= toBlock,
            )
          : [],
        latestFetchedBlockNumber: toBlock,
      })
    })
  })

describe("Entity ids named after Object.prototype members, read from Postgres", () => {
  scenario->Scenario.it(
    "keeps counting after a restart",
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.setAutoHeight(300)
      await answerUpTo(~indexer, ~source, ~head=300, ~fromBlocks=[])
      await indexer.waitUntilIdle()

      source.setAutoHeight(600)
      let restarted = await indexer.restart()
      await answerUpTo(~indexer=restarted, ~source, ~head=600, ~fromBlocks=[])
      await restarted.waitUntilIdle()

      let names: array<name> = await restarted.query("Name")
      t.expect(
        names
        ->Array.map(name => (name.id, name.runs))
        ->Array.toSorted(((a, _), (b, _)) => String.compare(a, b)),
      ).toEqual([("__proto__", 6), ("alice", 6), ("constructor", 6), ("toString", 6)])
    },
  )
})
