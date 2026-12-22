@module("node:fs") external readFileSync: (string, string) => string = "readFileSync"
@module("node:path") @variadic external pathJoin: array<string> => string = "join"
@module("node:path") external pathDirname: string => string = "dirname"
@module("node:url") external fileURLToPath: string => string = "fileURLToPath"
@val external importMetaUrl: string = "import.meta.url"

// The schema, handler and test `envio init` contract import generates for
// params whose simulated value simulate checks (indexed params it takes as
// their hash, `T[N]` and `bytesN` by length, inside a struct too), run as the
// generated project would run them. The Rust test
// `generated_test_values_are_ones_simulate_accepts` pins the snapshot read here
// to what the generator writes.
let cliDir = pathJoin([pathDirname(fileURLToPath(importMetaUrl)), "..", "..", "..", "cli"])

let read = path => readFileSync(pathJoin([cliDir, path]), "utf8")

// The body follows the line closing the insta header, whose `expression:`
// line repeats the section markers.
let body = switch read(
  "src/codegen/snapshots/envio__codegen__contract_import_templates__test__generated_test_values_are_ones_simulate_accepts.snap",
)->String.split("\n---\n") {
| [_header, body] => body
| _ => JsError.throwWithMessage("Expected one insta header in the snapshot")
}

let section = (~after, ~before) =>
  switch body->String.split(after) {
  | [_, rest] => rest->String.split(before)->Array.getUnsafe(0)
  | _ => JsError.throwWithMessage(`Expected one "${after}" in the snapshot`)
  }

let _ = InternalTestIndexer.fromUserApi(
  // `envio init` writes `disable_default_cross_chain: true`, which the
  // generated test's expected entity (with its `chainId`) relies on.
  ~configYaml=read(
    "test/configs/simulate-defaults-config.yaml",
  ) ++ "disable_default_cross_chain: true\n",
  ~schema=body->String.split("// ---- handler ----")->Array.getUnsafe(0),
  ~handlers=section(~after="// ---- handler ----", ~before="// ---- test ----"),
  // The generated smoke test fetches from the chain's real source, so only the
  // simulate test runs.
  ~test=section(~after="// ---- test ----", ~before="describe(\"Indexer smoke test\""),
)
