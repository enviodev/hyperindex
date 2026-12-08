// This file is needed to have control over TS version exports
// Some parts like the S export are impossible to implement
// on the ReScript side, so we need to do it here

import * as Sury from "sury";
import { $$BigInt as UtilsBigInt } from "./src/utils/Utils.res.mjs";
const bigintSchema = UtilsBigInt.schema;
import { schema as bigDecimalSchema } from "./src/bindings/BigDecimal.res.mjs";

export * from "./src/Envio.res.mjs";
export { indexer, createTestIndexer } from "./src/Api.res.mjs";
export { default as BigDecimal } from "bignumber.js";

// The context `transform` and `refine` callbacks receive: `s.fail` rejects the
// value with the message.
const makeEffectCtx = (schema) => ({
  schema,
  fail: (message) => {
    throw new Error(message);
  },
});

// envio's own `S`, mapped to sury. Keep it in step with `S` in index.d.ts:
// packages/envio-tests/test/testIndexer/EnvioSchemaApi_test.res calls every
// member declared there, so a declared member missing here fails that test.
export const S = {
  string: Sury.string,
  address: Sury.string,
  evmChainId: Sury.number,
  fuelChainId: Sury.number,
  svmChainId: Sury.number,
  jsonString: (schema, space) =>
    Sury.to(
      space === undefined ? Sury.jsonString : Sury.jsonStringWithSpace(space),
      schema
    ),
  boolean: Sury.boolean,
  int32: Sury.int32,
  number: Sury.number,
  bigint: bigintSchema,
  never: Sury.never,
  union: Sury.union,
  object: Sury.object,
  // Don't expose recursive for now, since it's too advanced
  // recursive: Sury.recursive,
  transform: (schema, parser, serializer) => {
    const transformed = Sury.to(schema, Sury.any, {
      decode: parser ? (value) => parser(value, ctx) : "never",
      encode: serializer ? (value) => serializer(value, ctx) : "never",
    });
    const ctx = makeEffectCtx(transformed);
    return transformed;
  },
  shape: Sury.shape,
  refine: (schema, refiner) => {
    const refined = Sury.refine(schema, (value) => {
      refiner(value, ctx);
      return true;
    });
    const ctx = makeEffectCtx(refined);
    return refined;
  },
  schema: Sury.schema,
  record: Sury.record,
  array: Sury.array,
  tuple: Sury.tuple,
  // sury's own `merge` refuses an object built with a definer, which envio's
  // `merge` has always accepted.
  merge: (schema1, schema2) =>
    Sury.to(Sury.unknown, Sury.any, {
      decode: (input) =>
        Object.assign(
          {},
          Sury.parseOrThrow(input, schema1),
          Sury.parseOrThrow(input, schema2)
        ),
      encode: (output) =>
        Object.assign(
          {},
          Sury.encodeOrThrow(output, schema1, Sury.unknown),
          Sury.encodeOrThrow(output, schema2, Sury.unknown)
        ),
    }),
  optional: Sury.optional,
  nullable: (schema) => Sury.union([schema, null]),
  bigDecimal: bigDecimalSchema,
  unknown: Sury.unknown,
  assertOrThrow: (data, schema) => Sury.assertInputOrThrow(data, schema),
  parseOrThrow: (data, schema) => Sury.parseOrThrow(data, schema),
};
