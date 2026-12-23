// A `where` the indexer can't honour fails the `indexer.onEvent` call that
// registered it, naming what's wrong and what to write instead. The calls run
// from a user test module, where registration is open, so each one fails on
// its own rather than taking the whole handlers module down. The values the
// generated types already reject are cast through, the way a JavaScript user
// would write them.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: on-event-where-errors
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Burn(address indexed from, uint256 value)
      - event: Rated(uint8 rating, int8 change)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x1111111111111111111111111111111111111111"
`,
  ~schema=`
type Noop {
  id: ID!
}
`,
  ~test=`
import { describe, it } from "vitest";
import { indexer } from "envio";

const ZERO = "0x0000000000000000000000000000000000000000" as const;

const errorOf = (where: unknown, event: "Transfer" | "Burn" | "Rated" = "Transfer") => {
  try {
    indexer.onEvent({ contract: "ERC20", event, where: where as any }, async () => {});
    return "no error";
  } catch (error) {
    return (error as Error).message;
  }
};

const invalid = (message: string) =>
  \`Invalid where configuration for the "Transfer" event on contract "ERC20". \${message}\`;

const isUndefined = (path: string) =>
  invalid(\`\\\`\${path}\\\` is undefined, which would filter nothing. Give it a value, or leave it out to match any.\`);

describe("onEvent where errors", () => {
  it("names each operator a block number doesn't take", (t) => {
    t.expect({
      lte: errorOf({ block: { number: { _gte: 10, _lte: 200 } } }),
      every: errorOf({ block: { number: { _gte: 10, _every: 5 } } }),
      bare: errorOf({ block: { number: 10 } }),
      fraction: errorOf({ block: { number: { _gte: 1.5 } } }),
    }).toEqual({
      lte: invalid('\\\`block.number\\\` takes only \\\`_gte\\\`, the block the handler starts at, not "_lte". Compare the block in the handler instead, or use \\\`indexer.onBlock\\\`, which takes \\\`_lte\\\` and \\\`_every\\\`.'),
      every: invalid('\\\`block.number\\\` takes only \\\`_gte\\\`, the block the handler starts at, not "_every". Compare the block in the handler instead, or use \\\`indexer.onBlock\\\`, which takes \\\`_lte\\\` and \\\`_every\\\`.'),
      bare: invalid('\\\`block.number\\\` takes only \\\`_gte\\\`, the block the handler starts at, e.g. { block: { number: { _gte: 100 } } }.'),
      fraction: invalid('\\\`block.number\\\` takes only \\\`_gte\\\`, the block the handler starts at, and it must be a whole number from 0.'),
    });
  });

  it("names a transaction or block field no filter can test, or that a filter misuses", (t) => {
    t.expect({
      typo: errorOf({ block: { numbre: { _gte: 10 } } }),
      list: errorOf({ transaction: { accessList: [ZERO] } }),
      noOrder: errorOf({ transaction: { from: { _gt: ZERO } } }),
      neverMatches: errorOf({ transaction: { gasPrice: { _gt: 5n, _lt: 5n } } }),
      notAnObject: errorOf({ transaction: ZERO }),
    }).toEqual({
      typo: invalid('A block has no field "numbre". The fields it can be filtered by: number, timestamp, hash, parentHash, nonce, sha3Uncles, logsBloom, transactionsRoot, stateRoot, receiptsRoot, miner, difficulty, totalDifficulty, extraData, size, gasLimit, gasUsed, baseFeePerGas, blobGasUsed, excessBlobGas, parentBeaconBlockRoot, withdrawalsRoot, l1BlockNumber, sendCount, sendRoot, mixHash.'),
      list: invalid('The transaction field "accessList" can\\'t be filtered by. Check it in the handler instead.'),
      noOrder: invalid('The filter of the transaction field "from" can\\'t be used: \\\`_gt\\\` compares integers, and its type is address. Use \\\`_eq\\\` or \\\`_in\\\`.'),
      neverMatches: invalid('The filter of the transaction field "gasPrice" can\\'t be used: no value can match it, so the handler would never run. Leave it out to match any value, or return \\\`false\\\` from the \\\`where\\\` callback to skip a chain.'),
      notAnObject: invalid("Expected \\\`transaction\\\` to be an object of the transaction's fields."),
    });
  });

  it("names a value that would filter nothing or never match, wherever it is", (t) => {
    const shortAddress = "0x123";
    t.expect({
      undefinedParam: errorOf({ params: { from: undefined } }),
      undefinedInList: errorOf({ params: [{ to: ZERO }, { from: { _in: [ZERO, undefined] } }] }),
      undefinedField: errorOf(() => ({ transaction: { from: undefined } })),
      undefinedStart: errorOf({ block: { number: { _gte: undefined } } }),
      undefinedSection: errorOf({ params: undefined }),
      nullParam: errorOf({ params: { from: null } }),
      nullInList: errorOf({ transaction: { from: [ZERO, null] } }),
      emptyParam: errorOf({ params: { from: [] } }),
      emptyNotIndexed: errorOf({ params: { value: [] } }),
      emptyIn: errorOf({ params: { from: { _in: [] } } }),
      emptyField: errorOf({ transaction: { from: [] } }),
      emptyParams: errorOf({ params: [] }),
      shortParam: errorOf({ params: { from: shortAddress } }),
      shortField: errorOf({ transaction: { to: shortAddress } }),
      shortHash: errorOf({ transaction: { hash: shortAddress } }),
      oddBytes: errorOf({ transaction: { input: shortAddress } }),
    }).toEqual({
      undefinedParam: isUndefined("params.from"),
      undefinedInList: isUndefined("params[1].from._in[1]"),
      undefinedField: isUndefined("transaction.from"),
      undefinedStart: isUndefined("block.number._gte"),
      undefinedSection: isUndefined("params"),
      nullParam: invalid('The filter of the parameter "from" can\\'t be used: invalid value for the type address: Expected a value compatible with address, received null.'),
      nullInList: invalid('The filter of the transaction field "from" can\\'t be used: invalid value for the type address: Expected a value compatible with address, received null.'),
      emptyParam: invalid('The filter of the parameter "from" can\\'t be used: no value can match it, so the handler would never run. Leave it out to match any value, or return \\\`false\\\` from the \\\`where\\\` callback to skip a chain.'),
      emptyNotIndexed: invalid('The filter of the parameter "value" can\\'t be used: no value can match it, so the handler would never run. Leave it out to match any value, or return \\\`false\\\` from the \\\`where\\\` callback to skip a chain.'),
      emptyIn: invalid('The filter of the parameter "from" can\\'t be used: no value can match it, so the handler would never run. Leave it out to match any value, or return \\\`false\\\` from the \\\`where\\\` callback to skip a chain.'),
      emptyField: invalid('The filter of the transaction field "from" can\\'t be used: no value can match it, so the handler would never run. Leave it out to match any value, or return \\\`false\\\` from the \\\`where\\\` callback to skip a chain.'),
      emptyParams: invalid("\\\`params\\\` lists no filter, so no event could match it. Leave it out to match any, or return \\\`false\\\` from the \\\`where\\\` callback to skip a chain."),
      shortParam: invalid('The filter of the parameter "from" can\\'t be used: invalid value for the type address: Expected 0x and 40 hex digits, received \\\`0x123\\\`.'),
      shortField: invalid('The filter of the transaction field "to" can\\'t be used: invalid value for the type address: Expected 0x and 40 hex digits, received \\\`0x123\\\`.'),
      shortHash: invalid('The filter of the transaction field "hash" can\\'t be used: invalid value for the type bytes32: Could not parse \\\`0x123\\\` as bytes32.'),
      oddBytes: invalid('The filter of the transaction field "input" can\\'t be used: invalid value for the type bytes: Could not parse \\\`0x123\\\` as bytes.'),
    });
  });

  it("names a bound past what the parameter's integer type holds", (t) => {
    const neverMatches = (param: string) =>
      \`Invalid where configuration for the "Rated" event on contract "ERC20". The filter of the parameter "\${param}" can't be used: no value can match it, so the handler would never run. Leave it out to match any value, or return \\\`false\\\` from the \\\`where\\\` callback to skip a chain.\`;
    t.expect({
      aboveUint: errorOf({ params: { rating: { _gt: 255n } } }, "Rated"),
      highestUint: errorOf({ params: { rating: { _gt: 254n } } }, "Rated"),
      aboveInt: errorOf({ params: { change: { _gt: 127n } } }, "Rated"),
      highestInt: errorOf({ params: { change: { _gt: 126n } } }, "Rated"),
      belowInt: errorOf({ params: { change: { _lt: -128n } } }, "Rated"),
      lowestInt: errorOf({ params: { change: { _lt: -127n } } }, "Rated"),
    }).toEqual({
      aboveUint: neverMatches("rating"),
      highestUint: "no error",
      aboveInt: neverMatches("change"),
      highestInt: "no error",
      belowInt: neverMatches("change"),
      lowestInt: "no error",
    });
  });

  it("names a top-level key that a where doesn't have", (t) => {
    t.expect(errorOf({ blocks: { number: { _gte: 10 } } })).toBe(
      'Invalid where configuration for the "Transfer" event on contract "ERC20". Unknown field "blocks". A filter by the event\\'s parameters goes under \\\`params\\\`, by its transaction\\'s fields under \\\`transaction\\\` and by its block\\'s under \\\`block\\\`.',
    );
  });

  it("names params that is null rather than omitted", (t) => {
    t.expect(errorOf({ params: null })).toBe(
      invalid("Expected \\\`params\\\` to be an object or an array of objects."),
    );
  });

  it("names a param the event doesn't have, or that no filter can test", (t) => {
    t.expect({
      missing: errorOf({ params: { from: ZERO, to: ZERO } }, "Burn"),
      noOrder: errorOf({ params: { from: { _gt: ZERO } } }, "Burn"),
      addressesOfNotIndexed: errorOf(({ chain }: any) => ({
        params: { value: chain.ERC20.addresses },
      })),
      ownProtoKey: errorOf({ params: JSON.parse('{"__proto__": "0x0"}') }),
    }).toEqual({
      missing:
        'Invalid where configuration for the "Burn" event on contract "ERC20". The event has no parameter "to" to filter by. Its parameters: "from", "value".',
      noOrder:
        'Invalid where configuration for the "Burn" event on contract "ERC20". The filter of the parameter "from" can\\'t be used: \\\`_gt\\\` compares integers, and its type is address. Use \\\`_eq\\\` or \\\`_in\\\`.',
      addressesOfNotIndexed:
        'Invalid where configuration for the "Transfer" event on contract "ERC20". The filter of the parameter "value" can\\'t be used: \\\`chain.<Contract>.addresses\\\` can only filter an indexed parameter.',
      ownProtoKey:
        'Invalid where configuration for the "Transfer" event on contract "ERC20". The event has no parameter "__proto__" to filter by. Its parameters: "from", "to", "value".',
    });
  });

  it("keeps the stack of an error a where callback throws, even from a built-in", (t) => {
    let error: Error | undefined;
    try {
      indexer.onEvent(
        { contract: "ERC20", event: "Transfer", where: () => JSON.parse("{") },
        async () => {},
      );
    } catch (thrown) {
      error = thrown as Error;
    }
    t.expect(error?.stack?.split("\\n")[1]).toBe("    at JSON.parse (<anonymous>)");
  });

  it("takes chain.<Contract>.addresses only as a param value, untransformed", (t) => {
    t.expect({
      spread: errorOf(({ chain }: any) => ({ params: { to: [...chain.ERC20.addresses] } })),
      unused: errorOf(({ chain }: any) => {
        const _addresses = chain.ERC20.addresses;
        return true;
      }),
    }).toEqual({
      spread:
        'Invalid where configuration for "ERC20": chain.ERC20.addresses must be passed directly as an indexed-param filter value (e.g. { params: { to: chain.ERC20.addresses } }). It cannot be spread, mapped, indexed, or otherwise transformed.',
      unused:
        invalid("The callback reads \\\`chain.ERC20.addresses\\\` but doesn't use it as an indexed-param filter value. Use it directly, e.g. { params: { to: chain.ERC20.addresses } }."),
    });
  });
});
`,
)
