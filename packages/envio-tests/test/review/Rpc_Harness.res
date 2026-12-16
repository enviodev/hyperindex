// Shared by the Rpc_* review tests: one chain served by a local JSON-RPC
// server, run through the real indexer loop until it exits at its end block.

type seen = {id: string, read: string}

let schema = `
type Name {
  id: ID!
  name: String!
}
type Seen {
  id: ID!
  read: String!
}
`

let hex = n => "0x" ++ n->Int.toString(~radix=16)
let word = body => "0x" ++ body->String.padStart(64, "0")
let blockHash = n => n->Int.toString(~radix=16)->word
let txHash = "0x" ++ "ab"->String.repeat(32)
let tokenAddress = "0x1111111111111111111111111111111111111111"

let blockJson = (~extra="", n) =>
  JSON.parseOrThrow(
    `{"number":"${n->hex}","timestamp":"${n->hex}","hash":"${n->blockHash}","parentHash":"${(n - 1)
        ->blockHash}"${extra}}`,
  )

let logJson = (~blockNumber=100, ~logIndex=0, ~address=tokenAddress, ~topics, ~data="0x") =>
  JSON.parseOrThrow(
    `{"address":"${address}","topics":${topics
      ->JSON.stringifyAny
      ->Option.getOrThrow},"data":"${data}","blockNumber":"${blockNumber->hex}","transactionHash":"${txHash}","transactionIndex":"0x1","blockHash":"${blockNumber->blockHash}","logIndex":"${logIndex->hex}","removed":false}`,
  )

let scenario = (
  ~port,
  ~events,
  ~handlers,
  ~startBlock=100,
  ~endBlock=100,
  ~extraRpc="",
  ~extraConfig="",
  ~address=tokenAddress,
) =>
  Scenario.make(
    ~configYaml=`
name: rpc-review
rollback_on_reorg: false${extraConfig}
contracts:
  - name: Token
    events:
${events}
chains:
  - id: 1
    start_block: ${startBlock->Int.toString}
    end_block: ${endBlock->Int.toString}
    rpc:
      url: http://127.0.0.1:${port->Int.toString}
      for: sync${extraRpc}
    contracts:
      - name: Token
        address: "${address}"
`,
    ~schema,
    ~handlers,
  )

type outcome = {
  rows: array<(string, JSON.t)>,
  exited: bool,
  logs: array<string>,
  requests: array<string>,
}

// Runs until the chain reaches its end block, or `timeoutMs` passes.
let run = async (
  ~port,
  scenario,
  ~getResult: (~method: string, ~params: JSON.t) => JSON.t,
  ~handler=?,
  ~timeoutMs=8000.,
  ~advance=false,
) => {
  let mock = switch handler {
  | Some(handler) => await MockRpcServer.start(~port, ~handler)
  | None => await MockRpcServer.makeWithParams(~port, ~getResult)
  }
  let exited = ref(false)
  let result = ref(None)
  try {
    await scenario->Scenario.run(
      ~yamlSources=true,
      ~onExit=() => exited := true,
      async (~indexer, ~source as _) => {
        if advance {
          for _ in 1 to (timeoutMs /. 50.)->Float.toInt {
            if !exited.contents {
              await indexer.advanceTime(1000)
            }
          }
        } else {
          // A chain that stalls never exits: the timeout is then the expected outcome.
          try {
            await Scenario.waitUntil(
              () => exited.contents,
              ~message="the indexer to reach its end block",
              ~timeoutMs,
            )
          } catch {
          | _ => ()
          }
        }
        let rows: array<seen> = await indexer.query("Seen")
        result :=
          Some({
            rows: rows
            ->Array.toSorted((a, b) => String.compare(a.id, b.id))
            ->Array.map(row => (row.id, row.read->JSON.parseOrThrow)),
            exited: exited.contents,
            logs: indexer.infoAndAboveLogs()
            ->Array.map(log => log.msg)
            ->Set.fromArray
            ->Set.values
            ->Iterator.toArray,
            requests: mock.requests->Utils.Array.copy,
          })
      },
    )
  } catch {
  | exn =>
    await mock.closeAsync()
    throw(exn)
  }
  await mock.closeAsync()
  result.contents->Option.getOrThrow
}

let stringifyHandler = `
const show = (value: unknown) =>
  JSON.stringify(value, (_, v) => (typeof v === "bigint" ? \`\${v}n\` : v));
`
