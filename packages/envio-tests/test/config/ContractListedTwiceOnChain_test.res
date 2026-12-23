open Vitest

// A chain lists a contract once, with all its addresses: of two entries only
// the last one's addresses used to be indexed.
let parseError = (~files=?, configYaml) =>
  try {
    InternalTestIndexer.fromUserApi(~files?, ~configYaml)->ignore
    "the parse to fail, but it succeeded"
  } catch {
  | JsExn(e) => e->JsExn.message->Option.getOr("an error with a message")
  }

describe("A contract listed twice on one chain", () => {
  it("is refused on EVM", t =>
    t.expect(
      parseError(`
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
        address: "0x1111111111111111111111111111111111111111"
      - name: token
        address: "0x2222222222222222222222222222222222222222"
`),
    ).toBe(
      "Contract token is listed more than once on chain 1. Keep one entry in config.yaml and list all its addresses there: `address: [<first>, <second>]`.",
    )
  )

  it("is refused on Fuel", t =>
    t.expect(
      parseError(
        ~files=dict{"abis/greeter-abi.json": FuelAbiFixtures.greeter},
        `
name: fuel-contract-listed-twice
ecosystem: fuel
chains:
  - id: 0
    start_block: 0
    contracts:
      - name: Greeter
        address: 0x${"1"->String.repeat(64)}
        abi_file_path: abis/greeter-abi.json
        events:
          - name: Mint
      - name: Greeter
        address: 0x${"2"->String.repeat(64)}
`,
      ),
    ).toBe(
      "Contract Greeter is listed more than once on chain 0. Keep one entry in config.yaml and list all its addresses there: `address: [<first>, <second>]`.",
    )
  )
})
