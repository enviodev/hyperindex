open Vitest

// The indexer keeps tables and views of its own beside the entities':
// raw_events, envio_chains, envio_checkpoints, envio_addresses, _meta,
// chain_metadata. An entity or enum that takes one of those names (or two
// names Postgres folds onto one type name) has to be refused when the schema
// is read, with an error naming it. Today the schema is accepted and the run
// either stops at start with the server's bare "already exists", or starts and
// writes the entity's rows into the indexer's own table.

let configYaml = `
name: pg-reserved-table-names
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
`

let schemaError = schema =>
  switch Scenario.make(~configYaml, ~schema) {
  | _ => None
  | exception exn => exn->Utils.exnMessage
  }

describe("A schema whose names collide with the indexer's own tables", () => {
  it("is refused for an entity named like an internal table or view", t => {
    t.expect(
      ["raw_events", "envio_chains", "envio_addresses", "chain_metadata", "_meta"]->Array.map(
        name => (name, schemaError(`type ${name} { id: ID! name: String! }`)->Option.isSome),
      ),
    ).toEqual([
      ("raw_events", true),
      ("envio_chains", true),
      ("envio_addresses", true),
      ("chain_metadata", true),
      ("_meta", true),
    ])
  })

  it("is refused for names Postgres folds onto one type", t => {
    t.expect((
      schemaError(`enum Kind { A B } enum KIND { C D } type Item { id: ID! a: Kind! b: KIND! }`)->Option.isSome,
      schemaError(`enum Kind { A B } type kind { id: ID! a: Kind! }`)->Option.isSome,
    )).toEqual((true, true))
  })
})
