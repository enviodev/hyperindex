// The `S` a user imports from "envio": every member `index.d.ts` declares,
// called from a handler in its declared signature. A member declared there but
// missing from `index.js` fails the type-check or the run.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: envio-schema-api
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
type Probe {
  id: ID!
  value: String!
}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const throws = (fn: () => unknown): string | false => {
  try {
    fn();
    return false;
  } catch (error) {
    return error instanceof Error ? "threw" : "threw a non-Error";
  }
};

const unknownEffect = createEffect(
  { name: "unknownEffect", input: { id: S.string }, output: S.unknown, rateLimit: false },
  async ({ input }) => ({ echoed: input.id })
);

const userSchema = S.object((s) => ({
  id: s.field("id", S.string),
  age: s.field("age", S.int32),
}));
const flagsSchema = S.schema({ active: S.boolean, score: S.number });
const mergedSchema = S.merge(
  S.object((s) => ({ a: s.field("a", S.string) })),
  S.object((s) => ({ b: s.field("b", S.number) }))
);
const shapedSchema = S.shape(S.string, (value) => ({ value }));
const positiveSchema = S.refine(S.number, (value, s) => {
  if (value <= 0) {
    s.fail("Must be positive");
  }
});
const numericStringSchema = S.transform(
  S.string,
  (value) => Number(value),
  (value) => String(value)
);
const pairSchema = S.tuple((s) => [s.item(0, S.string), s.item(1, S.bigint)] as const);
const jsonPayloadSchema = S.jsonString(S.schema({ n: S.number }));
const colorSchema = S.union(["red", "green"]);
const withOptionalSchema = S.schema({ a: S.string, b: S.optional(S.number) });

type User = S.Output<typeof userSchema>;
type Flags = S.Infer<typeof flagsSchema>;
type NumericStringInput = S.Input<typeof numericStringSchema>;
const typedSchema: S.Schema<number, string> = numericStringSchema;

const refineError = (() => {
  try {
    S.parseOrThrow(-1, positiveSchema);
    return "did not throw";
  } catch (error) {
    return (error as Error).message.includes("Must be positive");
  }
})();

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ context }) => {
  const user: User = S.parseOrThrow({ id: "u1", age: 30 }, userSchema);
  const flags: Flags = S.parseOrThrow({ active: true, score: 1.5 }, flagsSchema);
  const numericStringInput: NumericStringInput = "42";
  const pair = S.parseOrThrow(["a", "7"], pairSchema);
  const assertedFlags: unknown = { active: false, score: 2 };
  S.assertOrThrow(assertedFlags, flagsSchema);

  const results = {
    string: S.parseOrThrow("hello", S.string),
    address: S.parseOrThrow("0x1111111111111111111111111111111111111111", S.address),
    boolean: S.parseOrThrow(true, S.boolean),
    int32: S.parseOrThrow(7, S.int32),
    int32Fraction: throws(() => S.parseOrThrow(1.5, S.int32)),
    number: S.parseOrThrow(1.5, S.number),
    bigint: S.parseOrThrow("10", S.bigint).toString(),
    bigintInvalid: throws(() => S.parseOrThrow("1.5", S.bigint)),
    bigintEmpty: throws(() => S.parseOrThrow("", S.bigint)),
    bigDecimal: S.parseOrThrow("1.5", S.bigDecimal).toString(),
    bigDecimalNaN: S.parseOrThrow("NaN", S.bigDecimal).toString(),
    bigDecimalInvalid: throws(() => S.parseOrThrow("abc", S.bigDecimal)),
    never: throws(() => S.parseOrThrow("anything", S.never)),
    unknown: S.parseOrThrow({ any: "value" }, S.unknown),
    union: S.parseOrThrow("red", colorSchema),
    unionInvalid: throws(() => S.parseOrThrow("blue", colorSchema)),
    object: user,
    schema: flags,
    withOptional: S.parseOrThrow({ a: "x" }, withOptionalSchema),
    merge: S.parseOrThrow({ a: "x", b: 2 }, mergedSchema),
    shape: S.parseOrThrow("hi", shapedSchema),
    refine: S.parseOrThrow(5, positiveSchema),
    refineError,
    transform: S.parseOrThrow(numericStringInput, typedSchema),
    tuple: [pair[0], pair[1].toString()],
    record: S.parseOrThrow({ x: 1, y: 2 }, S.record(S.number)),
    array: S.parseOrThrow([1, 2], S.array(S.int32)),
    jsonString: S.parseOrThrow('{"n":1}', jsonPayloadSchema),
    nullable: [S.parseOrThrow(null, S.nullable(S.string)), S.parseOrThrow("x", S.nullable(S.string))],
    optional: S.parseOrThrow(undefined, S.optional(S.string)) === undefined,
    assertOrThrow: assertedFlags,
    assertOrThrowInvalid: throws(() => S.assertOrThrow({ active: "no" }, flagsSchema)),
    parseOrThrowInvalid: throws(() => S.parseOrThrow(123, S.string)),
    effectWithUnknownOutput: await context.effect(unknownEffect, { id: "e1" }),
  };

  context.Probe.set({ id: "results", value: JSON.stringify(results) });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer, TestHelpers } from "envio";

const { Addresses } = TestHelpers;

describe("S from envio", () => {
  it("runs every declared member in its declared signature", async (t) => {
    const indexer = createTestIndexer();

    await indexer.process({
      chains: {
        1: {
          simulate: [
            {
              contract: "Token",
              event: "Transfer",
              params: { from: Addresses.mockAddresses[1], to: Addresses.defaultAddress, value: 1n },
            },
          ],
        },
      },
    });

    const probe = await indexer.Probe.getOrThrow("results");
    t.expect(JSON.parse(probe.value)).toEqual({
      string: "hello",
      address: "0x1111111111111111111111111111111111111111",
      boolean: true,
      int32: 7,
      int32Fraction: "threw",
      number: 1.5,
      bigint: "10",
      bigintInvalid: "threw",
      bigintEmpty: "threw",
      bigDecimal: "1.5",
      bigDecimalNaN: "NaN",
      bigDecimalInvalid: "threw",
      never: "threw",
      unknown: { any: "value" },
      union: "red",
      unionInvalid: "threw",
      object: { id: "u1", age: 30 },
      schema: { active: true, score: 1.5 },
      withOptional: { a: "x" },
      merge: { a: "x", b: 2 },
      shape: { value: "hi" },
      refine: 5,
      refineError: true,
      transform: 42,
      tuple: ["a", "7"],
      record: { x: 1, y: 2 },
      array: [1, 2],
      jsonString: { n: 1 },
      nullable: [null, "x"],
      optional: true,
      assertOrThrow: { active: false, score: 2 },
      assertOrThrowInvalid: "threw",
      parseOrThrowInvalid: "threw",
      effectWithUnknownOutput: { echoed: "e1" },
    });
  });
});
`,
)
