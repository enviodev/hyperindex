open Vitest

// `accessList` and `authorizationList` fetched from a local HyperSync server.
// The rows are block 23000000's as eth.hypersync.xyz serves them: a list is
// null on a transaction whose type has none, and empty on one that left it so.

let port = 18817
let tokenAddress = "0x1111111111111111111111111111111111111111"
let transferSighash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
let addressTopic = "0x00000000000000000000000000000000000000aa"->ServedEvmChain.addressTopic
let emptyList = "0x0000000000000000"
let accessList = "0x0100000000000000012a0000000000000030783238336166306232386336326330393263393732376631656530396330326361363237656237663501020000000000000042000000000000003078303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030344200000000000000307831633436633634636131373836306538333663336431616239666461633537636630313538313165386163356262303563346139343237313765666435333263"
let authorizationList = "0x010000000000000003000000000000003078312a000000000000003078623664613138353263323138643734323537353933313236666466626432306630626365623261380300000000000000307830030000000000000030783142000000000000003078333766346165376133393536363763333436396633646130396265633830353662626332333230386563363538323134623136373861366438386664353861344200000000000000307835353338623330316162613466666436623735623337393162616333353661353333356534336332323262636434353438623361306437386366643062316565"

let transactions = [
  `"type":0`,
  `"type":2,"access_list":"${accessList}"`,
  `"type":4,"access_list":"${emptyList}","authorization_list":"${authorizationList}"`,
]

let chain: MockHyperSyncServer.chain = {
  blocks: [
    JSON.parseOrThrow(
      `{"number":10,"timestamp":1700000000,"hash":"0x${"b"->String.repeat(
          64,
        )}","parent_hash":"0x${"a"->String.repeat(64)}"}`,
    ),
  ],
  transactions: transactions->Array.mapWithIndex((fields, index) =>
    JSON.parseOrThrow(`{"block_number":10,"transaction_index":${index->Int.toString},${fields}}`)
  ),
  logs: transactions->Array.mapWithIndex((_, index) => {
    let index = index->Int.toString
    JSON.parseOrThrow(
      `{"block_number":10,"log_index":${index},"transaction_index":${index},"address":"${tokenAddress}","data":"${"1"->ServedEvmChain.word}","topic0":"${transferSighash}","topic1":"${addressTopic}","topic2":"${addressTopic}"}`,
    )
  }),
}

let server: ref<option<MockHyperSyncServer.t>> = ref(None)
Async.beforeAll(async () => {
  let created = MockHyperSyncServer.make(~height=10, ~port)
  created->MockHyperSyncServer.serveChain(chain)
  server := Some(created)
})
Async.afterAll(async () => server.contents->Option.forEach(MockHyperSyncServer.close))

let scenario = Scenario.make(
  ~configYaml=`
name: hypersync-transaction-lists
rollback_on_reorg: false
chains:
  - id: 1
    start_block: 10
    end_block: 10
    hypersync_config:
      url: ${ServedEvmChain.url(port)}
    contracts:
      - name: Token
        address: "${tokenAddress}"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
  ~schema=`
type Seen {
  id: ID!
  read: String!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent(
  {
    contract: "Token",
    event: "Transfer",
    fields: { transaction: ["type", "accessList", "authorizationList"] },
  },
  async ({ event, context }) => {
    const { type, accessList, authorizationList } = event.transaction;
    context.Seen.set({
      id: String(event.logIndex),
      read: JSON.stringify({ type, accessList, authorizationList }, (_, value) =>
        typeof value === "bigint" ? \`\${value}n\` : value,
      ),
    });
  },
);
`,
)

type seen = {id: string, read: string}

describe("A handler selecting a transaction's lists, fetched from HyperSync", () => {
  Async.it("reads each list, and undefined on a transaction whose type has none", async t => {
    let exited = ref(false)
    let seen = ref([])
    await scenario->Scenario.run(
      ~yamlSources=true,
      ~onExit=() => exited := true,
      async (~indexer, ~source as _) => {
        await Scenario.waitUntil(() => exited.contents, ~message="the chain to reach its end block")
        let rows: array<seen> = await indexer.query("Seen")
        seen :=
          rows
          ->Array.toSorted((a, b) => String.compare(a.id, b.id))
          ->Array.map(row => row.read->JSON.parseOrThrow)
      },
    )
    t.expect(seen.contents).toEqual([
      JSON.parseOrThrow(`{"type":0}`),
      JSON.parseOrThrow(`{
          "type": 2,
          "accessList": [
            {
              "address": "0x283af0b28c62c092c9727f1ee09c02ca627eb7f5",
              "storageKeys": [
                "0x0000000000000000000000000000000000000000000000000000000000000004",
                "0x1c46c64ca17860e836c3d1ab9fdac57cf015811e8ac5bb05c4a942717efd532c"
              ]
            }
          ]
        }`),
      JSON.parseOrThrow(`{
          "type": 4,
          "accessList": [],
          "authorizationList": [
            {
              "chainId": "1n",
              "address": "0xb6da1852c218d74257593126fdfbd20f0bceb2a8",
              "nonce": 0,
              "yParity": 1,
              "r": "0x37f4ae7a395667c3469f3da09bec8056bbc23208ec658214b1678a6d88fd58a4",
              "s": "0x5538b301aba4ffd6b75b3791bac356a5335e43c222bcd4548b3a0d78cfd0b1ee"
            }
          ]
        }`),
    ])
  })
})
