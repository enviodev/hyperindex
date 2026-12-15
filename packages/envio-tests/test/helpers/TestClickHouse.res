// Every indexer under test gets its own ClickHouse database, the same way it
// gets its own Postgres schema, so files can run in parallel against one server.
//
// A run reaches its database through the environment its config is loaded
// with.

let host = () =>
  switch NodeJs.Process.process.env->Dict.get("ENVIO_CLICKHOUSE_HOST") {
  | Some("") | None => "http://localhost:8123"
  | Some(host) => host
  }

let username = () =>
  switch NodeJs.Process.process.env->Dict.get("ENVIO_CLICKHOUSE_USERNAME") {
  | Some("") | None => "default"
  | Some(username) => username
  }

let password = () =>
  switch NodeJs.Process.process.env->Dict.get("ENVIO_CLICKHOUSE_PASSWORD") {
  | None => "testing"
  | Some(password) => password
  }

// Runs a statement over the HTTP interface, which needs no client dependency.
let exec: (~host: string, ~username: string, ~password: string, string) => promise<string> = %raw(`
async (host, username, password, query) => {
  const response = await fetch(host + "/", {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(username + ":" + password).toString("base64"),
    },
    body: query,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error("ClickHouse query failed (" + response.status + "): " + text);
  }
  return text;
}
`)

let query = statement => exec(~host=host(), ~username=username(), ~password=password(), statement)

let make = TestPgSchema.make

// The database of the run that last took one, for a test to read back.
%%private(let current = ref(None))

// The environment that points a run at `database`.
let use = (~database) => {
  current := Some(database)
  dict{
    "ENVIO_CLICKHOUSE_HOST": Null.make(host()),
    "ENVIO_CLICKHOUSE_USERNAME": Null.make(username()),
    "ENVIO_CLICKHOUSE_PASSWORD": Null.make(password()),
    "ENVIO_CLICKHOUSE_DATABASE": Null.make(database),
    "ENVIO_CLICKHOUSE_REPLICATED": Null.null,
    "ENVIO_CLICKHOUSE_DATABASE_ENGINE": Null.null,
  }
}

// The environment of a run with nowhere to reach ClickHouse.
let unset: dict<Null.t<string>> = dict{
  "ENVIO_CLICKHOUSE_HOST": Null.null,
  "ENVIO_CLICKHOUSE_USERNAME": Null.null,
  "ENVIO_CLICKHOUSE_PASSWORD": Null.null,
  "ENVIO_CLICKHOUSE_DATABASE": Null.null,
  "ENVIO_CLICKHOUSE_REPLICATED": Null.null,
  "ENVIO_CLICKHOUSE_DATABASE_ENGINE": Null.null,
}

let drop = async (~database) => {
  let _ = await query(`DROP DATABASE IF EXISTS \`${database}\``)
}

let currentDatabase = () =>
  switch current.contents {
  | Some(database) => database
  | None => JsError.throwWithMessage("No ClickHouse database is configured for this run.")
  }
