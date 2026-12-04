open Vitest

// An id holding a NUL byte is stored without it, as Postgres takes no NUL in
// text. An entity read back after the store let go of it is then found by the
// id the handler gave, not reported missing.

let scenario = Scenario.make(
  ~configYaml=`
name: nul-id-read-back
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
  ~schema=`
type Note {
  id: ID!
  text: String!
}

type Seen {
  id: ID!
  text: String
}
`,
)

let nul = String.fromCharCode(0)

type note = {id: string, text: string}
type seen = {id: string, text: option<string>}
type noteOps = {set: note => unit, get: string => promise<option<note>>}
type seenOps = {set: seen => unit}
type handlerContext = {@as("Note") note: noteOps, @as("Seen") seen: seenOps}

let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

describe("An entity whose id holds a NUL byte", () => {
  scenario->Scenario.it(
    "is found by that id once the store has let go of it",
    ~sources=[{chain: 1}],
    // Every write leaves the store over its target, so the committed note is
    // dropped and the next read goes to storage.
    ~inMemoryObjectsTarget=1.,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      await mock.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [
              {
                blockNumber: 5,
                logIndex: 1,
                handler: async args =>
                  (args->contextOf).note.set({id: `note${nul}one`, text: "kept"}),
              },
            ],
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await mock.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [
              {
                blockNumber: 150,
                logIndex: 1,
                handler: async args => {
                  let context = args->contextOf
                  let found = await context.note.get(`note${nul}one`)
                  context.seen.set({id: "read", text: found->Option.map(note => note.text)})
                },
              },
            ],
            latestFetchedBlockNumber: 200,
          }),
        },
      ])
      await indexer.getBatchWritePromise()

      let seen: array<seen> = await indexer.query("Seen")
      t.expect(seen).toEqual([{id: "read", text: Some("kept")}])
    },
  )
})
