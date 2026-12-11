// A project that imports `bignumber.js` itself gets envio's BigDecimal: in
// handlers loaded through `HandlerLoader`, and in its types. A dependency keeps
// the package it installed, and a test file's own import goes through vite,
// which the redirect doesn't reach.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: bignumber-import
handlers: test/fixtures/bignumber_import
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
  amount: BigDecimal!
  isEnvioBigDecimal: Boolean!
  dependencyIsEnvioBigDecimal: Boolean!
}
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer, TestHelpers, BigDecimal, type Transfer } from "envio";
import BigNumber from "bignumber.js";

const { Addresses } = TestHelpers;

describe("bignumber.js import", () => {
  it("is envio's BigDecimal in handlers and in types", async (t) => {
    const indexer = createTestIndexer();

    await indexer.process({
      chains: {
        1: {
          simulate: [
            {
              contract: "Token",
              event: "Transfer",
              params: { from: Addresses.mockAddresses[1], to: Addresses.defaultAddress, value: 1n },
            },
          ],
        },
      },
    });

    // Assignable both ways: the two imports are one type.
    const amount: BigNumber = new BigDecimal("0.25");
    const expected: Transfer = { id: "1_0_0", amount, isEnvioBigDecimal: true, dependencyIsEnvioBigDecimal: false };
    t.expect(await indexer.Transfer.getAll()).toEqual([expected]);
  });
});
`,
)
