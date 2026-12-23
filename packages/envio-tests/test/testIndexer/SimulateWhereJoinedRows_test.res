// A simulated item reaches only the handlers whose `where` keeps the
// transaction and block it gives, and one no handler keeps fails the run.
let alice = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
let bob = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: simulate-where-joined-rows
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 amount)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent(
  {
    contract: "Token",
    event: "Transfer",
    where: { transaction: { from: "${alice}" }, block: { timestamp: { _lt: 100 } } },
  },
  async ({ event, context }) => {
    context.Seen.set({ id: String(event.params.amount) });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const transfer = (from: \`0x\${string}\`, number: number, timestamp: number, amount: bigint) =>
  ({
    contract: "Token",
    event: "Transfer",
    params: { amount },
    transaction: { from },
    block: { number, timestamp },
  }) as const;

describe("simulate with a where on the transaction and block", () => {
  it("runs the handler on the items its filter matches and names the others", async (t) => {
    const indexer = createTestIndexer();
    const error = await indexer
      .process({
        chains: {
          1: {
            startBlock: 1,
            endBlock: 10,
            simulate: [
              transfer("${alice}", 2, 50, 1n),
              transfer("${bob}", 3, 60, 2n),
              transfer("${alice}", 4, 150, 3n),
            ],
          },
        },
      })
      .then(() => "no error", (error: Error) => error.message);

    t.expect({
      seen: await indexer.Seen.getAll(),
      unrouted: error.split("\\n").slice(1),
    }).toEqual({ seen: [{ id: "1" }], unrouted: ["  - chain 1: 1, 2"] });
  });
});
`,
)
