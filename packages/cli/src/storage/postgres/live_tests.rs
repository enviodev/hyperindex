//! The client against a real server: the decoding, and what happens when a
//! connection dies or a statement fails mid-transaction.
//!
//! A decoding case asks Postgres for a value twice: once in the binary this
//! decodes, and once as the text it renders itself. The schemas on the
//! JavaScript side are written against the text form, so anywhere the two
//! disagree is a value they would misread.
//!
//! Ignored by a plain `cargo test`, which starts no server. Run with
//! `cargo test --lib postgres::live -- --ignored --test-threads=1`, which
//! starts its own.

use super::client::{MAX_PREPARED_STATEMENTS, PgClient, PgConnectionOptions, SslSetting};
use super::param::Param;
use futures_util::future;

use crate::storage::columnar::{Arena, ColumnKind, ColumnSpec};
use crate::storage::effect_cache::CacheFile;
use crate::storage::rows::{Cell, ReadKind};
use crate::test_servers;

pub(crate) fn client() -> PgClient {
    client_with(2)
}

/// One connection, so that what happens to it is what the next statement finds.
pub(crate) fn pinned_client() -> PgClient {
    client_with(1)
}

fn client_with(max_connections: usize) -> PgClient {
    PgClient::connect(PgConnectionOptions {
        host: "127.0.0.1".to_string(),
        port: test_servers::postgres().port,
        user: "postgres".to_string(),
        password: test_servers::PASSWORD.to_string(),
        database: "postgres".to_string(),
        ssl: SslSetting::Disable,
        max_connections,
        application_name: Some("envio-live-test".to_string()),
        extra_ca_file: None,
        connect_timeout: std::time::Duration::from_secs(30),
        keepalive: super::client::Keepalive::default(),
    })
    .expect("the pool is built from a static configuration")
}

/// Asks for `expression` as a value and as its own text, and returns both.
async fn both(client: &PgClient, expression: &str) -> (Cell<'static>, Option<String>) {
    let sql = format!("SELECT ({expression}) AS value, ({expression})::text AS rendered");
    let (rows, _) = client
        .query(&sql, &[])
        .await
        .unwrap_or_else(|error| panic!("`{sql}` failed: {error:#}"));
    let row = rows.first().expect("one row");
    let rendered = if let Cell::Str(rendered) = row.get::<_, Cell>(1) {
        Some(rendered.into_owned())
    } else {
        None
    };
    (row.get::<_, Cell>(0).into_owned(), rendered)
}

/// Everything Postgres renders as text should come back from binary spelled the
/// same way. `numeric` is the one this is really here for: it is the only type
/// whose value carries a scale, and the only one a float round trip would
/// quietly round.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn text_and_binary_agree_on_every_numeric() {
    let client = client();
    let expressions = [
        "0::numeric",
        "1.25::numeric",
        "1.50::numeric(10,2)",
        "0.00::numeric(10,2)",
        "(-1.25)::numeric",
        "0.5::numeric",
        "0.0001::numeric",
        "12345.6789::numeric",
        "10000::numeric",
        "99999999999999999999999999999999999999::numeric",
        "(-99999999999999999999999999999999999999)::numeric",
        "0.000000000000000000000001::numeric",
        "12.00010000::numeric(20,8)",
        "'NaN'::numeric",
    ];
    for expression in expressions {
        let (value, rendered) = both(&client, expression).await;
        assert_eq!(
            value,
            Cell::Str(rendered.clone().unwrap().into()),
            "`{expression}` decoded to {value:?} but Postgres renders it as {rendered:?}"
        );
    }
}

#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn the_integer_types_keep_their_javascript_shape() {
    let client = client();
    let cases = [
        ("0::int2", Cell::Num(0.0)),
        ("(-7)::int2", Cell::Num(-7.0)),
        ("2147483647::int4", Cell::Num(2147483647.0)),
        ("(-2147483648)::int4", Cell::Num(-2147483648.0)),
        // Past what a double holds exactly, which is why it is text.
        (
            "9007199254740993::int8",
            Cell::Str("9007199254740993".into()),
        ),
        (
            "(-9223372036854775808)::int8",
            Cell::Str("-9223372036854775808".into()),
        ),
        ("true", Cell::Bool(true)),
        ("false", Cell::Bool(false)),
        ("1.5::float8", Cell::Num(1.5)),
        ("(-0.25)::float4", Cell::Num(-0.25)),
    ];
    for (expression, expected) in cases {
        let (value, _) = both(&client, expression).await;
        assert_eq!(value, expected, "`{expression}`");
    }
}

#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn text_bytea_and_json_come_back_as_themselves() {
    let client = client();
    let cases = [
        ("'hello'::text", Cell::Str("hello".into())),
        ("''::text", Cell::Str("".into())),
        (
            "'h\u{e9}llo \u{1f600}'::text",
            Cell::Str("h\u{e9}llo \u{1f600}".into()),
        ),
        (
            "'\\xdeadbeef'::bytea",
            Cell::Bytes(vec![0xde, 0xad, 0xbe, 0xef].into()),
        ),
        ("'\\x'::bytea", Cell::Bytes(vec![].into())),
        (r#"'{"a": 1}'::jsonb"#, Cell::Str(r#"{"a": 1}"#.into())),
        ("'null'::jsonb", Cell::Str("null".into())),
    ];
    for (expression, expected) in cases {
        let (value, _) = both(&client, expression).await;
        assert_eq!(value, expected, "`{expression}`");
    }
}

/// Postgres counts from 2000 and JavaScript from 1970, so an epoch that is not
/// shifted lands thirty years out: far enough to be obvious in a test and
/// quiet enough to miss in a column.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn timestamps_land_on_the_javascript_epoch() {
    let client = client();
    let cases = [
        ("'1970-01-01T00:00:00Z'::timestamptz", 0.0),
        ("'2000-01-01T00:00:00Z'::timestamptz", 946_684_800_000.0),
        (
            "'2009-02-13T23:31:30.123Z'::timestamptz",
            1_234_567_890_123.0,
        ),
        ("'1969-12-31T23:59:59Z'::timestamptz", -1000.0),
        ("'1970-01-01'::date", 0.0),
        ("'2009-02-13'::date", 1_234_483_200_000.0),
    ];
    for (expression, millis) in cases {
        let (value, rendered) = both(&client, expression).await;
        assert_eq!(
            value,
            Cell::Timestamp(millis),
            "`{expression}` ({rendered:?})"
        );
    }
}

#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_null_column_is_null_whatever_its_type() {
    let client = client();
    for expression in [
        "NULL::text",
        "NULL::int8",
        "NULL::numeric",
        "NULL::bytea",
        "NULL::timestamptz",
        "NULL::jsonb",
    ] {
        let (value, _) = both(&client, expression).await;
        assert_eq!(value, Cell::Null, "`{expression}`");
    }
}

/// Parameters go out as text and have to come back as the same value, which is
/// what says the text encoding and the server's own parsing agree.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_text_parameter_round_trips() {
    let client = client();
    let cases = [
        (
            "$1::text",
            Param::Text("plain".to_string()),
            Cell::Str("plain".into()),
        ),
        (
            "$1::text",
            Param::Text("with 'quotes' and \\ backslash".to_string()),
            Cell::Str("with 'quotes' and \\ backslash".into()),
        ),
        (
            "$1::numeric",
            Param::Text("1.50".to_string()),
            Cell::Str("1.50".into()),
        ),
        (
            "$1::int8",
            Param::Text("9007199254740993".to_string()),
            Cell::Str("9007199254740993".into()),
        ),
        (
            "$1::bytea",
            Param::Text("\\xdeadbeef".to_string()),
            Cell::Bytes(vec![0xde, 0xad, 0xbe, 0xef].into()),
        ),
        ("$1::text", Param::Null, Cell::Null),
    ];
    for (expression, param, expected) in cases {
        let sql = format!("SELECT {expression} AS value");
        let (rows, _) = client
            .query(&sql, std::slice::from_ref(&param))
            .await
            .unwrap_or_else(|error| panic!("`{sql}` with {param:?} failed: {error:#}"));
        assert_eq!(
            rows[0].get::<_, Cell>(0),
            expected,
            "`{sql}` with {param:?}"
        );
    }
}

