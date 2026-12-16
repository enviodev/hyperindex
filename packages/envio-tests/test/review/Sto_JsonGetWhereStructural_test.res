// A getWhere `_eq` or `_in` on a Json field compares documents: `[]` is not
// `{}`, and neither is `true`, `"ab"` or `{ kind: "x" }`. The in-memory matcher
// compares them with ReScript's structural `==`, which reads both sides as
// tuples by their `length`: an empty list equals any object, an empty object
// equals a boolean or an empty string, and a list of one-letter strings equals
// the string they spell.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: sto-json-get-where-structural
chains:
  - id: 1
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
`,
  ~schema=`
type Doc {
  id: ID!
  payload: Json!
}

type Probe {
  id: ID!
  found: [String!]!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Gravatar", event: "TestEvent" }, async ({ context }) => {
  if (context.isPreload) {
    return;
  }
  context.Doc.set({ id: "emptyList", payload: [] });
  context.Doc.set({ id: "emptyObject", payload: {} });
  context.Doc.set({ id: "flag", payload: true });
  context.Doc.set({ id: "letters", payload: ["a", "b"] });
  context.Doc.set({ id: "tagged", payload: { kind: "x" } });

  const filters: [string, boolean | string | string[] | { kind?: string }][] = [
    ["object", { kind: "x" }],
    ["emptyList", []],
    ["emptyObject", {}],
    ["true", true],
    ["string", "ab"],
  ];
  for (const [name, document] of filters) {
    const byEq = await context.Doc.getWhere({ payload: { _eq: document } });
    const byIn = await context.Doc.getWhere({ payload: { _in: [document] } });
    context.Probe.set({ id: name + " _eq", found: byEq.map((doc) => doc.id).sort() });
    context.Probe.set({ id: name + " _in", found: byIn.map((doc) => doc.id).sort() });
  }
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("getWhere on a Json field", () => {
  it("finds only the documents equal to the one asked for", async (t) => {
    const indexer = createTestIndexer();
    const result = await indexer.process({
      chains: {
        1: {
          startBlock: 1,
          endBlock: 100,
          simulate: [{ contract: "Gravatar", event: "TestEvent" }],
        },
      },
    });

    t.expect(result.changes[0]?.Probe?.sets).toEqual([
      { id: "object _eq", found: ["tagged"] },
      { id: "object _in", found: ["tagged"] },
      { id: "emptyList _eq", found: ["emptyList"] },
      { id: "emptyList _in", found: ["emptyList"] },
      { id: "emptyObject _eq", found: ["emptyObject"] },
      { id: "emptyObject _in", found: ["emptyObject"] },
      { id: "true _eq", found: ["flag"] },
      { id: "true _in", found: ["flag"] },
      { id: "string _eq", found: [] },
      { id: "string _in", found: [] },
    ]);
  });
});
`,
)
