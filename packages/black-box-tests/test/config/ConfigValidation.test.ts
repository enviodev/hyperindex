import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { rejectedConfig, runCodegen } from "../../src/runProject.ts";

// Codegen reads a schema for every project, so a case about config.yaml alone
// gets one entity.
const oneEntitySchema = "type Placeholder { id: ID! }\n";

// Codegen names the file it was reading when schema.graphql fails to parse.
const schemaParseError = (message: string) => `Parsing schema file for config: ${message}`;

type Case = {
  name: string;
  config: string;
  schema?: string;
  files?: Record<string, string>;
  message: string;
};

const codegen = ({ config, schema = oneEntitySchema, files = {} }: Omit<Case, "name" | "message">) =>
  runCodegen({ "config.yaml": config, "schema.graphql": schema, ...files });

const itRejects = (cases: Case[]) => {
  for (const { name, message, ...project } of cases) {
    it(name, async () => {
      expect(await codegen(project)).toEqual(rejectedConfig(message));
    });
  }
};

describe("contract addresses", () => {
  const addressConfig = (addressFormat: string, address: string) => `
name: address-config
address_format: ${addressFormat}
contracts:
  - name: ERC20
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: ERC20
        address: "${address}"
`;

  itRejects(
    ["checksum", "lowercase"].flatMap((addressFormat) =>
      [
        "0xfoo",
        "0Xa2f6e6029638ccb484a2ccb6414499ad3e825cac",
        "a2f6e6029638ccb484a2ccb6414499ad3e825cac",
      ].map((address) => ({
        name: `rejects ${address} with address_format: ${addressFormat}`,
        config: addressConfig(addressFormat, address),
        message: `Contract "ERC20" on chain 1 has invalid address "${address}". Expected a 20-byte hex string starting with 0x.`,
      })),
    ),
  );

  itRejects([
    {
      name: "rejects a contract named like an Object prototype key",
      config: `
name: proto-contract
contracts:
  - name: __proto__
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: __proto__
        address: "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"
`,
      message:
        'The config contains reserved words for contract names: "__proto__". They are used for the generated code and must be valid identifiers, containing only alphanumeric characters and underscores.',
    },
    {
      name: "rejects an address listed twice for one contract",
      config: `
name: duplicate-address
contracts:
  - name: AaveToken
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: AaveToken
        address:
          - "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"
          - "0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9"
`,
      message:
        "Address 0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9 is listed multiple times for the contract AaveToken on chain 1. Please remove the duplicate from your config.",
    },
  ]);
});

describe("ClickHouse entity options", () => {
  const clickhouseDefaultConfig = (name: string) => `
name: ${name}
storage:
  postgres:
    default: true
  clickhouse:
    default: true
chains:
  - id: 1
    start_block: 0
`;

  itRejects([
    {
      name: "rejects a precision outside 1 to 1000 on an entity stored only in clickhouse",
      schema: `
type Transfer @storage(clickhouse: true) {
  id: ID!
  amount: BigInt! @config(precision: 2000)
}
`,
      config: clickhouseDefaultConfig("clickhouse-only-precision"),
      message:
        schemaParseError(
          "schema.graphql:4:3: Failed parsing field amount on entity Transfer: `@config` precision must be an integer from 1 to 1000, got 2000. For an unbounded value, leave out `@config`.",
        ),
    },
    {
      name: "rejects a skipping index granularity past what a JavaScript int32 holds",
      schema: `
type Transfer @storage(clickhouse: {
  skippingIndexes: [{ name: "idx_amount", expr: "amount", type: "minmax", granularity: 2147483648 }]
}) {
  id: ID!
  amount: BigInt!
}
`,
      config: clickhouseDefaultConfig("clickhouse-granularity"),
      message:
        schemaParseError(
          'schema.graphql:2:15: Invalid @storage directive on `Transfer`. `clickhouse.skippingIndexes` entry field `granularity` must be an integer from 1 to 2147483647, e.g. clickhouse: {skippingIndexes: [{name: "idx_from", expr: "fromAddress", type: "bloom_filter(0.01)", granularity: 4}]}.',
        ),
    },
  ]);
});

describe("config YAML interpolation errors", () => {
  itRejects([
    {
      name: "reports missing environment variables",
      config: `
name: missing-env
chains:
  - id: 1
    rpc:
      url: \${MISSING_RPC_URL}
      for: sync
    start_block: 0
`,
      message:
        "Failed to interpolate variables into your config file. Environment variables are not present: MISSING_RPC_URL",
    },
    {
      name: "reports invalid variable expressions",
      config: `
name: invalid-env
chains:
  - id: 1
    rpc:
      url: \${My RPC URL}
      for: sync
    start_block: 0
`,
      message:
        'Failed to interpolate variables into your config file. Invalid environment variables are present: "My RPC URL"',
    },
    {
      name: "reports unbalanced nested defaults",
      config: `
name: invalid-env
chains:
  - id: 1
    rpc:
      url: \${MISSING:-\${FALLBACK}
      for: sync
    start_block: 0
`,
      message:
        "Failed to interpolate variables into your config file. Unbalanced '${' expression: ${MISSING:-${FALLBACK}\n      for: sync\n    start_block: 0\n",
    },
  ]);
});

