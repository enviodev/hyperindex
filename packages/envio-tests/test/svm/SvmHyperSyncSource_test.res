open Vitest

// The registration inputs that cross the boundary once at construction, an
// instruction item, and the source's token check. A live page and a live range
// reaching reorgable slots are Rust tests in `sources/svm_hypersync`.

let metaplexProgramId = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
let chainId = 0->ChainId.fromInt

let slot = 417950033

let makeEventConfig = (
  ~selectedBlockFields: array<Internal.svmBlockField>=[],
  ~selectedTransactionFields: array<Internal.svmTransactionField>=[],
): Internal.svmInstructionEventConfig => {
  {
    name: "CreateMetadataAccountV3",
    contractName: "TokenMetadata",
    paramsRawEventSchema: %raw(`null`),
    simulateParamsSchema: %raw(`null`),
    programId: metaplexProgramId->SvmTypes.Pubkey.fromStringUnsafe,
    discriminator: Some("0x21"),
    fieldSelection: Internal.makeFieldSelection(
      ~blockFields=Utils.Set.fromArray(
        selectedBlockFields->(Utils.magic: array<Internal.svmBlockField> => array<string>),
      ),
      ~transactionFields=Utils.Set.fromArray(
        selectedTransactionFields->(
          Utils.magic: array<Internal.svmTransactionField> => array<string>
        ),
      ),
      ~blockMaskFn=Svm.eventBlockFieldMask,
      ~transactionMaskFn=Svm.eventTransactionFieldMask,
    ),
    accounts: [],
    args: JSON.Null,
    definedTypes: JSON.Null,
  }
}

let makeReg = (~eventConfig=makeEventConfig(), ~where=None, ~index=0) => {
  let reg = EventConfigBuilder.buildSvmOnEventRegistration(
    ~eventConfig,
    ~isWildcard=false,
    ~handler=None,
    ~contractRegister=None,
    ~where,
  )
  {...reg, Internal.index}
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
}

// The chain's address index.
let addressStore = TestAddresses.storeOf(
  ~contracts=[{name: "TokenMetadata", startBlock: None, dependsOnAddresses: true}],
  ~addresses=[
    {
      address: metaplexProgramId->Address.unsafeFromString,
      contractName: "TokenMetadata",
      registrationBlock: -1,
    },
  ],
  ~ecosystem=Svm,
)

let makeSource = (
  ~onEventRegistrations=[makeReg()],
  ~url="https://solana.hypersync.xyz",
  ~apiToken=IndexerEnv.read().envioApiToken,
) =>
  TestSources.hyperSync(
    ~url,
    ~ecosystem=Svm,
    ~apiToken,
    ~chainBuffer=TestChainBuffer.forChain(~ecosystem=Svm, ~onEventRegistrations, ~addressStore),
  )

describe("SvmEventItem", () => {
  it("builds an instruction item for its registration", t => {
    let reg = makeReg()
    let item = switch mockItem->SvmEventItem.toInternalItem(
      ~onEventRegistration=(reg :> Internal.onEventRegistration),
      ~chainId,
    ) {
    | Internal.Event({
        blockNumber,
        logIndex,
        orderPath,
        transactionIndex,
        payload,
        onEventRegistration,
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
        "usesSourceRegistration": onEventRegistration === (reg :> Internal.onEventRegistration),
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
        "usesSourceRegistration": true,
      }),
    )
  })
})

describe("ChainRegistrations.Svm", () => {
  // The whole registration set crosses the boundary once at construction,
  // grouped under the config instruction each registration was built from:
  // selections, field unions, decoders, and routing derive from it in Rust.
  it("groups registrations under their program and instruction", t => {
    let swap = makeEventConfig()
    let other = {...makeEventConfig(), name: "UpdateMetadataAccountV2", discriminator: Some("0x0f")}
    let programs = ChainRegistrations.Svm.fromOnEventRegistrations([
      makeReg(~eventConfig=swap, ~index=0),
      makeReg(~eventConfig=other, ~index=1),
      makeReg(~eventConfig=swap, ~index=2),
    ])
    let registration = index => {
      ChainRegistrations.Svm.index,
      isWildcard: false,
      startBlock: None,
      accountFilters: [],
      transactionFields: [],
      blockFields: [],
      accountActivityFields: [],
      logFields: [],
      instructionFields: [],
    }
    t.expect(programs).toEqual([
      {
        name: "TokenMetadata",
        programId: metaplexProgramId,
        instructions: [
          {
            name: "CreateMetadataAccountV3",
            discriminator: "0x21",
            registrations: [registration(0), registration(2)],
          },
          {
            name: "UpdateMetadataAccountV2",
            discriminator: "0x0f",
            registrations: [registration(1)],
          },
        ],
      },
    ])
  })

  it("stringifies schema pieces and field selections onto the inputs", t => {
    let eventConfig = makeEventConfig(
      ~selectedBlockFields=[Height, ParentHash],
      ~selectedTransactionFields=[Signature, TransactionIndex],
    )
    let eventConfig = {
      ...eventConfig,
      accounts: [Required("metadata"), Required("mint")],
      args: %raw(`[{"name": "amount", "type": "u64"}]`),
      fieldSelection: Internal.makeFieldSelection(
        ~blockFields=eventConfig.fieldSelection.blockFields,
        ~transactionFields=eventConfig.fieldSelection.transactionFields,
        ~instructionFields=Utils.Set.fromArray(["args", "accounts"]),
        ~blockMaskFn=Svm.eventBlockFieldMask,
        ~transactionMaskFn=Svm.eventTransactionFieldMask,
      ),
    }
    let where = Some(
      {"isInner": false, "accounts": {"mint": [metaplexProgramId]}}->(Utils.magic: 'a => JSON.t),
    )
    let program =
      ChainRegistrations.Svm.fromOnEventRegistrations([
        makeReg(~eventConfig, ~where),
      ])->Array.getUnsafe(0)
    let instruction = program.instructions->Array.getUnsafe(0)
    let input = instruction.registrations->Array.getUnsafe(0)
    t.expect({
      "accountFilters": input.accountFilters,
      "isInner": input.isInner,
      "transactionFields": input.transactionFields->Array.toSorted(String.compare),
      "blockFields": input.blockFields->Array.toSorted(String.compare),
      "instructionFields": input.instructionFields->Array.toSorted(String.compare),
      "argsJson": instruction.argsJson,
      "definedTypesJson": program.definedTypesJson,
    }).toEqual({
      "accountFilters": [[{ChainRegistrations.Svm.position: 1, values: [metaplexProgramId]}]],
      "isInner": Some(false),
      "transactionFields": ["signature", "transactionIndex"],
      "blockFields": ["height", "parentHash"],
      "instructionFields": ["accounts", "args"],
      "argsJson": Some(`[{"name":"amount","type":"u64"}]`),
      "definedTypesJson": None,
    })
  })
})

describe("SvmHyperSyncSource api token", () => {
  it("Throws the same actionable error as the EVM source when the token is missing", t => {
    t->toThrowErrorEqual(
      () => makeSource(~apiToken=None)->ignore,
      `An Envio API token is required for using HyperSync as a data-source.
Set the ENVIO_API_TOKEN environment variable in your .env file.
Learn more or get a free Envio API token at: https://envio.dev/app/api-tokens`,
    )
  })
})
