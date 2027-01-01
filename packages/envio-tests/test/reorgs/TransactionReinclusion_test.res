open Vitest

// https://github.com/enviodev/hyperindex/discussions/2045
// A key made from the transaction hash and log index would overwrite the old
// row on replay, hiding a missed rollback.
let scenario = Scenario.make(
  ~configYaml=`
name: transaction-reinclusion
rollback_on_reorg: true
field_selection:
  transaction_fields: [hash]
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Vault
        address: "0x0000000000000000000000000000000000000001"
        events:
          - event: Claimed(uint256 requestId)
`,
  ~schema=`
type Claim {
  id: ID!
  transactionHash: String!
  logIndex: Int!
  requestId: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Vault", event: "Claimed" }, async ({ event, context }) => {
  context.Claim.set({
    id: [event.chainId, event.block.hash, event.logIndex].join("/"),
    transactionHash: event.transaction.hash,
    logIndex: event.logIndex,
    requestId: event.params.requestId,
  });
});
`,
)

type claim = {id: string, transactionHash: string, logIndex: int, requestId: bigint}

let transactionHash = "0x176b3470b8da5ef3a75c8dfe02d3ecc702f851ccff8708f2b213b04d3ca250b7"
// The recording has two claims for request 474872 at log indices 3 and 11.
// Keying by request ID would merge them even before the reorg.
let positions = [(3, 474872n), (7, 474871n), (11, 474872n)]

let expectedClaims = blockHash =>
  positions->Array.map(((logIndex, requestId)) => {
    id: `1/${blockHash}/${logIndex->Int.toString}`,
    transactionHash,
    logIndex,
    requestId,
  })

let allClaims = async (indexer: IndexerRunner.t) =>
  (await indexer.query("Claim"))->Array.toSorted((a: claim, b) =>
    Int.compare(a.logIndex, b.logIndex)
  )

scenario->Scenario.it(
  "replaces every claim when the same transaction returns at the same log indices",
  ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
  async (~t, ~indexer, ~source) => {
    let source = source(1)
    // Let the scripted ledger supply the block hash on both branches.
    let claims = positions->Array.map(((logIndex, requestId)): ScriptedSource.itemMock => {
      event: "Vault.Claimed",
      blockNumber: 300,
      logIndex,
      transactionFields: dict{"hash": transactionHash->(Utils.magic: string => unknown)},
      params: dict{"requestId": requestId->(Utils.magic: bigint => unknown)},
    })

    await Scenario.enterReorgThreshold(~indexer, ~source)
    await source.expectItemsQueries([
      {fromBlock: 101, reply: Respond({items: claims, latestFetchedBlockNumber: 300})},
    ])
    await indexer.getBatchWritePromise()
    let originalHash = source.blockHash(300)
    t.expect(await allClaims(indexer)).toEqual(expectedClaims(originalHash))

    await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=299, ~refetched=claims)
    let replacementHash = source.blockHash(300)
    t.expect(replacementHash === originalHash).toEqual(false)
    t.expect(await allClaims(indexer)).toEqual(expectedClaims(replacementHash))
  },
)
