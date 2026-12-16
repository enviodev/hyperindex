// A `simulate` run whose items only some handlers may receive. The simulate
// source serves its rows through the production matcher, so an item reaches a
// handler when an address of the registration's contract emitted it, or for a
// wildcard one sits in the param its `where` names, and only from the
// address's registration block on. Each test file runs it under its own
// environment, which decides whether the contracts are fetched by partition or
// client-filtered.

let configYaml = `
name: simulate-routing
contracts:
  - name: A
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: A
        address:
          - "0x1000000000000000000000000000000000000000"
          - "0x1100000000000000000000000000000000000000"
      - name: Factory
        address: "0x2000000000000000000000000000000000000000"
        events:
          - event: Created(address child)
`

let schema = `
type Seen {
  id: ID!
}
`

// Each row names the handler, the block and the address that decided it.
let handlers = `
import { indexer } from "envio";

indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  context.chain.A.add(event.params.child);
});

indexer.onEvent({ contract: "A", event: "Transfer" }, async ({ event, context }) => {
  context.Seen.set({ id: \`A-\${event.block.number}-\${event.srcAddress}\` });
});

// A second registration of the same event, starting later, so it sits in a
// partition of its own.
indexer.onEvent(
  { contract: "A", event: "Transfer", where: { block: { number: { _gte: 20 } } } },
  async ({ event, context }) => {
    context.Seen.set({ id: \`Late-\${event.block.number}-\${event.srcAddress}\` });
  },
);

// From any address, to one of A's.
indexer.onEvent(
  {
    contract: "A",
    event: "Transfer",
    wildcard: true,
    where: ({ chain }) => ({ params: { to: chain.A.addresses } }),
  },
  async ({ event, context }) => {
    context.Seen.set({ id: \`ToA-\${event.block.number}-\${event.params.to}\` });
  },
);

// Between two of A's addresses, which may sit in different partitions.
indexer.onEvent(
  {
    contract: "A",
    event: "Transfer",
    wildcard: true,
    where: ({ chain }) => ({ params: { from: chain.A.addresses, to: chain.A.addresses } }),
  },
  async ({ event, context }) => {
    context.Seen.set({ id: \`Between-\${event.block.number}-\${event.params.to}\` });
  },
);

// Emitted by one of A's addresses, naming another, maybe of another partition.
indexer.onEvent(
  { contract: "A", event: "Transfer", where: ({ chain }) => ({ params: { to: chain.A.addresses } }) },
  async ({ event, context }) => {
    context.Seen.set({ id: \`Named-\${event.block.number}-\${event.params.to}\` });
  },
);
`

let test = `
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const a0 = "0x1000000000000000000000000000000000000000";
const a1 = "0x1100000000000000000000000000000000000000";
const a2 = "0x1200000000000000000000000000000000000000";
const stranger = "0x9000000000000000000000000000000000000000";

const transfer = (number: number, srcAddress: string, to = stranger) => ({
  contract: "A",
  event: "Transfer",
  block: { number },
  srcAddress,
  params: { from: stranger, to, value: 1n },
}) as const;

describe("simulate routing", () => {
  it("hands each handler the items its addresses emitted from their registration on", async (t) => {
    const indexer = createTestIndexer();
    const processed = indexer.process({
      chains: {
        1: {
          startBlock: 0,
          endBlock: 100,
          simulate: [
            transfer(10, a0),
            transfer(11, a1),
            transfer(12, stranger),
            transfer(49, a2),
            {
              contract: "Factory",
              event: "Created",
              block: { number: 50 },
              srcAddress: "0x2000000000000000000000000000000000000000",
              params: { child: a2 },
            },
            transfer(50, a2),
            transfer(60, stranger, a0),
            transfer(61, stranger, a1),
            transfer(62, stranger, stranger),
            // From a config address to the one registered at block 50.
            {
              contract: "A",
              event: "Transfer",
              block: { number: 70 },
              srcAddress: stranger,
              params: { from: a0, to: a2, value: 1n },
            },
            transfer(71, a0, a2),
          ],
        },
      },
    });
    // The run names every item no handler received.
    const unrouted = await processed.then(
      () => undefined,
      (error: Error) => error.message.split("\\n").at(-1),
    );

    t.expect({
      unrouted,
      seen: (await indexer.Seen.getAll()).map(({ id }) => id).sort(),
    }).toEqual({
      unrouted: "  - chain 1: 2, 3, 8",
      seen: [
        \`A-10-\${a0}\`,
        \`A-11-\${a1}\`,
        \`A-50-\${a2}\`,
        \`A-71-\${a0}\`,
        \`Between-70-\${a2}\`,
        \`Late-50-\${a2}\`,
        \`Late-71-\${a0}\`,
        \`Named-71-\${a2}\`,
        \`ToA-60-\${a0}\`,
        \`ToA-61-\${a1}\`,
        \`ToA-70-\${a2}\`,
        \`ToA-71-\${a2}\`,
      ],
    });
  });
});
`

// Sets the environment a user's shell would before the indexer reads it, then
// parses and runs the fixture.
let run = (~environment: dict<string>) => {
  environment->Dict.forEachWithKey((value, name) =>
    NodeJs.Process.process.env->Dict.set(name, value)
  )
  InternalTestIndexer.fromUserApi(~configYaml, ~schema, ~handlers, ~test)
}
