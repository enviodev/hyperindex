// A transaction filter the indexer can't honour fails the
// `indexer.onTransaction` call that registered it, naming what's wrong. The
// calls run from a user test module, where registration is open. Values the
// generated types already reject are cast through, the way a JavaScript user
// would write them.

let errorTests = `
import { describe, it } from "vitest";
import { indexer } from "envio";

const errorOf = (where: unknown) => {
  try {
    indexer.onTransaction({ name: "bad", where: where as any }, async () => {});
    return "no error";
  } catch (error) {
    return (error as Error).message;
  }
};

const invalid = (message: string) =>
  \`\\\`indexer.onTransaction("bad")\\\` \\\`where\\\` returned an invalid filter for chain 1: \${message}\`;

describe("onTransaction registration errors", () => {
  it("names a value that can't be matched", (t) => {
    const never =
      "no value can match it, so the handler would never run. Leave it out to match any value, or return \\\`false\\\` from the \\\`where\\\` callback to skip a chain.";
    const unusable = (field: string, reason: string) =>
      invalid(\`The filter of the transaction field "\${field}" can't be used: \${reason}\`);
    t.expect({
      shortAddress: errorOf(() => ({ transaction: { from: ["0x1234"] } })),
      emptyList: errorOf(() => ({ transaction: { to: [] } })),
      unknownStatus: errorOf(() => ({ transaction: { status: [2] } })),
      noStatus: errorOf(() => ({ transaction: { status: [] } })),
      noOrder: errorOf(() => ({ transaction: { to: { _gt: "0x1111111111111111111111111111111111111111" } } })),
      neverMatches: errorOf(() => ({ transaction: { value: { _lt: 0n } } })),
      undefinedTo: errorOf(() => ({ transaction: { to: undefined } })),
      nullTo: errorOf(() => ({ transaction: { to: null } })),
      nullStatus: errorOf(() => ({ transaction: { status: null } })),
      list: errorOf(() => ({ transaction: { accessList: [] } })),
    }).toEqual({
      shortAddress: unusable("from", "invalid value for the type address: Expected 0x and 40 hex digits, received \\\`0x1234\\\`."),
      emptyList: unusable("to", never),
      unknownStatus: unusable("status", never),
      noStatus: unusable("status", never),
      noOrder: unusable("to", "\\\`_gt\\\` compares integers, and its type is address. Use \\\`_eq\\\` or \\\`_in\\\`."),
      neverMatches: unusable("value", never),
      undefinedTo: invalid("\\\`transaction.to\\\` is undefined, which would filter nothing. Give it a value, or leave it out to match any."),
      nullTo: unusable("to", "invalid value for the type address: Expected a value compatible with address, received null."),
      nullStatus: unusable("status", "invalid value for the type uint256: Expected a value compatible with uint256, received null."),
      list: invalid('The transaction field "accessList" can\\'t be filtered by. Check it in the handler instead.'),
    });
  });

  it("names a filter of the wrong shape", (t) => {
    t.expect({
      outer: errorOf(() => ({ from: ["0x1111111111111111111111111111111111111111"] })),
      inner: errorOf(() => ({ transaction: { form: "0x1111111111111111111111111111111111111111" } })).split(". ")[0],
      notAnObject: errorOf(() => ({ transaction: [] })),
      blockNumber: errorOf(() => ({ block: { number: { _gte: 5 } } })),
      returned: errorOf(() => undefined),
      notAFunction: errorOf({ transaction: {} }),
    }).toEqual({
      outer: invalid('Unknown field "from". A filter by the transaction\\'s fields goes under \\\`transaction\\\` and by its block\\'s under \\\`block\\\`.'),
      inner: invalid('A transaction has no field "form"'),
      notAnObject: invalid("Expected \\\`transaction\\\` to be an object of the transaction's fields."),
      blockNumber: invalid("\\\`block.number\\\` can't limit a transaction handler yet. It runs from the chain's \\\`start_block\\\`, so set that, or compare the number in the handler."),
      returned:
        '\\\`indexer.onTransaction("bad")\\\` \\\`where\\\` returned an invalid value of type undefined. Expected \\\`true\\\`, \\\`false\\\` or a filter object.',
      notAFunction:
        '\\\`indexer.onTransaction("bad")\\\` expected \\\`where\\\` to be a function returning the filter for a chain, but got object.',
    });
  });

  it("names a missing name or handler at the call that registered it", (t) => {
    const errorOfCall = (name: unknown, handler: unknown) => {
      try {
        indexer.onTransaction({ name: name as any, where: () => true }, handler as any);
        return "no error";
      } catch (error) {
        return (error as Error).message;
      }
    };
    t.expect({
      noName: errorOfCall(undefined, async () => {}),
      emptyName: errorOfCall("", async () => {}),
      noHandler: errorOfCall("bad", undefined),
    }).toEqual({
      noName: "\\\`indexer.onTransaction\\\` expected \\\`name\\\` to be a non-empty string, but got undefined.",
      emptyName: "\\\`indexer.onTransaction\\\` expected \\\`name\\\` to be a non-empty string, but got string.",
      noHandler:
        '\\\`indexer.onTransaction("bad")\\\` expected a handler function as the second argument, but got undefined.',
    });
  });

  it("hands \\\`where\\\` each contract's name and abi", (t) => {
    let seen: unknown;
    indexer.onTransaction(
      {
        name: "reads-abi",
        where: ({ chain }) => {
          seen = [chain.Token.name, chain.Token.abi.length > 0];
          return false;
        },
      },
      async () => {},
    );
    t.expect(seen).toEqual(["Token", true]);
  });

  it("refuses a contract's addresses, which a static filter can't follow", (t) => {
    t.expect(errorOf(({ chain }: any) => ({ transaction: { to: chain.Token.addresses } }))).toBe(
      '\\\`indexer.onTransaction("bad")\\\` filters on static values, so \\\`chain.Token.addresses\\\` can\\'t be used: contracts registered while indexing would never reach the filter. List the addresses instead.',
    );
  });
});
`

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: on-transaction-registration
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
`,
  ~schema=`
