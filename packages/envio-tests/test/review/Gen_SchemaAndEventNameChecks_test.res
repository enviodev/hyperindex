// Inputs codegen accepts today although each one can only go wrong later, or
// silently means something other than what was written.
open Vitest

let configWithEvent = event =>
  `
name: gen-name-checks
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: ${event}
`

let handlers = `
import type { Entity } from "envio";
import { expectType, type TypeEqual } from "ts-expect";
`

describe("event params that share a name", () => {
  // An unnamed param is called `_<position>`, which a named param can already
  // be. Codegen emits `{ readonly _1: bigint; readonly _1: bigint }` and the
  // indexer then dies while loading the config with
  // `[rescript-schema] The field "_1" defined twice with incompatible schemas`,
  // which names neither the event nor config.yaml.
  it("are refused with an error that names the event", t => {
    let message = InternalTestIndexer.parseError(
      ~schema=`type A { id: ID! }`,
      ~configYaml=configWithEvent("Moved(uint256 _1, uint256)"),
    )
    t.expect((
      message->String.includes("[rescript-schema]"),
      message->String.includes("Moved"),
    )).toEqual((false, true))
  })
})

describe("a schema type named like a built-in scalar", () => {
  // `at: Timestamp!` always resolves to the built-in scalar, so the entity
  // `Timestamp` can never be referenced: the field the author wrote as a
  // relation is silently a `Date` column.
  it("is refused instead of being shadowed by the scalar", t => {
    let message = InternalTestIndexer.parseError(
      ~schema=`
type Timestamp {
  id: ID!
  blockNumber: Int!
}
type Swap {
  id: ID!
  at: Timestamp!
}
`,
      ~configYaml=configWithEvent("Moved(uint256 value)"),
    )
    t.expect(message->String.includes("Timestamp")).toBe(true)
  })
})

describe("a type extension", () => {
  // `extend type` (like `interface`, `union`, `input`) is dropped without a
  // word, so the fields it adds never reach the entity.
  it("adds its fields to the entity, or is refused", t => {
    let outcome = try {
      InternalTestIndexer.fromUserApi(
        ~schema=`
type Account {
  id: ID!
}
extend type Account {
  balance: BigInt!
}
`,
        ~configYaml=configWithEvent("Moved(uint256 value)"),
        ~handlers=handlers ++ `
expectType<TypeEqual<Entity<"Account">, { readonly id: string; readonly balance: bigint }>>(true);
`,
      )->ignore
      "accepted with the field"
    } catch {
    | JsExn(e) =>
      let message = e->JsExn.message->Option.getOr("")
      message->String.includes("Type errors") ? "accepted without the field" : "refused"
    }
    t.expect(outcome).not.toBe("accepted without the field")
  })
})
