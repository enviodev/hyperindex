open Vitest

// A reorg restores entities from their history rows, so every column type has
// to survive being written to history and copied back. Values are changed
// after the rollback target and must come back exactly as they were before it.

let scenario = Scenario.make(
  ~configYaml=`
name: storage-rollback-columns
rollback_on_reorg: true
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
  ~schema=`
enum Kind {
  FIRST
  SECOND
}

type Item {
  id: ID!
  text: String!
  maybeText: String
  big: BigInt!
  decimal: BigDecimal!
  at: Timestamp!
  bytes: Bytes!
  doc: Json!
  kind: Kind!
  texts: [String!]!
  bigs: [BigInt!]!
}

type Numbered {
  id: Int!
  value: String!
}

type BigNumbered {
  id: BigInt! @config(precision: 20)
  value: String!
}
`,
)

type item = {
  id: string,
  text: string,
  maybeText: option<string>,
  big: bigint,
  decimal: BigDecimal.t,
  at: Date.t,
  bytes: string,
  doc: JSON.t,
  kind: string,
  texts: array<string>,
  bigs: array<bigint>,
}
type numbered = {id: int, value: string}
type bigNumbered = {id: bigint, value: string}
type itemOps = {set: item => unit, deleteUnsafe: string => unit}
type numberedOps = {set: numbered => unit, deleteUnsafe: int => unit}
type bigNumberedOps = {set: bigNumbered => unit, deleteUnsafe: bigint => unit}
type handlerContext = {
  @as("Item") item: itemOps,
  @as("Numbered") numbered: numberedOps,
  @as("BigNumbered") bigNumbered: bigNumberedOps,
}

let at = (~block, write: handlerContext => unit): ScriptedSource.itemMock => {
  blockNumber: block,
  logIndex: 0,
  handler: async args =>
    args.context->(Utils.magic: Internal.handlerContext => handlerContext)->write,
}

let before: item = {
  id: "item",
  text: `a,b {"q"} \\`,
  maybeText: Some("kept"),
  big: 123456789012345678901234567890n,
  decimal: BigDecimal.fromStringUnsafe("-12.0005"),
  at: Date.fromTime(1700000000123.),
  bytes: "0x00ff",
  doc: JSON.parseOrThrow(`{"a":[1,null,"x"]}`),
  kind: "SECOND",
  texts: ["", "NULL", "x,y"],
  bigs: [-1n, 99999999999999999999n],
}

let after: item = {
  id: "item",
  text: "changed",
  maybeText: None,
  big: 0n,
  decimal: BigDecimal.fromStringUnsafe("0"),
  at: Date.fromTime(0.),
  bytes: "0x",
  doc: JSON.Encode.array([]),
  kind: "FIRST",
  texts: [],
  bigs: [],
}

let render = (item: item) => (
  item.id,
  item.text,
  item.maybeText,
  item.big,
  item.decimal->BigDecimal.toString,
  item.at->Date.getTime,
  item.bytes,
  item.doc,
  item.kind,
  item.texts,
  item.bigs,
)

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

// Head 300 with a reorg depth of 199: block 50 lands below the threshold and
// is the state the rollback has to return to; block 200 lands inside it.
let indexBeforeAndAfter = async (
  ~indexer: IndexerRunner.t,
  ~source: ScriptedSource.t,
  ~below: handlerContext => unit,
  ~inside: handlerContext => unit,
) => {
  source.resolveGetHeightOrThrow(300)
  await source.expectItemsQueries([
    {fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: [at(~block=50, below)]})},
  ])
  await indexer.getBatchWritePromise()
  await source.expectItemsQueries([
    {
      fromBlock: 101,
      reply: Respond({items: [at(~block=200, inside)], latestFetchedBlockNumber: 300}),
    },
  ])
  await indexer.getBatchWritePromise()
}

describe("A rollback", () => {
  let refusal = Scenario.captureRefusal()

  scenario->Scenario.it(
    "restores every column of an entity changed after the target",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      await indexBeforeAndAfter(
        ~indexer,
        ~source,
        ~below=context => {
          context.item.set(before)
          context.numbered.set({id: 7, value: "before"})
        },
        ~inside=context => {
          context.item.set(after)
          context.numbered.set({id: 7, value: "after"})
        },
      )
      let changed: array<item> = await indexer.query("Item")

      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=100)
      let items: array<item> = await indexer.query("Item")
      let numbered: array<numbered> = await indexer.query("Numbered")

      t.expect((changed->Array.map(render), items->Array.map(render), numbered)).toEqual((
        [after->render],
        [before->render],
        [{id: 7, value: "before"}],
      ))
    },
  )

  // JSON `null` is a document of its own, so a required Json field holds it
  // like any other value, and so does the history the rollback restores from.
  scenario->Scenario.it(
    "restores a JSON null document in a required Json field",
    ~sources=[{chain: 1, methods}],
    ~onError=refusal.onError,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      await indexBeforeAndAfter(
        ~indexer,
        ~source,
        ~below=context => context.item.set({...before, doc: JSON.Encode.null}),
        ~inside=context => context.item.set({...after, doc: JSON.Encode.null}),
      )
      let changed: array<item> = await indexer.query("Item")

      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=100)
      let items: array<item> = await indexer.query("Item")

      t.expect((changed->Array.map(item => item.doc), items->Array.map(item => item.doc))).toEqual((
        [JSON.Encode.null],
        [JSON.Encode.null],
      ))
    },
  )

  scenario->Scenario.it(
    "brings back an entity deleted after the target",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      await indexBeforeAndAfter(
        ~indexer,
        ~source,
        ~below=context => context.item.set(before),
        ~inside=context => context.item.deleteUnsafe(before.id),
      )
      let deleted: array<item> = await indexer.query("Item")

      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=100)
      let items: array<item> = await indexer.query("Item")

      t.expect((deleted->Array.map(render), items->Array.map(render))).toEqual((
        [],
        [before->render],
      ))
    },
  )

  // The ids a rollback removes and the history rows it restores from are read
  // and bound as the id column's own type, which for these is not text.
  scenario->Scenario.it(
    "removes and brings back entities keyed by an Int or a BigInt id",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      await indexBeforeAndAfter(
        ~indexer,
        ~source,
        ~below=context => {
          context.numbered.set({id: 7, value: "kept"})
          context.bigNumbered.set({id: 90000000000000000001n, value: "kept"})
        },
        ~inside=context => {
          context.numbered.deleteUnsafe(7)
          context.numbered.set({id: 8, value: "new"})
          context.bigNumbered.deleteUnsafe(90000000000000000001n)
          context.bigNumbered.set({id: 90000000000000000002n, value: "new"})
        },
      )
      let changed: (array<numbered>, array<bigNumbered>) = (
        await indexer.query("Numbered"),
        await indexer.query("BigNumbered"),
      )

      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=100)
      let restored: (array<numbered>, array<bigNumbered>) = (
        await indexer.query("Numbered"),
        await indexer.query("BigNumbered"),
      )

      t.expect((changed, restored)).toEqual((
        ([{id: 8, value: "new"}], [{id: 90000000000000000002n, value: "new"}]),
        ([{id: 7, value: "kept"}], [{id: 90000000000000000001n, value: "kept"}]),
      ))
    },
  )
})
