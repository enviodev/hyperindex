// https://github.com/enviodev/hyperindex/issues/1952
// `envio start` refuses to run on a handler type error, so the handler types
// have to hold in a project without strict null checks too.
open Vitest

describe("handler types without strict null checks", () => {
  it("give an event with no `fields` option the config's fields", _ =>
    InternalTestIndexer.fromUserApi(
      ~strict=false,
      ~configYaml=`
name: non-strict-types
field_selection:
  transaction_fields:
    - hash
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
      ~schema=`
type Transfer {
  id: ID!
}
`,
      ~handlers=`
import { indexer, type EvmEvent } from "envio";
import { expectType } from "ts-expect";

const amountOf = (event: EvmEvent<"Token", "Transfer">) => event.params.value;

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event }) => {
  amountOf(event);
  expectType<string>(event.transaction.hash);
});

indexer.contractRegister({ contract: "Token", event: "Transfer" }, async ({ event }) => {
  amountOf(event);
});

// A selection still narrows, an empty one included.
indexer.onEvent(
  { contract: "Token", event: "Transfer", fields: { transaction: ["from"] } },
  async ({ event }) => {
    expectType<string>(event.transaction.from);
    // @ts-expect-error - not listed in \`fields\`
    expectType<string>(event.transaction.hash);
  },
);
indexer.onEvent(
  { contract: "Token", event: "Transfer", fields: { block: ["miner"], transaction: ["from"] } },
  async ({ event }) => {
    expectType<string>(event.block.miner);
    // @ts-expect-error - not listed in \`fields\`
    expectType<number>(event.block.timestamp);
  },
);
indexer.onEvent({ contract: "Token", event: "Transfer", fields: {} }, async ({ event }) => {
  // @ts-expect-error - not listed in \`fields\`
  expectType<string>(event.transaction.hash);
});
const untypedFields: Record<string, unknown> = {};
indexer.onEvent({ contract: "Token", event: "Transfer", fields: untypedFields }, async ({ event }) => {
  // @ts-expect-error - not listed in \`fields\`
  expectType<string>(event.transaction.hash);
});
`,
    )->ignore
  )
})