describe("human config YAML errors", () => {
  itRejects([
    {
      name: "rejects malformed YAML",
      config: "name: [unterminated\n",
      message:
        'Failed to deserialize config. The config.yaml file is either not a valid yaml or the "ecosystem" field is not a string.: did not find expected \',\' or \']\' at line 2 column 1, while parsing a flow sequence at line 1 column 7',
    },
    {
      name: "rejects a non-string ecosystem",
      config: `
name: wrong-ecosystem-type
ecosystem: {}
chains: []
`,
      message:
        'Failed to deserialize config. The config.yaml file is either not a valid yaml or the "ecosystem" field is not a string.: ecosystem: invalid type: map, expected a string at line 3 column 12',
    },
    {
      name: "rejects an unsupported ecosystem",
      config: `
name: unsupported
ecosystem: cosmos
chains: []
`,
      message: 'Failed to deserialize config. The ecosystem "cosmos" is not supported.',
    },
    {
      name: "rejects unknown storage backends",
      config: `
name: unknown-storage
storage:
  postgres: true
  bigquery: true
chains:
  - id: 1
    start_block: 0
`,
      message:
        "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: unknown field `bigquery`, expected `postgres` or `clickhouse` at line 2 column 1",
    },
    {
      name: "rejects unknown storage options",
      config: `
name: typo
storage:
  postgres: true
  clickhouse:
    defautl: true
chains:
  - id: 1
    start_block: 0
`,
      message:
        "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: unknown field `defautl`, expected `default` or `column_name_format` at line 2 column 1",
    },
    {
      name: "rejects invalid column name formats",
      config: `
name: invalid-column-format
storage:
  postgres:
    column_name_format: kebab-case
chains:
  - id: 1
    start_block: 0
`,
      message:
        "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: unknown variant `kebab-case`, expected `original` or `snake_case` at line 2 column 1",
    },
    {
      name: "rejects a storage backend with the wrong value shape",
      config: `
name: invalid-storage-shape
storage:
  clickhouse: enabled
chains:
  - id: 1
    start_block: 0
`,
      message:
        'Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: invalid type: string "enabled", expected a boolean or an options object like `{default: true}` at line 2 column 1',
    },
    {
      name: "rejects numeric separators instead of silently treating them as numbers",
      config: `
name: numeric-separator
chains:
  - id: 1
    start_block: 1_000
`,
      message:
        'Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: chains[0].start_block: invalid value: string "1_000", expected u64 or the string "latest" at line 5 column 18',
    },
    {
      name: "rejects unknown SVM program fields",
      config: `
name: unknown-svm-field
ecosystem: svm
chains:
  - id: solana
    start_slot: 1
programs:
  - name: Program
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    bogus_extra: true
    instructions: []
`,
      message:
        "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: programs[0]: unknown field `bogus_extra`, expected one of `name`, `program_id`, `idl`, `instructions` at line 10 column 5",
    },
    {
      // SVM registers handlers from the `handlers` directory alone.
      name: "rejects a per-program handler path on SVM",
      config: `
name: svm-program-handler
ecosystem: svm
chains:
  - id: solana
    start_slot: 1
programs:
  - name: Program
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    handler: ./src/Handlers.ts
    instructions: []
`,
      message:
        "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: programs[0]: unknown field `handler`, expected one of `name`, `program_id`, `idl`, `instructions` at line 10 column 5",
    },
  ]);
});

