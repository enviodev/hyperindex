open Vitest

// The indexes a directive resolves to are asserted where they are derived, in
// `packages/cli/src/postgres/schema_indexes.rs`; these are the directives the
// config refuses.

let configYaml = `
name: entity-index-directive
chains:
  - id: 1
    start_block: 0
`

let parse = schema => InternalTestIndexer.fromUserApi(~schema, ~configYaml).config

let parseError = schema => InternalTestIndexer.parseError(~schema, ~configYaml)

let schemaWith = index =>
  `
type TestEntity ${index} {
  id: ID!
  tokenId: Int!
  collection: String!
}
`

describe("@index(fields:) rejections", () => {
  it("Names the columns available when the entity has no such field", t => {
    t.expect(
      parseError(schemaWith(`@index(fields: ["missing", "tokenId"])`)),
    ).toBe(`schema.graphql:2:17: Invalid \`@index\` on \`TestEntity\`: \`missing\` is not a column of the entity.
  Available columns: \`id\`, \`tokenId\`, \`collection\`.`)
  })

  it("Rejects a @derivedFrom field, which has no column", t => {
    t.expect(
      parseError(`
type User @index(fields: ["tokens", "name"]) {
  id: ID!
  name: String!
  tokens: [Token!]! @derivedFrom(field: "owner")
}

type Token {
  id: ID!
  owner: User!
}
`),
    ).toBe(`schema.graphql:2:11: Invalid \`@index\` on \`User\`: \`tokens\` is a @derivedFrom field, which has no column.
  Use a stored field instead.`)
  })

  it("Rejects a lone id, which the primary key already indexes", t => {
    t.expect(
      parseError(schemaWith(`@index(fields: ["id"])`)),
    ).toBe(`schema.graphql:2:17: Invalid \`@index\` on \`TestEntity\`: \`id\` is the primary key, so it is already indexed.
  Remove the \`@index\` directive on it.`)
  })

  it("Rejects a column listed twice in one index", t => {
    t.expect(
      parseError(schemaWith(`@index(fields: ["tokenId", "tokenId"])`)),
    ).toBe(`schema.graphql:2:17: Invalid \`@index\` on \`TestEntity\`: \`tokenId\` is listed twice.
  List each column once: repeating it adds nothing to the index.`)
  })

  it("Rejects the same index declared twice", t => {
    t.expect(
      parseError(
        schemaWith(`@index(fields: ["tokenId", "collection"]) @index(fields: ["tokenId", "collection"])`),
      ),
    ).toBe(`schema.graphql:2:59: Invalid \`@index\` on \`TestEntity\`: the index over \`tokenId\`, \`collection\` is declared twice.
  Remove the duplicate \`@index\` directive.`)
  })

  it("Rejects an index over no columns", t => {
    t.expect(
      parseError(schemaWith(`@index(fields: [])`)),
    ).toBe(`schema.graphql:2:17: Invalid \`@index\` on \`TestEntity\`: no columns are listed.
  List the columns to index, e.g. \`@index(fields: ["tokenId", "owner"])\`.`)
  })

  it("Rejects a column indexed both on the field and on the entity", t => {
    t.expect(
      parseError(`
type TestEntity @index(fields: ["tokenId"]) {
  id: ID!
  tokenId: Int! @index
}
`),
    ).toBe(`schema.graphql:2:17: Invalid \`@index\` on \`TestEntity\`: \`tokenId\` is already marked \`@index\` on the field.
  Keep one of them: the \`@index\` on the field, or \`@index(fields: ["tokenId"])\` on the entity.`)
  })
})

describe("@index(include:)", () => {
  it("Reaches the config the storage builds its indexes from", t => {
    let config = parse(
      schemaWith(`@index(fields: ["tokenId", "collection"]) @index(fields: [["tokenId", "DESC"]], include: ["id", "collection"])`),
    )
    let entities = (
      config.native->Config.hostOf->(Utils.magic: Config.hostConfig => {"entities": array<{..}>})
    )["entities"]
    t.expect(
      entities->Array.map(entity => (entity["compositeIndices"], entity["coveringIndices"])),
    ).toEqual([
      (
        [
          [
            {"fieldName": "tokenId", "direction": "Asc"},
            {"fieldName": "collection", "direction": "Asc"},
          ],
        ],
        [
          {
            "fields": [{"fieldName": "tokenId", "direction": "Desc"}],
            "include": ["collection", "id"],
          },
        ],
      ),
    ])
  })
})

