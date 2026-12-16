open Vitest

// Some chains number a block's logs per transaction instead of per block
// (Ethermint-based chains did for years, and still serve those blocks), so two
// logs of one block share a log index. The buffer keys a log by block and log
// index alone, so the second log is dropped without a word: its handler never
// runs.

let token = "0x2222222222222222222222222222222222222222"
let alice = "0x00000000000000000000000000000000000000a1"
let bob = "0x00000000000000000000000000000000000000b2"
let transferSighash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

let transfer = (~transactionIndex, ~logIndex, ~value): ServedEvmChain.log => {
  blockNumber: 8,
  logIndex,
  transactionIndex,
  address: token,
  topics: [transferSighash, alice->ServedEvmChain.addressTopic, bob->ServedEvmChain.addressTopic],
  data: value->ServedEvmChain.uintTopic,
}

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=19945,
  ~rpcPort=19946,
  ~height=20,
  ~logs=[
    transfer(~transactionIndex=0, ~logIndex=0, ~value=1n),
    transfer(~transactionIndex=1, ~logIndex=0, ~value=2n),
    transfer(~transactionIndex=1, ~logIndex=1, ~value=3n),
  ],
)

let scenario = Scenario.make(
  ~configYaml=`
name: buf-duplicate-log-index
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[1],
      ~rpc=[2],
      ~contracts=`
      - name: Token
        address: "${token}"`,
    )}
`,
  ~schema=`
type Total {
  id: ID!
  transfers: Int!
  value: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const id = String(event.chainId);
  const total = await context.Total.get(id);
  context.Total.set({
    id,
    transfers: (total?.transfers ?? 0) + 1,
    value: (total?.value ?? 0n) + event.params.value,
  });
});
`,
)

type total = {id: string, transfers: int, value: bigint}

describe("Two logs of one block that share a log index", () => {
  Async.it("both reach their handler", async t =>
    await served->ServedEvmChain.run(
      scenario,
      async indexer => {
        let totals: array<total> = await indexer.query("Total")
        t.expect(totals->Array.toSorted((a, b) => String.compare(a.id, b.id))).toEqual([
          {id: "1", transfers: 3, value: 6n},
          {id: "2", transfers: 3, value: 6n},
        ])
      },
    )
  )
})
