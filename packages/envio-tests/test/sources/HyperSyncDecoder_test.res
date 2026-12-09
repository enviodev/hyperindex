open Vitest

// What the decoder hands a handler is EventDecodingServed_test; these are the
// raw_events serialization of params of the shapes it decodes.

describe("EVM decoded params in raw events", () => {
  // Regression for https://github.com/enviodev/hyperindex/issues/1353
  // The native decoder returns an empty object `{}` for a zero-parameter event,
  // which the ecosystem's toRawEvent must serialize for the raw_events table
  // without crashing the batch write.
  it("toRawEvent serializes the empty params of a zero-parameter event", t => {
    let srcAddress =
      "0x00000000000000000000000000000000000000ab"->(Utils.magic: string => Address.t)
    let blockNumber = 5
    let logIndex = 3

    let payload = {
      "block": %raw(`{"number": 5, "timestamp": 9999, "hash": "0xblockhash", "gasUsed": 99n, "miner": "0xminer"}`),
      "transaction": %raw(`{"hash": "0xtxhash", "transactionIndex": 2}`),
      "params": %raw(`{}`),
      "logIndex": logIndex,
      "srcAddress": srcAddress,
      "chainId": 137,
      "contractName": "ERC20",
      "eventName": "EventWithoutFields",
    }->(Utils.magic: {..} => Internal.eventPayload)

    let eventItem = Internal.Event({
      onEventRegistration: (EventRegistration.evmOnEventRegistration(
        ~contractName="ERC20",
      ) :> Internal.onEventRegistration),
      chainId: 137->ChainId.fromInt,
      blockNumber,
      logIndex,
      transactionIndex: 0,
      payload,
    })->Internal.castUnsafeEventItem

    let ecosystem = Evm.make()
    t.expect(ecosystem.toRawEvent(eventItem)).toEqual({
      chain_id: 137->ChainId.fromInt,
      event_id: EventUtils.packEventIndex(~logIndex, ~blockNumber),
      event_name: "EventWithoutFields",
      contract_name: "ERC20",
      block_number: blockNumber,
      log_index: logIndex,
      src_address: srcAddress,
      block_hash: "0xblockhash",
      block_timestamp: 9999,
      block_fields: %raw(`{"gasUsed": "99", "miner": "0xminer"}`),
      transaction_fields: %raw(`{"hash": "0xtxhash", "transactionIndex": 2}`),
      params: %raw(`"null"`),
    })
  })

  it("paramsRawEventSchema serializes struct/tuple params", t => {
    let params: array<Internal.paramMeta> = [
      {name: "deployer", abiType: "address", indexed: true},
      {name: "vehicle", abiType: "address", indexed: false},
      {
        name: "params",
        abiType: "(address,address,address[],uint256,address)",
        indexed: false,
        components: [
          {name: "asset", abiType: "address", indexed: false},
          {name: "poolAddressesProvider", abiType: "address", indexed: false},
          {name: "forbiddenAddresses", abiType: "address[]", indexed: false},
          {name: "initialExpectedSupply", abiType: "uint256", indexed: false},
          {name: "registry", abiType: "address", indexed: false},
        ],
      },
    ]

    let decoded = {
      "deployer": "0x00000000000000000000000000000000000000aa",
      "vehicle": "0x0000000000000000000000000000000000000001",
      "params": {
        "asset": "0x0000000000000000000000000000000000000002",
        "poolAddressesProvider": "0x0000000000000000000000000000000000000003",
        "forbiddenAddresses": [
          "0x0000000000000000000000000000000000000004",
          "0x0000000000000000000000000000000000000005",
        ],
        "initialExpectedSupply": 1000n,
        "registry": "0x0000000000000000000000000000000000000006",
      },
    }->(Utils.magic: {..} => Internal.eventParams)

    t.expect(
      decoded->S.reverseConvertToJsonOrThrow(EventConfigBuilder.buildParamsSchema(params)),
    ).toEqual(
      %raw(`{
        "deployer": "0x00000000000000000000000000000000000000aa",
        "vehicle": "0x0000000000000000000000000000000000000001",
        "params": {
          "asset": "0x0000000000000000000000000000000000000002",
          "poolAddressesProvider": "0x0000000000000000000000000000000000000003",
          "forbiddenAddresses": ["0x0000000000000000000000000000000000000004", "0x0000000000000000000000000000000000000005"],
          "initialExpectedSupply": "1000",
          "registry": "0x0000000000000000000000000000000000000006"
        }
      }`),
    )
  })
})
