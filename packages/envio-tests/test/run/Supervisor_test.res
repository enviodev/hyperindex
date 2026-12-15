open Vitest

let configYaml = `
name: supervised-run
disable_default_cross_chain: true
contracts:
  - name: Counters
    events:
      - event: Bumped(uint256 amount)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Counters
        address: "0x1111111111111111111111111111111111111111"
  - id: 137
    start_block: 0
    contracts:
      - name: Counters
        address: "0x2222222222222222222222222222222222222222"
`

let perChain = `
type Counter {
  id: ID!
  count: BigInt!
}
`

describe("Supervisor worker plumbing", () => {
  // `envio dev` keeps the run up once every chain has reached its end block, so
  // the console it serves stays whole. A worker that read the run as a plain
  // `envio start` would exit there and take its chains out of that console.
  it("Keeps a dev run a dev run in the process that drives part of it", t => {
    let workerConfig = Config.Testing.fromUserApi(
      ~schema=perChain,
      ~command={isolatedChains: [1->ChainId.fromInt], isDev: true},
      configYaml,
    )

    t.expect((
      workerConfig.isDev,
      workerConfig.isolated,
      workerConfig.chainMap->ChainMap.keys,
    )).toStrictEqual((true, true, [1->ChainId.fromInt]))
  })

  it("Gives every worker a log file of its own", t => {
    t.expect([
      Supervisor.workerLogFilePath(~workerIndex=0, ~path="logs/envio.log"),
      Supervisor.workerLogFilePath(~workerIndex=1, ~path="logs/envio.log"),
      // A dot in a directory name is not an extension.
      Supervisor.workerLogFilePath(~workerIndex=1, ~path="./logs/envio"),
      Supervisor.workerLogFilePath(~workerIndex=2, ~path="envio"),
    ]).toStrictEqual([
      "logs/envio.worker-0.log",
      "logs/envio.worker-1.log",
      "./logs/envio.worker-1",
      "envio.worker-2",
    ])
  })
})

describe("Worker.detect", () => {
  it("Counts as a worker only when forked with the variable and a channel", t => {
    let forked = Some(`{"chainIds":[137],"holdRealtime":true,"isDev":true}`)
    t.expect([
      Worker.detect(~internalWorker=forked, ~hasChannel=true),
      // A copy of the variable left in a shell, or a process manager forking
      // with a channel.
      Worker.detect(~internalWorker=forked, ~hasChannel=false),
      Worker.detect(~internalWorker=None, ~hasChannel=true),
    ]).toStrictEqual([
      Some({Worker.chainIds: [137->ChainId.fromInt], holdRealtime: true, isDev: true}),
      None,
      None,
    ])
  })

  // Thrown as the module loads, before anything that could say where a bare
  // schema error came from.
  it("Names the variable when its value isn't a worker config", t => {
    t->Vitest.toThrowErrorEqual(
      () => Worker.detect(~internalWorker=Some("137"), ~hasChannel=true),
      `Invalid ENVIO_INTERNAL_WORKER: Failed parsing at root. Reason: Expected { chainIds: array<number>; holdRealtime: boolean | undefined; isDev: boolean; }, received 137. It is set by an indexer supervisor for the processes it forks, and isn't meant to be set by hand.`,
    )
  })

  // The supervisor decides whether a run waits; a worker forked before that
  // decision existed reads as one that doesn't.
  it("Takes a config without the hold as one that doesn't wait", t => {
    t.expect(
      Worker.detect(~internalWorker=Some(`{"chainIds":[1],"isDev":false}`), ~hasChannel=true),
    ).toStrictEqual(
      Some({Worker.chainIds: [1->ChainId.fromInt], holdRealtime: false, isDev: false}),
    )
  })
})

describe("Supervisor.classifyExit", () => {
  let classify = (~code=Null.null, ~signal=Null.null, ~stopping=false) =>
    Supervisor.classifyExit(~code, ~signal, ~stopping)

  it("Reads a signalled worker as a run being stopped, not as one failing", t => {
    t.expect([
      // `systemctl stop` on a unit with the default kill mode signals every
      // process in it, so a worker is told before its supervisor has passed it
      // on. Its exit carries no code at all.
      classify(~signal=Null.make("SIGTERM")),
      // The supervisor's own stop, once it has decided.
      classify(~code=Null.null, ~signal=Null.make("SIGTERM"), ~stopping=true),
      // Indexing to every end block.
      classify(~code=Null.make(0)),
      // The kernel's out-of-memory killer, and a worker that threw.
      classify(~signal=Null.make("SIGKILL")),
      classify(~code=Null.make(1)),
    ]).toStrictEqual([
      Supervisor.Stopping,
      Supervisor.Expected,
      Supervisor.Expected,
      Supervisor.Failed,
      Supervisor.Failed,
    ])
  })
})