describe("system config validation errors", () => {
  const duplicateContractNamesMessage =
    "Duplicate contract names detected. All contract names must be unique across all networks, and are case-insensitive. For multichain indexing, consider using a global contract definition. More information is available at: https://docs.envio.dev/docs/HyperIndex/multichain-indexing";
  const fuelFiles = {
    "abis/greeter-abi.json": fs.readFileSync(new URL("abis/greeter-abi.json", import.meta.url), "utf8"),
  };

  itRejects([
    {
      // https://github.com/enviodev/hyperindex/issues/1894
      name: "rejects Fuel chain contracts whose names differ only in case",
      files: fuelFiles,
      config: `
name: fuel-case
ecosystem: fuel
chains:
  - id: 0
    start_block: 0
    contracts:
      - name: Greeter
        address: 0xb9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b
        abi_file_path: abis/greeter-abi.json
        events:
          - name: NewGreeting
      - name: greeter
        address: 0xa9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b
        abi_file_path: abis/greeter-abi.json
        events:
          - name: ClearGreeting
`,
      message: duplicateContractNamesMessage,
    },
    {
      // https://github.com/enviodev/hyperindex/issues/1894
      name: "rejects a Fuel global contract and a chain contract whose names differ only in case",
      files: fuelFiles,
      config: `
name: fuel-case
ecosystem: fuel
contracts:
  - name: Greeter
    abi_file_path: abis/greeter-abi.json
    events:
      - name: NewGreeting
chains:
  - id: 0
    start_block: 0
    contracts:
      - name: Greeter
        address: 0xb9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b
      - name: greeter
        address: 0xa9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b
        abi_file_path: abis/greeter-abi.json
        events:
          - name: ClearGreeting
`,
      message: duplicateContractNamesMessage,
    },
    {
      name: "rejects two differently-named events that share a dispatch signature",
      config: `
name: duplicate-event
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Transfer(address indexed from, address indexed to, uint256 value)
        name: Transfer2
chains:
  - id: 1
    start_block: 0
`,
      message: `Failed parsing globally defined contract: Contract Token has two events the indexer can't tell apart: "Transfer" and "Transfer2". They match the same on-chain data, so the indexer can't decide which one a log belongs to. Please remove one of them.`,
    },
    {
      name: "rejects a byte-identical duplicate event, pointing at removal",
      config: `
name: duplicate-event
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
`,
      message: `Failed parsing globally defined contract: Contract Token defines the event "Transfer" more than once. Please remove the duplicate.`,
    },
    {
      name: "rejects two events with the same name but different signatures, suggesting the name alias",
      config: `
name: overloaded-event
contracts:
  - name: Token
    events:
      - event: Transfer(address from)
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
`,
      message: `Failed parsing globally defined contract: Contract Token has two events named "Transfer". Give one of them a unique name with the "name" field so the generated code and the indexer's routing can tell them apart.`,
    },
    {
      name: "rejects an anonymous event without indexed params",
      config: `
name: anonymous-event
contracts:
  - name: Vat
    events:
      - event: LogNote(bytes4 sig, uint256 wad) anonymous
chains:
  - id: 1
    start_block: 0
`,
      message: `Failed parsing globally defined contract: Contract Vat has the anonymous event "LogNote" with no indexed parameters. An anonymous event's logs are selected by its first indexed parameter, which takes the place of the signature topic, so it needs at least one.`,
    },
    {
      name: "rejects an anonymous event with more indexed params than a log has topics",
      config: `
name: anonymous-event
contracts:
  - name: Vat
    events:
      - event: LogNote(bytes4 indexed a, bytes4 indexed b, bytes4 indexed c, bytes4 indexed d, bytes4 indexed e) anonymous
chains:
  - id: 1
    start_block: 0
`,
      message: `Failed parsing globally defined contract: Contract Vat has the anonymous event "LogNote" with 5 indexed parameters, but a log holds at most 4 topics.`,
    },
    {
      name: "rejects a non-anonymous event with four indexed params",
      config: `
name: too-many-indexed
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 indexed value, uint256 indexed nonce)
chains:
  - id: 1
    start_block: 0
`,
      message: `Failed parsing globally defined contract: Contract Token has the event "Transfer" with 4 indexed parameters, but a log holds at most 4 topics and the first is the event signature, so an event can index at most 3. Mark it anonymous if it is declared anonymous in Solidity.`,
    },
    {
      name: "rejects two anonymous events with the same name but different signatures, suggesting the name alias",
      config: `
name: overloaded-anonymous-event
contracts:
  - name: Vat
    events:
      - event: LogNote(bytes4 indexed sig, uint256 wad) anonymous
      - event: LogNote(bytes4 indexed sig, address indexed guy) anonymous
chains:
  - id: 1
    start_block: 0
`,
      message: `Failed parsing globally defined contract: Contract Vat has two events named "LogNote". Give one of them a unique name with the "name" field so the generated code and the indexer's routing can tell them apart.`,
    },
    {
      name: "preserves the root cause from nested Rust error contexts",
      config: `
name: missing-abi
contracts:
  - name: Token
    events:
      - event: Transfer
chains:
  - id: 1
    start_block: 0
`,
      message:
        "Failed parsing abi types for events in global contract Token: No abi file provided for event Transfer",
    },
    {
      name: "rejects invalid Solidity types in inline event signatures",
      config: `
name: invalid-event-type
contracts:
  - name: Token
    events:
      - event: MyEvent(uint69 value)
chains:
  - id: 1
    start_block: 0
`,
      message:
        "Failed parsing abi types for events in global contract Token: Failed to parse ABI type 'uint69' for event parameter 'value': Failed to parse leaf ABI type 'uint69': invalid size for type: uint69: invalid size for type: uint69",
    },
    {
      name: "rejects disabling Postgres",
      config: `
name: clickhouse-without-postgres
storage:
  postgres: false
  clickhouse: true
chains:
  - id: 1
    start_block: 0
`,
      message:
        "Postgres can't be disabled: it keeps the indexer's own state. To keep the entities in ClickHouse alone, set `clickhouse: {default: true}` in the `storage` config.",
    },
    {
      name: "rejects end_block before start_block",
      config: `
name: invalid-block-range
chains:
  - id: 1
    start_block: 20
    end_block: 10
`,
      message:
        "The config has an end_block smaller than start_block for chain 1. end_block must be greater than or equal to start_block.",
    },
    {
      name: "rejects two historical sync sources",
      config: `
name: duplicate-sync-source
chains:
  - id: 1
    hypersync_config:
      url: https://eth.hypersync.xyz
    rpc:
      url: https://eth.example.test
      for: sync
    start_block: 0
`,
      message:
        "Cannot define both hypersync_config and rpc as a data-source for historical sync at the same time, please choose only one option or set RPC to be a fallback. Read more in our docs https://docs.envio.dev/docs/configuration-file",
    },
    {
      name: "rejects RPC URLs with a non-HTTP protocol",
      config: `
name: invalid-rpc-url
chains:
  - id: 999999
    rpc:
      url: ftp://rpc.example.test
      for: sync
    start_block: 0
`,
      message:
        'The RPC url "ftp://rpc.example.test" is incorrect format. The RPC url needs to start with either http:// or https://',
    },
    {
      name: "rejects WebSocket URLs with a non-WebSocket protocol",
      config: `
name: invalid-websocket-url
chains:
  - id: 999999
    rpc:
      url: https://rpc.example.test
      ws: https://rpc.example.test/ws
      for: sync
    start_block: 0
`,
      message:
        'The WebSocket URL "https://rpc.example.test/ws" is in incorrect format. Expected wss:// or ws:// protocol.',
    },
    {
      name: "rejects HyperSync URLs with a non-HTTP protocol",
      config: `
name: invalid-hypersync-url
chains:
  - id: 999999
    hypersync_config:
      url: ftp://hypersync.example.test
    start_block: 0
`,
      message:
        'The HyperSync URL "ftp://hypersync.example.test" is in incorrect format. The URL needs to start with either http:// or https://',
    },
    {
      name: "rejects unknown chains without an explicit sync source",
      config: `
name: missing-evm-source
chains:
  - id: 999999
    start_block: 0
`,
      message:
        "Failed to automatically find HyperSync endpoint for the chain 999999. If the chain is supported by HyperSync, provide the endpoint manually:\n\nchains:\n  - id: 999999\n    hypersync_config:\n      url: https://999999.hypersync.xyz\n\nOr use an RPC endpoint for historical sync:\n\nchains:\n  - id: 999999\n    rpc:\n      url: https://your-rpc-endpoint\n      for: sync\n\nRead more: https://docs.envio.dev/docs/HyperIndex/config-schema-reference#def-hypersyncconfig",
    },
    {
      name: "rejects duplicate transaction field selections",
      config: `
name: duplicate-transaction-fields
field_selection:
  transaction_fields: [hash, hash]
chains:
  - id: 1
    start_block: 0
`,
      message: "transaction_fields selection contains the following duplicates: hash",
    },
    {
      name: "rejects duplicate block field selections",
      config: `
name: duplicate-block-fields
field_selection:
  block_fields: [parentHash, parentHash]
chains:
  - id: 1
    start_block: 0
`,
      message: "block_fields selection contains the following duplicates: parentHash",
    },
    {
      name: "rejects duplicate contract names case-insensitively",
      config: `
name: duplicate-contracts
contracts:
  - name: Token
    events:
      - event: Transfer()
  - name: token
    events:
      - event: Approval()
chains:
  - id: 1
    start_block: 0
`,
      message: duplicateContractNamesMessage,
    },
    {
      name: "rejects local contract references without a global definition",
      config: `
name: missing-global-contract
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Missing
        address: "0x0000000000000000000000000000000000000001"
`,
      message:
        "Failed to parse contract 'Missing' for the network '1'. If you use a global contract definition, please verify that the name reference is correct.",
    },
    {
      name: "rejects duplicate chain ids",
      config: `
name: duplicate-chain-id
chains:
  - id: 1
    start_block: 0
  - id: 1
    start_block: 100
`,
      message:
        "Chain 1 appears twice under `chains` in config.yaml (items 1 and 2). Each chain can be listed only once: keep one of the two items and move anything only the other one configures, such as its contracts, into it.",
    },
    {
      name: "rejects unsupported Fuel network ids without an explicit endpoint",
      config: `
name: unsupported-fuel-network
ecosystem: fuel
chains:
  - id: 42
    start_block: 0
`,
      message: "Fuel network id 42 is not supported",
    },
    {
      name: "rejects contract names that are invalid identifiers",
      config: `
name: invalid-contract-name
contracts:
  - name: Has-Hyphen
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 0
`,
      message:
        'The config contains invalid characters for contract names: "Has-Hyphen". They are used for the generated code and must be valid identifiers, containing only alphanumeric characters and underscores.',
    },
    {
      name: "rejects reserved contract names",
      config: `
name: reserved-contract-name
contracts:
  - name: constructor
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 0
`,
      message:
        'The config contains reserved words for contract names: "constructor". They are used for the generated code and must be valid identifiers, containing only alphanumeric characters and underscores.',
    },
  ]);
});

