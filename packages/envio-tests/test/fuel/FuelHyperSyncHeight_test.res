open Vitest

// A Fuel chain's HyperSync source asking a local server for the height, as an
// indexer whose config.yaml points the chain at it.

type server
type req = {url: string, headers: dict<string>}
type res

@module("node:http")
external createServer: ((req, res) => unit) => server = "createServer"
@send external listen: (server, int, unit => unit) => unit = "listen"
@send external close: server => unit = "close"
@send external address: server => {"port": int} = "address"
@send external writeHead: (res, int) => unit = "writeHead"
@send external endWith: (res, string) => unit = "end"

// Guarantees the server is closed even if the body throws, so a failing
// assertion can't leak a listener and hang or cross-talk with later tests.
let withServer = async (handler, body) => {
  let server = createServer(handler)
  await Promise.make((resolve, _) => server->listen(0, () => resolve()))
  let url = `http://127.0.0.1:${(server->address)["port"]->Int.toString}`
  switch await body(url) {
  | result =>
    server->close
    result
  | exception exn =>
    server->close
    throw(exn)
  }
}

// The native client validates that the token is a UUID before sending requests.
let apiToken = "11111111-1111-1111-1111-111111111111"

let scenario = (~url, ~apiToken) =>
  Scenario.makeWithEnvironmentVariable("ENVIO_API_TOKEN", apiToken, () =>
    Scenario.make(
      ~files=dict{"abis/greeter-abi.json": FuelAbiFixtures.greeter},
      ~configYaml=`
name: fuel-hypersync-height
ecosystem: fuel
chains:
  - id: 0
    start_block: 0
    hyperfuel_config:
      url: ${url}
    contracts:
      - name: Greeter
        address: 0xb9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b
        abi_file_path: abis/greeter-abi.json
        events:
          - name: NewGreeting
`,
      ~schema=`
type Greeted {
  id: ID!
}
`,
      ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Greeter", event: "NewGreeting" }, async ({ event, context }) => {
  context.Greeted.set({ id: String(event.block.height) });
});
`,
    )
  )

// The headers of every /height request the server received.
let heightRequestHeaders = (requests: array<req>) =>
  requests->Array.filter(req => req.url === "/height")->Array.map(req => req.headers)

describe("Fuel HyperSync source - height", () => {
  Async.it("Requests the height with the token and the user agent", async t => {
    let requests = []
    let observed = await withServer(
      (req, res) => {
        requests->Array.push(req)->ignore
        res->writeHead(200)
        res->endWith(`{"height": 123}`)
      },
      async url => {
        let observed = ref(None)
        await scenario(~url, ~apiToken=Some(apiToken))->Scenario.run(
          ~yamlSources=true,
          async (~indexer, ~source as _) => {
            let knownHeights = await Scenario.firstKnownHeights(indexer)
            let headers = requests->heightRequestHeaders->Array.getUnsafe(0)
            observed :=
              Some((
                knownHeights,
                headers->Dict.get("authorization"),
                headers->Dict.get("user-agent"),
              ))
          },
        )
        observed.contents
      },
    )

    t.expect(observed).toEqual(
      Some((
        [{IndexerRunner.value: "123", labels: dict{"chainId": "0", "source": "HyperFuel"}}],
        Some(`Bearer ${apiToken}`),
        Some(`hyperindex/${Utils.EnvioPackage.value.version}`),
      )),
    )
  })

  Async.it("Stops with the token instructions when no token is configured", async t => {
    t.expect(
      await scenario(~url="http://127.0.0.1:1", ~apiToken=None)->Scenario.startError,
    ).toEqual(
      Some(`An Envio API token is required for using HyperSync as a data-source.
Set the ENVIO_API_TOKEN environment variable in your .env file.
Learn more or get a free Envio API token at: https://envio.dev/app/api-tokens`),
    )
  })

  // A rejected token used to park the request on a promise that never settled,
  // which left the indexer silent and idle. It has to come back as a failure:
  // a token can be replaced without restarting, and the retry ramp is what gives
  // an operator the chance to.
  Async.it("Answers a 401 by warning once and polling again", async t => {
    let requests = []
    let observed = await withServer(
      (req, res) => {
        requests->Array.push(req)->ignore
        res->writeHead(401)
        res->endWith("Unauthorized")
      },
      async url => {
        let observed = ref(None)
        await scenario(~url, ~apiToken=Some(apiToken))->Scenario.run(
          ~yamlSources=true,
          async (~indexer, ~source as _) => {
            // Steps the clock through the retry ramp until a second poll is
            // sent.
            // Real time: between steps, as every poll is local I/O.
            while requests->heightRequestHeaders->Array.length < 2 {
              await indexer.advanceTime(100)
              await Utils.delay(5)
            }
            observed :=
              Some(
                indexer.infoAndAboveLogs()->Array.filterMap(
                  ({msg}) => msg->String.includes("ENVIO_API_TOKEN") ? Some(msg) : None,
                ),
              )
          },
        )
        observed.contents
      },
    )

    t.expect(observed).toEqual(
      Some([
        "Your ENVIO_API_TOKEN was rejected by HyperFuel (401 Unauthorized). The indexer will not be able to fetch events. Update the token and try again using 'envio start' or 'envio dev'. For more info: https://docs.envio.dev/docs/HyperSync/api-tokens",
      ]),
    )
  })
})
