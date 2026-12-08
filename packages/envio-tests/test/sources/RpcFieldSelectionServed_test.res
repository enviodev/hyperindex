open Vitest

// A handler selecting block and transaction fields, fetched from a local
// JSON-RPC provider: what the handler reads off its event, and which of the
// transaction and receipt the source had to ask for to serve it.

let port = 18812
let tokenAddress = "0x1111111111111111111111111111111111111111"
let transferSighash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
let txHash = "0x" ++ "ab"->String.repeat(32)
let blockHash = "0x" ++ "b1"->String.repeat(32)
let parentHash = "0x" ++ "b0"->String.repeat(32)

// Every log is a Transfer in block 100's transaction 1.
let logJson = logIndex =>
  JSON.parseOrThrow(
    `{"address":"${tokenAddress}","topics":["${transferSighash}","${"0x22"->ServedEvmChain.addressTopic}","${"0x33"->ServedEvmChain.addressTopic}"],"data":"${"5"->ServedEvmChain.word}","blockNumber":"0x64","transactionHash":"${txHash}","transactionIndex":"0x1","blockHash":"${blockHash}","logIndex":"${logIndex->ServedEvmChain.hex}","removed":false}`,
  )

let defaultBlock = `{"number":"0x64","timestamp":"0x5f5e100","hash":"${blockHash}","parentHash":"${parentHash}","miner":"0xAbC0000000000000000000000000000000000123","gasUsed":"0x2a","baseFeePerGas":null}`
let defaultTransaction = `{"hash":"${txHash}","gas":"0x5208","gasPrice":"0x7","input":"0xdeadbeef","from":"0xAbC0000000000000000000000000000000000123","to":null,"nonce":"0x1","unknownExtraField":"ignored"}`
let defaultReceipt = `{"gasUsed":"0x5208","cumulativeGasUsed":"0x5209","effectiveGasPrice":"0x9","status":"0x1","from":"0xAbC0000000000000000000000000000000000123","to":null,"l1FeeScalar":"1.5"}`

let scenarioWith = (~fields, ~addressFormat) =>
  Scenario.make(
    ~configYaml=`
name: rpc-field-selection
rollback_on_reorg: false
address_format: ${addressFormat}
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 100
    end_block: 100
    rpc:
      url: ${ServedEvmChain.url(port)}
      for: sync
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

indexer.onEvent(
  { contract: "Token", event: "Transfer", fields: ${fields} },
  async ({ event, context }) => {
    const { block: _, ...transaction } = (event as any).transaction;
    context.Seen.set({
      id: \`\${event.logIndex}\`,
      read: JSON.stringify(
        { block: event.block, transaction },
        (_, value) =>
          typeof value === "bigint" ? \`\${value}n\` : value,
      ),
    });
  },
);
`,
  )

type seen = {id: string, read: string}