describe("SVM config validation errors", () => {
  const prefix = `
name: svm-validation
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
`;

  // One `swap` instruction of one program, with the body under test.
  const instruction = (body: string) =>
    prefix +
    `        - name: Program
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions:
            - name: swap
              discriminator: "0x09"` +
    body +
    "\n";

  itRejects([
    {
      name: "rejects invalid program ids",
      config:
        prefix +
        `
        - name: Program
          program_id: not_a_pubkey
          instructions: []
`,
      message:
        'Program "Program" has an invalid program_id "not_a_pubkey": must be a base58-encoded 32-byte Solana pubkey',
    },
    {
      name: "rejects base58 program ids that do not decode to 32 bytes",
      config:
        prefix +
        `
        - name: Program
          program_id: 111111111111111111111111111111111
          instructions: []
`,
      message:
        'Program "Program" has an invalid program_id "111111111111111111111111111111111": must be a base58-encoded 32-byte Solana pubkey',
    },
    {
      name: "rejects duplicate instruction names",
      config:
        prefix +
        `
        - name: Program
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions:
            - {name: Transfer, discriminator: "0x0f"}
            - {name: Transfer, discriminator: "0x21"}
`,
      message: 'Program "Program" declares the instruction "Transfer" more than once',
    },
    {
      name: "rejects a discriminator that does not carry the 0x prefix",
      config:
        prefix +
        `
        - name: Program
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions:
            - {name: Transfer, discriminator: "21"}
`,
      message:
        'instruction "Transfer" in program "Program": discriminator "21" must be written as 0x-prefixed hex. Write "0x" to match every instruction of the program',
    },
    {
      name: "rejects a discriminator with a partial byte",
      config:
        prefix +
        `
        - name: Program
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions:
            - {name: Transfer, discriminator: "0x012"}
`,
      message:
        'instruction "Transfer" in program "Program": discriminator "0x012" must be a whole number of bytes (an even count of hex digits after the `0x` prefix), got 3 digits. Write "0x" to match every instruction of the program.',
    },
    {
      name: "rejects a program name that is not an identifier",
      config:
        prefix +
        `
        - name: my-program
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions: []
`,
      message:
        "a program name must be an identifier: letters, digits and underscores only, not starting with a digit, got 'my-program'",
    },
    {
      name: "rejects an instruction name that is not an identifier",
      config:
        prefix +
        `
        - name: Program
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions:
            - {name: "transfer!", discriminator: "0x0f"}
`,
      message:
        "Program 'Program': an instruction name must be an identifier: letters, digits and underscores only, not starting with a digit, got 'transfer!'",
    },
    {
      name: "rejects `defined`, which has no registry to resolve against",
      config: instruction(`
              accounts: []
              args:
                - {name: side, type: {defined: Side}}`),
      message:
        "Program 'Program', instruction 'swap': args.side: 'defined' is not supported in config.yaml: declare the type inline with 'struct' or 'enum', or take the instruction from an 'idl'",
    },
    {
      name: "rejects `defined` nested inside a composite",
      config: instruction(`
              accounts: []
              args:
                - {name: sides, type: {vec: {option: {defined: Side}}}}`),
      message:
        "Program 'Program', instruction 'swap': args.sides.vec.option: 'defined' is not supported in config.yaml: declare the type inline with 'struct' or 'enum', or take the instruction from an 'idl'",
    },
    {
      name: "rejects a nested option, which decodes ambiguously",
      config: instruction(`
              accounts: []
              args:
                - {name: maybe, type: {option: {option: u64}}}`),
      message:
        "Program 'Program', instruction 'swap': args.maybe.option: a nested 'option' is not supported: Borsh tags each level with one byte, so Some(None) and None would decode the same",
    },
    {
      name: "rejects duplicate arg names",
      config: instruction(`
              accounts: []
              args:
                - {name: amount, type: u64}
                - {name: amount, type: string}`),
      message: "Program 'Program', instruction 'swap': args: 'amount' is declared more than once",
    },
    {
      name: "rejects duplicate field names inside a struct",
      config: instruction(`
              accounts: []
              args:
                - {name: pair, type: {struct: [{name: a, type: u64}, {name: a, type: u64}]}}`),
      message: "Program 'Program', instruction 'swap': args.pair.struct: 'a' is declared more than once",
    },
    {
      name: "rejects an arg name that is not an identifier",
      config: instruction(`
              accounts: []
              args:
                - {name: "a-b", type: u64}`),
      message:
        "Program 'Program', instruction 'swap': args: an arg name must be an identifier: letters, digits and underscores only, not starting with a digit, got 'a-b'",
    },
    {
      name: "rejects an empty arg name",
      config: instruction(`
              accounts: []
              args:
                - {name: "", type: u64}`),
      message:
        "Program 'Program', instruction 'swap': args: an arg name must be an identifier: letters, digits and underscores only, not starting with a digit, got ''",
    },
    {
      name: "rejects an empty enum, which no tag can select",
      config: instruction(`
              accounts: []
              args:
                - {name: side, type: {enum: []}}`),
      message: "Program 'Program', instruction 'swap': args.side.enum: an enum needs at least one variant",
    },
    {
      name: "rejects duplicate enum variant names",
      config: instruction(`
              accounts: []
              args:
                - {name: side, type: {enum: [{name: Bid}, {name: Bid}]}}`),
      message: "Program 'Program', instruction 'swap': args.side.enum: 'Bid' is declared more than once",
    },
    {
      name: "rejects an enum variant name that is not an identifier",
      config: instruction(`
              accounts: []
              args:
                - {name: side, type: {enum: [{name: "Bid/Ask"}]}}`),
      message:
        "Program 'Program', instruction 'swap': args.side.enum: a variant name must be an identifier: letters, digits and underscores only, not starting with a digit, got 'Bid/Ask'",
    },
    {
      name: "rejects more enum variants than a one-byte tag can address",
      config: instruction(
        `
              accounts: []
              args:
                - {name: side, type: {enum: [` +
          Array.from({ length: 257 }, (_, i) => `{name: V${i}}`).join(", ") +
          `]}}`,
      ),
      message:
        "Program 'Program', instruction 'swap': args.side.enum: 257 variants is more than the 256 a one-byte Borsh tag can address",
    },
    {
      name: "rejects an array longer than the decoder will preallocate",
      config: instruction(`
              accounts: []
              args:
                - {name: big, type: {array: [u64, 65537]}}`),
      message:
        "Program 'Program', instruction 'swap': args.big.array: 65537 elements is more than the 65536 an array may declare",
    },
    {
      name: "names the primitive it could not read",
      config: instruction(`
              accounts: []
              args:
                - {name: amount, type: u46}`),
      message:
        "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: programs[0].instructions[0].args[0].type: unknown type 'u46', expected one of bool, u8, u16, u32, u64, u128, i8, i16, i32, i64, i128, f32, f64, string, bytes, pubkey, publicKey, or a composite such as {vec: u8}, {option: pubkey}, {array: [u8, 32]}, {struct: [...]}, {enum: [...]} at line 15 column 40",
    },
    {
      name: "names the composite it could not read",
      config: instruction(`
              accounts: []
              args:
                - {name: amount, type: {set: u64}}`),
      message:
        "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: programs[0].instructions[0].args[0].type: unknown composite type 'set', expected one of option, vec, array, struct, enum at line 15 column 40",
    },
    {
      name: "rejects duplicate program names",
      config: `
name: duplicate-programs
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
  - id: solana-devnet
    start_slot: 0
programs:
  - name: Shared
    program_id:
      solana: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
      solana-devnet: _
    instructions: []
  - name: shared
    program_id:
      solana: _
      solana-devnet: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    instructions: []
`,
      message: "Duplicate program names detected. All program names must be unique and are case-insensitive.",
    },
    {
      name: "requires an explicit HyperSync URL for an unknown SVM cluster id",
      config: `
name: unknown-svm-cluster
ecosystem: svm
chains:
  - id: 42
    start_slot: 0
programs:
  - name: Program
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    instructions: []
`,
      message:
        "Chain 42 has no default HyperSync endpoint. Set `hypersync_config.url` explicitly, or use the `solana` / `solana-devnet` chain id.",
    },
  ]);
});

