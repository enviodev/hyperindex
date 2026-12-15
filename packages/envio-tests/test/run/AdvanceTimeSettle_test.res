open Vitest

// A proxy in front of the test Postgres, for a database slower than any spell
// of quiet `advanceTime` allows a call a test holds.
let proxyPort = 18567

// A local RPC node behind the same kind of proxy, for a node that answers more
// slowly than any spell of quiet `advanceTime` allows.
let rpcPort = 18588
let rpcProxyPort = 18589

let proxyRef = ref(None)
let rpcProxyRef = ref(None)
let rpcServer = ref(None)
Async.beforeAll(async () => {
  proxyRef :=
    Some(await PostgresOutage.start(~port=proxyPort, ~upstreamPort=IndexerEnv.read().db.port))
  rpcServer :=
    Some(
      await MockRpcServer.makeWithParams(~port=rpcPort, ~getResult=(~method, ~params) =>
        switch method {
        | "eth_blockNumber" => JSON.String(ServedEvmChain.hex(100))
        | "eth_getLogs" => JSON.Array([])
        | "eth_getBlockByNumber" =>
          params
          ->JSON.Decode.array
          ->Option.getOrThrow
          ->Array.getUnsafe(0)
          ->ServedEvmChain.quantity
          ->ServedEvmChain.rpcBlock
        | "eth_chainId" => JSON.String(ServedEvmChain.hex(1337))
        | _ => JsError.throwWithMessage(`Unexpected RPC method ${method}`)
        }
      ),
    )
  rpcProxyRef := Some(await PostgresOutage.start(~port=rpcProxyPort, ~upstreamPort=rpcPort))
})
Async.afterAll(async () => {
  switch proxyRef.contents {
  | Some(proxy) => await proxy.close()
  | None => ()
  }
  switch rpcProxyRef.contents {
  | Some(proxy) => await proxy.close()
  | None => ()
  }
  switch rpcServer.contents {
  | Some(server) => await server.closeAsync()
  | None => ()
  }
})

let slowRpcScenario = Scenario.make(
  ~configYaml=`
name: advance-time-settle-rpc
rollback_on_reorg: false
chains:
  - id: 1337
    rpc:
      url: http://127.0.0.1:${rpcProxyPort->Int.toString}
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
`,
  ~schema=`
type Gravatar {
  id: ID!
  owner: String!
}
`,
  ~handlers=`
import { indexer } from "envio";
indexer.onEvent({ contract: "Gravatar", event: "TestEvent" }, async () => {});
`,
)

// What `advanceTime` waits for before it fires a timer: everything the indexer
// is doing that the timer could otherwise land in the middle of.
let scenario = Scenario.make(
  ~configYaml=`
name: advance-time-settle
rollback_on_reorg: false
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
`,
  ~schema=`
type Gravatar {
  id: ID!
  owner: String!
}
`,
)

// Every storage call answers this much later than it would, the way a loaded
// runner's ClickHouse does.
// Real time: the slow store is what the test is about.
let answerLate: unit => promise<
  unit,
> = %raw(`() => new Promise(resolve => setTimeout(resolve, 25))`)

let slowedBy: (
  Persistence.storage,
  unit => promise<unit>,
) => Persistence.storage = %raw(`(storage, answerLate) =>
  new Proxy(storage, {
    get: (target, key) => {
      const value = target[key];
      // Staging is synchronous: it reaches no database.
      return typeof value === "function" && key !== "stageWrite"
        ? (...args) => answerLate().then(() => value.apply(target, args))
        : value;
    },
  })`)
let slowStorage = storage => storage->slowedBy(answerLate)

// The same for the calls the runtime makes itself: writes, finalizing.
let slowStorageCall = async (call: Runtime.storageCall) => {
  if call.phase === Before {
    await answerLate()
  }
  None
}

describe("advanceTime", () => {
  // https://github.com/enviodev/hyperindex/actions/runs/41418919751/job/125191181354
  scenario->Scenario.it(
    "Waits out the storage the indexer is waiting on before firing a timer",
    ~sources=[{chain: 1337, pollingInterval: 1}],
    ~mapStorage=slowStorage,
    ~onStorageCall=slowStorageCall,
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      mock.resolveGetHeightOrThrow(100)
      await mock->RealtimeChain.answerQuery(~fromBlock=1, ~toBlock=100)
      await mock.expectNewHeightCalls(2)
      mock.setAutoHeight(100)
      // Catching up goes through storage before the chain switches to
      // realtime and polls every millisecond: its first poll, then two more.
      await indexer.advanceTime(2)
      await mock.expectNewHeightCalls(3)
    },
  )

  // https://github.com/enviodev/hyperindex/actions/runs/48564586959/job/149217755032
  scenario->Scenario.it(
    "Waits out a slow database call before firing a timer",
    ~sources=[{chain: 1337, pollingInterval: 1}],
    ~postgresPort=proxyPort,
    async (~t as _, ~indexer, ~source) => {
      let proxy = proxyRef.contents->Option.getOrThrow
      let mock = source(1337)
      mock.resolveGetHeightOrThrow(100)
      // The write that catching up waits on outlasts the quiet spell after
      // which a write counts as held by the test, as on a loaded CI runner.
      proxy.answerAfter(~millis=100)
      await mock->RealtimeChain.answerQuery(~fromBlock=1, ~toBlock=100)
      mock.setAutoHeight(100)
      await indexer.advanceTime(2)
      proxy.answerAfter(~millis=0)
      // The backfill's head and the poll its last wait left, then realtime's.
      await mock.expectNewHeightCalls(5)
    },
  )

  Async.it("Waits out a slow source request before returning", async t => {
    let proxy = rpcProxyRef.contents->Option.getOrThrow
    proxy.answerAfter(~millis=100)
    await slowRpcScenario->Scenario.run(
      ~yamlSources=true,
      async (~indexer, ~source as _) => {
        // Every request the backfill makes to the node answers 100 ms late.
        await indexer.advanceTime(0)
        proxy.answerAfter(~millis=0)
        t.expect(
          (await indexer.metric("envio_progress_block"))->Array.map(({value}) => value),
        ).toEqual(["100"])
      },
    )
  })
})
