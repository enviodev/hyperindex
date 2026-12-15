open Vitest

let sourcePk = "So11111111111111111111111111111111111111112"
let destPk = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"

let configYaml = `
name: svm-where
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Swapper
    program_id: 675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8
    instructions:
      - name: swap
        discriminator: "0x09"
        args:
          - { name: amountIn, type: u64 }
        accounts:
          - source
          - destination
`

let parsed = InternalTestIndexer.fromUserApi(
  ~schema=ApiTypesFixtures.schema,
  ~registerHandlers=true,
  ~configYaml,
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction({ program: "Swapper", instruction: "swap" }, async () => {});

indexer.onInstruction(
  {
    program: "Swapper",
    instruction: "swap",
    where: {
      isInner: false,
      accounts: { source: "${sourcePk}", destination: ["${destPk}", "${sourcePk}"] },
    },
  },
  async () => {},
);

indexer.onInstruction(
  {
    program: "Swapper",
    instruction: "swap",
    where: { accounts: [{ source: ["${sourcePk}"] }, { destination: ["${destPk}"] }] },
  },
  async () => {},
);

indexer.onInstruction(
  {
    program: "Swapper",
    instruction: "swap",
    where: { isInner: true, block: { slot: { _gte: 250000000 } } },
  },
  async () => {},
);

indexer.onInstruction(
  {
    program: "Swapper",
    instruction: "swap",
    where: { accounts: [{}, { source: ["${sourcePk}"] }] },
  },
  async () => {},
);
`,
)

let chainId = "7565164"

// `block.slot._gte` is read in JavaScript; the account filters resolve in
// Rust (`indexer::registration`).
let startBlockOf = index => {
  let registration: Internal.onEventRegistration = (
    parsed.registrations().byChainId
    ->Utils.Dict.dangerouslyGetNonOption(chainId)
    ->Option.getOrThrow
  ).onEventRegistrations->Array.getUnsafe(index)
  registration.startBlock
}

describe("SVM onInstruction where", () => {
  it("promotes block.slot._gte to the registration start block, else keeps none", t => {
    t.expect([0, 1, 2, 3, 4]->Array.map(startBlockOf)).toEqual([
      None,
      None,
      None,
      Some(250000000),
      None,
    ])
  })
})
