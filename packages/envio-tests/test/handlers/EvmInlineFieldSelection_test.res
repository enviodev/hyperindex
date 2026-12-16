// Registered through a real handler module, which is the only path the inline
// `fields` option takes in a project. What each registration ends up selecting
// is tested where Rust compiles it, in `packages/cli/src/indexer/registration.rs`.

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: inline-field-selection
field_selection:
  block_fields:
    - miner
  transaction_fields:
    - hash
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Approval(address indexed owner, address indexed spender, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
`,
  ~schema=`
type Account {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

// Replaces the config selection: neither \`miner\` nor \`transaction.hash\` is
// readable here, and the fields listed instead are.
indexer.onEvent(
  { contract: "Token", event: "Transfer", fields: { block: ["parentHash"], transaction: ["to"] } },
  async ({ event }) => {
    event.block.parentHash;
    event.transaction.to;
  },
);

// A second handler on the same event, keeping the config selection.
indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event }) => {
  event.block.miner;
  event.transaction.hash;
});

// Merged with the contractRegister below into one registration, which carries
// the union of the two selections.
indexer.onEvent(
  { contract: "Token", event: "Approval", fields: { block: ["stateRoot"] } },
  async ({ event }) => {
    event.block.stateRoot;
  },
);

indexer.contractRegister(
  { contract: "Token", event: "Approval", fields: { transaction: ["gasUsed"] } },
  async ({ event }) => {
    event.transaction.gasUsed;
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { indexer } from "envio";

// Registration is still open here (the suite never builds a test indexer), so
// a rejected selection throws out of \`onEvent\` where it can be asserted.
describe("a rejected inline selection", () => {
  it("names the field, the option and the registration", (t) => {
    t.expect(() =>
      indexer.onEvent(
        { contract: "Token", event: "Transfer", fields: { block: ["notAField" as never] } },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid "notAField" field in the fields.block option of the "Transfer" event registration on contract "Token". Valid block fields: "number", "timestamp", "hash", "parentHash", "nonce", "sha3Uncles", "logsBloom", "transactionsRoot", "stateRoot", "receiptsRoot", "miner", "difficulty", "totalDifficulty", "extraData", "size", "gasLimit", "gasUsed", "uncles", "baseFeePerGas", "blobGasUsed", "excessBlobGas", "parentBeaconBlockRoot", "withdrawalsRoot", "l1BlockNumber", "sendCount", "sendRoot", "mixHash".\`,
    );
  });

  it("rejects a duplicated field name", (t) => {
    t.expect(() =>
      indexer.onEvent(
        { contract: "Token", event: "Transfer", fields: { block: ["parentHash", "parentHash"] } },
        async () => {},
      ),
    ).toThrowError(
      \`Duplicate "parentHash" field in the fields.block option of the "Transfer" event registration on contract "Token".\`,
    );
  });

  it("rejects a selection that isn't an array of names", (t) => {
    t.expect(() =>
      indexer.onEvent(
        { contract: "Token", event: "Transfer", fields: { block: "parentHash" as never } },
        async () => {},
      ),
    ).toThrowError(
      \`The fields.block option of the "Transfer" event registration on contract "Token" must be an array of field names.\`,
    );
  });

  // A plain-JS handler gets no type error for the typo, and an unrecognised key
  // would otherwise read as an empty selection, silently dropping every field
  // config.yaml selected.
  it("rejects a misspelled selection key", (t) => {
    t.expect(() =>
      indexer.onEvent(
        { contract: "Token", event: "Transfer", fields: { blocks: ["parentHash"] } as never },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid "blocks" key in the fields option of the "Transfer" event registration on contract "Token". Valid keys: "block", "transaction".\`,
    );
  });

  it("rejects SVM field-selection keys", (t) => {
    t.expect(() =>
      indexer.onEvent(
        {
          contract: "Token",
          event: "Transfer",
          fields: { instruction: ["args"], accountActivity: ["address"], log: ["kind"] } as never,
        },
        async () => {},
      ),
    ).toThrowError(
      \`Invalid "instruction" key in the fields option of the "Transfer" event registration on contract "Token". Valid keys: "block", "transaction".\`,
    );
  });

  it("rejects a fields option that isn't an object of selections", (t) => {
    t.expect(() =>
      indexer.onEvent(
        { contract: "Token", event: "Transfer", fields: ["parentHash"] as never },
        async () => {},
      ),
    ).toThrowError(
      \`The fields option of the "Transfer" event registration on contract "Token" must be an object of block and transaction field names.\`,
    );
  });
});
`,
)
