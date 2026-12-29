open Vitest

// Handlers run for many events before their turn. The error that stops the indexer still names
// what failed and where, and nothing after it shows.
let sender = "0x1111111111111111111111111111111111111111"
let contract = "0x0000000000000000000000000000000000000001"

let scenario = Scenario.make(
  ~configYaml=`
name: handler-error-place
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 137
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Token
        address: "${contract}"
`,
  ~schema=`
type Path {
  id: ID!
  length: Int!
}
`,
  ~handlers=`
import { indexer } from "envio";

const state = globalThis as unknown as { failingHandler: string };

// Each reads what the one before it wrote.
const step = async (name: string, block: number, context: any) => {
  const path = await context.Path.getOrCreate({ id: "path", length: 0 });
  if (block === 30 && state.failingHandler === name) throw new Error("no way on after " + path.length);
  context.log.info(name + " " + block);
  context.Path.set({ id: "path", length: path.length + 1 });
};

indexer.onTransaction(
  { name: "sends", where: () => ({ transaction: { from: ["${sender}"] } }) },
  async ({ transaction, context }) => step("transaction", transaction.block.number, context),
);
indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) =>
  step("event", event.block.number, context),
);
indexer.onBlock(
  { name: "every", where: () => ({ block: { number: { _gte: 2 } } }) },
  async ({ block, context }) => step("block", block.number, context),
);
`,
)

let setFailing: string => unit = %raw(`(name) => { globalThis.failingHandler = name; }`)

// The error as its message alone.
let withoutStack = line =>
  line->Dict.mapValues(value =>
    switch value {
    | JSON.Object(dict{"message": message}) => message
    | value => value
    }
  )

let kinds = ["transaction", "event", "block"]
let number = value => JSON.Number(value->Int.toFloat)

describe("The error of a handler that fails among many that ran ahead", () => {
  [
    (
      "event",
      "event handler",
      [
        ("contract", JSON.String("Token")),
        ("event", JSON.String("Transfer")),
        ("chainId", number(137)),
        ("block", number(30)),
        ("logIndex", number(4)),
        ("address", JSON.String(contract)),
      ],
    ),
    (
      "block",
      "block handler",
      [("chainId", number(137)), ("onBlock", JSON.String("every")), ("block", number(30))],
    ),
    (
      "transaction",
      `"sends" transaction handler`,
      [
        ("chainId", number(137)),
        ("onTransaction", JSON.String("sends")),
        ("block", number(30)),
        ("transactionIndex", number(0)),
      ],
    ),
  ]->Array.forEach(((failing, named, ownFields)) =>
    scenario->Scenario.it(
      `names the ${failing} it is of, after the lines of all before it`,
      ~sources=[{chain: 137}],
      // As an indexer that stops does.
      ~onError=ErrorHandling.log,
      async (~t, ~indexer, ~source) => {
        setFailing(failing)
        let mock = source(137)
        mock.resolveGetHeightOrThrow(300)
        let blocks = Array.fromInitializer(~length=49, index => index + 2)
        await mock.expectItemsQueries([
          {
            partitionId: "1",
            reply: Respond({
              items: blocks->Array.map(
                (blockNumber): ScriptedSource.itemMock => {
                  event: "Token.Transfer",
                  blockNumber,
                  logIndex: 4,
                  srcAddress: contract,
                },
              ),
              latestFetchedBlockNumber: 50,
            }),
          },
          {
            partitionId: "0",
            reply: Respond({
              items: [],
              transactions: blocks->Array.map(
                (blockNumber): ScriptedSource.transactionMock => {
                  blockNumber,
                  transactionIndex: 0,
                  fields: dict{"from": sender->(Utils.magic: string => unknown)},
                },
              ),
              latestFetchedBlockNumber: 50,
            }),
          },
        ])
        let levelIs = (line, level) => line->Dict.get("level") === Some(JSON.String(level))
        let errors = () => indexer.allLogsAsJson()->Array.filter(line => line->levelIs("error"))
        await Scenario.waitUntil(
          () => errors()->Utils.Array.notEmpty,
          ~message="the indexer to stop",
        )
        await indexer.advanceTime(10_000)
        let handledBefore = 28 * 3 + kinds->Array.indexOf(failing)
        t.expect((
          indexer.allLogsAsJson()
          ->Array.filter(line => line->levelIs("uinfo"))
          ->Array.map(line => line->Dict.get("msg")),
          errors()->Array.map(withoutStack),
        )).toEqual((
          Array.fromInitializer(
            ~length=handledBefore,
            index => Some(
              JSON.String(
                `${kinds->Array.getUnsafe(mod(index, 3))} ${(2 + index / 3)->Int.toString}`,
              ),
            ),
          ),
          [
            Dict.fromArray(
              [
                ("level", JSON.String("error")),
                (
                  "msg",
                  JSON.String(
                    `Unexpected error in the ${named}. Please handle the error to keep the indexer running smoothly.`,
                  ),
                ),
                ("err", JSON.String(`no way on after ${handledBefore->Int.toString}`)),
                ...ownFields,
              ],
            ),
          ],
        ))
      },
    )
  )
})