/// An array parameter is one text literal, and the elements have to survive the
/// characters that literal reads: a comma, a brace, a quote, a backslash.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn an_array_parameter_survives_its_own_punctuation() {
    let client = client();
    let elements = [
        "a,b",
        "{nested}",
        "has \"quotes\"",
        "back\\slash",
        "",
        "NULL",
    ];
    let literal = text_literal(&elements.map(Some));
    let (rows, _) = client
        .query(
            "SELECT unnest($1::text[]) AS value",
            &[Param::Text(literal.clone())],
        )
        .await
        .unwrap_or_else(|error| panic!("`{literal}` failed: {error:#}"));
    let read = rows
        .iter()
        .map(|row| row.get::<_, Option<String>>(0))
        .collect::<Vec<_>>();
    assert_eq!(
        read,
        elements.map(|e| Some(e.to_string())).to_vec(),
        "from {literal}"
    );
}

/// Every column of every row, rendered as its slot says.
fn plain_params(arena: &Arena) -> Vec<Param> {
    let sources = arena
        .columns()
        .iter()
        .map(|column| super::write::Source::Staged {
            column,
            render: super::write::Render::Plain,
        })
        .collect::<Vec<_>>();
    let rows = (0..arena.rows()).collect::<Vec<_>>();
    super::write::unnest_params(&sources, &rows).expect("the rows render")
}

/// A column of text as the literal the write path renders for it, so what goes
/// to the server here is what an insert would send.
fn text_literal(values: &[Option<&str>]) -> String {
    let mut arena = Arena::new_filled(values.len(), &[ColumnSpec::Scalar(ColumnKind::Text)]);
    for (row, value) in values.iter().enumerate() {
        match value {
            Some(value) => arena.set_bytes(0, row, value.as_bytes()),
            None => arena.mark_null(0, row),
        }
    }
    arena.seal(&["value".to_string()]).unwrap();
    match plain_params(&arena).remove(0) {
        Param::Text(literal) => literal,
        Param::Null => unreachable!("a column renders as a literal"),
    }
}

/// The one an array literal cannot quote: quoted, it would be the four-letter
/// word rather than the absence of a value.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn an_array_keeps_null_apart_from_the_word() {
    let client = client();
    let literal = text_literal(&[None, Some("NULL")]);
    let (rows, _) = client
        .query(
            "SELECT unnest($1::text[]) AS value",
            &[Param::Text(literal)],
        )
        .await
        .unwrap();
    assert_eq!(
        rows.iter()
            .map(|row| row.get::<_, Option<String>>(0))
            .collect::<Vec<_>>(),
        vec![None, Some("NULL".to_string())]
    );
}

/// Array columns go into a list slot: the elements laid out as a column of
/// their own, and a row boundary saying which of them belong to which row.
/// `[Bytes!]!` is why they cannot travel as text the way a JSON document does.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn array_columns_lay_out_as_lists() {
    let client = client();
    let (rows, columns) = client
        .query(
            "SELECT * FROM (VALUES \
               (ARRAY['a','bb']::text[], ARRAY[1,2,3]::int4[], ARRAY['\\xde'::bytea]), \
               (ARRAY[]::text[],         ARRAY[]::int4[],      ARRAY[]::bytea[]), \
               (ARRAY['c']::text[],      NULL::int4[],         ARRAY[NULL]::bytea[]) \
             ) AS t(texts, ints, blobs)",
            &[],
        )
        .await
        .expect("the query runs");

    let result = super::rows::into_result(&rows, &columns).expect("the rows lay out");
    let arena = &result.arena;

    assert_eq!(
        (
            arena.rows(),
            result
                .columns
                .iter()
                .map(|column| column.kind)
                .collect::<Vec<_>>(),
            // the null array in the third row, and nothing else
            (0..3)
                .map(|row| arena.columns()[1].is_null(row))
                .collect::<Vec<_>>(),
        ),
        (
            3,
            vec![ReadKind::List, ReadKind::List, ReadKind::List],
            vec![false, false, true],
        )
    );
}

/// Every column type the schema can declare, in one result, laid out without
/// complaint. The point is coverage of `into_result`'s dispatch rather than of
/// any one value.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn every_column_type_lays_out() {
    let client = client();
    let (rows, columns) = client
        .query(
            "SELECT 'x'::text, 1::int4, 1::int8, 1.5::float8, 1.25::numeric, true, \
             '\\xde'::bytea, now()::timestamptz, '{\"a\":1}'::jsonb, \
             ARRAY['a']::text[], ARRAY[1]::int4[], ARRAY[1.25]::numeric[]",
            &[],
        )
        .await
        .expect("the query runs");
    let result = super::rows::into_result(&rows, &columns).expect("the rows lay out");
    assert_eq!(result.arena.rows(), 1);
}

/// A query matching nothing still has to describe its columns, or the other
/// side has nothing to build views over.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn an_empty_result_still_describes_its_columns() {
    let client = client();
    let (rows, columns) = client
        .query(
            "SELECT 'x'::text AS a, ARRAY[1]::int4[] AS b WHERE false",
            &[],
        )
        .await
        .expect("the query runs");
    let result = super::rows::into_result(&rows, &columns).expect("the rows lay out");
    assert_eq!((result.arena.rows(), result.arena.columns().len()), (0, 2));
}

/// A transaction holds one connection, so a temporary table made inside it is
/// visible to every statement in it and gone with it.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_transaction_commits_what_it_did() {
    let client = client();
    let transaction = client.begin().await.expect("the transaction opens");
    transaction
        .batch("CREATE TEMPORARY TABLE committed_rows (n int4) ON COMMIT DROP")
        .await
        .expect("the table is made");
    transaction
        .execute(
            "INSERT INTO committed_rows VALUES (1), (2)",
            &[] as &[Param],
        )
        .await
        .expect("the rows go in");
    let (rows, _) = transaction
        .query("SELECT n FROM committed_rows ORDER BY n", &[])
        .await
        .expect("the rows come back");
    transaction.commit().await.expect("the transaction commits");

    assert_eq!(
        rows.iter()
            .map(|row| row.get::<_, Cell>(0))
            .collect::<Vec<_>>(),
        vec![Cell::Num(1.0), Cell::Num(2.0)]
    );
}

#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_rollback_undoes_what_it_did() {
    let client = client();
    let transaction = client.begin().await.expect("the transaction opens");
    transaction
        .batch("CREATE TEMPORARY TABLE rolled_back_rows (n int4)")
        .await
        .expect("the table is made");
    transaction
        .execute("INSERT INTO rolled_back_rows VALUES (1)", &[] as &[Param])
        .await
        .expect("the row goes in");
    transaction
        .rollback()
        .await
        .expect("the transaction rolls back");

    // The table went with the transaction that made it, which is the rollback
    // reaching the DDL as well as the rows.
    let (rows, _) = client
        .query(
            "SELECT to_regclass('pg_temp.rolled_back_rows') IS NULL AS gone",
            &[],
        )
        .await
        .expect("the check runs");
    assert_eq!(rows[0].get::<_, Cell>(0), Cell::Bool(true));
}

/// A batch write issues its statements at once rather than one after another.
/// They have to all land, and land in a transaction that is still whole.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn statements_issued_together_all_land() {
    let client = client();
    let transaction = client.begin().await.expect("the transaction opens");
    transaction
        .batch("CREATE TEMPORARY TABLE together_rows (n int4) ON COMMIT DROP")
        .await
        .expect("the table is made");

    let writes = (0..16).map(|n| {
        let transaction = transaction.clone();
        async move {
            transaction
                .execute(
                    "INSERT INTO together_rows VALUES ($1::int4)",
                    &[Param::Text(n.to_string())],
                )
                .await
        }
    });
    future::try_join_all(writes)
        .await
        .expect("every statement lands");

    let (rows, _) = transaction
        .query("SELECT count(*)::int4 FROM together_rows", &[])
        .await
        .expect("the count comes back");
    transaction.commit().await.expect("the transaction commits");
    assert_eq!(rows[0].get::<_, Cell>(0), Cell::Num(16.0));
}

/// Once a statement has failed the server refuses the rest of the transaction,
/// and the only thing it will take is the rollback. Sending one has to work
/// rather than report the failure a second time.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_failed_statement_leaves_a_transaction_that_can_still_be_rolled_back() {
    let client = client();
    let transaction = client.begin().await.expect("the transaction opens");
    let failure = transaction
        .execute("SELECT 1 FROM nothing_is_here", &[] as &[Param])
        .await;
    assert!(failure.is_err(), "the statement names no table");
    transaction
        .rollback()
        .await
        .expect("the rollback is taken even so");
}