describe("schema validation errors", () => {
  const baseConfig = `
name: schema-validation
chains:
  - id: 1
    start_block: 0
`;

  itRejects(
    [
      {
        name: "rejects entities without an id field",
        schema: `
type Token {
  value: BigInt!
}
`,
        message:
          "schema.graphql:2:1: No 'id' field found on entity Token. Please add an 'id' field to your entity.",
      },
      {
        name: "rejects duplicate fields",
        schema: `
type Token {
  id: ID!
  value: BigInt!
  value: String!
}
`,
        message: "schema.graphql:2:1: Found fields with duplicate names on Entity Token: 'value'",
      },
      {
        name: "rejects an index that references a missing field",
        schema: `
type Token @index(fields: ["missing"]) {
  id: ID!
}
`,
        message: `schema.graphql:2:12: Invalid \`@index\` on \`Token\`: \`missing\` is not a column of the entity.
  The entity declares no columns besides \`id\`.`,
      },
      {
        name: "rejects unknown storage directive arguments",
        schema: `
type Token @storage(redis: true) {
  id: ID!
}
`,
        message:
          'schema.graphql:2:12: Invalid @storage directive on `Token`. Unknown argument `redis`. Expected args from {postgres, clickhouse}: `postgres` takes a boolean, `clickhouse` takes a boolean or a table options object, e.g. @storage(postgres: true, clickhouse: true) or @storage(clickhouse: {partitionBy: "toYYYYMM(timestamp)", orderBy: ["timestamp"], ttl: "timestamp + INTERVAL 2 YEAR"}).',
      },
      {
        name: "rejects fields that use derivedFrom and index together",
        schema: `
type Token {
  id: ID!
  owner: String @derivedFrom(field: "tokens") @index
}
`,
        message:
          "schema.graphql:4:3: Failed parsing field owner on entity Token: A field cannot be both @derivedFrom and @index: owner",
      },
      {
        name: "rejects id fields with an index directive",
        schema: `
type Token {
  id: ID! @index
}
`,
        message:
          "schema.graphql:3:3: Failed parsing field id on entity Token: The field 'id' or 'ID' cannot be indexed or derivedFrom. Please remove the @index or @derivedFrom directive from field id",
      },
      {
        name: "rejects duplicate derivedFrom directives",
        schema: `
type Token {
  id: ID!
  owner: String @derivedFrom(field: "one") @derivedFrom(field: "two")
}
`,
        message:
          "schema.graphql:4:3: Failed parsing field owner on entity Token: Cannot use more than one of the same directive on field owner",
      },
      {
        name: "rejects duplicate field index directives",
        schema: `
type Token {
  id: ID!
  value: String @index @index
}
`,
        message:
          "schema.graphql:4:3: Failed parsing field value on entity Token: Cannot use more than one of the same directive on field value",
      },
      {
        name: "rejects duplicate entity index definitions",
        schema: `
type Token @index(fields: ["value"]) @index(fields: ["value"]) {
  id: ID!
  value: String!
}
`,
        message: `schema.graphql:2:38: Invalid \`@index\` on \`Token\`: the index over \`value\` is declared twice.
  Remove the duplicate \`@index\` directive.`,
      },
      {
        name: "rejects indexing a field both directly and from the entity",
        schema: `
type Token @index(fields: ["value"]) {
  id: ID!
  value: String! @index
}
`,
        message: `schema.graphql:2:12: Invalid \`@index\` on \`Token\`: \`value\` is already marked \`@index\` on the field.
  Keep one of them: the \`@index\` on the field, or \`@index(fields: ["value"])\` on the entity.`,
      },
      {
        name: "rejects indexing a derived field from the entity",
        schema: `
type User @index(fields: ["tokens"]) {
  id: ID!
  tokens: [Token!]! @derivedFrom(field: "owner")
}
type Token {
  id: ID!
  owner: User!
}
`,
        message: `schema.graphql:2:11: Invalid \`@index\` on \`User\`: \`tokens\` is a @derivedFrom field, which has no column.
  Use a stored field instead.`,
      },
      {
        name: "rejects invalid index directions",
        schema: `
type Token @index(fields: [["value", "SIDEWAYS"]]) {
  id: ID!
  value: String!
}
`,
        message:
          'schema.graphql:2:12: Invalid `@index` on `Token`: Failed to get fields in index: Index direction must be "ASC" or "DESC", got "SIDEWAYS"',
      },
      {
        name: "rejects malformed directional index entries",
        schema: `
type Token @index(fields: [["value", "DESC", "extra"]]) {
  id: ID!
  value: String!
}
`,
        message:
          'schema.graphql:2:12: Invalid `@index` on `Token`: Failed to get fields in index: Index field with direction must be a list of exactly 2 elements: ["fieldName", "ASC" or "DESC"]. Got 3 elements.',
      },
      {
        name: "rejects config directives on unsupported scalar types",
        schema: `
type Token {
  id: ID!
  value: String @config(precision: 76)
}
`,
        message:
          "schema.graphql:4:3: Failed parsing field value on entity Token: The config directive is only applicable to BigInt and BigDecimal scalar types. Field 'value'",
      },
      {
        name: "rejects unknown BigInt config arguments",
        schema: `
type Token {
  id: ID!
  value: BigInt @config(scale: 2)
}
`,
        message:
          "schema.graphql:4:3: Failed parsing field value on entity Token: The config directive on a BigInt should only have a 'precision' parameter. Unknown parameter 'scale'. Field 'value'",
      },
      {
        name: "rejects unknown BigDecimal config arguments",
        schema: `
type Token {
  id: ID!
  value: BigDecimal @config(precision: 20, scale: 2, rounding: 1)
}
`,
        message:
          "schema.graphql:4:3: Failed parsing field value on entity Token: The config directive on a BigDecimal should only have 'precision' and 'scale' parameters. Unknown parameter(s) 'rounding'. Field 'value'",
      },
      {
        name: "rejects a precision that is not an integer",
        schema: `
type Token {
  id: ID!
  value: BigInt @config(precision: "20")
}
`,
        message:
          'schema.graphql:4:3: Failed parsing field value on entity Token: `@config` precision must be an integer, got "20". Write it as a whole number without quotes.',
      },
      {
        name: "requires both BigDecimal config arguments",
        schema: `
type Token {
  id: ID!
  value: BigDecimal @config(precision: 20)
}
`,
        message:
          "schema.graphql:4:3: Failed parsing field value on entity Token: The config directive on a BigDecimal must have both 'precision' and 'scale' parameters. Field 'value'",
      },
      {
        name: "rejects a BigInt precision past 32 bits",
        schema: `
type Token {
  id: ID!
  value: BigInt @config(precision: 4294967306)
}
`,
        message:
          "schema.graphql:4:3: Failed parsing field value on entity Token: `@config` precision must be an integer from 1 to 1000, got 4294967306. For an unbounded value, leave out `@config`.",
      },
      {
        name: "rejects non-boolean storage arguments",
        schema: `
type Token @storage(postgres: "yes") {
  id: ID!
}
`,
        message:
          'schema.graphql:2:12: Invalid @storage directive on `Token`. Argument `postgres` must be a boolean. Expected args from {postgres, clickhouse}: `postgres` takes a boolean, `clickhouse` takes a boolean or a table options object, e.g. @storage(postgres: true, clickhouse: true) or @storage(clickhouse: {partitionBy: "toYYYYMM(timestamp)", orderBy: ["timestamp"], ttl: "timestamp + INTERVAL 2 YEAR"}).',
      },
      {
        name: "rejects duplicate storage directives",
        schema: `
type Token @storage(postgres: true) @storage(clickhouse: true) {
  id: ID!
}
`,
        message:
          'schema.graphql:2:37: Invalid @storage directive on `Token`. Only one @storage directive is allowed per entity. Expected args from {postgres, clickhouse}: `postgres` takes a boolean, `clickhouse` takes a boolean or a table options object, e.g. @storage(postgres: true, clickhouse: true) or @storage(clickhouse: {partitionBy: "toYYYYMM(timestamp)", orderBy: ["timestamp"], ttl: "timestamp + INTERVAL 2 YEAR"}).',
      },
      {
        name: "rejects duplicate storage arguments",
        schema: `
type Token @storage(postgres: true, postgres: false) {
  id: ID!
}
`,
        message:
          'schema.graphql:2:12: Invalid @storage directive on `Token`. Argument `postgres` is specified more than once. Expected args from {postgres, clickhouse}: `postgres` takes a boolean, `clickhouse` takes a boolean or a table options object, e.g. @storage(postgres: true, clickhouse: true) or @storage(clickhouse: {partitionBy: "toYYYYMM(timestamp)", orderBy: ["timestamp"], ttl: "timestamp + INTERVAL 2 YEAR"}).',
      },
      {
        name: "rejects storage directives that disable every backend",
        schema: `
type Token @storage(postgres: false, clickhouse: false) {
  id: ID!
}
`,
        message:
          "schema.graphql:2:12: @storage on `Token` enables no storage. At least one of {postgres, clickhouse} must be true.",
      },
      {
        name: "rejects unknown clickhouse table options",
        schema: `
type Token @storage(clickhouse: {indexGranularity: 1024}) {
  id: ID!
}
`,
        message:
          'schema.graphql:2:12: Invalid @storage directive on `Token`. Unknown `clickhouse` option `indexGranularity`. Expected options from {partitionBy, orderBy, ttl, skippingIndexes}, e.g. clickhouse: {partitionBy: "toYYYYMM(timestamp)", orderBy: ["timestamp"], ttl: "timestamp + INTERVAL 2 YEAR"}.',
      },
      {
        name: "rejects empty storage directives",
        schema: `
type Token @storage {
  id: ID!
}
`,
        message:
          "schema.graphql:2:12: @storage on `Token` enables no storage. At least one of {postgres, clickhouse} must be true.",
      },
      {
        // Entities are exposed on the handler context under their capitalized
        // name, so two entities differing only in first-letter case collide.
        name: "rejects entity names that collide when capitalized",
        schema: `
type user { id: ID! }
type User { id: ID! }
`,
        message:
          "Schema contains entities whose names collide when capitalized. Each entity is exposed on the handler context under its capitalized name, so these must be unique: User (from User, user)",
      },
      {
        // The test indexer buckets a batch's changes in a dict keyed by entity
        // name, and a plain object answers `constructor` from its prototype.
        name: "rejects an entity named like an Object prototype key",
        schema: `
type constructor { id: ID! }
`,
        message: "Schema contains the following reserved keywords: constructor",
      },
      {
        name: "rejects an entity named toString",
        schema: `
type toString { id: ID! }
`,
        message: "Schema contains the following reserved keywords: toString",
      },
      {
        name: "rejects an entity named hasOwnProperty",
        schema: `
type hasOwnProperty { id: ID! }
`,
        message: "Schema contains the following reserved keywords: hasOwnProperty",
      },
    ].map((schemaCase) => ({
      ...schemaCase,
      config: baseConfig,
      message: schemaParseError(schemaCase.message),
    })),
  );

  const columnCollisionMessage = (entity: string, fields: string) =>
    `Schema validation failed:\n\nMultiple entity fields map to the same database column:\n  - \`${entity}\`: fields ${fields} all map to the "token_id" column.\n\nFixes:\n  - Rename the conflicting fields in schema.graphql so they map to distinct columns. Note that entity reference fields get an \`_id\` suffix, and \`column_name_format: snake_case\` converts field names to snake_case.`;
  const reservedPrefixMessage = (field: string, column: string) =>
    `Schema validation failed:\n\nEntity fields that would create database columns with the reserved \`envio_\` prefix:\n  - \`${field}\` maps to the "${column}" column.\n\nFixes:\n  - Rename the listed fields in schema.graphql. Column names starting with \`envio_\` are reserved for internal indexer columns (eg \`envio_change\` in entity history tables).`;
  const longColumn = "a".repeat(64);

  itRejects([
    {
      name: "rejects entities routed to a disabled backend",
      config: baseConfig,
      schema: `
type Token @storage(postgres: true, clickhouse: true) {
  id: ID!
}
`,
      message:
        "Schema validation failed:\n\nEntities using storages not enabled in config.yaml:\n  - `Token` uses `clickhouse`, but `clickhouse` is not enabled.\n\nFixes:\n  - Remove the unsupported storage from @storage on these entities, or enable it under `storage:` in config.yaml.",
    },
    {
      name: "rejects entities without a storage route when no backend is a default",
      schema: `
type Zebra { id: ID! }
type Apple { id: ID! }
type Mango { id: ID! }
`,
      config: `
name: missing-storage-route
storage:
  postgres:
    default: false
  clickhouse: true
chains:
  - id: 1
    start_block: 0
`,
      message:
        "Schema validation failed:\n\nEntities with no storage backend (no @storage directive, and no backend is marked `default: true` in config.yaml):\n  - Apple\n  - Mango\n  - Zebra\n\nFixes:\n  - Set `default: true` on a backend under `storage:` in config.yaml to include these entities automatically. Example:\n      storage:\n        postgres:\n          default: true\n  - Or add @storage(postgres: true) and/or @storage(clickhouse: true) to the entities listed above. Example:\n      type Apple @storage(postgres: true) { ... }",
    },
    {
      name: "rejects snake_case column collisions",
      schema: `
type Token {
  id: ID!
  tokenId: BigInt!
  token_id: BigInt!
}
`,
      config: `
name: column-collision
storage:
  postgres:
    column_name_format: snake_case
chains:
  - id: 1
    start_block: 0
`,
      message: columnCollisionMessage("Token", "`tokenId`, `token_id`"),
    },
    {
      name: "rejects nullable arrays on ClickHouse-backed entities",
      schema: `
type Token @storage(postgres: true, clickhouse: true) {
  id: ID!
  tags: [String!]
}
`,
      config: `
name: nullable-clickhouse-array
storage:
  postgres: true
  clickhouse: true
chains:
  - id: 1
    start_block: 0
`,
      message:
        "Schema validation failed:\n\nNullable array fields are not supported by ClickHouse storage:\n  - `Token.tags` has type `[String!]`\n\nFixes:\n  - Make the field required and explicitly set an empty array instead of null. For example, change the type from `[String!]` to `[String!]!` in schema.graphql, and assign `[]` instead of `null`/`undefined` in your handlers.",
    },
    {
      name: "rejects reference columns colliding under original naming",
      schema: `
type Token { id: ID! }
type Transfer {
  id: ID!
  token: Token!
  token_id: BigInt!
}
`,
      config: `
name: reference-column-collision
chains:
  - id: 1
    start_block: 0
`,
      message: columnCollisionMessage("Transfer", "`token`, `token_id`"),
    },
    {
      name: "rejects reference columns colliding under snake_case naming",
      schema: `
type Token { id: ID! }
type Transfer {
  id: ID!
  token: Token!
  tokenId: BigInt!
}
`,
      config: `
name: snake-reference-column-collision
storage:
  postgres:
    column_name_format: snake_case
chains:
  - id: 1
    start_block: 0
`,
      message: columnCollisionMessage("Transfer", "`token`, `tokenId`"),
    },
    {
      name: "rejects columns using the reserved envio prefix after snake_case conversion",
      schema: `
type Token {
  id: ID!
  envioChange: BigInt!
}
`,
      config: `
name: reserved-column
storage:
  postgres:
    column_name_format: snake_case
chains:
  - id: 1
    start_block: 0
`,
      message: reservedPrefixMessage("Token.envioChange", "envio_change"),
    },
    {
      name: "rejects columns using the reserved envio prefix with original naming",
      schema: `
type Token {
  id: ID!
  envio_checkpoint_id: BigInt!
}
`,
      config: `
name: reserved-column
chains:
  - id: 1
    start_block: 0
`,
      message: reservedPrefixMessage("Token.envio_checkpoint_id", "envio_checkpoint_id"),
    },
    {
      name: "rejects Postgres column names longer than 63 characters",
      schema: `
type Token {
  id: ID!
  ${longColumn}: BigInt!
}
`,
      config: `
name: long-column
chains:
  - id: 1
    start_block: 0
`,
      message: `Schema validation failed:\n\nEntity fields that would create database column names longer than 63 characters (Postgres truncates longer identifiers, which can cause collisions and broken GraphQL field mappings):\n  - \`Token.${longColumn}\` maps to the "${longColumn}" column (64 characters).\n\nFixes:\n  - Shorten the listed fields in schema.graphql so the resulting column names fit within 63 characters.`,
    },
    {
      name: "applies collision checks when only ClickHouse uses snake_case",
      schema: `
type Token {
  id: ID!
  tokenId: BigInt!
  token_id: BigInt!
}
`,
      config: `
name: clickhouse-column-collision
storage:
  postgres:
    default: true
    column_name_format: original
  clickhouse:
    default: true
    column_name_format: snake_case
chains:
  - id: 1
    start_block: 0
`,
      message: columnCollisionMessage("Token", "`tokenId`, `token_id`"),
    },
    {
      name: "rejects a derivedFrom pointing at an entity that isn't in postgres",
      schema: `
type Trader @storage(postgres: true) {
  id: ID!
  orders: [Order!]! @derivedFrom(field: "trader")
}
type Order @storage(clickhouse: true) {
  id: ID!
  trader: Trader!
}
`,
      config: `
name: cross-storage-relationship
storage:
  postgres: true
  clickhouse: true
chains:
  - id: 1
    start_block: 0
`,
      message:
        "Schema validation failed:\n\n@derivedFrom relationships between entities that don't share the postgres storage:\n  - `Trader`.`orders` derives from `Order`, which is not stored in postgres.\n\nFixes:\n  - Add postgres to the @storage directive of the referenced entities, or\n  - Remove the @derivedFrom fields listed above.",
    },
    {
      name: "rejects a BigInt precision past 1000",
      schema: `
type Token {
  id: ID!
  value: BigInt! @config(precision: 1001)
}
`,
      config: baseConfig,
      message:
        schemaParseError(
          "schema.graphql:4:3: Failed parsing field value on entity Token: `@config` precision must be an integer from 1 to 1000, got 1001. For an unbounded value, leave out `@config`.",
        ),
    },
    {
      name: "rejects a BigDecimal precision of 0",
      schema: `
type Token {
  id: ID!
  value: BigDecimal! @config(precision: 0, scale: 0)
}
`,
      config: baseConfig,
      message:
        schemaParseError(
          "schema.graphql:4:3: Failed parsing field value on entity Token: `@config` precision must be an integer from 1 to 1000, got 0. For an unbounded value, leave out `@config`.",
        ),
    },
    {
      name: "rejects a BigDecimal scale past 1000",
      schema: `
type Token {
  id: ID!
  value: BigDecimal! @config(precision: 10, scale: 1001)
}
`,
      config: baseConfig,
      message:
        schemaParseError(
          "schema.graphql:4:3: Failed parsing field value on entity Token: `@config` scale must be an integer from 0 to 1000, got 1001. For an unbounded value, leave out `@config`.",
        ),
    },
  ]);
});

