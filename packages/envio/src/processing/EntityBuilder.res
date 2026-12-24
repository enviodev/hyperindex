// Builds an entity from the values Rust hands over for one row, in field order.
// Compiled per entity, so a row is one object literal with every field in place
// and no schema is walked: a handler's read by id goes through here.

type t = array<unknown> => Internal.entity

// How a value becomes a field's: written into the literal where it is one of
// the common types, the field's schema otherwise.
type conversion = AsIs | BigInt | BigDecimal | Date | Json | JsonList | BySchema

let conversionOf = ({fieldType, isArray}: Table.field) =>
  switch fieldType {
  | Json if isArray => JsonList
  | _ if isArray => BySchema
  | String | Enum(_) | Int32 | Number | Boolean | SmallInt | Uint32 => AsIs
  | BigInt(_) => BigInt
  | BigDecimal(_) => BigDecimal
  | Date => Date
  | Json => Json
  | UInt52 | UInt64 | Bytea | ChainId | Serial | BigSerial => BySchema
  }

type compiledField = {
  name: string,
  conversion: conversion,
  isNullable: bool,
  parse: unknown => unknown,
}

let compile: (array<compiledField>, string => BigDecimal.t) => t = %raw(`(fields, toBigDecimal) => {
  const expression = ({conversion, isNullable}, at) => {
    const value = "v[" + at + "]";
    const converted =
      conversion === "AsIs" ? value
      : conversion === "BigInt" ? "BigInt(" + value + ")"
      : conversion === "BigDecimal" ? "toBigDecimal(" + value + ")"
      : conversion === "Date" ? "new Date(" + value + ")"
      : conversion === "Json" ? "JSON.parse(" + value + ")"
      : conversion === "JsonList" ? value + ".map((document) => JSON.parse(document))"
      : "parse[" + at + "](" + value + ")";
    return isNullable && conversion !== "BySchema"
      ? "(" + value + " === null ? undefined : " + converted + ")"
      : converted;
  };
  return new Function(
    "parse", "toBigDecimal",
    "return (v) => ({" +
      fields.map((field, at) => JSON.stringify(field.name) + ": " + expression(field, at)).join(", ") +
      "});",
  )(fields.map((field) => field.parse), toBigDecimal);
}`)

let of_: Table.table => t = Utils.WeakMap.memoize((table: Table.table) =>
  table.fields
  ->Array.filterMap(field =>
    switch field {
    | Field({isChainId: true}) | DerivedFrom(_) => None
    | Field(field) =>
      Some({
        name: field->Table.getApiFieldName,
        conversion: field->conversionOf,
        isNullable: field.isNullable,
        parse: value => value->S.parseOrThrow(field.fieldSchema),
      })
    }
  )
  ->compile(BigDecimal.fromStringUnsafe)
)