// What the handler read of each log, and how many eth_getTransactionByHash and
// eth_getTransactionReceipt requests the source sent for them.
let run = async (
  ~fields,
  ~logCount=1,
  ~addressFormat="lowercase",
  ~transaction=defaultTransaction,
  ~receipt=defaultReceipt,
  ~block=defaultBlock,
) => {
  let mock = await MockRpcServer.makeWithParams(~port, ~getResult=(~method, ~params as _) =>
    switch method {
    | "eth_chainId" => JSON.String("0x1")
    | "eth_blockNumber" => JSON.String("0x64")
    | "eth_getLogs" => JSON.Array(Array.fromInitializer(~length=logCount, logJson))
    | "eth_getBlockByNumber" => block->JSON.parseOrThrow
    | "eth_getTransactionByHash" => transaction->JSON.parseOrThrow
    | "eth_getTransactionReceipt" => receipt->JSON.parseOrThrow
    | _ => JsError.throwWithMessage(`Unexpected RPC method ${method}`)
    }
  )
  let countMethod = method =>
    mock.requests->Array.filter(body => body->String.includes(`"${method}"`))->Array.length
  let exited = ref(false)
  let result = ref(None)
  try {
    await scenarioWith(~fields, ~addressFormat)->Scenario.run(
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
            rows
            ->Array.toSorted((a, b) => String.compare(a.id, b.id))
            ->Array.map(row => row.read->JSON.parseOrThrow),
            (countMethod("eth_getTransactionByHash"), countMethod("eth_getTransactionReceipt")),
          ))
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

// JSON leaves out a field the handler reads as undefined.
let defaultBlockRead = `"number":100`
let read = (~block=`{${defaultBlockRead}}`, transaction) => [
  JSON.parseOrThrow(`{"block":${block},"transaction":${transaction}}`),
]

describe("A handler selecting fields, fetched from an RPC provider", () => {
  Async.it("reads a transaction-only selection from the transaction alone", async t => {
    let outcome = await run(~fields=`{ transaction: ["gas", "input", "nonce"] }`)
    t.expect(outcome).toEqual((read(`{"gas":"21000n","input":"0xdeadbeef","nonce":"1n"}`), (1, 0)))
  })

  Async.it("reads a receipt-only selection from the receipt alone", async t => {
    let outcome = await run(~fields=`{ transaction: ["gasUsed", "cumulativeGasUsed", "status"] }`)
    t.expect(outcome).toEqual((
      read(`{"gasUsed":"21000n","cumulativeGasUsed":"21001n","status":1}`),
      (0, 1),
    ))
  })

  // `to` is null on this transaction: a contract creation, not a gap.
  Async.it("serves a selection carried by both responses from the transaction", async t => {
    let outcome = await run(~fields=`{ transaction: ["from", "to"] }`)
    t.expect(outcome).toEqual((
      read(`{"from":"0xabc0000000000000000000000000000000000123"}`),
      (1, 0),
    ))
  })

  // `from`/`to`/`type` ride on both responses, so a selection that also needs
  // a receipt-only field must read them off the receipt rather than pay for a
  // second request. Nothing marks them missing, so a regression here would
  // show up as `undefined` in a handler instead of an error.
  Async.it("serves a selection carried by both responses from the receipt", async t => {
    let outcome = await run(
      ~fields=`{ transaction: ["from", "to", "type", "gasUsed"] }`,
      ~receipt=`{"gasUsed":"0x5208","from":"0x1111111111111111111111111111111111111111","to":"0x2222222222222222222222222222222222222222","type":"0x2"}`,
    )
    t.expect(outcome).toEqual((
      read(`{"from":"0x1111111111111111111111111111111111111111","to":"0x2222222222222222222222222222222222222222","type":2,"gasUsed":"21000n"}`),
      (0, 1),
    ))
  })

  Async.it("takes hash and transactionIndex off the log without a request", async t => {
    let outcome = await run(~fields=`{ transaction: ["hash", "transactionIndex"] }`)
    t.expect(outcome).toEqual((read(`{"hash":"${txHash}","transactionIndex":1}`), (0, 0)))
  })

  Async.it("falls back to the transaction's gasPrice when the receipt omits it", async t => {
    let outcome = await run(
      ~fields=`{ transaction: ["effectiveGasPrice"] }`,
      ~receipt=`{"gasUsed":"0x5208","status":"0x1"}`,
    )
    t.expect(outcome).toEqual((read(`{"effectiveGasPrice":"7n"}`), (1, 1)))
  })

  Async.it("reads selected block fields, keeping a nullable one absent", async t => {
    let outcome = await run(~fields=`{ block: ["timestamp", "hash", "gasUsed", "baseFeePerGas"] }`)
    t.expect(outcome).toEqual((
      read(
        ~block=`{${defaultBlockRead},"timestamp":100000000,"hash":"${blockHash}","gasUsed":"42n"}`,
        `{}`,
      ),
      (0, 0),
    ))
  })

  Async.it("spells addresses as the chain's address format does", async t => {
    let fields = `{ block: ["miner"], transaction: ["from", "contractAddress", "gasUsed"] }`
    let receipt = `{"gasUsed":"0x5208","from":"0xAbC0000000000000000000000000000000000123","contractAddress":"0xdEf0000000000000000000000000000000000456"}`
    let lowercased = await run(~fields, ~receipt)
    let checksummed = await run(~fields, ~receipt, ~addressFormat="checksum")
    let readWith = (~miner, ~from, ~contractAddress) => (
      read(
        ~block=`{${defaultBlockRead},"miner":"${miner}"}`,
        `{"from":"${from}","contractAddress":"${contractAddress}","gasUsed":"21000n"}`,
      ),
      (0, 1),
    )
    t.expect((lowercased, checksummed)).toEqual((
      readWith(
        ~miner="0xabc0000000000000000000000000000000000123",
        ~from="0xabc0000000000000000000000000000000000123",
        ~contractAddress="0xdef0000000000000000000000000000000000456",
      ),
      readWith(
        ~miner="0xABc0000000000000000000000000000000000123",
        ~from="0xABc0000000000000000000000000000000000123",
        ~contractAddress="0xDEf0000000000000000000000000000000000456",
      ),
    ))
  })

  Async.it("reads accessList and authorizationList", async t => {
    let listAddress = "0x" ++ "22"->String.repeat(20)
    let storageKey = "0x" ++ "11"->String.repeat(32)
    let outcome = await run(
      ~fields=`{ transaction: ["accessList", "authorizationList"] }`,
      ~transaction=`{"hash":"${txHash}","accessList":[{"address":"${listAddress}","storageKeys":["${storageKey}"]}],"authorizationList":[{"chainId":"0x1","address":"${listAddress}","nonce":"0x1","yParity":"0x0","r":"0x1","s":"0x1"}]}`,
    )
    t.expect(outcome).toEqual((
      read(
        `{"accessList":[{"address":"${listAddress}","storageKeys":["${storageKey}"]}],"authorizationList":[{"chainId":"1n","address":"${listAddress}","nonce":1,"yParity":0,"r":"0x1","s":"0x1"}]}`,
      ),
      (1, 0),
    ))
  })

  // A pre-EIP-2930 transaction has no `accessList` at all. Treating that as a
  // missing selected field would fail the query and disable the source.
  Async.it("accepts a legacy transaction that carries no accessList", async t => {
    let outcome = await run(
      ~fields=`{ transaction: ["accessList"] }`,
      ~transaction=`{"hash":"${txHash}","gas":"0x5208"}`,
    )
    t.expect(outcome).toEqual((read(`{}`), (1, 0)))
  })

  Async.it("reads a decimal-encoded l1FeeScalar", async t => {
    let outcome = await run(~fields=`{ transaction: ["l1FeeScalar"] }`)
    t.expect(outcome).toEqual((read(`{"l1FeeScalar":1.5}`), (0, 1)))
  })

  // One read of the transaction and one of its receipt serve both of its logs.
  Async.it("reads the fields of two logs of one transaction off one read of each", async t => {
    let outcome = await run(
      ~fields=`{
        block: ["timestamp", "hash", "parentHash", "gasUsed", "miner"],
        transaction: ["hash", "transactionIndex", "from", "gas", "gasUsed", "status"],
      }`,
      ~logCount=2,
    )
    let fields = read(
      ~block=`{${defaultBlockRead},"timestamp":100000000,"hash":"${blockHash}","parentHash":"${parentHash}","gasUsed":"42n","miner":"0xabc0000000000000000000000000000000000123"}`,
      `{"hash":"${txHash}","transactionIndex":1,"from":"0xabc0000000000000000000000000000000000123","gas":"21000n","gasUsed":"21000n","status":1}`,
    )
    t.expect(outcome).toEqual((Array.concat(fields, fields), (1, 1)))
  })
})