describe("ABI and IDL errors", () => {
  const evmConfig = `
name: abi-errors
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        abi_file_path: abis/Token.json
        events:
          - event: Transfer
`;

  itRejects([
    {
      name: "reports a missing ABI file",
      config: evmConfig,
      message:
        'Failed parsing abi types for events in contract Token on network 1: Failed to get ABI relative to the config: Failed to read file at "abis/Token.json": No such file or directory (os error 2)',
    },
    {
      name: "reports malformed ABI JSON",
      files: { "abis/Token.json": "not json" },
      config: evmConfig,
      message:
        "Failed parsing abi types for events in contract Token on network 1: abis/Token.json is not valid JSON: expected ident at line 1 column 2.",
    },
    {
      name: "reports events missing from an ABI",
      files: {
        "abis/Token.json": `[{"type":"event","name":"Approval","inputs":[],"anonymous":false}]`,
      },
      config: evmConfig,
      message:
        "Failed parsing abi types for events in contract Token on network 1: Event Transfer not found in ABI file",
    },
    {
      name: "reports a missing SVM IDL file",
      config: `
name: missing-idl
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Program
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    idl: idls/program.json
    instructions: []
`,
      message:
        "Program 'Program': reading IDL at 'idls/program.json': Failed to read file at \"idls/program.json\": No such file or directory (os error 2)",
    },
  ]);
});

