// Reviewer probe (prefix Ch). Every case passes on Postgres and fails on
// ClickHouse: run with ENVIO_TEST_STORAGE=clickhouse.
//
// The rows are written in block 1, then the indexer restarts so that the
// `getWhere` of block 2 is answered by the storage and not by the rows the
// first batch left in memory.
open Vitest

let scenario = Scenario.make(
  ~configYaml=`
name: ch-get-where-vs-postgres
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 0
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
  ~schema=`
type Amount { id: ID! v: BigInt! @config(precision: 76) @index }
type Price { id: ID! v: BigDecimal! @config(precision: 20, scale: 4) @index }
type Ratio { id: ID! v: Float! @index }
type Moment { id: ID! v: Timestamp! @index }
type Earlier { id: ID! v: Timestamp! @index }
type Probe { id: ID! out: String! }
`,
  ~handlers=`
import { indexer, BigDecimal } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  if (event.block.number === 1) {
    context.Amount.set({ id: "small", v: 5n });
    context.Amount.set({ id: "large", v: 10n ** 76n - 1n });
    context.Price.set({ id: "one", v: new BigDecimal("1.5") });
    context.Ratio.set({ id: "positiveZero", v: 0 });
    context.Ratio.set({ id: "negativeZero", v: -0 });
    context.Ratio.set({ id: "one", v: 1 });
    context.Moment.set({ id: "lastMillisecond", v: new Date("2299-12-31T23:59:59.999Z") });
    context.Earlier.set({ id: "firstMillisecond", v: new Date("1900-01-01T00:00:00.000Z") });
    return;
  }
  if (context.isPreload) return;
  const probe = async (id: string, read: () => Promise<readonly { id: string }[]>) => {
    let out: string;
    try {
      out = (await read()).map((row) => row.id).sort().join(",");
    } catch (error: any) {
      out = "THREW " + String(error?.message).slice(0, 160);
    }
    context.Probe.set({ id, out });
  };
  const maxUint256 = 2n ** 256n - 1n;
  await probe("amount _lte maxUint256", () => context.Amount.getWhere({ v: { _lte: maxUint256 } }));
  await probe("amount _gt 10^76", () => context.Amount.getWhere({ v: { _gt: 10n ** 76n } }));
  await probe("amount _eq maxUint256", () => context.Amount.getWhere({ v: { _eq: maxUint256 } }));
  await probe("price _in [1e70]", () => context.Price.getWhere({ v: { _in: [new BigDecimal("1e70")] } }));
  await probe("ratio _in [0]", () => context.Ratio.getWhere({ v: { _in: [0] } }));
  await probe("ratio _lt Infinity", () => context.Ratio.getWhere({ v: { _lt: Infinity } }));
  await probe("moment _lt 2300", () => context.Moment.getWhere({ v: { _lt: new Date("2300-01-01T00:00:00.000Z") } }));
  await probe("moment _gt 1899", () => context.Earlier.getWhere({ v: { _gt: new Date("1899-12-31T23:59:59.999Z") } }));
});
`,
)

type probe = {id: string, out: string}

let run = async (
  ~indexer: IndexerRunner.t,
  ~source: (int, ~index: int=?) => ScriptedSource.t,
  ~prefix,
) => {
  let source = source(1)
  source.resolveGetHeightOrThrow(100)
  await source.expectItemsQueries([
    {
      fromBlock: 0,
      toBlock: Unbounded,
      reply: Respond({
        items: [{event: "Token.Transfer", blockNumber: 1, logIndex: 0}],
        latestFetchedBlockNumber: 1,
      }),
    },
  ])
  await indexer.getBatchWritePromise()
  let indexer = await indexer.restart()
  await source.expectItemsQueries([
    {
      fromBlock: 2,
      toBlock: Unbounded,
      reply: Respond({
        items: [{event: "Token.Transfer", blockNumber: 2, logIndex: 0}],
        latestFetchedBlockNumber: 2,
      }),
    },
  ])
  await indexer.getBatchWritePromise()
  let rows: array<probe> = await indexer.query("Probe")
  rows
  ->Array.filter(row => row.id->String.startsWith(prefix))
  ->Array.toSorted((a, b) => String.compare(a.id, b.id))
  ->Array.map(row => row.id ++ " -> " ++ row.out)
}

describe("getWhere on ClickHouse answers what Postgres answers", () => {
  scenario->Scenario.it(
    "a bound wider than the Decimal column's precision",
    ~sources=[{chain: 1}],
    ~timeout=300000,
    async (~t, ~indexer, ~source) => {
      let amounts = await run(~indexer, ~source, ~prefix="amount")
      t.expect(amounts).toEqual([
        "amount _eq maxUint256 -> ",
        "amount _gt 10^76 -> ",
        "amount _lte maxUint256 -> large,small",
      ])
    },
  )

  scenario->Scenario.it(
    "an _in value wider than the Decimal column's precision",
    ~sources=[{chain: 1}],
    ~timeout=300000,
    async (~t, ~indexer, ~source) => {
      let prices = await run(~indexer, ~source, ~prefix="price")
      t.expect(prices).toEqual(["price _in [1e70] -> "])
    },
  )

  scenario->Scenario.it(
    "Float filters by zero and by Infinity",
    ~sources=[{chain: 1}],
    ~timeout=300000,
    async (~t, ~indexer, ~source) => {
      let ratios = await run(~indexer, ~source, ~prefix="ratio")
      t.expect(ratios).toEqual([
        "ratio _in [0] -> negativeZero,positiveZero",
        "ratio _lt Infinity -> negativeZero,one,positiveZero",
      ])
    },
  )

  scenario->Scenario.it(
    "a Timestamp bound past what DateTime64 holds",
    ~sources=[{chain: 1}],
    ~timeout=300000,
    async (~t, ~indexer, ~source) => {
      let moments = await run(~indexer, ~source, ~prefix="moment")
      t.expect(moments).toEqual([
        "moment _gt 1899 -> firstMillisecond",
        "moment _lt 2300 -> lastMillisecond",
      ])
    },
  )
})
