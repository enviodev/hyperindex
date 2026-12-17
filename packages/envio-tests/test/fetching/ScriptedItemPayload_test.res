open Vitest

// Items a scripted source replies with enter the buffer as plain data and
// reach their handler as built.

let scenario = Scenario.make(
  ~configYaml=`
name: buffer-page
chains:
  - id: 1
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
type Gravatar {
  id: ID!
}
`,
)

// What a handler read of each event: its params, transaction and block.
type received = {
  params: unknown,
  transaction: unknown,
  block: unknown,
}

// Runs `items` through the indexer, giving back each event its handler
// received.
let handle = async (
  items: array<ScriptedSource.itemMock>,
  ~indexer: IndexerRunner.t,
  ~source: ScriptedSource.t,
) => {
  let events = []
  source.resolveGetHeightOrThrow(300)
  await source.expectItemsQueries([
    {
      fromBlock: 1,
      reply: Respond({
        items: items->Array.map(item => {
          ...item,
          handler: async ({event}) => {
            let {params, transaction, block} = event->(Utils.magic: Internal.event => received)
            events->Array.push({params, transaction, block})
          },
        }),
        latestFetchedBlockNumber: 100,
      }),
    },
  ])
  await indexer.getBatchWritePromise()
  events
}

let block5 = %raw(`{"number": 5, "timestamp": 5, "hash": "0x5"}`)

describe("A mocked item", () => {
  scenario->Scenario.it(
    "reaches its handler with every kind of value its payload holds, and a transaction of its own",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      let params = () =>
        dict{
          "zero": 0n->(Utils.magic: bigint => unknown),
          "negative": -5n->(Utils.magic: bigint => unknown),
          "uint256Max": 115792089237316195423570985008687907853269984665640564039457584007913129639935n->(
            Utils.magic: bigint => unknown
          ),
          "bytes": Uint8Array.fromArray([1, 2, 255])->(Utils.magic: Uint8Array.t => unknown),
          "nested": {"list": [1, 2], "missing": Nullable.null, "flag": true}->(
            Utils.magic: {"list": array<int>, "missing": Nullable.t<int>, "flag": bool} => unknown
          ),
          "absent": %raw(`undefined`),
          "text": "0xabc"->(Utils.magic: string => unknown),
        }
      let events = await [
        {ScriptedSource.blockNumber: 5, logIndex: 0, params: params()},
        {blockNumber: 5, logIndex: 1},
      ]->handle(~indexer, ~source=source(1))

      // Items of one transaction that select none of its fields each get an
      // empty object of their own, which carries the block.
      t.expect((
        events,
        (events->Array.getUnsafe(0)).transaction === (events->Array.getUnsafe(1)).transaction,
      )).toEqual((
        [
          {
            params: params()->(Utils.magic: dict<unknown> => unknown),
            transaction: %raw(`{"block": {"number": 5, "timestamp": 5, "hash": "0x5"}}`),
            block: block5,
          },
          {
            params: %raw(`{}`),
            transaction: %raw(`{"block": {"number": 5, "timestamp": 5, "hash": "0x5"}}`),
            block: block5,
          },
        ],
        false,
      ))
    },
  )

  scenario->Scenario.it(
    "keeps its own transaction and block, the block on the transaction",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      let events = await [
        {
          ScriptedSource.blockNumber: 5,
          logIndex: 0,
          transactionFields: dict{"hash": "0xtxhash"->(Utils.magic: string => unknown)},
        },
      ]->handle(~indexer, ~source=source(1))

      t.expect(events).toEqual([
        {
          params: %raw(`{}`),
          transaction: %raw(`{"hash": "0xtxhash", "block": {"number": 5, "timestamp": 5, "hash": "0x5"}}`),
          block: block5,
        },
      ])
    },
  )
})

describe("A scripted item's payload", () => {
  scenario->Scenario.it(
    "refuses an object that isn't plain data instead of storing its keys alone",
    ~sources=[{chain: 1}],
    async (~t, ~indexer as _, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(300)
      let reply = ScriptedSource.Respond({
        items: [
          {
            blockNumber: 5,
            logIndex: 0,
            params: dict{"at": Date.fromTime(0.)->(Utils.magic: Date.t => unknown)},
          },
        ],
        latestFetchedBlockNumber: 100,
      })
      let message = try {
        await source.expectItemsQueries([{fromBlock: 1, reply}])
        "the reply to be refused, but it was answered"
      } catch {
      | JsExn(e) => e->JsExn.message->Option.getOr("an error with a message")
      }
      t.expect(message).toBe(
        "a class instance (an object whose prototype isn't Object.prototype, such as a Date or Map) can't be stored as a JS value tape on ScriptedItem.payload on ScriptedItemsReply.items",
      )
    },
  )

  scenario->Scenario.it(
    "refuses a bigint wider than 256 bits instead of storing it truncated",
    ~sources=[{chain: 1}],
    async (~t, ~indexer as _, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(300)
      let reply = ScriptedSource.Respond({
        items: [
          {
            blockNumber: 5,
            logIndex: 0,
            params: dict{
              "value": 115792089237316195423570985008687907853269984665640564039457584007913129639936n->(
                Utils.magic: bigint => unknown
              ),
            },
          },
        ],
        latestFetchedBlockNumber: 100,
      })
      let message = try {
        await source.expectItemsQueries([{fromBlock: 1, reply}])
        "the reply to be refused, but it was answered"
      } catch {
      | JsExn(e) => e->JsExn.message->Option.getOr("an error with a message")
      }
      t.expect(message).toBe(
        "a bigint wider than 256 bits can't be stored as a JS value tape on ScriptedItem.payload on ScriptedItemsReply.items",
      )
    },
  )
})
