open Vitest

// A getWhere answers what the entities are now, written or not: a batch
// processed while the writes of the batches before it are still on their way
// sees their sets, moves and deletes. With the entity store on, those rows are
// held in Rust ahead of Postgres, which answers for every other row.

let scenario = Scenario.make(
  ~configYaml=`
name: pending-get-where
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
type Token {
  id: ID!
  owner: String! @index
  balance: BigInt! @index
}
`,
)

type token = {id: string, owner: string, balance: bigint}
type tokenOps = {
  set: token => unit,
  deleteUnsafe: string => unit,
  getWhere: dict<dict<unknown>> => promise<array<token>>,
}
type handlerContext = {@as("Token") token: tokenOps}

// Installed by `mapStorage`, an argument to the test rather than its body.
let stallWrites: ref<option<promise<unit>>> = ref(None)
let writes = ref(0)

let ownedBy = owner => Dict.fromArray([("owner", Dict.fromArray([("_eq", owner->Obj.magic)]))])
let balanceAbove = (balance: bigint) =>
  Dict.fromArray([("balance", Dict.fromArray([("_gt", balance->Obj.magic)]))])

let show = (tokens: array<token>) =>
  tokens
  ->Array.map(token => `${token.id}:${token.owner}:${token.balance->BigInt.toString}`)
  ->Array.toSorted(String.compare)

describe("A getWhere while earlier batches are unwritten", () => {
  scenario->Scenario.it(
    "sees their sets, moves and deletes",
    ~sources=[{chain: 1337}],
    ~mapStorage=storage => {
      ...storage,
      writeBatch: (
        ~batch,
        ~rollback,
        ~config,
        ~updatedEffectsCache,
        ~updatedEntities,
        ~registeredAddresses,
        ~chainMetaData,
        ~onWrite,
      ) => {
        writes := writes.contents + 1
        let run = async () => {
          switch stallWrites.contents {
          | Some(gate) => await gate
          | None => ()
          }
          await storage.writeBatch(
            ~batch,
            ~rollback,
            ~config,
            ~updatedEffectsCache,
            ~updatedEntities,
            ~registeredAddresses,
            ~chainMetaData,
            ~onWrite,
          )
        }
        run()
      },
    },
    async (~t, ~indexer, ~source) => {
      let source = source(1337)
      await Scenario.resolveInitialHeight(~source, ~head=100)
      let found = []
      let handled = ref(0)
      let inBlock = (block, run: handlerContext => promise<unit>): MockSource.itemMock => {
        blockNumber: block,
        logIndex: 0,
        handler: async args => {
          await args.context->(Utils.magic: Internal.handlerContext => handlerContext)->run
          handled := handled.contents + 1
        },
      }
      let query = async (context: handlerContext, label, filter) =>
        found->Array.push((label, (await context.token.getWhere(filter))->show))->ignore
      let batch = async (block, run) => {
        let reply: MockSource.expectedItemsQuery = {
          coversBlock: block,
          reply: Respond({items: [inBlock(block, run)], latestFetchedBlockNumber: block}),
        }
        await source.expectItemsQueries(
          block <= 2
            ? [reply]
            : // The ranges the source fetches ahead once two replies gave it
              // a pace stay unanswered.
              [reply, {partitionId: "0", reply: LeavePending}],
        )
        await Scenario.waitUntil(
          () => handled.contents == block,
          ~message=`block ${block->Int.toString}'s handler to run`,
        )
      }

      let release = ref(() => ())
      stallWrites := Some(Promise.make((resolve, _) => release := (() => resolve())))
      await batch(1, async context => {
        context.token.set({id: "a", owner: "alice", balance: 10n})
        context.token.set({id: "b", owner: "alice", balance: 20n})
        context.token.set({id: "c", owner: "bob", balance: 5n})
      })
      await batch(2, async context => {
        await query(context, "alice after sets", ownedBy("alice"))
        await query(context, "above 8 after sets", balanceAbove(8n))
        context.token.set({id: "b", owner: "bob", balance: 20n})
      })
      await batch(3, async context => {
        await query(context, "alice after move", ownedBy("alice"))
        await query(context, "bob after move", ownedBy("bob"))
        context.token.deleteUnsafe("c")
      })
      await batch(4, async context => {
        await query(context, "bob after delete", ownedBy("bob"))
      })
      let writesWhileStalled = writes.contents

      stallWrites := None
      release.contents()
      await indexer.getBatchWritePromise()
      await batch(5, async context => {
        await query(context, "bob once written", ownedBy("bob"))
        await query(context, "above 8 once written", balanceAbove(8n))
      })

      t.expect((writesWhileStalled, found)).toEqual((
        1,
        [
          ("alice after sets", ["a:alice:10", "b:alice:20"]),
          ("above 8 after sets", ["a:alice:10", "b:alice:20"]),
          ("alice after move", ["a:alice:10"]),
          ("bob after move", ["b:bob:20", "c:bob:5"]),
          ("bob after delete", ["b:bob:20"]),
          ("bob once written", ["b:bob:20"]),
          ("above 8 once written", ["a:alice:10", "b:bob:20"]),
        ],
      ))
    },
  )
})