describe("@index(include:) rejections", () => {
  it("Names the columns available when an included field doesn't exist", t => {
    t.expect(
      parseError(schemaWith(`@index(fields: ["tokenId"], include: ["missing"])`)),
    ).toBe(`schema.graphql:2:17: Invalid \`@index\` on \`TestEntity\`: \`missing\` is not a column of the entity.
  Available columns: \`id\`, \`tokenId\`, \`collection\`.`)
  })

  it("Rejects a column that is both keyed on and included", t => {
    t.expect(
      parseError(schemaWith(`@index(fields: ["tokenId", "collection"], include: ["collection"])`)),
    ).toBe(`schema.graphql:2:17: Invalid \`@index\` on \`TestEntity\`: \`collection\` is both a key column in \`fields\` and listed in \`include\`.
  Drop it from \`include\`: the index already stores every column it is keyed on.`)
  })

  it("Rejects a column included twice", t => {
    t.expect(
      parseError(schemaWith(`@index(fields: ["tokenId"], include: ["collection", "collection"])`)),
    ).toBe(`schema.graphql:2:17: Invalid \`@index\` on \`TestEntity\`: \`collection\` is listed twice.
  List each column once: repeating it adds nothing to the index.`)
  })

  it("Rejects an include that lists nothing", t => {
    t.expect(
      parseError(schemaWith(`@index(fields: ["tokenId"], include: [])`)),
    ).toBe(`schema.graphql:2:17: Invalid \`@index\` on \`TestEntity\`: \`include\` lists no columns.
  List the columns the index should carry, e.g. \`include: ["balance"]\`, or drop \`include\`.`)
  })

  it("Rejects an included column given a direction", t => {
    t.expect(
      parseError(schemaWith(`@index(fields: ["tokenId"], include: [["collection", "DESC"]])`)),
    ).toBe(`schema.graphql:2:17: Invalid \`@index\` on \`TestEntity\`: \`include\` should list field names as strings, e.g. \`include: ["balance"]\`. An included column has no direction.`)
  })

  it("Rejects the same covering index declared twice, whatever order it includes in", t => {
    t.expect(
      parseError(
        schemaWith(`@index(fields: ["tokenId"], include: ["id", "collection"]) @index(fields: ["tokenId"], include: ["collection", "id"])`),
      ),
    ).toBe(`schema.graphql:2:76: Invalid \`@index\` on \`TestEntity\`: the index over \`tokenId\` including \`collection\`, \`id\` is declared twice.
  Remove the duplicate \`@index\` directive.`)
  })

  it("Rejects a covering index over a column already indexed on the field", t => {
    t.expect(
      parseError(`
type TestEntity @index(fields: ["tokenId"], include: ["collection"]) {
  id: ID!
  tokenId: Int! @index
  collection: String!
}
`),
    ).toBe(`schema.graphql:2:17: Invalid \`@index\` on \`TestEntity\`: \`tokenId\` is already marked \`@index\` on the field, and this index serves every query that one does.
  Remove the \`@index\` on the field.`)
  })

  it("Rejects an argument an index doesn't take", t => {
    t.expect(
      parseError(schemaWith(`@index(fields: ["tokenId"], includes: ["collection"])`)),
    ).toBe(`schema.graphql:2:17: Invalid \`@index\` on \`TestEntity\`: Unknown argument \`includes\`. An \`@index\` takes \`fields\` and, optionally, \`include\` and \`where\`.`)
  })
})

let partialSchemaWith = index =>
  `
enum Status {
  Pending
  Executed
}

type Tx ${index} {
  id: ID!
  safe: Safe! @index
  nonce: BigInt!
  blockNumber: Int!
  isExecuted: Boolean!
  status: Status!
  executedAt: Timestamp
  tags: [String!]!
  logs: [Log!]! @derivedFrom(field: "tx")
}

type Safe {
  id: ID!
}

type Log {
  id: ID!
  tx: Tx!
}
`

let partialError = index => parseError(partialSchemaWith(index))

