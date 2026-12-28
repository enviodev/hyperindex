open Vitest

// Each event waits for as many milliseconds as its handler says, on the test's clock.
let scenario = Scenario.make(
  ~configYaml=`
name: handler-metrics
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 millis)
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
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event }) => {
  await (globalThis as any).delayForMetrics(Number(event.params.millis));
});
`,
)

let setDelay: (int => promise<unit>) => unit = %raw(`(delay) => { globalThis.delayForMetrics = delay; }`)

describe("The metrics of handlers", () => {
  scenario->Scenario.it(
    "tell the time in event order from that of runs started before their event's turn",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      setDelay(indexer.delay)
      let mock = source(1)
      mock.resolveGetHeightOrThrow(100)
      await mock.expectItemsQueries([
        {
          reply: Respond({
            items: [(5, 5), (6, 7), (7, 0)]->Array.map(((
              blockNumber,
              millis,
            )): ScriptedSource.itemMock => {
              event: "Token.Transfer",
              blockNumber,
              logIndex: 0,
              params: Dict.fromArray([
                ("millis", millis->BigInt.fromInt->(Utils.magic: bigint => unknown)),
              ]),
            }),
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      await indexer.advanceTime(7)
      await indexer.getBatchWritePromise()

      let valueOf = async name => (
        name,
        (await indexer.metric(`envio_${name}`))->Array.map(({value}) => value),
      )
      let metrics =
        await [
          "processing_handler_total",
          "processing_handler_seconds",
          "preload_handler_total",
          "preload_handler_seconds",
          "preload_handler_seconds_total",
          "preload_seconds",
        ]
        ->Array.map(valueOf)
        ->Promise.all
      t.expect(metrics->Dict.fromArray).toEqual(
        Dict.fromArray([
          ("processing_handler_total", ["3"]),
          ("processing_handler_seconds", ["0.005"]),
          ("preload_handler_total", ["2"]),
          ("preload_handler_seconds", ["0.007"]),
          ("preload_handler_seconds_total", ["0.007"]),
          ("preload_seconds", ["0.007"]),
        ]),
      )
    },
  )
})
