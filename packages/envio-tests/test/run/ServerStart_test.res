open Vitest

let scenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: server-start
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
type Tally {
  id: ID!
}
`,
)

// Holds a free port, as another process listening on it would.
let holdPort: unit => promise<(int, unit => promise<unit>)> = %raw(`async function () {
  const net = await import("node:net");
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, resolve));
  return [server.address().port, () => new Promise((resolve) => server.close(() => resolve()))];
}`)

describe("The indexer server", () => {
  // Health answers once the indexer is set up, not while its storage is.
  scenario->Scenario.it("binds its port once storage is set up", ~sources=[{chain: 1337}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    source(1337).setAutoHeight(100)
    let (port, release) = await holdPort()
    let logger = Logger.makeInMemory()
    let made = try {
      let _ = await Indexer.make(
        ~storage=Storage.optionsFromEnv(~config=indexer.config, ~pgSchema=indexer.pgSchema),
        ~config=indexer.config,
        ~purpose=Index,
        ~reset=true,
        ~isDevelopmentMode=false,
        ~logger,
        ~serve={port, keepProcessAlive: false},
      )
      "made"
    } catch {
    | JsExn(exn) => exn->JsExn.message->Option.getOr("")
    }
    await release()

    t.expect((
      logger
      ->Logger.inMemoryLines
      ->Array.filterMap(
        line =>
          switch line->Dict.get("msg") {
          | Some(String(msg)) if msg->String.includes("indexer storage") => Some(msg)
          | _ => None
          },
      ),
      made->String.startsWith(`Port ${port->Int.toString} is already in use.`),
    )).toEqual((
      ["Initializing the indexer storage...", "The indexer storage is ready. Starting indexing!"],
      true,
    ))
  })

  // A stopped run serves nothing: a process that exits takes its server with
  // it, and a test indexer frees its port. `envio dev` keeps serving after its
  // chains finish because its run doesn't stop.
  scenario->Scenario.it("stops serving once its run stops", ~sources=[{chain: 1337}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    source(1337).setAutoHeight(100)
    let servedBefore = (await indexer.metric("envio_info"))->Array.length > 0
    await indexer.stop()
    // The server stops on its own task: each scrape is a real round trip,
    // which gives it the moment it takes.
    let rec refusedWithin = async scrapes =>
      switch await indexer.metric("envio_info") {
      | _ if scrapes > 1 => await refusedWithin(scrapes - 1)
      | _ => false
      | exception _ => true
      }
    t.expect((servedBefore, await refusedWithin(100))).toEqual((true, true))
  })
})
