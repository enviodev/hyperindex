open Vitest

// An instruction item and the source's token check. The registration inputs
// are Rust tests in `indexer::registration`. A live page and a live range
// reaching reorgable slots are Rust tests in `sources/svm_hypersync`.

let metaplexProgramId = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
let chainId = 0->ChainId.fromInt

let slot = 417950033

let eventConfig: Internal.svmInstructionEventConfig = {
  name: "CreateMetadataAccountV3",
  contractName: "TokenMetadata",
  paramsRawEventSchema: %raw(`null`),
  programId: metaplexProgramId->SvmTypes.Pubkey.fromStringUnsafe,
  discriminator: Some("0x21"),
  accounts: [],
  args: JSON.Null,
  definedTypes: JSON.Null,
}

let mockItem: SvmEventItem.item = {
  slot,
  transactionIndex: 965,
  path: [1],
  programId: metaplexProgramId,
  accounts: [],
  data: Uint8Array.fromArray([0x21]),
  isInner: false,
  args: Nullable.undefined,
  logs: Nullable.undefined,
  fields: 0,
}

describe("SvmEventItem", () => {
  it("builds an instruction item for its registration", t => {
    let item = switch mockItem->SvmEventItem.toInternalItem(
      ~eventConfig=(eventConfig :> Internal.eventConfig),
      ~handler=None,
      ~contractRegister=None,
      ~chainId,
    ) {
    | Internal.Event({
        blockNumber,
        logIndex,
        orderPath,
        transactionIndex,
        payload,
        eventConfig: itemEventConfig,
      }) =>
      let instruction = payload->(Utils.magic: Internal.eventPayload => Envio.svmInstruction)
      Some({
        "blockNumber": blockNumber,
        // A slot orders by (transactionIndex, path); the pair
        // rides the item as (logIndex, orderPath).
        "logIndex": logIndex,
        "orderPath": orderPath,
        "transactionIndex": transactionIndex,
        // `block` is omitted here; it's materialised from the store at batch
        // prep, which this test doesn't run.
        "block": instruction.block,
        "args": instruction.args,
        "accounts": instruction.accounts,
        "usesItsEventConfig": itemEventConfig === (eventConfig :> Internal.eventConfig),
      })
    | _ => None
    }

    t.expect(item).toEqual(
      Some({
        "blockNumber": slot,
        "logIndex": 965,
        "orderPath": [1],
        "transactionIndex": 965,
        "block": None,
        "args": None,
        "accounts": None,
        "usesItsEventConfig": true,
      }),
    )
  })
})

describe("SvmHyperSyncSource api token", () => {
  Async.it(
    "Stops with the same actionable error as the EVM source when the token is missing",
    async t => {
      let scenario = Scenario.makeWithEnvironmentVariable(
        "ENVIO_API_TOKEN",
        None,
        () =>
          Scenario.make(
            ~configYaml=`
name: svm-without-token
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
`,
            ~schema=`
type SlotSeen {
  id: ID!
}
`,
            ~handlers=`
import { indexer } from "envio";

indexer.onSlot({ name: "seen" }, async ({ slot, context }) => {
  context.SlotSeen.set({ id: String(slot) });
});
`,
          ),
      )
      t.expect(await scenario->Scenario.startError).toEqual(
        Some(`An Envio API token is required for using HyperSync as a data-source.
Set the ENVIO_API_TOKEN environment variable in your .env file.
Learn more or get a free Envio API token at: https://envio.dev/app/api-tokens`),
      )
    },
  )
})