/// The server answers a `COMMIT` of an aborted transaction by rolling it back,
/// without an error. Resolving that as a commit would report work as saved
/// that never was.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_commit_after_a_failed_statement_is_refused() {
    let client = client();
    client
        .batch("DROP TABLE IF EXISTS failed_commit; CREATE TABLE failed_commit (n int4)")
        .await
        .expect("the table is made");
    let transaction = client.begin().await.expect("the transaction opens");
    transaction
        .execute("INSERT INTO failed_commit VALUES (1)", &[] as &[Param])
        .await
        .expect("the row is written");
    let _ = transaction
        .execute("SELECT 1 FROM nothing_is_here", &[] as &[Param])
        .await;

    let outcome = transaction
        .commit()
        .await
        .map_err(|error| super::error::sql_state(&error).map(str::to_string));
    let (rows, _) = client
        .query("SELECT count(*)::int4 FROM failed_commit", &[])
        .await
        .expect("the count comes back");
    assert_eq!(
        (outcome, rows[0].get::<_, i32>(0)),
        (Err(Some("25P02".to_string())), 0)
    );
}

/// A batch write's statements run concurrently, so one can still be on its way
/// when a sibling's failure rolls the transaction back. Arriving after the
/// rollback, it would run on the same connection with no transaction around it
/// and commit on its own.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_statement_arriving_after_the_rollback_is_refused() {
    let client = client();
    client
        .batch("DROP TABLE IF EXISTS late_rows; CREATE TABLE late_rows (n int4)")
        .await
        .expect("the table is made");
    let transaction = client.begin().await.expect("the transaction opens");
    let late = transaction.clone();
    transaction
        .rollback()
        .await
        .expect("the transaction rolls back");

    let outcome = late
        .execute("INSERT INTO late_rows VALUES (1)", &[] as &[Param])
        .await
        .map(|_| ())
        .map_err(|error| super::error::message_of(&error));
    let (rows, _) = client
        .query("SELECT count(*)::int4 FROM late_rows", &[])
        .await
        .expect("the count comes back");
    client
        .batch("DROP TABLE late_rows")
        .await
        .expect("the table is dropped");
    assert_eq!(
        (outcome, rows[0].get::<_, Cell>(0)),
        (
            Err("The transaction has already ended".to_string()),
            Cell::Num(0.0)
        )
    );
}

/// The write path end to end: rows laid into the arena, rendered into the
/// arrays an unnest insert binds, and read back as what went in.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_staged_batch_unnests_into_its_table() {
    let client = client();
    let transaction = client.begin().await.expect("the transaction opens");
    transaction
        .batch(
            "CREATE TEMPORARY TABLE unnested (t text, n int4, b bytea, d numeric) ON COMMIT DROP",
        )
        .await
        .expect("the table is made");

    let mut arena = Arena::new_filled(
        3,
        &[
            ColumnSpec::Scalar(ColumnKind::Text),
            ColumnSpec::Scalar(ColumnKind::F64),
            ColumnSpec::Scalar(ColumnKind::Bytes),
            ColumnSpec::Scalar(ColumnKind::Text),
        ],
    );
    // A comma, a brace, a quote and a backslash are every character the array
    // literal itself reads, and an empty string is the one a bare NULL would be
    // confused with.
    for (row, text) in ["a,b", "{\"x\"}\\", ""].iter().enumerate() {
        arena.set_bytes(0, row, text.as_bytes());
        arena.set_f64(1, row, row as f64);
        arena.set_bytes(2, row, &[0xde, u8::try_from(row).unwrap()]);
        arena.set_bytes(3, row, b"1.50");
    }
    arena.mark_null(3, 2);
    arena
        .seal(&["t", "n", "b", "d"].map(str::to_string))
        .unwrap();

    let params = plain_params(&arena);
    transaction
        .execute(
            "INSERT INTO unnested (t, n, b, d) SELECT * FROM unnest($1::text[], $2::int4[], \
             $3::bytea[], $4::numeric[])",
            &params,
        )
        .await
        .expect("the batch goes in");

    let (rows, _) = transaction
        .query("SELECT t, n, b, d FROM unnested ORDER BY n", &[])
        .await
        .expect("the rows come back");
    transaction.commit().await.expect("the transaction commits");

    let read = rows
        .iter()
        .map(|row| {
            (
                row.get::<_, Cell>(0),
                row.get::<_, Cell>(1),
                row.get::<_, Cell>(2),
                row.get::<_, Cell>(3),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(
        read,
        vec![
            (
                Cell::Str("a,b".into()),
                Cell::Num(0.0),
                Cell::Bytes(vec![0xde, 0].into()),
                Cell::Str("1.50".into()),
            ),
            (
                Cell::Str("{\"x\"}\\".into()),
                Cell::Num(1.0),
                Cell::Bytes(vec![0xde, 1].into()),
                Cell::Str("1.50".into()),
            ),
            (
                Cell::Str("".into()),
                Cell::Num(2.0),
                Cell::Bytes(vec![0xde, 2].into()),
                Cell::Null,
            ),
        ]
    );
}

/// A failure reads as the server's own message, and is classified by its
/// SQLSTATE, which a server set to another language still reports the same.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_failure_reports_the_message_the_server_gave() {
    let client = client();
    let refused = client
        .execute("SELECT 1 / $1::int4", &[Param::Text("0".to_string())])
        .await
        .expect_err("nothing divides by zero");
    let missing = client
        .execute("SELECT 1 FROM nothing_is_here", &[] as &[Param])
        .await
        .expect_err("the table does not exist");

    assert_eq!(
        (
            super::error::message_of(&refused),
            super::error::sql_state(&refused),
            super::error::message_of(&missing),
            super::error::sql_state(&missing),
        ),
        (
            "division by zero".to_string(),
            Some("22012"),
            "relation \"nothing_is_here\" does not exist".to_string(),
            Some("42P01"),
        )
    );
}

/// An insert, an update and a delete all come back describing no columns at
/// all. Laying that out must give an empty result rather than divide the cells
/// it has none of into rows of width zero.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_statement_that_returns_no_columns_is_an_empty_result() {
    let client = client();
    client
        .batch("CREATE TEMPORARY TABLE no_columns (n int4)")
        .await
        .unwrap();
    let (rows, columns) = client
        .query("INSERT INTO no_columns VALUES (1)", &[])
        .await
        .unwrap();
    assert_eq!((rows.len(), columns.len()), (0, 0));
    super::rows::into_result(&rows, &[]).unwrap();
}

/// A prepared statement carries the plan the server made for it, and the plan
/// describes the columns it returns. Change the table under it and executing it
/// again is refused with "cached plan must not change result type", which
/// would arrive inside whatever transaction the caller was in and abort it.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn forgetting_what_was_prepared_survives_the_table_changing_shape() {
    let client = client();
    client
        .batch(
            "DROP TABLE IF EXISTS stale_plan; \
             CREATE TABLE stale_plan (n int4)",
        )
        .await
        .unwrap();
    client.query("SELECT * FROM stale_plan", &[]).await.unwrap();

    client
        .batch("ALTER TABLE stale_plan ADD COLUMN extra text")
        .await
        .unwrap();
    // Either the columns the statement describes, or why it would not run.
    async fn outcome(client: &PgClient) -> String {
        match client.query("SELECT * FROM stale_plan", &[]).await {
            Ok((_, columns)) => columns
                .iter()
                .map(|column| column.name.as_str())
                .collect::<Vec<_>>()
                .join(","),
            Err(error) => super::error::message_of(&error),
        }
    }

    let kept = outcome(&client).await;
    client.forget_prepared();
    let forgotten = outcome(&client).await;
    client.batch("DROP TABLE stale_plan").await.unwrap();

    assert_eq!(
        (kept, forgotten),
        (
            "cached plan must not change result type".to_string(),
            "n,extra".to_string()
        )
    );
}

#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_stored_value_of_another_type_names_its_column() {
    let (rows, _) = client()
        .query("SELECT 1::int4 AS ready_at", &[])
        .await
        .unwrap();
    let read = super::storage::cell::<String>(&rows[0], 0).map_err(|error| format!("{error:#}"));

    assert_eq!(
        read,
        Err(
            "Failed reading the stored \"ready_at\" column: error deserializing column 0: \
             cannot convert between the Rust type `alloc::string::String` and the Postgres \
             type `int4`"
                .to_string()
        )
    );
}

/// The server's DETAIL is often the only part that names the row: a unique
/// violation's message names the constraint, its detail the key.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_server_failure_keeps_its_detail() {
    let client = client();
    client
        .batch(
            "DROP TABLE IF EXISTS live_detail; \
             CREATE TABLE live_detail (id int4 PRIMARY KEY); \
             INSERT INTO live_detail VALUES (1)",
        )
        .await
        .unwrap();
    let error = client
        .execute(
            "INSERT INTO live_detail VALUES ($1)",
            &[Param::Text("1".to_string())],
        )
        .await
        .unwrap_err();
    client.batch("DROP TABLE live_detail").await.unwrap();

    assert_eq!(
        super::error::message_of(&error),
        "duplicate key value violates unique constraint \"live_detail_pkey\"\n\
         DETAIL:  Key (id)=(1) already exists."
    );
}

