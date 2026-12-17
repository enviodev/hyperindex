open Vitest

describe("Hash", () => {
  it("string", t => {
    t.expect(Utils.Hash.makeOrThrow("hello")).toEqual(`"hello"`)
  })

  it("number", t => {
    t.expect(Utils.Hash.makeOrThrow(123)).toEqual(`123`)
  })

  it("boolean", t => {
    t.expect(Utils.Hash.makeOrThrow(true)).toEqual(`true`)
    t.expect(Utils.Hash.makeOrThrow(false)).toEqual(`false`)
  })

  it("null", t => {
    t.expect(Utils.Hash.makeOrThrow(%raw(`null`))).toEqual(`null`)
  })

  it("array", t => {
    t.expect(Utils.Hash.makeOrThrow(%raw(`[1,2,true]`))).toEqual(`[1,2,true]`)
  })

  it("object", t => {
    t.expect(Utils.Hash.makeOrThrow(%raw(`{a:1,b:2,}`))).toEqual(`{"a":1,"b":2}`)
    t.expect(
      Utils.Hash.makeOrThrow(%raw(`{b:2,a:1,}`)),
      ~message="Order of keys should not matter",
    ).toEqual(`{"a":1,"b":2}`)
  })

  it("object with undefined field", t => {
    t.expect(Utils.Hash.makeOrThrow(%raw(`{a:1,b:undefined,c:3}`))).toEqual(`{"a":1,"c":3}`)
    t.expect(Utils.Hash.makeOrThrow(%raw(`{a:undefined,b:2,c:3}`))).toEqual(`{"b":2,"c":3}`)
  })

  it("bigint", t => {
    t.expect(Utils.Hash.makeOrThrow(%raw(`BigInt(123)`))).toEqual(`"123"`)
  })

  it("bigdecimal", t => {
    t.expect(Utils.Hash.makeOrThrow(BigDecimal.fromString("123"))).toEqual(`"123"`)
  })

  it("set", t => {
    t->toThrowErrorEqual(
      () => {
        Utils.Hash.makeOrThrow(Utils.Set.fromArray(["1", "2"]))
      },
      `Failed to get hash for Set. If you're using a custom Sury schema make it based on the string type with a decoder: const myTypeSchema = S.transform(S.string, undefined, (yourType) => yourType.toString())`,
    )
  })

  it("symbol", t => {
    t.expect(Utils.Hash.makeOrThrow(%raw(`Symbol("hello")`))).toEqual(`Symbol(hello)`)
  })

  it("function", t => {
    t.expect(Utils.Hash.makeOrThrow(%raw(`function() {}`))).toEqual(`function() {}`)
  })

  it("undefined", t => {
    t.expect(Utils.Hash.makeOrThrow(%raw(`undefined`))).toEqual(`null`)
  })

  it("nested object", t => {
    t.expect(Utils.Hash.makeOrThrow(%raw(`{a: {b: 1}}`))).toEqual(`{"a":{"b":1}}`)
  })

  it("nested array", t => {
    t.expect(Utils.Hash.makeOrThrow(%raw(`[1, [2, 3]]`))).toEqual(`[1,[2,3]]`)
  })
})