describe("@index(where:)", () => {
  it("Reaches the config the storage builds its indexes from", t => {
    let config = parse(
      partialSchemaWith(`@index(fields: ["safe"], include: ["nonce"], where: { status: { _in: [Pending, "Executed"] }, isExecuted: { _eq: true }, blockNumber: { _lt: 200, _gte: 100 } })`),
    )
    let entities = (
      config.native->Config.hostOf->(Utils.magic: Config.hostConfig => {"entities": array<{..}>})
    )["entities"]
    t.expect(
      entities
      ->Array.filter(entity => entity["name"] === "Tx")
      ->Array.map(
        entity => (entity["compositeIndices"], entity["coveringIndices"], entity["partialIndices"]),
      ),
    ).toEqual([
      (
        undefined,
        undefined,
        [
          {
            "fields": [{"fieldName": "safe", "direction": "Asc"}],
            "include": ["nonce"],
            "where": [
              {
                "fieldName": "blockNumber",
                "operator": "_gte",
                "values": [{"number": "100"}->Obj.magic],
              },
              {
                "fieldName": "blockNumber",
                "operator": "_lt",
                "values": [{"number": "200"}->Obj.magic],
              },
              {
                "fieldName": "isExecuted",
                "operator": "_eq",
                "values": [{"boolean": true}->Obj.magic],
              },
              {
                "fieldName": "status",
                "operator": "_in",
                "values": [{"text": "Executed"}->Obj.magic, {"text": "Pending"}->Obj.magic],
              },
            ],
          },
        ],
      ),
    ])
  })
})

describe("@index(where: { _is_null })", () => {
  it("Reaches the config as a condition on a column of a type nothing else compares", t => {
    let config = parse(
      partialSchemaWith(`@index(fields: ["nonce"], where: { executedAt: { _is_null: false } })`),
    )
    let entities = (
      config.native->Config.hostOf->(Utils.magic: Config.hostConfig => {"entities": array<{..}>})
    )["entities"]
    t.expect(
      entities
      ->Array.filter(entity => entity["name"] === "Tx")
      ->Array.map(entity => entity["partialIndices"]),
    ).toEqual([
      [
        {
          "fields": [{"fieldName": "nonce", "direction": "Asc"}],
          "include": [],
          "where": [
            {"fieldName": "executedAt", "operator": "_is_null", "values": [{"boolean": false}]},
          ],
        },
      ],
    ])
  })
})