/// A process killed while building an index leaves the `CREATE INDEX` running
/// on the server, which only notices the client is gone once it finishes. The
/// restarted indexer reads a catalog without that index, creates it again, and
/// loses to the orphan when it commits. The index is there, valid, under the
/// name the indexer wanted, so finishing the backfill must not fail over it.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_backfill_that_loses_its_index_to_an_orphaned_build_still_finishes() {
    use super::index_definition::{BTREE, IndexColumn, IndexDefinition};
    use crate::storage::schema::Direction;

    let schema = "live_lost_create";
    let setup = client();
    setup
        .batch(&format!(
            "DROP SCHEMA IF EXISTS {schema} CASCADE; CREATE SCHEMA {schema}; \
             CREATE TABLE {schema}.t (owner text); INSERT INTO {schema}.t VALUES ('a')"
        ))
        .await
        .unwrap();
    let storage = super::storage::Storage::new(
        client(),
        super::storage::Settings {
            pg_schema: schema.to_string(),
            pg_user: "postgres".to_string(),
            numeric_array_as_text: false,
            isolated: false,
        },
        std::sync::Arc::new(crate::storage::schema::Schema::empty(
            super::pg_type::ChainIdMode::Int32,
        )),
        std::sync::Arc::new(|_| ()),
    )
    .unwrap();
    let definition = IndexDefinition {
        table_name: "t".to_string(),
        columns: vec![IndexColumn {
            name: "owner".to_string(),
            direction: Direction::Asc,
        }],
        include: Vec::new(),
        predicate: None,
        method: BTREE.to_string(),
    };
    storage.indexes.reload().await.unwrap();

    // The orphan: the same index, built and not yet committed.
    let orphan = setup.begin().await.unwrap();
    orphan
        .batch(&definition.create_query(schema))
        .await
        .unwrap();
    let finalizing = tokio::spawn({
        let indexes = storage.indexes.clone();
        let definition = definition.clone();
        async move {
            indexes
                .finalize(vec![definition])
                .await
                .map_err(|error| super::error::message_of(&error))
        }
    });
    // Commits only once the indexer's own create is waiting on it, so the two
    // are certain to meet.
    let watcher = client();
    for _ in 0..200 {
        let (rows, _) = watcher
            .query(
                "SELECT count(*)::int4 FROM pg_stat_activity \
                 WHERE wait_event_type = 'Lock' AND query LIKE 'CREATE INDEX%'",
                &[],
            )
            .await
            .unwrap();
        if rows[0].get::<_, i32>(0) > 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    orphan.commit().await.unwrap();
    let finalized = finalizing.await.unwrap();

    let (rows, _) = watcher
        .query(
            "SELECT i.relname::text, x.indisvalid FROM pg_index x \
             JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid \
             JOIN pg_namespace n ON n.oid = t.relnamespace \
             WHERE n.nspname = $1 AND t.relname = 't'",
            &[Param::Text(schema.to_string())],
        )
        .await
        .unwrap();
    let indexes = rows
        .iter()
        .map(|row| (row.get::<_, String>(0), row.get::<_, bool>(1)))
        .collect::<Vec<_>>();
    setup
        .batch(&format!("DROP SCHEMA {schema} CASCADE"))
        .await
        .unwrap();

    assert_eq!(
        (finalized, indexes),
        (Ok(1), vec![(definition.name(), true)])
    );
}

/// The catalog is what decides whether a declared index is already there, so
/// what Postgres reports for a covering index has to read back as the
/// definition that built it: key columns and included ones apart, however the
/// included ones were ordered when it was created. And the index has to do
/// what it is for, answering from the index alone a query the plain one sends
/// to the table.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_covering_index_reads_back_as_declared_and_serves_an_index_only_scan() {
    use super::index_definition::{BTREE, IndexColumn, IndexDefinition};
    use super::indexes::{Coverage, Db};
    use crate::storage::schema::Direction;

    let schema = "live_covering_index";
    let client = client();
    client
        .batch(&format!(
            "DROP SCHEMA IF EXISTS {schema} CASCADE; CREATE SCHEMA {schema}; \
             CREATE TABLE {schema}.\"Token\" (id text PRIMARY KEY, owner text, \"tokenId\" int, \
             balance numeric, note text); \
             INSERT INTO {schema}.\"Token\" SELECT i::text, 'owner' || i, i, i, 'n' \
             FROM generate_series(1, 5000) i"
        ))
        .await
        .unwrap();
    // The planner only picks an index-only scan once the visibility map says
    // the heap needn't be checked, which a vacuum is what sets.
    client
        .batch(&format!("VACUUM ANALYZE {schema}.\"Token\""))
        .await
        .unwrap();
    let covering = IndexDefinition {
        table_name: "Token".to_string(),
        columns: vec![
            IndexColumn {
                name: "owner".to_string(),
                direction: Direction::Asc,
            },
            IndexColumn {
                name: "tokenId".to_string(),
                direction: Direction::Desc,
            },
        ],
        include: vec!["balance".to_string(), "note".to_string()],
        predicate: None,
        method: BTREE.to_string(),
    };
    let plain = IndexDefinition {
        include: Vec::new(),
        ..covering.clone()
    };
    client.batch(&covering.create_query(schema)).await.unwrap();
    // Declared out of order, which is not how the indexer creates one: the
    // catalog still has to report the same set.
    client
        .batch(&format!(
            "CREATE INDEX by_hand ON {schema}.\"Token\"(owner, \"tokenId\" DESC) \
             INCLUDE (note, balance)"
        ))
        .await
        .unwrap();

    let entries = Db::read(&client, schema, None).await.unwrap();
    let entry = |name: &str| entries.iter().find(|entry| entry.name == name).unwrap();
    let ours = entry(&covering.name());
    let read_back = (
        ours.columns.clone(),
        ours.include.clone(),
        entry("by_hand").include.clone(),
        entry("Token_pkey").include.clone(),
        ours.reject_reason(&covering, Coverage::Exact),
        ours.reject_reason(&plain, Coverage::Exact),
        ours.reject_reason(&plain, Coverage::LeadingColumns),
    );

    let plan = client
        .query(
            &format!(
                "EXPLAIN (COSTS OFF) SELECT owner, \"tokenId\", balance FROM {schema}.\"Token\" \
                 WHERE owner = 'owner7'"
            ),
            &[],
        )
        .await
        .unwrap()
        .0
        .iter()
        .map(|row| row.get::<_, String>(0))
        .collect::<Vec<_>>()
        .join("\n");
    client
        .batch(&format!("DROP SCHEMA {schema} CASCADE"))
        .await
        .unwrap();

    assert_eq!(
        (read_back, plan.contains("Index Only Scan")),
        (
            (
                covering.columns.clone(),
                vec!["balance".to_string(), "note".to_string()],
                vec!["balance".to_string(), "note".to_string()],
                Vec::new(),
                None,
                Some(
                    "it includes (balance, note) rather than exactly the declared columns"
                        .to_string()
                ),
                None,
            ),
            true
        )
    );
}

