// A test writes simulate params the way the handler reads them: an indexed
// string as the keccak256 hash a handler gets, and an address as a
// placeholder such as "0xalice", which the handler receives as written.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: simulate-params
contracts:
  - name: Registry
    events:
      - event: Named(string indexed name, address indexed owner, address to, (address holder, uint256 amount) share)
        field_selection:
          transaction_fields:
            - from
            - to
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Registry
        address: "0x1000000000000000000000000000000000000000"
`,
  ~schema=`
type Naming {
  id: ID!
  srcAddress: String!
  name: String!
  owner: String!
  to: String!
  holder: String!
  transactionFrom: String
  transactionTo: String
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Registry", event: "Named", wildcard: true }, async ({ event, context }) => {
  context.Naming.set({
    id: event.params.to,
    srcAddress: event.srcAddress,
    name: event.params.name,
    owner: event.params.owner,
    to: event.params.to,
    holder: event.params.share.holder,
    transactionFrom: event.transaction.from,
    transactionTo: event.transaction.to,
  });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const helloHash = "0x1c8aff950685c2ed4bc3174f3472287b56d9517b9c948127319a09a7a36deac8";
const holder = "0x4000000000000000000000000000000000000000";

describe("simulate params as the handler reads them", () => {
  it("hands placeholder addresses and an indexed string's hash to the handler as written", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        1: {
          startBlock: 1,
          endBlock: 10,
          simulate: [
            {
              contract: "Registry",
              event: "Named",
              srcAddress: "0xregistry",
              params: { name: helloHash, owner: "0xbob", to: "0xalice", share: { holder, amount: 1n } },
              transaction: { from: "0xcarol", to: "0xdave" },
            },
          ],
        },
      },
    });

    t.expect(await indexer.Naming.getAll()).toEqual([
      {
        id: "0xalice",
        srcAddress: "0xregistry",
        name: helloHash,
        owner: "0xbob",
        to: "0xalice",
        holder,
        transactionFrom: "0xcarol",
        transactionTo: "0xdave",
      },
    ]);
  });

  it("pads a short hex address to a real one, as the handler API's filters do", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        1: {
          startBlock: 1,
          endBlock: 10,
          simulate: [
            { contract: "Registry", event: "Named", srcAddress: "0xregistry", params: { to: "0x01", share: { holder, amount: 1n } } },
          ],
        },
      },
    });

    t.expect((await indexer.Naming.getAll()).map(({ to }) => to)).toEqual([
      "0x0000000000000000000000000000000000000001",
    ]);
  });

  it("names the hash to give for an indexed string written as its text", async (t) => {
    const indexer = createTestIndexer();
    await t
      .expect(
        indexer.process({
          chains: {
            1: { startBlock: 1, endBlock: 10, simulate: [{ contract: "Registry", event: "Named", params: { name: "hello" } }] },
          },
        }),
      )
      .rejects.toThrow(
        'chains.1.simulate[0].params.name: an indexed string param reaches handlers as the keccak256 hash of its value, so give that 32-byte 0x-hex hash, here "' +
          helloHash +
          '" (the hash of "hello")',
      );
  });

  it("rejects a placeholder address inside a tuple", async (t) => {
    const indexer = createTestIndexer();
    await t
      .expect(
        indexer.process({
          chains: {
            1: {
              startBlock: 1,
              endBlock: 10,
              simulate: [{ contract: "Registry", event: "Named", params: { share: { holder: "0xerin", amount: 1n } } }],
            },
          },
        }),
      )
      .rejects.toThrow(
        'chains.1.simulate[0].params.share.holder: expected a 20-byte 0x-hex address, got "0xerin". A placeholder such as "0xalice" works only for srcAddress, a top-level param and a transaction\\'s from and to',
      );
  });
});
`,
)
