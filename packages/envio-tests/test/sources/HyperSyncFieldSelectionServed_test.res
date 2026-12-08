open Vitest

// Handlers that each select their own block and transaction fields, fetched
// from a local HyperSync server: the one query the source sends for all of
// them, and the fields each handler then reads off its event.

let port = 18811
let tokenAddress = "0x1111111111111111111111111111111111111111"
let transferSighash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
let approvalSighash = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925"
let fromAddress = "0x00000000000000000000000000000000000000aa"
let toAddress = "0x000000000000000000000000000000000000dead"
let minerAddress = "0x000000000000000000000000000000000000beef"
let parentHash = "0x00000000000000000000000000000000000000000000000000000000000000a9"
let stateRoot = "0x00000000000000000000000000000000000000000000000000000000000000dd"
let transactionHash = "0x00000000000000000000000000000000000000000000000000000000000000ff"
let blockHash = number => "0x" ++ number->Int.toString(~radix=16)->String.padStart(64, "b")
let lastBlock = 11

// A Transfer in block 10 and an Approval in block 11, each with its own
// transaction. Only fields a query selects are read back off these rows.
let chain: MockHyperSyncServer.chain = {
  blocks: [
    JSON.parseOrThrow(
      `{"number":10,"timestamp":1700000000,"hash":"${blockHash(
          10,
        )}","parent_hash":"${parentHash}","miner":"${minerAddress}","state_root":"${stateRoot}"}`,
    ),
    JSON.parseOrThrow(
      `{"number":11,"timestamp":1700000012,"hash":"${blockHash(11)}","parent_hash":"${blockHash(
          10,
        )}","miner":"${minerAddress}","state_root":"${stateRoot}"}`,
    ),
  ],
  transactions: [
    JSON.parseOrThrow(
      `{"block_number":10,"transaction_index":3,"hash":"${transactionHash}","to":"${toAddress}","gas_used":"0x5208"}`,
    ),
    JSON.parseOrThrow(
      `{"block_number":11,"transaction_index":0,"hash":"${transactionHash}","to":"${toAddress}","gas_used":"0x7530"}`,
    ),
  ],
  logs: [
    JSON.parseOrThrow(
      `{"block_number":10,"log_index":7,"transaction_index":3,"address":"${tokenAddress}","data":"${100
        ->ServedEvmChain.hex
        ->ServedEvmChain.dropPrefix
        ->ServedEvmChain.word}","topic0":"${transferSighash}","topic1":"${fromAddress->ServedEvmChain.addressTopic}","topic2":"${toAddress->ServedEvmChain.addressTopic}"}`,
    ),
    JSON.parseOrThrow(
      `{"block_number":11,"log_index":0,"transaction_index":0,"address":"${tokenAddress}","data":"${5
        ->ServedEvmChain.hex
        ->ServedEvmChain.dropPrefix
        ->ServedEvmChain.word}","topic0":"${approvalSighash}","topic1":"${fromAddress->ServedEvmChain.addressTopic}","topic2":"${toAddress->ServedEvmChain.addressTopic}"}`,
    ),
  ],
}

let server: ref<option<MockHyperSyncServer.t>> = ref(None)
let getServer = () => server.contents->Option.getOrThrow
Async.beforeAll(async () => {
  let created = MockHyperSyncServer.make(~height=lastBlock, ~port)
  created->MockHyperSyncServer.serveChain(chain)
  server := Some(created)
})
Async.afterAll(async () => server.contents->Option.forEach(MockHyperSyncServer.close))

// Three handlers, each with its own inline selection: two siblings on
// Transfer, one on Approval. Each writes what it read off its event.
let scenarioWith = (~addressFormat) =>
  Scenario.make(
    ~configYaml=`
name: hypersync-field-selection
rollback_on_reorg: false
address_format: ${addressFormat}
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Approval(address indexed owner, address indexed spender, uint256 value)
chains:
  - id: 1
    start_block: 10
    end_block: ${lastBlock->Int.toString}
    hypersync_config:
      url: ${ServedEvmChain.url(port)}
    contracts:
      - name: Token
        address: "${tokenAddress}"
`,
    ~schema=`
type Seen {
  id: ID!
  read: String!
}
`,
    ~handlers=`
import { indexer } from "envio";

type Read = {
  block: { number: number };
  logIndex: number;
  srcAddress: string;
  params: unknown;
  transaction: unknown;
};
const seen = (name: string, event: Read) => ({
  id: \`\${name}-\${event.block.number}-\${event.logIndex}\`,
  read: JSON.stringify(
    { srcAddress: event.srcAddress, params: event.params, block: event.block, transaction: event.transaction },
    (_, value) => (typeof value === "bigint" ? \`\${value}n\` : value),
  ),
});

indexer.onEvent(
  { contract: "Token", event: "Transfer", fields: { block: ["parentHash"], transaction: ["to"] } },
  async ({ event, context }) => {
    context.Seen.set(
      seen("first", event),
    );
  },
);

indexer.onEvent(
  {
    contract: "Token",
    event: "Transfer",
    fields: { block: ["miner"], transaction: ["hash", "gasUsed"] },
  },
  async ({ event, context }) => {
    context.Seen.set(
      seen("second", event),
    );
  },
);

indexer.onEvent(
  { contract: "Token", event: "Approval", fields: { block: ["stateRoot"] } },
  async ({ event, context }) => {
    context.Seen.set(seen("approval", event));
  },
);
`,
  )