/// Postgres has to take every predicate the schema can declare, over the
/// column types it declares them on, and the catalog has to recognise the
/// index it built from one on the next start: by its name, since the predicate
/// reads back rewritten. An index over the whole table, or one restricted to
/// other rows, is not it, and a partial index never serves a getWhere.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_partial_index_is_built_from_its_declaration_and_recognised_afterwards() {
    use super::indexes::{Coverage, Db};
    use super::schema_indexes::schema_indexes;
    use crate::storage::schema::Schema;

    let schema = "live_partial_index";
    let client = client();
    client
        .batch(&format!(
            "DROP SCHEMA IF EXISTS {schema} CASCADE; CREATE SCHEMA {schema}; \
             CREATE TYPE {schema}.\"Status\" AS ENUM ('Pending', 'Executed'); \
             CREATE TABLE {schema}.\"Tx\" (id text PRIMARY KEY, safe_id text, nonce numeric, \
             \"blockNumber\" int, fee numeric, ratio double precision, \"isExecuted\" boolean, \
             status {schema}.\"Status\", note text, \"executedAt\" timestamptz); \
             INSERT INTO {schema}.\"Tx\" SELECT i::text, 'safe' || (i % 50), i, i, i, i, \
             i % 100 = 0, 'Pending', 'n', NULL FROM generate_series(1, 5000) i"
        ))
        .await
        .unwrap();
    client
        .batch(&format!("VACUUM ANALYZE {schema}.\"Tx\""))
        .await
        .unwrap();

    let declared = |index: &str| {
        let config = crate::config_parsing::system_config::SystemConfig::parse_yaml(
            "name: live-partial-index\nchains:\n  - id: 1\n    start_block: 0\n",
            Some(&format!(
                "enum Status {{
  Pending
  Executed
}}
type Safe {{
  id: ID!
}}
type Tx {index} {{
  id: ID!
  safe: Safe!
  nonce: BigInt!
  blockNumber: Int!
  fee: BigDecimal!
  ratio: Float!
  isExecuted: Boolean!
  status: Status!
  note: String!
  executedAt: Timestamp
}}"
            )),
            &std::collections::HashMap::new(),
            &std::collections::HashMap::new(),
        )
        .unwrap();
        let schema = Schema::from_system_config(&config).unwrap();
        schema_indexes(&schema, None)
            .into_iter()
            .find(|definition| definition.table_name == "Tx")
            .unwrap()
    };
    let executed = declared("@index(fields: [\"safe\"], where: { isExecuted: { _eq: true } })");
    let pending = declared("@index(fields: [\"safe\"], where: { isExecuted: { _eq: false } })");
    let everything = declared(
        "@index(fields: [\"safe\"], include: [\"nonce\"], where: { blockNumber: { _gte: 10, \
         _lt: 4000 }, nonce: { _gt: \"12345678901234567890123\" }, fee: { _lte: \"1.5\" }, \
         ratio: { _gt: -0.5 }, status: { _in: [Executed, \"Pending\"] }, safe: { _in: \
         [\"safe1\", \"it's\"] }, note: { _eq: \"a\\\\b\" }, executedAt: { _is_null: false } })",
    );
    let whole = super::index_definition::IndexDefinition {
        predicate: None,
        ..executed.clone()
    };
    for definition in [&executed, &everything] {
        client
            .batch(&definition.create_query(schema))
            .await
            .unwrap();
    }

    let entries = Db::read(&client, schema, None).await.unwrap();
    let entry = |name: String| entries.iter().find(|entry| entry.name == name).unwrap();
    let built = entry(executed.name());
    let read_back = (
        built.predicate.clone(),
        entry(everything.name()).reject_reason(&everything, Coverage::Exact),
        built.reject_reason(&executed, Coverage::Exact),
        built.reject_reason(&pending, Coverage::Exact),
        built.reject_reason(&whole, Coverage::Exact),
        built.reject_reason(&whole, Coverage::LeadingColumns),
    );

    let plan = client
        .query(
            &format!(
                "EXPLAIN (COSTS OFF) SELECT id FROM {schema}.\"Tx\" WHERE safe_id = 'safe0' \
                 AND \"isExecuted\""
            ),
            &[],
        )
        .await
        .unwrap()
        .0
        .iter()
        .map(|row| row.get::<_, String>(0))
        .collect::<Vec<_>>()
        .join("\n");
    client
        .batch(&format!("DROP SCHEMA {schema} CASCADE"))
        .await
        .unwrap();

    assert_eq!(
        (
            executed.describe(),
            everything.describe(),
            read_back,
            plan.contains(&executed.name())
        ),
        (
            "Tx(safe_id) where \"isExecuted\" = true using btree".to_string(),
            "Tx(safe_id) include (nonce) where \"blockNumber\" >= 10 AND \"blockNumber\" < 4000 \
             AND \"executedAt\" IS NOT NULL AND \"fee\" <= 1.5 AND \"nonce\" > 12345678901234567890123 AND \"note\" = E'a\\\\b' \
             AND \"ratio\" > -0.5 AND \"safe_id\" IN ('it''s', 'safe1') AND \"status\" IN \
             ('Executed', 'Pending') using btree"
                .to_string(),
            (
                Some("\"isExecuted\" = true".to_string()),
                None,
                None,
                Some(
                    "it is partial (WHERE \"isExecuted\" = true), and nothing says those are the rows \
                     of the declared WHERE \"isExecuted\" = false"
                        .to_string()
                ),
                Some(
                    "it is partial (WHERE \"isExecuted\" = true), so it only covers part of the table"
                        .to_string()
                ),
                Some(
                    "it is partial (WHERE \"isExecuted\" = true), so it only covers part of the table"
                        .to_string()
                ),
            ),
            true
        )
    );
}

/// A per-chain entity's partial index declared on the parent reaches each
/// partition under a name Postgres picks, so a run driving one chain can only
/// know its partition's share by the parent index it came from. Without that
/// it builds the same index again beside it.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_partial_index_cascaded_to_a_partition_is_recognised_there() {
    use super::index_definition::{BTREE, IndexColumn, IndexDefinition};
    use super::indexes::{Coverage, Db};
    use crate::storage::schema::Direction;

    let schema = "live_partial_index_partition";
    let client = client();
    client
        .batch(&format!(
            "DROP SCHEMA IF EXISTS {schema} CASCADE; CREATE SCHEMA {schema}; \
             CREATE TABLE {schema}.\"Tx\" (id text, \"chainId\" int, note text, \"isExecuted\" \
             boolean) PARTITION BY LIST (\"chainId\"); \
             CREATE TABLE {schema}.\"Tx$1\" PARTITION OF {schema}.\"Tx\" FOR VALUES IN (1)"
        ))
        .await
        .unwrap();
    let on = |table: &str, predicate: &str| IndexDefinition {
        table_name: table.to_string(),
        columns: vec![IndexColumn {
            name: "note".to_string(),
            direction: Direction::Asc,
        }],
        include: Vec::new(),
        predicate: Some(predicate.to_string()),
        method: BTREE.to_string(),
    };
    client
        .batch(&on("Tx", "\"isExecuted\" = true").create_query(schema))
        .await
        .unwrap();
    client
        .batch(&format!(
            "CREATE TABLE {schema}.\"Tx$10\" PARTITION OF {schema}.\"Tx\" FOR VALUES IN (10)"
        ))
        .await
        .unwrap();

    let entries = Db::read(&client, schema, None).await.unwrap();
    client
        .batch(&format!("DROP SCHEMA {schema} CASCADE"))
        .await
        .unwrap();
    let reasons = ["Tx$1", "Tx$10"].map(|table| {
        let cascaded = entries
            .iter()
            .find(|entry| entry.table_name == table)
            .unwrap();
        (
            cascaded.name == on(table, "\"isExecuted\" = true").name(),
            cascaded.reject_reason(&on(table, "\"isExecuted\" = true"), Coverage::Exact),
            cascaded.reject_reason(&on(table, "\"isExecuted\" = false"), Coverage::Exact),
        )
    });

    let other = Some(
        "it is partial (WHERE \"isExecuted\" = true), and nothing says those are the rows of the \
         declared WHERE \"isExecuted\" = false"
            .to_string(),
    );
    assert_eq!(
        reasons,
        [(false, None, other.clone()), (false, None, other)]
    );
}

/// A reset drops the schema's enum types with it, and the recreated type gets a
/// new id. A storage that keeps serving after its own reset must not run a
/// statement prepared against the old one: the server refuses it with "cached
/// plan must not change result type".
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_storage_reused_across_its_reset_reads_the_new_schema() {
    let storage = super::storage::Storage::new(
        pinned_client(),
        super::storage::Settings {
            pg_schema: "live_reset".to_string(),
            pg_user: "postgres".to_string(),
            numeric_array_as_text: false,
            isolated: false,
        },
        std::sync::Arc::new(crate::storage::schema::Schema::empty(
            super::pg_type::ChainIdMode::Int32,
        )),
        std::sync::Arc::new(|_| ()),
    )
    .unwrap();
    let create = "CREATE SCHEMA live_reset; \
                  CREATE TYPE live_reset.status AS ENUM ('A', 'B'); \
                  CREATE TABLE live_reset.t (s live_reset.status); \
                  INSERT INTO live_reset.t VALUES ('A')";
    let read = "SELECT s FROM live_reset.t";
    storage
        .client
        .batch("DROP SCHEMA IF EXISTS live_reset CASCADE")
        .await
        .unwrap();
    storage.client.batch(create).await.unwrap();
    storage.client.query(read, &[]).await.unwrap();

    storage.reset().await.unwrap();
    storage.client.batch(create).await.unwrap();
    let after = storage
        .client
        .query(read, &[])
        .await
        .map(|(rows, _)| rows.len())
        .map_err(|error| super::error::message_of(&error));
    storage.reset().await.unwrap();

    assert_eq!(after, Ok(1));
}

