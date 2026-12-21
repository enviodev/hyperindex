@val @scope("JSON") external stringify: unknown => string = "stringify"
@val @scope("Array") external isArray: unknown => bool = "isArray"
%%private(let isDate: unknown => bool = %raw(`(value) => value instanceof Date`))
@send external toISOString: unknown => string = "toISOString"

// A plain object's keys in one order. Anything else (an array, a Uint8Array, a
// boxed primitive) is left for `JSON.stringify` to spell as it always does.
%%private(
  let withSortedKeys: (string, unknown) => unknown = %raw(`(_, value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }`)
)
@val @scope("JSON")
external stringifyWith: (unknown, (string, unknown) => unknown) => string = "stringify"

// jsonb refuses the NUL character however it is spelled, and `JSON.stringify`
// spells it `\u0000`: an escape after an even run of backslashes, which leaving
// out is what lets the rest of the document be stored. A raw NUL byte never
// reaches here escaped, and the addon leaves those out of every parameter.
%%private(
  let storable = json =>
    json
    ->String.replaceRegExp(/(?<=(?:^|[^\\])(?:\\\\)*)\\u0000/g, "")
    ->Utils.replaceLoneSurrogateEscapes
)

// A document as the text a jsonb column stores, which keeps no key order of
// its own.
let stringifyDocument = (value: unknown): string => value->stringify->storable

// A document's text, spelled one way whatever order its keys were set in.
let sortedDocument = (value: unknown): string => value->stringifyWith(withSortedKeys)

// JSON has no bigint: `JSON.stringify` refuses one without saying where.
exception BigIntInDocument

let bigIntInDocumentMessage = (~column) =>
  `A bigint cannot be stored in the \`${column}\` Json field: JSON has no bigint. Store it as a string, for example with \`.toString()\`.`

%%private(
  let withSortedKeysRefusingBigInt = (key, value) =>
    typeof(value) == #bigint ? throw(BigIntInDocument) : withSortedKeys(key, value)
)

// A document as ClickHouse stores and filters it, which compares documents as
// their text.
let canonicalDocument = (value: unknown): string =>
  value->stringifyWith(withSortedKeysRefusingBigInt)->storable

// Every parameter reaches the server as text: the statement's own casts say
// what type to read it back as, so a value only has to render itself.
let rec render = (value: unknown): string =>
  if isArray(value) {
    let elements = value->(Utils.magic: unknown => array<unknown>)
    let rendered = Array.make(~length=elements->Array.length, "")
    elements->Array.forEachWithIndex((element, index) =>
      rendered->Array.setUnsafe(
        index,
        switch element->(Utils.magic: unknown => Nullable.t<unknown>)->Nullable.toOption {
        | None => "NULL"
        // A sub-array is written unquoted: that is how Postgres spells a
        // further dimension rather than an element of this one.
        | Some(element) if isArray(element) => render(element)
        | Some(element) => quote(render(element))
        },
      )
    )
    "{" ++ rendered->Array.join(",") ++ "}"
  } else {
    switch value->typeof {
    | #string => value->(Utils.magic: unknown => string)
    | #boolean => value->(Utils.magic: unknown => bool) ? "t" : "f"
    | #object =>
      switch value->Utils.Bytes.asUint8Array {
      | Some(bytes) => "\\x" ++ bytes->Utils.Bytes.toHex
      | None => isDate(value) ? value->toISOString : stringifyDocument(value)
      }
    // A number, or a bigint that would refuse a number's own `toString`.
    | _ => String.make(value)
    }
  }
// Inside quotes only the quote and the backslash still mean anything, so
// quoting spares this from knowing which characters the element type treats as
// special: a comma in a text element, a brace in JSON, the `\x` a bytea
// literal starts with.
and quote = rendered => {
  let escaped = rendered->String.replaceAll("\\", "\\\\")->String.replaceAll("\"", "\\\"")
  `"${escaped}"`
}

let params = (values: array<unknown>): array<Null.t<string>> =>
  values->Array.map(value =>
    switch value->(Utils.magic: unknown => Nullable.t<unknown>)->Nullable.toOption {
    | None => Null.null
    | Some(value) => Null.make(render(value))
    }
  )

// The rows come back as plain objects keyed by the column names the statement
// selected. The server decides what is in them, so the caller names their shape.
let queryForTests = (client, sql, ~params as values: array<unknown>=[]): promise<array<'row>> =>
  client
  ->StorageClient.queryForTests(sql, ~params=params(values))
  ->(Utils.magic: promise<array<dict<unknown>>> => promise<array<'row>>)
