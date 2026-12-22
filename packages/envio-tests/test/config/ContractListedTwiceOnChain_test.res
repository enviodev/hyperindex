// A chain may list one contract in several entries: every entry's addresses are
// indexed, as if they stood in one.
let first = "0x1111111111111111111111111111111111111111"
let second = "0x2222222222222222222222222222222222222222"
let third = "0x3333333333333333333333333333333333333333"

let configYaml = (~firstStartBlock="", ~secondStartBlock="") =>
  `
name: contract-listed-twice
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 amount)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "${first}"${firstStartBlock}
      - name: Token
        address:
          - "${second}"
          - "${third}"${secondStartBlock}
`

let startAt5 = "\n        start_block: 5"

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=configYaml(~firstStartBlock=startAt5, ~secondStartBlock=startAt5),
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Seen.set({ id: event.srcAddress });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const transfer = (srcAddress: \`0x\${string}\`) =>
  ({ contract: "Token", event: "Transfer", srcAddress, block: { number: 6 }, params: { amount: 1n } }) as const;

describe("A contract listed in two entries on one chain", () => {
  it("indexes the addresses of both", async (t) => {
    const indexer = createTestIndexer();
    const addresses = indexer.chains[1].Token.addresses;
    const outcome = await indexer
      .process({
        chains: {
          1: {
            startBlock: 1,
            endBlock: 10,
            simulate: [transfer("${first}"), transfer("${second}"), transfer("${third}")],
          },
        },
      })
      .then(() => "succeeded", (error: Error) => error.message);
    t.expect({
      outcome,
      addresses,
      seen: (await indexer.Seen.getAll()).map((seen) => seen.id).toSorted(),
    }).toEqual({
      outcome: "succeeded",
      addresses: ["${first}", "${second}", "${third}"],
      seen: ["${first}", "${second}", "${third}"],
    });
  });
});
`,
)

Vitest.it("keeps the addresses of both on Fuel", t => {
  let firstId = `0x${"1"->String.repeat(64)}`
  let secondId = `0x${"2"->String.repeat(64)}`
  let {config} = InternalTestIndexer.fromUserApi(
    ~files=dict{"abis/greeter-abi.json": FuelAbiFixtures.greeter},
    ~configYaml=`
name: fuel-contract-listed-twice
ecosystem: fuel
chains:
  - id: 0
    start_block: 0
    contracts:
      - name: Greeter
        address: ${firstId}
        abi_file_path: abis/greeter-abi.json
        events:
          - name: Mint
      - name: Greeter
        address: ${secondId}
`,
  )
  t.expect(
    (config.chainMap->ChainMap.values->Array.getUnsafe(0)).contracts->Array.map(contract => (
      contract.name,
      contract.addresses,
    )),
  ).toEqual([("Greeter", [firstId, secondId]->(Utils.magic: array<string> => array<Address.t>))])
})

// A contract has one start block per chain, so two can't both be kept.
Vitest.it("rejects entries that disagree on start_block", t => {
  let message = try {
    InternalTestIndexer.fromUserApi(~configYaml=configYaml(~secondStartBlock=startAt5))->ignore
    "the parse to fail, but it succeeded"
  } catch {
  | JsExn(e) => e->JsExn.message->Option.getOr("an error with a message")
  }
  t.expect(message).toBe(
    "Contract \"Token\" is listed more than once on chain 1 with different start blocks: none and 5. A contract has one start block per chain, so give every entry the same start_block in config.yaml.",
  )
})