/// The pid the server is answering this client on.
async fn backend_pid(client: &PgClient) -> i32 {
    let (rows, _) = client.query("SELECT pg_backend_pid()", &[]).await.unwrap();
    rows.first().expect("one row").get::<_, i32>(0)
}

/// The pid of a connection the pool is willing to hand out again.
///
/// A terminated connection is not known to be gone until the driver reads the
/// end of its socket, which happens a moment after the server closes it; until
/// then the pool has nothing to go on and a statement taken out on it fails.
async fn pid_once_the_pool_notices(client: &PgClient) -> i32 {
    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    backend_pid(client).await
}

/// Terminates a backend from a connection of its own.
async fn terminate(pid: i32) {
    let killer = client();
    killer
        .execute(
            "SELECT pg_terminate_backend($1::int4)",
            &[Param::Text(pid.to_string())],
        )
        .await
        .unwrap();
}

/// A failover, an idle timeout or a DBA all end the same way: the connection is
/// gone and the pool is still holding it. The next statement must not be
/// answered on it.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_connection_the_server_dropped_is_not_handed_out_again() {
    let client = pinned_client();
    let before = backend_pid(&client).await;
    terminate(before).await;

    let after = pid_once_the_pool_notices(&client).await;

    assert_ne!(
        after, before,
        "the pool is still answering on the dropped one"
    );
}

/// The statement that was in flight when the connection went is the one failure
/// there is no hiding: it may have reached the server or not, so it is reported
/// rather than repeated, as the server's own parting message, rather than a
/// socket error that says nothing about what happened.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_statement_cut_off_mid_flight_reports_what_ended_it() {
    let client = pinned_client();
    let pid = backend_pid(&client).await;

    let cut_off = {
        let waiting = client.query("SELECT pg_sleep(5)", &[]);
        let killing = async {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            terminate(pid).await;
        };
        let (outcome, ()) = futures_util::future::join(waiting, killing).await;
        outcome.err().map(|error| super::error::message_of(&error))
    };
    let after = pid_once_the_pool_notices(&client).await;

    assert_eq!(
        (cut_off, after != pid),
        (
            Some("terminating connection due to administrator command".to_string()),
            true
        )
    );
}

/// Whether a failure says the connection is gone.
///
/// Which of the two wordings comes back depends on whether the driver had read
/// the server's parting message before the statement went out, which is not
/// something the caller can arrange.
fn says_the_connection_went(message: Option<&str>) -> bool {
    matches!(
        message,
        Some("connection closed") | Some("terminating connection due to administrator command")
    )
}

/// A COMMIT asked of a connection the driver already knows is gone never
/// reaches the server, which rolls the transaction back as the session ends.
/// That one is known not to have committed, so the batch can be written again;
/// a COMMIT that went out before the connection did cannot be told apart.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_commit_on_a_connection_known_gone_was_never_sent() {
    let client = pinned_client();
    let transaction = client.begin().await.unwrap();
    let (rows, _) = transaction
        .query("SELECT pg_backend_pid()", &[])
        .await
        .unwrap();
    let pid = rows.first().expect("one row").get::<_, i32>(0);
    terminate(pid).await;
    // Real time: the driver reads the end of the socket a moment after the
    // server closes it.
    tokio::time::sleep(std::time::Duration::from_millis(250)).await;

    let committed = transaction.commit().await;

    assert_eq!(
        committed.map_err(|error| super::error::was_never_sent(&error)),
        Err(true)
    );
}

/// A transaction holds its connection until it ends, so one that ends by having
/// the connection taken away has to give the slot back all the same. With a
/// pool of one, a slot that never comes back is an indexer that never writes
/// again.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_transaction_whose_connection_dies_gives_its_slot_back() {
    let client = pinned_client();
    let transaction = client.begin().await.unwrap();
    let (rows, _) = transaction
        .query("SELECT pg_backend_pid()", &[])
        .await
        .unwrap();
    let pid = rows.first().expect("one row").get::<_, i32>(0);

    terminate(pid).await;
    let inside = transaction
        .execute("SELECT 1", &[] as &[Param])
        .await
        .err()
        .map(|error| super::error::message_of(&error));
    let ending = transaction
        .rollback()
        .await
        .err()
        .map(|error| super::error::message_of(&error));
    let after = pid_once_the_pool_notices(&client).await;

    assert_eq!(
        (
            says_the_connection_went(inside.as_deref()),
            says_the_connection_went(ending.as_deref()),
            after != pid
        ),
        (true, true, true),
        "{inside:?} then {ending:?}"
    );
}

/// A transaction keeps its connection to itself, so with a pool of one every
/// other statement waits for it rather than joining it or failing. What the
/// indexer relies on is the waiting: `ENVIO_PG_MAX_CONNECTIONS` set low is a
/// slower indexer, not a stuck one.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_statement_waits_for_the_transaction_holding_the_only_connection() {
    let client = pinned_client();
    let transaction = client.begin().await.unwrap();
    let started = std::time::Instant::now();

    let held = std::time::Duration::from_millis(300);
    let (answered, committed) = futures_util::future::join(client.query("SELECT 1", &[]), async {
        tokio::time::sleep(held).await;
        transaction.commit().await
    })
    .await;

    assert_eq!(
        (
            answered.is_ok(),
            committed.is_ok(),
            started.elapsed() >= held
        ),
        (true, true, true)
    );
}

/// A timestamp is the same instant whatever the server has been told about
/// where it is and how it writes dates down.
///
/// Both settings change the text the server renders a timestamp as. The binary
/// read here is always microseconds from 2000 in UTC, so the column moves with
/// neither, while the text beside it moves with both.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_timestamp_is_the_same_instant_in_any_session_the_server_keeps() {
    let client = client();
    let transaction = client.begin().await.unwrap();
    transaction
        .batch("SET LOCAL TIME ZONE 'Asia/Kathmandu'; SET LOCAL DateStyle = 'German, DMY'")
        .await
        .unwrap();

    let (rows, _) = transaction
        .query(
            "SELECT '2009-02-13T23:31:30.123Z'::timestamptz AS value, \
             ('2009-02-13T23:31:30.123Z'::timestamptz)::text AS rendered",
            &[],
        )
        .await
        .unwrap();
    let row = rows.first().expect("one row");
    let outcome = (
        row.get::<_, Cell>(0).into_owned(),
        row.get::<_, Cell>(1).into_owned(),
    );
    transaction.rollback().await.unwrap();

    assert_eq!(
        outcome,
        (
            Cell::Timestamp(1_234_567_890_123.0),
            Cell::Str("14.02.2009 05:16:30.123 +0545".into())
        )
    );
}

/// A hosted database usually sets `statement_timeout`, and a batch write is
/// exactly the statement it cuts short. The cancellation is the server's, so it
/// arrives as the server's message and not as a connection that merely stopped
/// answering, and the connection is still good afterwards.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_statement_the_server_cancels_says_so_and_leaves_the_connection() {
    let client = pinned_client();
    let transaction = client.begin().await.unwrap();
    transaction
        .batch("SET LOCAL statement_timeout = '50ms'")
        .await
        .unwrap();

    let cancelled = transaction
        .query("SELECT pg_sleep(5)", &[])
        .await
        .err()
        .map(|error| super::error::message_of(&error));
    transaction.rollback().await.unwrap();
    let after = client.query("SELECT 1", &[]).await.is_ok();

    assert_eq!(
        (cancelled, after),
        (
            Some("canceling statement due to statement timeout".to_string()),
            true
        )
    );
}

/// A schema with many entities sends more statement shapes than a connection
/// keeps prepared, so the cache is dropped and refilled while the indexer is
/// running. Every statement still answers across that, including the one
/// prepared before the drop: a statement the server no longer knows about
/// would be the failure this is here for.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn more_statements_than_the_cache_holds_all_answer() {
    let client = pinned_client();
    let shapes = MAX_PREPARED_STATEMENTS + 100;
    let first = "SELECT 0::int4 AS n";

    let mut answers = vec![one_int(&client, first).await];
    for shape in 1..shapes {
        answers.push(one_int(&client, &format!("SELECT {shape}::int4 AS n")).await);
    }
    // The shape the connection prepared before its cache was dropped.
    answers.push(one_int(&client, first).await);

    assert_eq!(
        (
            answers
                .iter()
                .take(shapes)
                .copied()
                .eq(0..i32::try_from(shapes).unwrap()),
            answers.last().copied()
        ),
        (true, Some(0))
    );
}

async fn one_int(client: &PgClient, sql: &str) -> i32 {
    let (rows, _) = client
        .query(sql, &[])
        .await
        .unwrap_or_else(|error| panic!("`{sql}` failed: {error:#}"));
    rows.first().expect("one row").get::<_, i32>(0)
}

