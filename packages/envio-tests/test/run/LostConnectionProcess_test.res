open Vitest

// `envio start` as its own process, which ends on a rejection nobody handles. The
// handlers of its fixture leave one behind when a read fails them, and handlers run
// ahead of the event being handled: such a run ends at a read, and so it does when the
// database goes away. Neither is the end of the process.
let rpcPort = 18831
let proxyPort = 18832
let metricsPort = 18833
let pgSchema = "envio_test_wraps_read_errors"
let address = "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"

@module("viem") external toEventSelector: string => string = "toEventSelector"

let eventsPerBlock = 50
let events = 1_000
let lastBlock = 1 + events / eventsPerBlock

let log = (~blockNumber, ~logIndex, ~signature, ~value): ServedEvmChain.log => {
  blockNumber,
  logIndex,
  address,
  topics: [toEventSelector(`event ${signature}(uint256)`)],
  data: value->BigInt.fromInt->ServedEvmChain.uintTopic,
}

let logs = Array.concat(
  [log(~blockNumber=1, ~logIndex=0, ~signature="Seed", ~value=events)],
  Array.fromInitializer(~length=events, index =>
    log(
      ~blockNumber=2 + index / eventsPerBlock,
      ~logIndex=mod(index, eventsPerBlock),
      ~signature="Swap",
      ~value=index,
    )
  ),
)

type ending = {exitCode: Null.t<int>, errors: array<string>, handlerLines: array<string>}
type run = {ended: promise<ending>, interrupt: unit => unit}

// Runs `envio start` over the fixture.
let start: (
  ~args: array<string>,
  ~environment: dict<string>,
) => promise<run> = %raw(`async (args, environment) => {
  const { spawn } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const at = (path) => fileURLToPath(new URL(path, import.meta.url));
  const run = spawn(process.execPath, [at("../../node_modules/envio/bin.mjs"), "start", ...args], {
    cwd: at("../fixtures/wraps_read_errors"),
    env: { ...process.env, ...environment },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  run.stdout.on("data", (chunk) => (output += chunk));
  run.stderr.on("data", (chunk) => (output += chunk));
  // One that hangs has no exit code.
  const deadline = setTimeout(() => run.kill("SIGKILL"), 45_000);
  const ended = new Promise((resolve) => run.on("close", resolve)).then((exitCode) => {
    clearTimeout(deadline);
    const entries = output
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line));
    const messages = (isWanted) => entries.filter(isWanted).map((entry) => entry.message);
    return {
      exitCode,
      errors: messages((entry) => entry["log.level"] === "error"),
      handlerLines: messages((entry) => entry["log.level"] === "uinfo"),
    };
  });
  return { ended, interrupt: () => run.kill("SIGINT") };
}`)

let startOn = (~pgPort, ~args=[]) =>
  start(
    ~args,
    ~environment=dict{
      "ENVIO_PG_PORT": pgPort->Int.toString,
      "ENVIO_PG_SCHEMA": pgSchema,
      "ENVIO_HASURA": "false",
      "ENVIO_TUI": "false",
      "ENVIO_INDEXER_PORT": metricsPort->Int.toString,
      "LOG_STRATEGY": "ecs-console",
    },
  )

let scrape: int => promise<string> = %raw(`(port) =>
  fetch("http://127.0.0.1:" + port + "/metrics").then((reply) => reply.text(), () => "")`)

// Seeds the rows in one process, and counts the swaps in the next, which has none of
// the rows in memory. The database is away for `millisAway` as the swaps arrive.
let countSwaps = async (~millisAway) => {
  let pgPort = TestEnv.read().pgPort
  let outage = await PostgresOutage.start(~port=proxyPort, ~upstreamPort=pgPort)
  let height = ref(1)
  let wentAway = ref(false)
  let server = await MockRpcServer.makeWithParams(~port=rpcPort, ~getResult=(~method, ~params) => {
    if millisAway > 0 && height.contents > 1 && !wentAway.contents && method === "eth_getLogs" {
      wentAway := true
      outage.goDown()
      setTimeout(outage.comeBack, millisAway)->ignore
    }
    ServedEvmChain.rpcResult(~logs, ~height=height.contents, ~method, ~params)
  })
  let seeding = await startOn(~pgPort, ~args=["-r"])
  await Scenario.waitUntilAsync(
    async () => (await scrape(metricsPort))->String.includes(`envio_progress_ready{chainId="1"} 1`),
    ~message="the rows to be stored",
    ~timeoutMs=60_000.,
  )
  seeding.interrupt()
  let _ = await seeding.ended

  height := lastBlock
  let ended = await (await startOn(~pgPort=proxyPort)).ended
  await server.closeAsync()
  await outage.close()
  (wentAway.contents, ended)
}

describe("An indexer whose handlers wrap what a read fails with", () => {
  Async.it("handles every event", ~timeout=120_000, async t =>
    t.expect(await countSwaps(~millisAway=0)).toEqual((
      false,
      {exitCode: Null.make(0), errors: [], handlerLines: []},
    ))
  )

  Async.it("goes on once the database is back", ~timeout=120_000, async t =>
    t.expect(await countSwaps(~millisAway=1_500)).toEqual((
      true,
      {exitCode: Null.make(0), errors: [], handlerLines: []},
    ))
  )
})

describe("An indexer whose handler leaves a rejection nobody handles", () => {
  Async.it("ends with the lines the handler printed before it", ~timeout=120_000, async t => {
    let logs: array<ServedEvmChain.log> = [
      {blockNumber: 1, logIndex: 0, address, topics: [toEventSelector("event Reject()")]},
    ]
    let server = await MockRpcServer.makeWithParams(
      ~port=rpcPort,
      ~getResult=(~method, ~params) => ServedEvmChain.rpcResult(~logs, ~height=1, ~method, ~params),
    )
    let ended = await (await startOn(~pgPort=TestEnv.read().pgPort, ~args=["-r"])).ended
    await server.closeAsync()

    t.expect(ended).toEqual({
      exitCode: Null.make(1),
      errors: ["Unhandled promise rejection"],
      handlerLines: ["before the rejection"],
    })
  })
})