describe("@index(where:) rejections", () => {
  it("Names the columns available when a compared field doesn't exist", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { missing: { _eq: 1 } })`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`missing\` is not a column of the entity.
  Available columns: \`id\`, \`safe\`, \`nonce\`, \`blockNumber\`, \`isExecuted\`, \`status\`, \`executedAt\`, \`tags\`.`)
  })

  it("Rejects a @derivedFrom field, which has no column", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { logs: { _eq: "1" } })`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`logs\` is a @derivedFrom field, which has no column.
  Use a stored field instead.`)
  })

  it("Rejects a where with no conditions", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: {})`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`where\` has no conditions.
  Give the rows to index, e.g. \`where: { isActive: { _eq: true } }\`, or drop \`where\`.`)
  })

  it("Rejects a where that is not an object of fields", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: "isExecuted = true")`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`where\` should be an object of fields, each with the operators it is compared by, e.g. \`where: { isActive: { _eq: true } }\`.`)
  })

  it("Rejects a field compared by no operator", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { isExecuted: true })`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`where\` compares \`isExecuted\` by no operator. Give it one, e.g. \`isExecuted: { _eq: ... }\`.`)
  })

  it("Names the operators a where takes", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { blockNumber: { _neq: 1 } })`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`_neq\` is not an operator a \`where\` takes. Use one of \`_eq\`, \`_gt\`, \`_gte\`, \`_lt\`, \`_lte\`, \`_in\`, \`_is_null\`.`)
  })

  it("Rejects _is_null on a field that is never null", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { blockNumber: { _is_null: false } })`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`blockNumber\` is required, so it is never null.
  Drop \`_is_null\` on it, or make \`blockNumber\` optional.`)
  })

  it("Rejects _is_null given anything but true or false", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { executedAt: { _is_null: "no" } })`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`_is_null\` on \`executedAt\` takes \`true\` or \`false\`.
  Use \`executedAt: { _is_null: false }\` to index the rows where it is set.`)
  })

  it("Rejects a value of another type than the column", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { blockNumber: { _gte: "100" } })`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`"100"\` is not a value \`blockNumber\` can be compared to in \`where\`.
  Give \`_gte\` a whole number.`)
  })

  it("Rejects a BigInt given as anything but its digits", t => {
    t.expect(
      partialError(`@index(fields: ["blockNumber"], where: { nonce: { _gt: "1e30" } })`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`"1e30"\` is not a value \`nonce\` can be compared to in \`where\`.
  Give \`_gt\` a whole number, or a string of its digits.`)
  })

  it("Rejects null, which no comparison holds for", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { blockNumber: { _eq: null } })`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`null\` is not a value \`blockNumber\` can be compared to in \`where\`.
  Give \`_eq\` a whole number.`)
  })

  it("Rejects a Boolean compared by anything but equality", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { isExecuted: { _gt: false } })`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`isExecuted\` is a Boolean, which \`_gt\` can't compare.
  Use \`isExecuted: { _eq: true }\` or \`isExecuted: { _eq: false }\`.`)
  })

  it("Rejects an _in that is not a list of values", t => {
    t.expect((
      partialError(`@index(fields: ["nonce"], where: { blockNumber: { _in: 1 } })`),
      partialError(`@index(fields: ["nonce"], where: { blockNumber: { _in: [] } })`),
      partialError(`@index(fields: ["nonce"], where: { blockNumber: { _eq: [1] } })`),
    )).toEqual((
      `schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`_in\` on \`blockNumber\` should be a list of at least one value, e.g. \`blockNumber: { _in: [1, 2] }\`.`,
      `schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`_in\` on \`blockNumber\` should be a list of at least one value, e.g. \`blockNumber: { _in: [1, 2] }\`.`,
      `schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`_eq\` on \`blockNumber\` should be a single value. Only \`_in\` takes a list.`,
    ))
  })

  it("Rejects a column of a type a where can't compare", t => {
    t.expect((
      partialError(`@index(fields: ["nonce"], where: { executedAt: { _gt: "2024-01-01" } })`),
      partialError(`@index(fields: ["nonce"], where: { tags: { _eq: "a" } })`),
    )).toEqual((
      `schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`executedAt\` is a Timestamp, which a \`where\` can't compare.
  Restrict the index by a Boolean, Int, Float, BigInt, BigDecimal, String, ID, enum or entity field.`,
      `schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`tags\` is a list, which a \`where\` can't compare.
  Restrict the index by a Boolean, Int, Float, BigInt, BigDecimal, String, ID, enum or entity field.`,
    ))
  })

  it("Names the values of the enum when given another", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { status: { _in: [Executed, Failed] } })`),
    ).toBe(`Invalid \`@index\` on \`Tx\`: \`"Failed"\` is not a value of the enum \`Status\`, which \`status\` is.
  Use one of \`Pending\`, \`Executed\`.`)
  })

  it("Rejects an entity reference compared to something that is not its id", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { safe: { _eq: 1 } })`),
    ).toBe(`Invalid \`@index\` on \`Tx\`: \`1\` is not an id of \`Safe\`, which \`safe\` refers to.
  Give the id as a string.`)
  })

  it("Rejects the same partial index declared twice, however its where is spelled", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { blockNumber: { _gte: 1, _lt: 9 }, status: { _in: [Pending, Executed] } }) @index(fields: ["nonce"], where: { status: { _in: ["Executed", "Pending"] }, blockNumber: { _lt: 9, _gte: 1 } })`),
    ).toBe(`schema.graphql:7:118: Invalid \`@index\` on \`Tx\`: the index over \`nonce\` where \`blockNumber\` _gte 1, \`blockNumber\` _lt 9, \`status\` _in ["Executed", "Pending"] is declared twice.
  Remove the duplicate \`@index\` directive.`)
  })

  it("Rejects the same partial index declared twice when only a number's spelling differs", t => {
    t.expect(
      partialError(`@index(fields: ["blockNumber"], where: { nonce: { _gte: "0100" } }) @index(fields: ["blockNumber"], where: { nonce: { _gte: 100 } })`),
    ).toBe(`schema.graphql:7:77: Invalid \`@index\` on \`Tx\`: the index over \`blockNumber\` where \`nonce\` _gte 100 is declared twice.
  Remove the duplicate \`@index\` directive.`)
  })

  it("Rejects the same partial index declared twice, once as a list of one value", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { status: { _in: [Pending, Pending] } }) @index(fields: ["nonce"], where: { status: { _eq: Pending } })`),
    ).toBe(`schema.graphql:7:83: Invalid \`@index\` on \`Tx\`: the index over \`nonce\` where \`status\` _eq "Pending" is declared twice.
  Remove the duplicate \`@index\` directive.`)
  })

  it("Rejects text holding a zero byte, which Postgres can't store or compare", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { id: { _eq: "a\\u0000b" } })`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`id\` is compared to text holding a zero byte, which Postgres text never holds.
  Drop the zero byte from the value.`)
  })

  it("Rejects a where given twice", t => {
    t.expect(
      partialError(`@index(fields: ["nonce"], where: { blockNumber: { _gte: 1 } }, where: { isExecuted: { _eq: true } })`),
    ).toBe(`schema.graphql:7:9: Invalid \`@index\` on \`Tx\`: \`where\` is given twice. Put every condition in one \`where\`.`)
  })
})
