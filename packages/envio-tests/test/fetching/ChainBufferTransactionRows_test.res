open Vitest

let alice = "0x1111111111111111111111111111111111111111"

let transactionRow = (~blockNumber, ~transactionIndex) =>
  dict{
    "blockNumber": JSON.String(`0x${blockNumber->Int.toString(~radix=16)}`),
    "transactionIndex": JSON.String(`0x${transactionIndex->Int.toString(~radix=16)}`),
    "hash": JSON.String(SimulateItems.defaultTransactionHash(~blockNumber, ~transactionIndex)),
    "from": JSON.String(alice),
  }

let onTransactionRegistration: Internal.onTransactionRegistration = {
  index: 0,
  name: "sends",
  chainId: 1->ChainId.fromInt,
  filter: {from: [alice]},
  transactionFieldMask: 0.,
  blockFieldMask: 0.,
  handler: _ => Promise.resolve(),
}

// The rows a merge reports kept price the next queries. A page bringing
// transactions the buffer already runs handlers on keeps none of them again,
// while one completing a row a log joined does keep it.
let keptAcrossMerges = () => {
  let buffer = ChainBuffer.makeForChain(
    ~ecosystem=Evm,
    ~onEventRegistrations=[],
    ~onBlockRegistrations=[],
    ~onTransactionRegistrations=[onTransactionRegistration],
    ~chainStartBlock=0,
    ~shouldChecksum=false,
    ~addressStore=TestAddresses.storeOf(~contracts=[], ~addresses=[]),
  )
  let merge = transactions =>
    (
      buffer->ChainBuffer.mergePage(
        BufferPage.fromEvmJs(~transactions, ~blocks=[]),
        ~reorgThreshold=0,
        ~reportOnly=false,
      )
    ).rowsKept
  let joinedOnly = dict{
    "blockNumber": JSON.String("0x7"),
    "transactionIndex": JSON.String("0x0"),
    "hash": JSON.String("0x" ++ String.repeat("ab", 32)),
  }
  [
    merge([transactionRow(~blockNumber=5, ~transactionIndex=0)]),
    merge([transactionRow(~blockNumber=5, ~transactionIndex=0)]),
    merge([joinedOnly]),
    merge([transactionRow(~blockNumber=7, ~transactionIndex=0)]),
  ]
}

describe("A chain buffer's transaction rows", () => {
  it("are kept once however many pages bring them", t => {
    t.expect(keptAcrossMerges()).toEqual([1, 0, 0, 1])
  })
})
