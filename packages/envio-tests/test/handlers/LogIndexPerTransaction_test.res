open Vitest

// Aurora, and stretches of Zeta and Polygon zkEVM, count `logIndex` from 0 in
// every transaction instead of through the block, so a log is known by its
// transaction and its index in it together. Chain 1 fetches over HyperSync and
// chain 2 over RPC.

let alice = "0x1111111111111111111111111111111111111111"
let bob = "0x2222222222222222222222222222222222222222"
let token = "0x3333333333333333333333333333333333333333"
let transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
let approvalTopic = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925"

let tokenLog = (
  ~topic=transferTopic,
  ~blockNumber,
  ~transactionIndex,
  ~logIndex,
  ~value,
): ServedEvmChain.log => {
  blockNumber,
  logIndex,
  transactionIndex,
  address: token,
  topics: [topic, alice->ServedEvmChain.addressTopic, bob->ServedEvmChain.addressTopic],
  data: ServedEvmChain.uintTopic(value),
}

// Block 2 is the shape of Aurora's block 62224473.
let perTransaction = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18821,
  ~rpcPort=18822,
  ~height=3,
  ~logs=[
    tokenLog(~blockNumber=2, ~transactionIndex=1, ~logIndex=0, ~value=10n),
    tokenLog(~topic=approvalTopic, ~blockNumber=2, ~transactionIndex=1, ~logIndex=12, ~value=11n),
    tokenLog(~blockNumber=2, ~transactionIndex=2, ~logIndex=0, ~value=20n),
    tokenLog(~topic=approvalTopic, ~blockNumber=2, ~transactionIndex=2, ~logIndex=9, ~value=21n),
  ],
)

// Zeta's node puts several transactions of a block at index 0, each with a log
// 0. Block 2 and block 3 both hold such a pair, which RPC fetches in two pages.
let sharedTransactionIndex = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18823,
  ~rpcPort=18824,
  ~height=3,
  ~logs=[
    tokenLog(~blockNumber=2, ~transactionIndex=0, ~logIndex=0, ~value=10n),
    tokenLog(~blockNumber=2, ~transactionIndex=0, ~logIndex=0, ~value=20n),
    tokenLog(~blockNumber=3, ~transactionIndex=0, ~logIndex=0, ~value=30n),
    // An NftTransfer. Its extra topic must not end up on the Transfer before it.
    {
      ...tokenLog(~blockNumber=3, ~transactionIndex=0, ~logIndex=0, ~value=40n),
      topics: [
        transferTopic,
        alice->ServedEvmChain.addressTopic,
        bob->ServedEvmChain.addressTopic,
        ServedEvmChain.uintTopic(40n),
      ],
    },
  ],
)

let scenarioOf = (served, ~name, ~unsupported=[]) =>
  Scenario.make(
    ~configYaml=`
name: ${name}
raw_events: true
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Transfer(address indexed from, address indexed to, uint256 indexed id)
        name: NftTransfer
      - event: Approval(address indexed owner, address indexed spender, uint256 value)
chains:${served->ServedEvmChain.chainsYaml(
        ~hyperSync=[1],
        ~rpc=[2],
        ~contracts=`
      - name: Token
        address: "${token}"`,
        ~rpcOptions=`
      initial_block_interval: 1
      interval_ceiling: 1`,
      )}
`,
    ~schema=`
type Handled {
  id: ID!
  logs: String!
}
`,
    ~handlers=`
import { indexer } from "envio";

for (const event of ["Transfer", "Approval"] as const) {
  indexer.onEvent(
    { contract: "Token", event, fields: { transaction: ["transactionIndex"] } },
    async ({ event, context }) => {
      if (context.isPreload) return;
      const id = \`\${event.chainId}\`;
      const handled = (await context.Handled.get(id)) ?? { id, logs: "" };
      const log = \`\${event.block.number}/\${event.transaction.transactionIndex}/\${event.logIndex}=\${event.eventName}:\${event.params.value}\`;
      context.Handled.set({ id, logs: \`\${handled.logs} \${log}\`.trim() });
    },
  );
}
`,
    ~unsupported,
  )

