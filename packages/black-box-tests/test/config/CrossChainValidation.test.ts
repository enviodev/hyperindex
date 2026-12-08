import { describe, expect, it } from "vitest";
import { type CommandResult, rejectedConfig, runCodegen } from "../../src/runProject.ts";

const configYaml = ({ disableDefaultCrossChain = true, storage = "" } = {}) => `
name: cross-chain
${disableDefaultCrossChain ? "disable_default_cross_chain: true" : ""}
contracts:
  - name: Counters
    events:
      - event: Bumped(uint256 amount)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Counters
        address: "0x1111111111111111111111111111111111111111"
  - id: 137
    start_block: 0
    contracts:
      - name: Counters
        address: "0x1111111111111111111111111111111111111111"
${storage}`;

const codegen = (schema: string, options?: Parameters<typeof configYaml>[0]) =>
  runCodegen({ "config.yaml": configYaml(options), "schema.graphql": schema });

const accepted: CommandResult = { exitCode: 0, stdout: "", stderr: "" };

const chainIdReservedMessage = (entity: string, field: string) =>
  `\`${entity}.${field}\` is not allowed, since envio sets \`chainId\` on every per-chain entity for you. Either rename the field, or add \`@crossChain\` to \`${entity}\`, so its rows are shared across chains and the field is yours to set.`;

describe("Cross-chain schema validation", () => {
  it("Rejects @crossChain when entities are already cross-chain by default", async () => {
    expect(
      await codegen(
        `
type Counter {
  id: ID!
  count: BigInt!
}
type GlobalCounter @crossChain {
  id: ID!
  count: BigInt!
}
`,
        { disableDefaultCrossChain: false },
      ),
    ).toEqual(
      rejectedConfig(
        "@crossChain on `GlobalCounter` has no effect because entities are cross-chain by default. Set `disable_default_cross_chain: true` in config.yaml to make entities per-chain, or remove the directive.",
      ),
    );
  });

  it("Reserves the chain-id names on per-chain entities only", async () => {
    const withChainIdField = `
type Counter {
  id: ID!
  chainId: Int!
}
`;
    expect([
      await codegen(withChainIdField),
      // Cross-chain entities have nothing appended, so the name is free.
      await codegen(withChainIdField, { disableDefaultCrossChain: false }),
      await codegen(`
type Counter @crossChain {
  id: ID!
  chainId: Int!
}
`),
    ]).toEqual([rejectedConfig(chainIdReservedMessage("Counter", "chainId")), accepted, accepted]);
  });

  // Which spelling the column takes depends on the backend's
  // `column_name_format`, but a name a user may give a field shouldn't: both
  // are reserved wherever the entity is stored.
  it("Reserves both spellings regardless of the storage backends", async () => {
    const snakeCaseClickHouse = `storage:
  postgres:
    column_name_format: original
  clickhouse:
    column_name_format: snake_case
`;
    const withField = (field: string) => `
type Counter {
  id: ID!
  ${field}: Int!
}
`;
    expect([
      await codegen(withField("chainId")),
      await codegen(withField("chain_id")),
      await codegen(withField("chainId"), { storage: snakeCaseClickHouse }),
      await codegen(withField("chain_id"), { storage: snakeCaseClickHouse }),
    ]).toEqual([
      rejectedConfig(chainIdReservedMessage("Counter", "chainId")),
      rejectedConfig(chainIdReservedMessage("Counter", "chain_id")),
      rejectedConfig(chainIdReservedMessage("Counter", "chainId")),
      rejectedConfig(chainIdReservedMessage("Counter", "chain_id")),
    ]);
  });

  // A derived field has no column of its own, so a check that only looked at
  // physical columns let it through, and the appended chain id then collided
  // with it on the entity's GraphQL surface.
  it("Rejects a @derivedFrom field that claims the chain-id name", async () => {
    expect(
      await codegen(`
type Counter {
  id: ID!
  chainId: [Tally!]! @derivedFrom(field: "counter")
}
type Tally {
  id: ID!
  counter: Counter!
}
`),
    ).toEqual(rejectedConfig(chainIdReservedMessage("Counter", "chainId")));
  });

  it("Rejects a cross-chain entity referencing a per-chain one", async () => {
    expect(
      await codegen(`
type Counter {
  id: ID!
}
type GlobalCounter @crossChain {
  id: ID!
  counter: Counter!
}
`),
    ).toEqual(
      rejectedConfig(`Schema validation failed:

Cross-chain entities referencing per-chain entities:
  - \`GlobalCounter\`.\`counter\` references \`Counter\`, which is per-chain.

A reference stores only the referenced entity's id, and a per-chain id needs a chain to resolve. Fixes:
  - Make the referenced entities cross-chain with \`@crossChain\`, or
  - Remove \`@crossChain\` from the entities listed above so they resolve the reference within their own chain.`),
    );
  });

  it("Allows every other combination of reference scopes", async () => {
    expect([
      // per-chain -> per-chain: resolved within the referencing entity's chain.
      await codegen(`
type Counter { id: ID! }
type Tally { id: ID! counter: Counter! }
`),
      // per-chain -> cross-chain: a cross-chain id is global.
      await codegen(`
type Counter @crossChain { id: ID! }
type Tally { id: ID! counter: Counter! }
`),
      // cross-chain -> cross-chain.
      await codegen(`
type Counter @crossChain { id: ID! }
type Tally @crossChain { id: ID! counter: Counter! }
`),
      // Nothing is per-chain at all.
      await codegen(
        `
type Counter { id: ID! }
type Tally { id: ID! counter: Counter! }
`,
        { disableDefaultCrossChain: false },
      ),
    ]).toEqual([accepted, accepted, accepted, accepted]);
  });

  it("Rejects a @derivedFrom whose forward reference crosses scopes", async () => {
    expect(
      await codegen(`
type Counter {
  id: ID!
  tallies: [Tally!]! @derivedFrom(field: "counter")
}
type Tally @crossChain {
  id: ID!
  counter: Counter!
}
`),
    ).toEqual(
      rejectedConfig(`Schema validation failed:

Cross-chain entities referencing per-chain entities:
  - \`Tally\`.\`counter\` references \`Counter\`, which is per-chain.

A reference stores only the referenced entity's id, and a per-chain id needs a chain to resolve. Fixes:
  - Make the referenced entities cross-chain with \`@crossChain\`, or
  - Remove \`@crossChain\` from the entities listed above so they resolve the reference within their own chain.`),
    );
  });
});