describe("SVM IDL catalog", () => {
  const poolIdl = `{
    "instructions": [
      {
        "name": "swap",
        "discriminator": [1],
        "accounts": [{"name": "payer"}, {"name": "pool"}],
        "args": [{"name": "amount", "type": "u64"}]
      },
      {
        "name": "deposit",
        "discriminator": [2],
        "accounts": [{"name": "vault"}],
        "args": []
      }
    ]
  }`;
  const files = { "idls/program.json": poolIdl };
  const idlConfig = (instructions: string) => `
name: svm-idl-catalog
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Program
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    idl: idls/program.json
${instructions}`;
  const overwriteMessage = (missing: string) =>
    `Program 'Program', instruction 'swap': the IDL declares this instruction too, so this row replaces it rather than adding to the catalog. Spell out ${missing}: an overwrite takes nothing from the IDL, so a field left out here is absent, not inherited.`;

  itRejects([
    {
      name: "rejects an overwrite that leaves out the whole layout",
      files,
      config: idlConfig(`    instructions:
      - name: swap
        discriminator: "0x"
`),
      message: overwriteMessage("'accounts' and 'args'"),
    },
    {
      // The IDL declares this name, so the row is an overwrite even though the
      // catalog has no entry for it. Read as an addition, it would take the
      // empty prefix and index every call the program receives.
      name: "rejects an overwrite of an instruction the IDL could not use",
      files: {
        "idls/program.json": `{
            "instructions": [{
              "name": "swap",
              "discriminator": [1],
              "accounts": [],
              "args": [{"name": "amount", "type": {"coption": "u64"}}]
            }]
          }`,
      },
      config: idlConfig(`    instructions:
      - name: swap
        discriminator: "0x"
`),
      message:
        "Program 'Program', instruction 'swap': the IDL declares this instruction too, but it cannot be indexed as declared: idls/program.json:2:30: args.amount: `coption` is not Borsh-compatible and cannot be decoded. Spell out 'accounts' and 'args': an overwrite takes nothing from the IDL, so a field left out here is absent, not inherited.",
    },
    {
      // Absence used to mean "every instruction of the program", so a
      // misspelled name next to an IDL silently became a firehose.
      name: "requires a discriminator on every instruction row",
      files,
      config: idlConfig(`    instructions:
      - name: anyCall
`),
      message:
        "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: programs[0].instructions[0]: missing field `discriminator` at line 12 column 9",
    },
    {
      name: "rejects a discriminator-only YAML row that shadows an IDL instruction",
      files,
      config: idlConfig(`    instructions:
      - name: swap
        discriminator: "0x09"
`),
      message: overwriteMessage("'accounts' and 'args'"),
    },
    {
      name: "names only the field an overwrite left out",
      files,
      config: idlConfig(`    instructions:
      - name: swap
        discriminator: "0x09"
        accounts: [source]
`),
      message: overwriteMessage("'args'"),
    },
  ]);
});
