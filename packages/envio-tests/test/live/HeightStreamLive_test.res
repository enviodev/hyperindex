open Vitest

// Live test against HyperSync: the whole indexer at Ethereum's head, where new
// blocks reach it over the real `/height/sse` stream. What the stream does with
// each frame is pinned against a local server in HeightStreamServed_test.

let _apiToken =
  IndexerEnv.Testing.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run the live height stream test",
  )

let scenario = Scenario.make(
  ~configYaml=`
name: height-stream-live
rollback_on_reorg: false
chains:
  - id: 1
    start_block: latest
`,
  ~schema=`
type SeenBlock {
  id: ID!
  number: Int!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onBlock({ name: "head" }, async ({ block, context }) => {
  context.SeenBlock.set({ id: \`\${block.number}\`, number: block.number });
});
`,
)

type seenBlock = {number: int}

let highestSeen = async (indexer: IndexerRunner.t) => {
  let rows: array<seenBlock> = await indexer.query("SeenBlock")
  rows->Array.reduce(0, (highest, {number}) => Pervasives.max(highest, number))
}

let values = async (indexer: IndexerRunner.t, name, ~method=?) =>
  (await indexer.metric(name))
  ->Array.filter(({labels}) =>
    method->Option.mapOr(true, method => labels->Dict.get("method") === Some(method))
  )
  ->Array.map(({value}) => value)

describe("HyperSync's height stream, live", () => {
  // Ethereum mints a block every 12s; a minute leaves room for a slow one and
  // for the stream to prove itself first.
  Async.it(
    "Indexes new blocks at the head as the stream pushes them",
    ~timeout=120_000,
    async t => {
      await scenario->Scenario.run(
        ~yamlSources=true,
        // Real HyperSync: new blocks come when Ethereum mints them.
        ~virtualTime=false,
        async (~indexer, ~source as _) => {
          await indexer.waitUntilReady()
          let readyAt = await indexer->highestSeen
          let pushes = async () =>
            (await indexer->values("envio_source_request_total", ~method="heightPush"))
            ->Array.get(0)
            ->Option.flatMap(value => Int.fromString(value))
            ->Option.getOr(0)
          let pushesAtReady = await pushes()
          // The first new head may still come by poll while the stream proves
          // itself; one pushed after ready, and a block indexed past it, is what
          // the stream owes.
          let deadline = Date.now() +. 90_000.
          let pushedAndIndexed = async () =>
            (await pushes()) > pushesAtReady && (await indexer->highestSeen) > readyAt
          while !(await pushedAndIndexed()) && Date.now() < deadline {
            await Utils.delay(500)
          }

          t.expect((
            await indexer->values("envio_source_height_stream_connects_total"),
            await indexer->values("envio_source_height_stream_disconnects_total"),
            await pushedAndIndexed(),
          )).toEqual((["1"], [], true))
        },
      )
    },
  )
})
