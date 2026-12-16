// An entity whose id is the name of an Object.prototype member ("constructor",
// "toString", "__proto__", ...) must behave like any other id. Ids often come
// from chain data: a name, a symbol, a label.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: hnd-object-key-ids
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Registry
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: Registered(string name)
          - event: Renewed(string name)
`,
  ~schema=`
type Name {
  id: ID!
  registrations: Int!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Registry", event: "Registered" }, async ({ event, context }) => {
  const existing = await context.Name.get(event.params.name);
  context.Name.set({
    id: event.params.name,
    registrations: (existing?.registrations ?? 0) + 1,
  });
});

// Reads through an index before it writes.
indexer.onEvent({ contract: "Registry", event: "Renewed" }, async ({ event, context }) => {
  const once = await context.Name.getWhere({ registrations: { _eq: 1 } });
  context.Name.set({ id: event.params.name, registrations: once.length + 100 });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const register = (name: string) => ({ contract: "Registry", event: "Registered", params: { name } } as const);
const names = ["alice", "constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"];

describe("entity ids named after Object.prototype members", () => {
  it("counts a second registration made in a later process() call", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({ chains: { 1: { simulate: names.map(register) } } });
    await indexer.process({ chains: { 1: { simulate: names.map(register) } } });

    t.expect(
      Object.fromEntries(await Promise.all(names.map(async (name) => [name, await indexer.Name.get(name)])))
    ).toEqual(Object.fromEntries(names.map((name) => [name, { id: name, registrations: 2 }])));
  });

  it("sets an entity after a getWhere built an index", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: { 1: { simulate: names.map((name) => ({ contract: "Registry", event: "Renewed", params: { name } } as const)) } },
    });

    t.expect((await indexer.Name.getAll()).map((entity) => [entity.id, entity.registrations]).sort()).toEqual(
      names.map((name) => [name, 100]).sort()
    );
  });

  it("reads an entity the test preset", async (t) => {
    const indexer = createTestIndexer();
    for (const name of names) indexer.Name.set({ id: name, registrations: 10 });
    await indexer.process({ chains: { 1: { simulate: names.map(register) } } });

    t.expect((await indexer.Name.getAll()).map((entity) => [entity.id, entity.registrations]).sort()).toEqual(
      names.map((name) => [name, 11]).sort()
    );
  });
});
`,
)