type handled = {id: string, logs: string}

let readHandled = async (indexer: IndexerRunner.t) => {
  let rows: array<handled> = await indexer.query("Handled")
  rows->Array.toSorted((a, b) => String.compare(a.id, b.id))
}

let perTransactionScenario = perTransaction->scenarioOf(
  ~name="log-index-per-transaction",
  ~unsupported=[
    {
      backend: #clickhouse,
      reason: "reads raw_events with Postgres SQL, which a run keeping no entity in Postgres skips",
    },
  ],
)
let sharedTransactionIndexScenario =
  sharedTransactionIndex->scenarioOf(~name="shared-transaction-index")

type rawEvent = {chain_id: int, event_name: string, log_index: int, value: string}

describe("A chain whose logIndex restarts in every transaction", () => {
  Async.it("has every log handled, counted and stored, in transaction order", async t => {
    await perTransaction->ServedEvmChain.run(
      perTransactionScenario,
      async indexer =>
        await indexer.usePostgresSql(
          async sql => {
            let rawEvents: array<rawEvent> = await sql->Sql.queryForTests(
              `SELECT "chain_id", "event_name", "log_index", "params"->>'value' AS "value"
                 FROM "${indexer.pgSchema}"."raw_events" ORDER BY "chain_id", "serial";`,
            )
            let eventsProcessed =
              (await indexer.metric("envio_progress_events"))->Array.map(({value}) => value)
            let logs = "2/1/0=Transfer:10 2/1/12=Approval:11 2/2/0=Transfer:20 2/2/9=Approval:21"
            let rawEventsOf = chain_id => [
              {chain_id, event_name: "Transfer", log_index: 0, value: "10"},
              {chain_id, event_name: "Approval", log_index: 12, value: "11"},
              {chain_id, event_name: "Transfer", log_index: 0, value: "20"},
              {chain_id, event_name: "Approval", log_index: 9, value: "21"},
            ]
            t.expect((await indexer->readHandled, rawEvents, eventsProcessed)).toEqual((
              [{id: "1", logs}, {id: "2", logs}],
              [...rawEventsOf(1), ...rawEventsOf(2)],
              ["4", "4"],
            ))
          },
        ),
    )
  })

  Async.it("reports logs it can't tell apart, once per chain", async t => {
    await sharedTransactionIndex->ServedEvmChain.run(
      sharedTransactionIndexScenario,
      async indexer => {
        let reported =
          indexer.allLogsAsJson()
          ->Array.filter(
            line =>
              switch line->Dict.get("msg") {
              | Some(String(msg)) => msg->String.startsWith("Lost an event")
              | _ => false
              },
          )
          ->Array.toSorted(
            (a, b) =>
              String.compare(
                a->Dict.get("chainId")->JSON.stringifyAny->Option.getOr(""),
                b->Dict.get("chainId")->JSON.stringifyAny->Option.getOr(""),
              ),
          )
        t.expect((await indexer->readHandled, reported)).toEqual((
          [
            {id: "1", logs: "2/0/0=Transfer:10 3/0/0=Transfer:30"},
            {id: "2", logs: "2/0/0=Transfer:10 3/0/0=Transfer:30"},
          ],
          [1., 2.]->Array.map(
            chainId =>
              dict{
                "level": JSON.String("error"),
                "msg": JSON.String(
                  "Lost an event: the source returned two different logs with the same block, transactionIndex and logIndex, and only the first is indexed. This is reported once per chain, so other blocks can be affected too. Try another source for the chain in config.yaml, or report it at https://github.com/enviodev/hyperindex/issues",
                ),
                "chainId": JSON.Number(chainId),
                "blockNumber": JSON.Number(2.),
                "transactionIndex": JSON.Number(0.),
                "logIndex": JSON.Number(0.),
              },
          ),
        ))
      },
    )
  })
})