/// The effect cache leaves the database as text and comes back the same way,
/// by COPY over the connection the rest of the work already uses.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_table_copies_out_to_a_file_and_back_in() {
    let client = client();
    let path = std::env::temp_dir().join("envio-copy-round-trip.tsv");
    let path = path.to_str().expect("a printable path");

    // A tab and a newline are what the format uses for its own structure, so a
    // value carrying them is what says whether the copy escapes them.
    client
        .batch(
            r#"DROP TABLE IF EXISTS copy_round_trip;
               CREATE TABLE copy_round_trip (id text primary key, note text, output jsonb);
               INSERT INTO copy_round_trip VALUES
                 ('usdc', E'a\tb\nc', '{"price": "1.00"}'),
                 ('weth', NULL, '{"note": "plain"}')"#,
        )
        .await
        .unwrap();

    let mut file = tokio::fs::File::create(path).await.unwrap();
    client
        .copy_out(
            "COPY copy_round_trip TO STDOUT WITH (FORMAT text, HEADER)",
            &mut file,
        )
        .await
        .unwrap();
    tokio::io::AsyncWriteExt::flush(&mut file).await.unwrap();
    let written = std::fs::read_to_string(path).unwrap();

    client.batch("TRUNCATE copy_round_trip").await.unwrap();
    let taken = client
        .copy_in(
            "COPY copy_round_trip FROM STDIN WITH (FORMAT text, HEADER)",
            path,
        )
        .await
        .unwrap();

    let (rows, _) = client
        .query(
            "SELECT id, coalesce(note, '<null>'), output::text FROM copy_round_trip ORDER BY id",
            &[],
        )
        .await
        .unwrap();
    let back: Vec<(String, String, String)> = rows
        .iter()
        .map(|row| {
            (
                row.get::<_, String>(0),
                row.get::<_, String>(1),
                row.get::<_, String>(2),
            )
        })
        .collect();
    client.batch("DROP TABLE copy_round_trip").await.unwrap();

    assert_eq!(
        (written.lines().next(), taken, back),
        (
            Some("id\tnote\toutput"),
            2,
            vec![
                (
                    "usdc".to_string(),
                    "a\tb\nc".to_string(),
                    "{\"price\": \"1.00\"}".to_string()
                ),
                (
                    "weth".to_string(),
                    "<null>".to_string(),
                    "{\"note\": \"plain\"}".to_string()
                ),
            ]
        )
    );
}

/// A transaction's connection goes back to the pool only once the transaction
/// has been seen to end. One let go any other way (its commit failed while a
/// statement still held it, or it was dropped with nothing sent) may still be
/// inside that transaction, and the next caller handed it would be too.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_transaction_that_never_ended_does_not_hand_its_connection_on() {
    let client = pinned_client();
    let transaction = client.begin().await.unwrap();
    transaction
        .batch("SET LOCAL application_name = 'inside-an-open-transaction'")
        .await
        .unwrap();
    drop(transaction);

    let (rows, _) = client.query("SHOW application_name", &[]).await.unwrap();
    let seen: String = rows.first().expect("one row").get(0);

    assert_eq!(seen, "envio-live-test");
}

