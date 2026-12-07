open Vitest

// A batch whose rows carry more than one statement holds is inserted in
// several, in the same transaction, and every row lands as the handler set it.

let scenario = Scenario.make(
  ~configYaml=`
name: large-write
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
type Note {
  id: ID!
  text: String!
}
`,
)

type note = {id: string, text: string}
type noteOps = {set: note => unit}
type handlerContext = {@as("Note") note: noteOps}

let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

// About 60 KB each, 18 MB in all: a few statements' worth. The quote, the
// backslash and the comma are what an array literal has to escape or split on.
let notes = Array.fromInitializer(~length=300, index => {
  id: `note${index->Int.toString->String.padStart(3, "0")}`,
  text: `${index->Int.toString}:${"a\"b\\c,"->String.repeat(10_000)}`,
})

describe("A write larger than one statement holds", () => {
  let refused = Scenario.captureRefusal()

  scenario->Scenario.it(
    "stores every row as it was set",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    ~onError=refused.onError,
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      await Scenario.resolveInitialHeight(~source=sourceMock, ~head=100)

      await sourceMock.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Unbounded,
          reply: Respond({
            items: [
              {
                blockNumber: 1,
                logIndex: 0,
                handler: async args => notes->Array.forEach((args->contextOf).note.set),
              },
            ],
          }),
        },
      ])
      await indexer.getBatchWritePromise()

      let stored: array<note> = await indexer.query("Note")
      t.expect(stored->Array.toSorted((a, b) => String.compare(a.id, b.id))).toEqual(notes)
    },
  )
})