type seen = {id: string, read: string}

// What every handler read, by handler and log, and the queries the source sent.
let run = async scenario => {
  let _ = getServer()->MockHyperSyncServer.takeQueries
  let exited = ref(false)
  let result = ref(None)
  await scenario->Scenario.run(
    ~yamlSources=true,
    ~onExit=() => exited := true,
    async (~indexer, ~source as _) => {
      await Scenario.waitUntil(
        () => exited.contents,
        ~message="the chain to reach its end block",
        ~timeoutMs=20000.,
      )
      let rows: array<seen> = await indexer.query("Seen")
      result :=
        Some((
          getServer()->MockHyperSyncServer.takeQueries,
          rows
          ->Array.toSorted((a, b) => String.compare(a.id, b.id))
          ->Array.map(row => (row.id, row.read->JSON.parseOrThrow)),
        ))
    },
  )
  result.contents->Option.getOrThrow
}

// What each handler read, with `from`, `to` and `miner` spelled as the chain's
// address format spells them. The Approval handler gets its own selection and
// none of the Transfer fields: the selection is per (block, transaction)
// group, not per page. The two Transfer handlers share one block and one
// transaction, so they share the union of their two selections.
let expectedSeen = (~from, ~to, ~miner) => {
  let transferBlock = `{"miner":"${miner}","number":10,"parentHash":"${parentHash}"}`
  let transfer = `{
    "srcAddress": "${tokenAddress}",
    "params": {"from": "${from}", "to": "${to}", "value": "100n"},
    "block": ${transferBlock},
    "transaction": {"block": ${transferBlock}, "gasUsed": "21000n", "hash": "${transactionHash}", "to": "${to}"}
  }`
  let approvalBlock = `{"number":11,"stateRoot":"${stateRoot}"}`
  [
    (
      "approval-11-0",
      JSON.parseOrThrow(
        `{
        "srcAddress": "${tokenAddress}",
        "params": {"owner": "${from}", "spender": "${to}", "value": "5n"},
        "block": ${approvalBlock},
        "transaction": {"block": ${approvalBlock}}
      }`,
      ),
    ),
    ("first-10-7", JSON.parseOrThrow(transfer)),
    ("second-10-7", JSON.parseOrThrow(transfer)),
  ]
}

describe("Handlers selecting their own fields, fetched from HyperSync", () => {
  Async.it("share one query and each read only what they selected", async t => {
    let (queries, seen) = await run(scenarioWith(~addressFormat="lowercase"))
    t.expect((queries, seen)).toEqual((
      [
        JSON.parseOrThrow(
          `{
          "from_block": 10,
          "to_block": 12,
          "logs": [
            {
              "address": ["${tokenAddress}"],
              "topics": [["${transferSighash}", "${approvalSighash}"], [], [], []]
            }
          ],
          "field_selection": {
            "block": ["hash", "miner", "number", "parent_hash", "state_root", "timestamp"],
            "transaction": ["block_number", "gas_used", "hash", "to", "transaction_index"],
            "log": [
              "address",
              "block_number",
              "data",
              "log_index",
              "topic0",
              "topic1",
              "topic2",
              "topic3",
              "transaction_index"
            ]
          }
        }`,
        ),
      ],
      expectedSeen(~from=fromAddress, ~to=toAddress, ~miner=minerAddress),
    ))
  })

  // Checksummed on the way out of the client, from the same lowercase rows.
  Async.it("read checksummed addresses on a chain that checksums them", async t => {
    let (_, seen) = await run(scenarioWith(~addressFormat="checksum"))
    t.expect(seen).toEqual(
      expectedSeen(
        ~from="0x00000000000000000000000000000000000000AA",
        ~to="0x000000000000000000000000000000000000dEaD",
        ~miner="0x000000000000000000000000000000000000bEEF",
      ),
    )
  })
})
