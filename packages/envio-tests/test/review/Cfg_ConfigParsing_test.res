open Vitest

// config.yaml shapes a user can reasonably write, each parsed the way a
// project's config is.

let parse = (~env=?, yaml) => InternalTestIndexer.fromUserApi(~env?, ~configYaml=yaml).config

let parseError = (~env=?, yaml) =>
  try {
    parse(~env?, yaml)->ignore
    "the parse succeeded"
  } catch {
  | JsExn(e) => e->JsExn.message->Option.getOr("an error with no message")
  }

let firstChain = (config: Config.t) => config.chainMap->ChainMap.values->Array.getUnsafe(0)

describe("config.yaml parsing", () => {
  // The `field_selection` example of the indexer-configuration skill
  // (packages/cli/templates/static/shared/.claude/skills/indexer-configuration/SKILL.md).
  it("accepts the field_selection example the indexer-configuration skill gives", t => {
    let config = parse(`
name: skill-field-selection
field_selection:
  transaction_fields: [hash, from]
  block_fields: [timestamp]
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
`)
    t.expect(config.name).toBe("skill-field-selection")
  })

  // The zkSync Era base token, the Polygon MATIC token and every precompile
  // have an address small enough for YAML to read the unquoted scalar as a
  // hex integer. config.yaml's JSON schema lists a number as a valid address.
  it("reads an unquoted address with leading zero bytes", t => {
    let config = parse(`
name: unquoted-low-address
contracts:
  - name: BaseToken
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 324
    start_block: 0
    contracts:
      - name: BaseToken
        address: 0x000000000000000000000000000000000000800A
`)
    t.expect((config->firstChain).contracts->Array.map(contract => contract.addresses)).toEqual([
      ["0x000000000000000000000000000000000000800A"->Address.unsafeFromString],
    ])
  })

  it("ignores an environment variable named in a YAML comment", t => {
    let config = parse(`
name: commented-out-variable
chains:
  - id: 1
    start_block: 0
    # rpc: \${ENVIO_RPC_URL}
`)
    t.expect(config.name).toBe("commented-out-variable")
  })

  // A mistake inside `rpc:` is answered with serde's untagged-enum message,
  // which names neither the key nor what it expected.
  it("names the rpc key a wrong value is under", t => {
    let message = parseError(`
name: rpc-for-typo
chains:
  - id: 1
    start_block: 0
    rpc:
      url: https://rpc.example.test
      for: Sync
`)
    t.expect(message->String.includes("untagged enum RpcSelection")).toBe(false)
  })

  it("reads a numeric rpc header value as the string it is sent as", t => {
    let message = parseError(
      ~env=dict{"ENVIO_RPC_KEY": "12345"},
      `
name: rpc-numeric-header
chains:
  - id: 1
    start_block: 0
    rpc:
      url: https://rpc.example.test
      for: fallback
      headers:
        X-Api-Key: \${ENVIO_RPC_KEY}
`,
    )
    t.expect(message).toBe("the parse succeeded")
  })

  // A chain contract that names a global contract keeps only `name`,
  // `address` and `start_block`: a `handler` or `abi_file_path` next to them is
  // dropped without a word.
  it("refuses a handler on a chain contract that references a global one", t => {
    let message = parseError(`
name: chain-contract-handler
contracts:
  - name: Token
    handler: src/Global.ts
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        handler: src/ChainOne.ts
        address: "0x1111111111111111111111111111111111111111"
`)
    t.expect(message->String.includes("handler")).toBe(true)
  })
})