/// A dump that fails part way (the server erroring after rows have already
/// streamed) must leave the file it was replacing as it was. A truncated TSV
/// would load on the next start as a cache holding only its first rows.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_copy_that_fails_part_way_leaves_the_previous_file() {
    let client = client();
    let dir = std::env::temp_dir().join(format!("envio-copy-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("cache.tsv");
    std::fs::write(&path, "the previous dump\n").unwrap();

    let dump = CacheFile {
        table: "cache".to_string(),
        path: path.to_string_lossy().into_owned(),
    };
    let failed = dump
        .replace_with(async |file| {
            client
                .copy_out(
                    "COPY (SELECT CASE WHEN i < 50000 THEN i ELSE 1 / (i - i) END \
                     FROM generate_series(1, 100000) AS i) TO STDOUT",
                    file,
                )
                .await
        })
        .await
        .err()
        .map(|error| super::error::message_of(&error));

    let left = std::fs::read_to_string(&path).unwrap();
    let files = std::fs::read_dir(&dir).unwrap().count();
    std::fs::remove_dir_all(&dir).unwrap();

    assert_eq!(
        (failed, left.as_str(), files),
        (
            Some("division by zero".to_string()),
            "the previous dump\n",
            1
        )
    );
}

/// Every list type a schema can declare goes in through the one `unnest` an
/// entity's rows are written with, each row's list as its own literal, and
/// is stored as the values the handler set.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn every_list_type_is_written_as_the_handler_set_it() {
    use crate::storage::changes::test_support::{Change, change_set};
    use crate::storage::schema::test_support::{entity, id};
    use crate::storage::schema::{Field, FieldType, Schema};
    use crate::storage::types::{ChainConfig, Sequence};
    use crate::storage::{Batch, Handoff, Initialize};
    use std::sync::Arc;

    let list = |name: &str, field_type: FieldType| Field {
        is_array: true,
        ..Field::new(name, field_type)
    };
    let holder = entity(
        "Holder",
        vec![
            id(),
            list("tags", FieldType::String),
            list("amounts", FieldType::BigInt { precision: None }),
            list("flags", FieldType::Boolean),
            list("stamps", FieldType::Date),
            list("blobs", FieldType::Bytea),
            list("docs", FieldType::Json),
            Field::new("at", FieldType::Date),
        ],
        None,
    );
    let schema = Arc::new(Schema {
        entities: vec![Arc::new(holder)],
        enums: Vec::new(),
        sequence: Sequence::SharedAcrossChains,
        chain_id_mode: super::pg_type::ChainIdMode::Int32,
    });
    let pg_schema = "live_lists";
    let storage = super::storage::Storage::new(
        client(),
        super::storage::Settings {
            pg_schema: pg_schema.to_string(),
            pg_user: "postgres".to_string(),
            numeric_array_as_text: false,
            isolated: false,
        },
        schema.clone(),
        std::sync::Arc::new(|_| ()),
    )
    .unwrap();
    storage
        .initialize(
            &Initialize {
                chains: vec![ChainConfig {
                    id: 1,
                    ecosystem: "evm".to_string(),
                    start_block: 0,
                    end_block: None,
                    max_reorg_depth: 0,
                }],
                envio_info: "{}".to_string(),
                contract_names: Vec::new(),
                addresses: Default::default(),
            },
            "instance",
            false,
        )
        .await
        .unwrap();

    let changes = change_set(
        schema.entities[0].clone(),
        None,
        false,
        &[Change::Set(
            &[
                Some("a"),
                Some(r#"["x,\"y\"",null,"{z}"]"#),
                Some(
                    r#"["115792089237316195423570985008687907853269984665640564039457584007913129639935","-1"]"#,
                ),
                Some("[true,false]"),
                Some("[1700000000123,0]"),
                Some("[[222,173],[]]"),
                Some(r#"["{\"k\":[1,\"\\\\\"]}","null"]"#),
                Some("1700000000123"),
            ],
            1,
        )],
    );
    let written = storage
        .write_batch(
            &Batch {
                changes: vec![Arc::new(changes)],
                ..Batch::default()
            },
            Handoff::default(),
        )
        .await;
    let (rows, _) = client()
        .query(
            &format!(
                "SELECT tags::text, amounts::text, flags::text, \
                 array(SELECT (extract(epoch FROM s) * 1000)::bigint FROM unnest(stamps) s)::text, \
                 blobs::text, docs::text, (extract(epoch FROM at) * 1000)::bigint::text \
                 FROM \"{pg_schema}\".\"Holder\""
            ),
            &[],
        )
        .await
        .unwrap();
    client()
        .batch(&format!("DROP SCHEMA \"{pg_schema}\" CASCADE"))
        .await
        .unwrap();

    assert_eq!(
        (
            written.is_ok(),
            (0..7)
                .map(|column| rows[0].get::<_, String>(column))
                .collect::<Vec<_>>()
        ),
        (
            true,
            vec![
                r#"{"x,\"y\"",NULL,"{z}"}"#.to_string(),
                "{115792089237316195423570985008687907853269984665640564039457584007913129639935,-1}".to_string(),
                "{t,f}".to_string(),
                "{1700000000123,0}".to_string(),
                r#"{"\\xdead","\\x"}"#.to_string(),
                r#"{"{\"k\": [1, \"\\\\\"]}","null"}"#.to_string(),
                "1700000000123".to_string(),
            ]
        )
    );
}

/// A write of large rows holds a bounded share of them at once, not several
/// copies of the whole write: the literal, the bind message and the
/// connection's write buffer each grow with what one statement carries.
#[test]
#[ignore = "needs a Postgres server"]
fn a_large_write_holds_a_bounded_share_of_its_rows() {
    use crate::allocation_counter::{count_this_thread, measure_exclusively, reset, totals};
    use crate::storage::changes::ChangeSet;
    use crate::storage::changes::test_support::{Change, change_set};
    use crate::storage::schema::test_support::{entity, id};
    use crate::storage::schema::{Field, FieldType, Schema};
    use crate::storage::types::{ChainConfig, Sequence};
    use crate::storage::{Batch, Handoff, Initialize};
    use std::sync::Arc;

    const ROWS: usize = 4_000;
    let pg_schema = "live_large_write";
    let doc = |row: usize| {
        let item = format!(r#"{{"row":{row},"hash":"0x{row:064x}","quoted":"a \"b\" \\c"}},"#);
        format!("[{}null]", item.repeat(32 * 1024 / item.len()))
    };
    let ids = (0..ROWS).map(|row| format!("{row:05}")).collect::<Vec<_>>();
    let docs = (0..ROWS).map(doc).collect::<Vec<_>>();
    let staged_bytes = docs.iter().map(String::len).sum::<usize>() as u64;

    let schema = Arc::new(Schema {
        entities: vec![Arc::new(entity(
            "Doc",
            vec![id(), Field::new("doc", FieldType::String)],
            None,
        ))],
        enums: Vec::new(),
        sequence: Sequence::SharedAcrossChains,
        chain_id_mode: super::pg_type::ChainIdMode::Int32,
    });
    let values = ids
        .iter()
        .zip(&docs)
        .map(|(id, doc)| [Some(id.as_str()), Some(doc.as_str())])
        .collect::<Vec<_>>();
    let changes = Arc::new(change_set(
        schema.entities[0].clone(),
        None,
        false,
        &values
            .iter()
            .map(|values| Change::Set(values, 1))
            .collect::<Vec<_>>(),
    ));
    let storage = Arc::new(
        super::storage::Storage::new(
            client(),
            super::storage::Settings {
                pg_schema: pg_schema.to_string(),
                pg_user: "postgres".to_string(),
                numeric_array_as_text: false,
                isolated: false,
            },
            schema.clone(),
            Arc::new(|_| ()),
        )
        .unwrap(),
    );
    let write = {
        let storage = storage.clone();
        move |changes: Arc<ChangeSet>| {
            let storage = storage.clone();
            async move {
                storage
                    .write_batch(
                        &Batch {
                            changes: vec![changes],
                            ..Batch::default()
                        },
                        Handoff::default(),
                    )
                    .await
                    .unwrap_or_else(|_| panic!("the write failed"));
            }
        }
    };

    // Warmed up by a write of one row, not of the same rows: a connection
    // keeps the buffers its largest message grew, so a second large write
    // would find them already allocated.
    let _exclusive = measure_exclusively();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .on_thread_start(count_this_thread)
        .build()
        .unwrap();
    let warm_up = Arc::new(change_set(
        schema.entities[0].clone(),
        None,
        false,
        &[Change::Set(&values[0], 1)],
    ));
    runtime
        .block_on(runtime.spawn({
            let (storage, write) = (storage, write.clone());
            async move {
                storage
                    .initialize(
                        &Initialize {
                            chains: vec![ChainConfig {
                                id: 1,
                                ecosystem: "evm".to_string(),
                                start_block: 0,
                                end_block: None,
                                max_reorg_depth: 0,
                            }],
                            envio_info: "{}".to_string(),
                            contract_names: Vec::new(),
                            addresses: Default::default(),
                        },
                        "instance",
                        false,
                    )
                    .await
                    .unwrap();
                write(warm_up).await;
            }
        }))
        .unwrap();
    reset();
    runtime.block_on(runtime.spawn(write(changes))).unwrap();
    let peak_live_bytes = totals().peak_live_bytes;

    let stored = runtime.block_on(async {
        let client = client();
        let (rows, _) = client
            .query(
                &format!("SELECT id, doc FROM \"{pg_schema}\".\"Doc\" ORDER BY id"),
                &[],
            )
            .await
            .unwrap();
        client
            .batch(&format!("DROP SCHEMA \"{pg_schema}\" CASCADE"))
            .await
            .unwrap();
        rows.iter()
            .map(|row| (row.get::<_, String>(0), row.get::<_, String>(1)))
            .collect::<Vec<_>>()
    });

    assert_eq!(
        (
            stored == ids.into_iter().zip(docs).collect::<Vec<_>>(),
            peak_live_bytes < staged_bytes / 3
        ),
        (true, true),
        "peak live {} bytes for {staged_bytes} staged",
        peak_live_bytes
    );
}

/// Under one shared sequence each key keeps its own anchor: the newest row at
/// or below the safe checkpoint stays while a later row still needs it, and a
/// per-chain entity's key is its id on its chain.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_history_prune_keeps_each_keys_own_anchor() {
    use super::history::History;
    use crate::storage::types::Sequence;

    let counter = History {
        entity_table: "Counter".to_string(),
        history_table: "envio_history_Counter".to_string(),
        data_columns: ["id", "chainId", "count"].map(str::to_string).to_vec(),
        chain_id_column: Some("chainId".to_string()),
        id_pg_type: "TEXT".to_string(),
    };
    let global = History {
        entity_table: "GlobalCounter".to_string(),
        history_table: "envio_history_GlobalCounter".to_string(),
        data_columns: ["id", "count"].map(str::to_string).to_vec(),
        chain_id_column: None,
        id_pg_type: "TEXT".to_string(),
    };
    let client = client();
    let transaction = client.begin().await.expect("the transaction opens");
    // Temporary tables, read as `pg_temp`, so the statements name a schema.
    // Chain 137 straddles the safe checkpoint (10 below, 40 above), chain 1's
    // "shared" sits entirely below it and its "above" entirely above. The
    // global table has the same three shapes without a chain column.
    transaction
        .batch(
            "CREATE TEMPORARY TABLE \"envio_history_Counter\" (id text, \"chainId\" int4, \
             count int4, envio_checkpoint_id int8, envio_change text) ON COMMIT DROP;
             INSERT INTO \"envio_history_Counter\" VALUES ('shared', 137, 1, 10, 'SET'), \
             ('shared', 137, 2, 40, 'SET'), ('shared', 1, 3, 20, 'SET'), \
             ('above', 1, 4, 50, 'SET');
             CREATE TEMPORARY TABLE \"envio_history_GlobalCounter\" (id text, count int4, \
             envio_checkpoint_id int8, envio_change text) ON COMMIT DROP;
             INSERT INTO \"envio_history_GlobalCounter\" VALUES ('straddle', 1, 10, 'SET'), \
             ('straddle', 2, 40, 'SET'), ('below', 3, 20, 'SET'), ('above', 4, 50, 'SET');",
        )
        .await
        .expect("the history is seeded");
    for history in [&counter, &global] {
        transaction
            .execute(
                &history
                    .prune("pg_temp", Sequence::SharedAcrossChains)
                    .unwrap(),
                &[Param::Text("30".to_string())],
            )
            .await
            .expect("the history is pruned");
    }
    let (counter_rows, _) = transaction
        .query(
            "SELECT \"chainId\", envio_checkpoint_id::text FROM \"envio_history_Counter\" \
             ORDER BY \"chainId\", envio_checkpoint_id",
            &[],
        )
        .await
        .expect("the rows come back");
    let (global_rows, _) = transaction
        .query(
            "SELECT id, envio_checkpoint_id::text FROM \"envio_history_GlobalCounter\" \
             ORDER BY id, envio_checkpoint_id",
            &[],
        )
        .await
        .expect("the rows come back");
    transaction.rollback().await.expect("the transaction ends");

    fn pairs(rows: &[tokio_postgres::Row]) -> Vec<(Cell<'_>, Cell<'_>)> {
        rows.iter()
            .map(|row| (row.get::<_, Cell>(0), row.get::<_, Cell>(1)))
            .collect()
    }
    let text = |value: &'static str| Cell::Str(value.into());
    assert_eq!(
        (pairs(&counter_rows), pairs(&global_rows)),
        (
            // Nothing of chain 1's "above" is stale yet, and chain 137 keeps
            // its anchor at 10 because it has a later row at 40.
            vec![
                (Cell::Num(1.0), text("50")),
                (Cell::Num(137.0), text("10")),
                (Cell::Num(137.0), text("40")),
            ],
            vec![
                (text("above"), text("50")),
                (text("straddle"), text("10")),
                (text("straddle"), text("40")),
            ],
        )
    );
}
