// The `erc20` init template's Transfer handler reads the sender and the receiver
// before writing either, so when they are the same account the receiver's write
// starts from the balance the sender's write just replaced. A self-transfer,
// which moves nothing, credits the account with the amount.
let templateDir = `${NodeJs.Process.cwd()}/../cli/templates/static/erc20_template`
let read = path => NodeJs.Fs.readFileSync(`${templateDir}/${path}`)

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=read("typescript/config.yaml"),
  ~schema=read("shared/schema.graphql"),
  ~handlers=read("typescript/src/handlers/ERC20.ts"),
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer, TestHelpers } from "envio";

describe("erc20 template", () => {
  it("leaves the balance of an account that transfers to itself unchanged", async (t) => {
    const indexer = createTestIndexer();
    const holder = TestHelpers.Addresses.mockAddresses[0];
    indexer.Account.set({ id: holder, balance: 5n, chainId: 1 });

    await indexer.process({
      chains: {
        1: {
          simulate: [
            { contract: "ERC20", event: "Transfer", params: { from: holder, to: holder, value: 3n } },
          ],
        },
      },
    });

    t.expect(await indexer.Account.getOrThrow(holder)).toEqual({ id: holder, balance: 5n, chainId: 1 });
  });
});
`,
)
