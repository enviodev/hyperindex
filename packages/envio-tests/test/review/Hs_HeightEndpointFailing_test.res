open Vitest

// A HyperSync url whose /height never answers with a height (a mistyped
// `hypersync_config.url`, a chain HyperSync dropped, a proxy answering 404 or
// 503). The indexer can never start fetching. The user should be told why at a
// level they see (warn or error), naming the failure.
let port = 19411

let server: ref<option<MockHyperSyncServer.t>> = ref(None)
let getServer = () => server.contents->Option.getOrThrow
Async.beforeAll(async () => {
  server := Some(MockHyperSyncServer.make(~height=20, ~port))
})
Async.afterAll(async () => server.contents->Option.forEach(MockHyperSyncServer.close))

let scenario = Scenario.make(
  ~configYaml=`
name: hs-height-endpoint-failing
rollback_on_reorg: false
chains:
  - id: 1337
    start_block: 1
    end_block: 20
    max_reorg_depth: 0
    hypersync_config:
      url: ${ServedEvmChain.url(port)}
    contracts:
      - name: Token
        address: "0x1000000000000000000000000000000000000001"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Seen.set({ id: \`\${event.block.number}\` });
});
`,
)

describe("A HyperSync url whose height endpoint always fails", () => {
  Async.it("tells the user why no block arrives, above trace level", async t => {
    let served = getServer()
    for _ in 1 to 400 {
      served->MockHyperSyncServer.pushHeightReply({status: 404, body: "404 page not found"})
    }
    let lines = ref([])
    await scenario->Scenario.run(
      ~yamlSources=true,
      async (~indexer, ~source as _) => {
        // Ten minutes of the indexer's clock.
        for _ in 1 to 600 {
          await indexer.advanceTime(1000)
        }
        lines :=
          indexer.allLogsAsJson()->Array.filterMap(
            line =>
              switch (line->Dict.get("level"), line->Dict.get("msg")) {
              | (Some(String(level)), Some(String(msg))) if level != "trace" && level != "debug" =>
                Some((level, msg, line->Dict.get("err")))
              | _ => None
              },
          )
      },
    )
    t.expect(
      lines.contents->Array.some(
        ((_, msg, err)) =>
          msg->String.includes("404") ||
            err
            ->Option.map(err => JSON.stringify(err)->String.includes("404"))
            ->Option.getOr(false),
      ),
      ~message=`No warn/error line names the failure. Lines above debug: ${lines.contents
        ->JSON.stringifyAny
        ->Option.getOr("")}`,
    ).toBe(true)
  })
})
