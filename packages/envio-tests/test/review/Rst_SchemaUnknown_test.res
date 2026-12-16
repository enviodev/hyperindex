// index.d.ts declares `S.unknown` in the `S` namespace, but index.js's `S`
// object has no such key, so it reads `undefined`, which an effect takes for the
// literal `undefined` schema.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: schema-unknown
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
type Out {
  id: ID!
  value: String!
}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const echo = createEffect(
  {
    name: "echo",
    input: S.unknown,
    output: S.unknown,
    rateLimit: false,
    cache: false,
  },
  async ({ input }) => ({ got: input }),
);

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ context }) => {
  const out = await context.effect(echo, "hello");
  context.Out.set({ id: "effect", value: JSON.stringify(out) });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer, S } from "envio";

describe("S.unknown", () => {
  it("is a schema, as index.d.ts declares", (t) => {
    t.expect(typeof S.unknown).toBe("object");
  });

  it("lets an effect take and return any value", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: { 1: { simulate: [{ contract: "Token", event: "Transfer" }] } },
    });
    t.expect(await indexer.Out.get("effect")).toEqual({ id: "effect", value: '{"got":"hello"}' });
  });
});
`,
)