type Noop {
  id: ID!
}
`,
  // A handler reads \`block.number\` and what it lists, as an event handler
  // does.
  ~handlers=`
import {
  indexer,
  type EvmOnTransactionContext,
  type EvmOnTransactionHandler,
  type EvmOnTransactionOptions,
  type EvmOnTransactionWhere,
  type EvmOnTransactionWhereFilter,
} from "envio";

// The exported types are named as onEvent's are.
const fields = { transaction: ["hash"] } as const;
const filter: EvmOnTransactionWhereFilter = { transaction: { status: [0, 1] } };
const where: EvmOnTransactionWhere = ({ chain }) => chain.id === 1 && filter;
const options: EvmOnTransactionOptions<typeof fields> = { name: "exported", where, fields };
const handler: EvmOnTransactionHandler<typeof fields> = async ({ transaction, context }) => {
  const sameContext: EvmOnTransactionContext = context;
  void transaction.hash, sameContext;
};
indexer.onTransaction(options, handler);
// @ts-expect-error - the context isn't a parameter
type WithContext = EvmOnTransactionHandler<typeof fields, EvmOnTransactionContext>;

indexer.onTransaction(
  {
    name: "typed",
    where: () => ({ transaction: { from: ["0x1111111111111111111111111111111111111111"], status: [1] } }),
    fields: { transaction: ["value"], block: ["miner"] },
  },
  async ({ transaction }) => {
    const always: number = transaction.block.number;
    const listed: [bigint, string] = [transaction.value, transaction.block.miner];
    // @ts-expect-error - transactionIndex is not listed
    const transactionIndex: number = transaction.transactionIndex;
    // @ts-expect-error - hash is not listed
    const hash: string = transaction.hash;
    // @ts-expect-error - from is filtered on but not listed
    const from: string = transaction.from;
    // @ts-expect-error - timestamp is not listed
    const timestamp: number = transaction.block.timestamp;
    void always, listed, transactionIndex, hash, from, timestamp;
  },
);

// Never called: these only have to fail type-checking.
export const registerWithAddresses = () =>
  indexer.onTransaction(
    // @ts-expect-error - a filter's values are static
    { name: "addresses", where: ({ chain }) => ({ transaction: { to: chain.Token.addresses } }) },
    async () => {},
  );
export const registerWithUnknownField = () =>
  indexer.onTransaction(
    // @ts-expect-error - a transaction has no such field
    { name: "unknown-field", where: () => ({ transaction: { sender: "0x" } }) },
    async () => {},
  );
export const registerWithOrderedAddress = () =>
  indexer.onTransaction(
    // @ts-expect-error - an address has no order
    { name: "ordered-address", where: () => ({ transaction: { to: { _gt: "0x" } } }) },
    async () => {},
  );
export const registerWithBlockNumber = () =>
  indexer.onTransaction(
    // @ts-expect-error - a transaction handler takes no range of blocks yet
    { name: "block-number", where: () => ({ block: { number: { _gte: 1 } } }) },
    async () => {},
  );
export const registerWithBlockArgument = () =>
  indexer.onTransaction(
    { name: "block-argument", where: () => true },
    // @ts-expect-error - the block is \`transaction.block\`
    async ({ block }) => block,
  );
export const registerWithoutWhere = () =>
  // @ts-expect-error - a transaction handler needs a \`where\`
  indexer.onTransaction({ name: "no-where" }, async () => {});
`,
  ~test=errorTests,
)
