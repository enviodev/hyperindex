open Vitest

// An effect's output is encoded into the cache and decoded when the cache
// serves it, so every `S` member that transforms a value has to survive both
// directions. The stored form is also what a cache file written by an earlier
// envio holds, so it is pinned here.
let scenario = Scenario.make(
  ~configYaml=`
name: effect-cache-schema-round-trip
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
type Probe {
  id: ID!
  value: String!
}
`,
  ~handlers=`
import { indexer, createEffect, S, BigDecimal } from "envio";

let calls = 0;

const roundTrip = createEffect(
  {
    name: "roundTrip",
    input: S.string,
    output: S.schema({
      amount: S.bigint,
      price: S.bigDecimal,
      note: S.nullable(S.string),
      maybe: S.optional(S.number),
      tags: S.transform(
        S.string,
        (value) => value.split(","),
        (value) => value.join(",")
      ),
      merged: S.merge(
        S.object((s) => ({ a: s.field("a", S.string) })),
        S.object((s) => ({ b: s.field("b", S.bigint) }))
      ),
      pair: S.tuple((s) => [s.item(0, S.string), s.item(1, S.bigint)] as const),
      call: S.number,
    }),
    rateLimit: false,
    cache: true,
  },
  async () => {
    calls += 1;
    return {
      amount: 5n,
      price: new BigDecimal("1.50"),
      note: null,
      maybe: undefined,
      tags: ["a", "b"],
      merged: { a: "x", b: 7n },
      pair: ["p", 9n] as const,
      call: calls,
    };
  }
);

indexer.onEvent({ contract: "Gravatar", event: "TestEvent" }, async ({ context }) => {
  const output = await context.effect(roundTrip, "key");
  context.Probe.set({
    id: "probe",
    value: JSON.stringify({
      amount: [typeof output.amount, String(output.amount)],
      price: [output.price instanceof BigDecimal, output.price.toString()],
      note: output.note,
      maybe: output.maybe === undefined,
      tags: output.tags,
      merged: [output.merged.a, typeof output.merged.b, String(output.merged.b)],
      pair: [output.pair[0], typeof output.pair[1], String(output.pair[1])],
      call: output.call,
      calls,
    }),
  });
});
`,
)

type probe = {id: string, value: string}

let item: MockSource.itemMock = {event: "Gravatar.TestEvent", blockNumber: 1, logIndex: 0}

// The cache table is named after the effect, the only field the query reads.
let roundTripEffect =
  {"name": "roundTrip"}->(Utils.magic: {"name": string} => Envio.effect<unit, unit>)

describe("An effect output built from envio's S", () => {
  scenario->Scenario.it(
    "is stored encoded and served decoded from the cache after a restart",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      await Scenario.resolveInitialHeight(~source=sourceMock, ~head=100)
      await sourceMock.expectItemsQueries([
        {fromBlock: 1, toBlock: Unbounded, reply: Respond({items: [item]})},
      ])
      await indexer.getBatchWritePromise()
      let cached = await indexer.queryEffectCache(roundTripEffect, ~scope=CrossChain)

      await indexer.dumpEffectCache()
      sourceMock.setAutoHeight(100)
      let restarted = await indexer.restart(~reset=true, ())
      await sourceMock.expectItemsQueries([
        {coversBlock: 1, reply: Respond({items: [item], latestFetchedBlockNumber: 1})},
      ])
      await restarted.getBatchWritePromise()
      let probes: array<probe> = await restarted.query("Probe")

      t.expect((cached, probes->Array.map(probe => probe.value->JSON.parseOrThrow))).toEqual((
        [
          {
            "id": `"key"`,
            "output": %raw(`{
              amount: "5",
              price: "1.5",
              note: null,
              tags: "a,b",
              merged: { a: "x", b: "7" },
              pair: ["p", "9"],
              call: 1,
            }`),
          },
        ],
        [
          %raw(`{
            amount: ["bigint", "5"],
            price: [true, "1.5"],
            note: null,
            maybe: true,
            tags: ["a", "b"],
            merged: ["x", "bigint", "7"],
            pair: ["p", "bigint", "9"],
            call: 1,
            calls: 1,
          }`),
        ],
      ))
    },
  )
})
