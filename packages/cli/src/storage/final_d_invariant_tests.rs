//! Final pass over storage (D): the indexes Postgres is asked for (their
//! identity, generated names and the catalog diff that decides what to build),
//! the column types and statements the DDL writes, the server failures the
//! indexer classifies, and the ClickHouse table definitions. Ids name the
//! invariants in the audit report; the Hasura metadata and the TLS trust store
//! are checked in child modules beside their private items
//! (`postgres/hasura_final_invariant_tests.rs`,
//! `postgres/tls_final_invariant_tests.rs`).
//!
//! The live cases are ignored by a plain `cargo test`, like the other live
//! storage tests: run with
//! `cargo test --lib storage::final_d_invariant_tests -- --ignored --test-threads=1`.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use proptest::prelude::*;
use proptest::strategy::ValueTree;
use proptest::test_runner::TestRunner;

use super::Initialize;
use super::clickhouse::ddl::{
    self as ch_ddl, Column as ChColumn, EntitySpec, Topology, create_history_table,
    database_engine_name,
};
use super::clickhouse::live_tests as ch_live;
use super::postgres::client::PgClient;
use super::postgres::ddl::{ColumnSpec, TableSpec, create_table_query};
use super::postgres::error::{
    Aborted, Explained, NeverSent, is_connection_lost, message_of, sql_state, to_napi,
    was_never_sent,
};
use super::postgres::index_definition::{BTREE, IndexColumn, IndexDefinition};
use super::postgres::index_row::{self, Oversized, explain_insert};
use super::postgres::indexes::{Catalog, Coverage, Entry, Indexes};
use super::postgres::insert::unnest_query;
use super::postgres::live_tests as pg_live;
use super::postgres::param::Param;
use super::postgres::pg_type::pg_field_type;
use super::postgres::schema_indexes::schema_indexes;
use super::postgres::storage::{Settings as PgSettings, Storage as PgStorage};
use super::schema::test_support::{entity, id};
use super::schema::{
    CompositeIndex, DerivedFrom, Direction, Entity, Field, FieldType, IndexCondition, IndexField,
    Schema,
};
use super::types::{ChainConfig, Sequence};
use crate::config_parsing::entity_parsing::{IndexLiteral, IndexOperator};
use crate::config_parsing::system_config::ChainIdMode;

const PG_IDENTIFIER_BYTES: usize = 63;

fn noop_report() -> super::postgres::indexes::Report {
    Arc::new(|_| ())
}

// ---------------------------------------------------------------------------
// I1-I2: an index definition's identity and generated name.

fn identifier() -> impl Strategy<Value = String> {
    "[A-Za-z_][A-Za-z0-9_$]{0,90}"
}

fn direction() -> impl Strategy<Value = Direction> {
    prop_oneof![Just(Direction::Asc), Just(Direction::Desc)]
}

fn definition() -> impl Strategy<Value = IndexDefinition> {
    (
        identifier(),
        prop::collection::vec(
            (identifier(), direction())
                .prop_map(|(name, direction)| IndexColumn { name, direction }),
            1..5,
        ),
        prop::collection::btree_set(identifier(), 0..3),
        prop::option::of("[a-z\"' =<>0-9]{1,20}"),
        prop_oneof![Just(BTREE.to_string()), Just("hash".to_string())],
    )
        .prop_map(
            |(table_name, columns, include, predicate, method)| IndexDefinition {
                table_name,
                columns,
                include: include.into_iter().collect(),
                predicate,
                method,
            },
        )
}

fn is_hash(text: &str) -> bool {
    text.len() == 10
        && text
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte.is_ascii_lowercase())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1024))]

    /// I1: a generated name never passes Postgres' 63 bytes, always ends in
    /// the whole 10-character hash, is a function of the definition alone, and
    /// keeps the readable prefix whole whenever it fits.
    #[test]
    fn i1_an_index_name_fits_postgres_and_keeps_its_whole_hash(definition in definition()) {
        let name = definition.name();
        let (prefix, hash) = name.rsplit_once('_').expect("a name ends in `_<hash>`");
        let mut readable = definition.table_name.clone();
        for column in &definition.columns {
            readable.push('_');
            readable.push_str(&column.name);
            if column.direction == Direction::Desc {
                readable.push_str("_desc");
            }
        }
        let expected_prefix = &readable[..readable.len().min(PG_IDENTIFIER_BYTES - 11)];
        prop_assert_eq!(
            (name.len() <= PG_IDENTIFIER_BYTES, is_hash(hash), prefix, name.clone()),
            (true, true, expected_prefix, definition.clone().name())
        );
    }
}

/// I1 (counterexample, unreachable): the prefix is cut by characters while the
/// limit is in bytes, so a non-ASCII table name overflows it.
#[test]
#[ignore = "counterexample: a non-ASCII table name makes a 62-character index name of 102 bytes, \
            past Postgres' 63"]
fn i1_a_non_ascii_name_overflows_postgres() {
    let definition = IndexDefinition {
        table_name: "é".repeat(60),
        columns: vec![IndexColumn {
            name: "x".to_string(),
            direction: Direction::Asc,
        }],
        include: Vec::new(),
        predicate: None,
        method: BTREE.to_string(),
    };
    assert!(definition.name().len() <= PG_IDENTIFIER_BYTES);
}

/// I2: over every definition of a small domain (tables, columns and includes
/// chosen to read alike once joined with `_`), distinct definitions have
/// distinct keys and distinct names: the key is injective on identifiers and
/// the hash separates every key in it.
#[test]
fn i2_distinct_identities_get_distinct_keys_and_names() {
    let tables = ["A", "A_B", "A$1"];
    let names = ["a", "b", "B_c", "a_b"];
    let columns_of = |length: u32| {
        (0..(8usize.pow(length))).map(move |mut code| {
            (0..length)
                .map(|_| {
                    let pick = code % 8;
                    code /= 8;
                    IndexColumn {
                        name: names[pick % 4].to_string(),
                        direction: if pick < 4 {
                            Direction::Asc
                        } else {
                            Direction::Desc
                        },
                    }
                })
                .collect::<Vec<_>>()
        })
    };
    let includes: [&[&str]; 4] = [&[], &["x"], &["y"], &["x", "y"]];
    let predicates = [None, Some("\"a\" = 1"), Some("\"a\" = 2")];
    let mut definitions = Vec::new();
    for table in tables {
        for columns in (1..=3).flat_map(columns_of) {
            for include in includes {
                for predicate in predicates {
                    for method in [BTREE, "hash"] {
                        definitions.push(IndexDefinition {
                            table_name: table.to_string(),
                            columns: columns.clone(),
                            include: include.iter().map(ToString::to_string).collect(),
                            predicate: predicate.map(str::to_string),
                            method: method.to_string(),
                        });
                    }
                }
            }
        }
    }
    let keys = definitions
        .iter()
        .map(IndexDefinition::key)
        .collect::<HashSet<_>>();
    let names = definitions
        .iter()
        .map(IndexDefinition::name)
        .collect::<HashSet<_>>();
    assert_eq!(
        (definitions.len(), keys.len(), names.len()),
        (42_048, 42_048, 42_048)
    );
}

// ---------------------------------------------------------------------------
// S1-S2: the indexes a schema promises.

/// Postgres-only entities over a fixed pool of fields: `Tok` shared across
/// chains, `Hold` per chain and pointing at `Tok`. Mixed case and a renamed
/// reference column are there on purpose.
fn pool_field(name: &str) -> Field {
    match name {
        "owner" | "note" => Field {
            is_nullable: true,
            ..Field::new(name, FieldType::String)
        },
        "Amount" => Field::new(name, FieldType::BigInt { precision: None }),
        "flag" => Field::new(name, FieldType::Boolean),
        "parent" => Field {
            schema_name: "parent".to_string(),
            pg_column: "parent_id".to_string(),
            ch_column: "parent_id".to_string(),
            linked_entity: Some("Tok".to_string()),
            ..Field::new("parent_id", FieldType::String)
        },
        other => panic!("`{other}` is not in the pool"),
    }
}

const POOL: [&str; 5] = ["owner", "Amount", "note", "flag", "parent"];

/// Conditions a `where:` can carry, in the order config parsing sorts them.
fn pool_conditions() -> Vec<IndexCondition> {
    let condition = |field: &str, operator, values| IndexCondition {
        field: field.to_string(),
        operator,
        values,
    };
    vec![
        condition(
            "Amount",
            IndexOperator::In,
            vec![
                IndexLiteral::Number("-2.5".to_string()),
                IndexLiteral::Number("1".to_string()),
            ],
        ),
        condition(
            "flag",
            IndexOperator::Eq,
            vec![IndexLiteral::Boolean(false)],
        ),
        condition(
            "note",
            IndexOperator::Eq,
            vec![IndexLiteral::Text("it's \\ \"q\"".to_string())],
        ),
        condition(
            "note",
            IndexOperator::Gt,
            vec![IndexLiteral::Text("é".to_string())],
        ),
        condition(
            "owner",
            IndexOperator::IsNull,
            vec![IndexLiteral::Boolean(false)],
        ),
    ]
}

#[derive(Debug, Clone)]
struct IndexChoice {
    fields: Vec<(usize, Direction)>,
    include: Vec<usize>,
    filter: Vec<usize>,
}

#[derive(Debug, Clone)]
struct SchemaChoice {
    tok_indexed: Vec<bool>,
    hold_indexed: Vec<bool>,
    tok_composites: Vec<IndexChoice>,
    hold_composites: Vec<IndexChoice>,
    derived: bool,
}

fn index_choice(field_count: usize) -> impl Strategy<Value = IndexChoice> {
    (
        Just((0..field_count).collect::<Vec<_>>()).prop_shuffle(),
        1..4usize,
        prop::collection::vec(direction(), 3),
        prop::collection::btree_set(0..field_count, 0..3),
        prop::collection::btree_set(0..5usize, 0..3),
    )
        .prop_map(|(order, length, directions, include, filter)| IndexChoice {
            fields: order.into_iter().take(length).zip(directions).collect(),
            include: include.into_iter().collect(),
            filter: filter.into_iter().collect(),
        })
}

fn schema_choice() -> impl Strategy<Value = SchemaChoice> {
    (
        prop::collection::vec(any::<bool>(), 4),
        prop::collection::vec(any::<bool>(), 5),
        prop::collection::vec(index_choice(5), 0..4),
        prop::collection::vec(index_choice(7), 0..4),
        any::<bool>(),
    )
        .prop_map(
            |(tok_indexed, hold_indexed, tok_composites, hold_composites, derived)| SchemaChoice {
                tok_indexed,
                hold_indexed,
                tok_composites,
                hold_composites,
                derived,
            },
        )
}

/// What `Tok` and `Hold` name in an index: the pool, `id`, and for `Hold` the
/// appended chain column.
fn index_names(per_chain: bool) -> Vec<&'static str> {
    let mut names = vec!["id", "owner", "Amount", "note", "flag"];
    if per_chain {
        names.push("parent");
        names.push("chainId");
    }
    names
}

fn build_schema(choice: &SchemaChoice) -> Schema {
    let conditions = pool_conditions();
    let composites = |choices: &[IndexChoice], per_chain: bool| {
        let names = index_names(per_chain);
        // Config parsing refuses a lone `id` with nothing included or
        // filtered: the primary key already is that index.
        choices
            .iter()
            .filter(|choice| {
                !(choice.fields.len() == 1
                    && choice.fields[0].0 == 0
                    && choice.include.is_empty()
                    && choice.filter.is_empty())
            })
            .map(|choice| CompositeIndex {
                fields: choice
                    .fields
                    .iter()
                    .map(|&(field, direction)| IndexField {
                        field: names[field].to_string(),
                        direction,
                    })
                    .collect(),
                include: choice
                    .include
                    .iter()
                    .map(|&field| names[field].to_string())
                    .collect(),
                filter: choice
                    .filter
                    .iter()
                    .map(|&condition| conditions[condition].clone())
                    .collect(),
            })
            .collect::<Vec<_>>()
    };
    let fields = |pool: &[&str], indexed: &[bool]| {
        std::iter::once(id())
            .chain(pool.iter().zip(indexed).map(|(name, &is_index)| Field {
                is_index,
                ..pool_field(name)
            }))
            .collect::<Vec<_>>()
    };
    let mut tok = entity("Tok", fields(&POOL[..4], &choice.tok_indexed), None);
    tok.clickhouse = None;
    tok.composite_indexes = composites(&choice.tok_composites, false);
    if choice.derived {
        tok.derived_from = vec![DerivedFrom {
            name: "holds".to_string(),
            entity: "Hold".to_string(),
            field: "parent".to_string(),
            description: None,
        }];
    }
    let mut hold = entity("Hold", fields(&POOL, &choice.hold_indexed), Some("chainId"));
    hold.index = 1;
    hold.history_table = super::schema::history_table_name("Hold", 1);
    hold.clickhouse = None;
    hold.composite_indexes = composites(&choice.hold_composites, true);
    Schema {
        entities: vec![Arc::new(tok), Arc::new(hold)],
        enums: Vec::new(),
        sequence: Sequence::SharedAcrossChains,
        chain_id_mode: ChainIdMode::Int32,
    }
}

const PARTITIONS: [i64; 2] = [1, 10];

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    /// S1: the list a schema promises holds each identity once and each
    /// generated name once (two definitions sharing one would make the
    /// second create fail), sits on tables that exist, names only the
    /// table's own columns, and carries its included columns sorted and
    /// distinct.
    #[test]
    fn s1_a_schemas_indexes_are_distinct_and_name_only_real_columns(
        choice in schema_choice(),
        partitioned in any::<bool>(),
    ) {
        let schema = build_schema(&choice);
        let partitions = partitioned.then_some(&PARTITIONS[..]);
        let definitions = schema_indexes(&schema, partitions);
        let tables = schema
            .entities
            .iter()
            .flat_map(|entity| {
                let columns = entity
                    .fields
                    .iter()
                    .map(|field| field.pg_column.clone())
                    .chain(entity.chain_id.iter().map(|chain| chain.pg_column.clone()))
                    .collect::<BTreeSet<_>>();
                super::postgres::schema_indexes::index_tables(entity, partitions)
                    .into_iter()
                    .map(move |table| (table, columns.clone()))
            })
            .collect::<HashMap<_, _>>();
        let keys = definitions.iter().map(IndexDefinition::key).collect::<HashSet<_>>();
        let names = definitions.iter().map(IndexDefinition::name).collect::<HashSet<_>>();
        let misplaced = definitions
            .iter()
            .filter(|definition| {
                let Some(columns) = tables.get(&definition.table_name) else {
                    return true;
                };
                definition.columns.is_empty()
                    || definition.columns.iter().any(|column| !columns.contains(&column.name))
                    || definition.include.iter().any(|column| !columns.contains(column))
                    || definition.include.windows(2).any(|pair| pair[0] >= pair[1])
            })
            .map(IndexDefinition::describe)
            .collect::<Vec<_>>();
        prop_assert_eq!(
            (keys.len(), names.len(), misplaced),
            (definitions.len(), definitions.len(), Vec::<String>::new())
        );
    }
}

/// The text literal a one-condition `_eq` index renders `text` as.
fn rendered_literal(text: &str) -> String {
    let mut tok = entity("Tok", vec![id(), pool_field("note")], None);
    tok.composite_indexes = vec![CompositeIndex {
        fields: vec![IndexField {
            field: "id".to_string(),
            direction: Direction::Asc,
        }],
        include: Vec::new(),
        filter: vec![IndexCondition {
            field: "note".to_string(),
            operator: IndexOperator::Eq,
            values: vec![IndexLiteral::Text(text.to_string())],
        }],
    }];
    let schema = Schema {
        entities: vec![Arc::new(tok)],
        enums: Vec::new(),
        sequence: Sequence::SharedAcrossChains,
        chain_id_mode: ChainIdMode::Int32,
    };
    let predicate = schema_indexes(&schema, None)
        .into_iter()
        .find_map(|definition| definition.predicate)
        .expect("the index is partial");
    predicate
        .strip_prefix("\"note\" = ")
        .expect("an `_eq` renders as `= <literal>`")
        .to_string()
}

/// S2: a text a partial index compares against reads back from its literal as
/// itself, whatever `standard_conforming_strings` is set to.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn s2_a_text_literal_reads_back_as_itself_under_either_string_setting() {
    let mut runner = TestRunner::deterministic();
    let mut texts = vec![
        String::new(),
        "\\".to_string(),
        "'".to_string(),
        "\\'".to_string(),
    ];
    for _ in 0..400 {
        texts.push(
            "[a'\\\\\"é\n\t%_?$E]{0,12}"
                .new_tree(&mut runner)
                .unwrap()
                .current(),
        );
    }
    let sql = format!(
        "SELECT ARRAY[{}]::text[]",
        texts
            .iter()
            .map(|text| rendered_literal(text))
            .collect::<Vec<_>>()
            .join(", ")
    );
    let mut read_back = Vec::new();
    for setting in ["on", "off"] {
        let client = pg_live::pinned_client();
        client
            .batch(&format!("SET standard_conforming_strings = {setting}"))
            .await
            .unwrap();
        let (rows, _) = client.query(&sql, &[]).await.unwrap();
        read_back.push(rows[0].get::<_, Vec<String>>(0));
    }
    assert_eq!(read_back, vec![texts.clone(), texts]);
}

// ---------------------------------------------------------------------------
// X1-X2: the catalog diff that decides what to build.

/// The entry Postgres reports for an index built from `definition`: its own
/// name, the definition's columns, and a predicate printed back in a form of
/// Postgres' own.
fn built(definition: &IndexDefinition, is_valid: bool) -> Entry {
    Entry {
        name: definition.name(),
        table_name: definition.table_name.clone(),
        method: definition.method.clone(),
        columns: definition.columns.clone(),
        include: definition.include.clone(),
        is_valid,
        is_unique: false,
        is_partial: definition.predicate.is_some(),
        is_expression: false,
        predicate: definition
            .predicate
            .as_ref()
            .map(|predicate| format!("({predicate})")),
        cascaded_from: None,
    }
}

fn small_definition() -> impl Strategy<Value = IndexDefinition> {
    (
        prop_oneof![Just("T"), Just("U")],
        prop::collection::vec(
            (prop_oneof![Just("a"), Just("b"), Just("c")], direction()).prop_map(
                |(name, direction)| IndexColumn {
                    name: name.to_string(),
                    direction,
                },
            ),
            1..4,
        ),
        prop::collection::btree_set(prop_oneof![Just("x"), Just("y")], 0..3),
        prop::option::of(prop_oneof![Just("p"), Just("q")]),
        prop_oneof![Just(BTREE), Just("hash")],
    )
        .prop_map(
            |(table_name, columns, include, predicate, method)| IndexDefinition {
                table_name: table_name.to_string(),
                columns,
                include: include.into_iter().map(str::to_string).collect(),
                predicate: predicate.map(str::to_string),
                method: method.to_string(),
            },
        )
}

fn small_entry() -> impl Strategy<Value = Entry> {
    (
        small_definition(),
        any::<bool>(),
        any::<bool>(),
        any::<bool>(),
        any::<bool>(),
        any::<bool>(),
    )
        .prop_map(
            |(definition, is_valid, is_unique, is_expression, named_as_built, partial)| Entry {
                name: if named_as_built {
                    definition.name()
                } else {
                    "other".to_string()
                },
                is_unique,
                is_expression,
                is_partial: partial || definition.predicate.is_some(),
                ..built(&definition, is_valid)
            },
        )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4096))]

    /// X2: whatever an existing index is, if it covers a definition exactly it
    /// also serves it as a query (`Exact` only ever adds conditions); an entry
    /// built from the definition covers it exactly once valid, so the plan
    /// after a build is empty; and while invalid it is rebuilt under its own
    /// name rather than refused.
    #[test]
    fn x2_exact_coverage_implies_leading_and_a_built_index_closes_the_plan(
        entry in small_entry(),
        definition in small_definition(),
    ) {
        let exact = entry.reject_reason(&definition, Coverage::Exact).is_none();
        let leading = entry.reject_reason(&definition, Coverage::LeadingColumns).is_none();
        let plan = |is_valid: bool| {
            Catalog::new(vec![built(&definition, is_valid)])
                .prepare(&definition, Coverage::Exact, "s")
                .map(|prepared| prepared.map(|prepared| (prepared.is_rebuild, prepared.queries.len())))
                .map_err(|error| error.to_string())
        };
        prop_assert_eq!(
            (!exact || leading, plan(true), plan(false)),
            (true, Ok(None), Ok(Some((true, 2))))
        );
    }
}

async fn create_pool_tables(client: &PgClient, pg_schema: &str, schema: &Schema) {
    let mut ddl = vec![format!(
        "DROP SCHEMA IF EXISTS \"{pg_schema}\" CASCADE; CREATE SCHEMA \"{pg_schema}\";"
    )];
    for entity in &schema.entities {
        let mut columns = entity
            .fields
            .iter()
            .map(|field| ColumnSpec {
                name: field.pg_column.clone(),
                field_type: field.field_type.clone(),
                is_array: false,
                is_nullable: field.is_nullable,
                is_primary_key: field.is_primary_key,
                default_value: None,
            })
            .collect::<Vec<_>>();
        if let Some(chain) = &entity.chain_id {
            columns.push(ColumnSpec {
                name: chain.pg_column.clone(),
                field_type: FieldType::ChainId,
                is_array: false,
                is_nullable: false,
                is_primary_key: true,
                default_value: None,
            });
        }
        ddl.push(create_table_query(
            &TableSpec {
                table_name: entity.name.clone(),
                columns,
                partition_by_column: entity
                    .chain_id
                    .as_ref()
                    .map(|chain| chain.pg_column.clone()),
            },
            pg_schema,
            false,
            schema.chain_id_mode,
        ));
        if entity.chain_id.is_some() {
            for chain_id in PARTITIONS {
                ddl.push(super::postgres::ddl::create_partition_query(
                    pg_schema,
                    &entity.name,
                    &entity.partition_table_name(chain_id),
                    chain_id,
                ));
            }
        }
    }
    client.batch(&ddl.join("\n")).await.unwrap();
}

/// X1: building what a schema promises and planning again leaves nothing to
/// build, on the same catalog, on one read back from Postgres, and for an
/// isolated run on the partitions the parent's indexes cascaded to. Every
/// index Postgres holds under a generated name holds it untruncated.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn x1_building_a_schemas_indexes_once_leaves_nothing_to_build() {
    let mut runner = TestRunner::deterministic();
    let client = pg_live::client();
    let pg_schema = format!("final_d_x1_{}", std::process::id());
    let mut outcomes = Vec::new();
    let mut expected = Vec::new();
    for case in 0..24 {
        let choice = schema_choice().new_tree(&mut runner).unwrap().current();
        let schema = build_schema(&choice);
        create_pool_tables(&client, &pg_schema, &schema).await;
        let definitions = schema_indexes(&schema, None);
        let isolated = schema_indexes(&schema, Some(&PARTITIONS));

        let indexes = Indexes::new(pg_live::client(), pg_schema.clone(), noop_report());
        indexes.reload().await.unwrap();
        let first = indexes
            .finalize(definitions.clone())
            .await
            .map_err(|e| format!("{e:#}"));
        let again = indexes
            .finalize(definitions.clone())
            .await
            .map_err(|e| format!("{e:#}"));
        let reread = Indexes::new(pg_live::client(), pg_schema.clone(), noop_report());
        reread.reload().await.unwrap();
        let after_reload = reread
            .finalize(definitions.clone())
            .await
            .map_err(|e| format!("{e:#}"));
        let on_partitions = reread
            .finalize(isolated.clone())
            .await
            .map_err(|e| format!("{e:#}"));
        let (rows, _) = client
            .query(
                "SELECT indexname::text FROM pg_indexes WHERE schemaname = $1",
                &[Param::Text(pg_schema.clone())],
            )
            .await
            .unwrap();
        let held = rows
            .iter()
            .map(|row| row.get::<_, String>(0))
            .collect::<HashSet<_>>();
        let missing = definitions
            .iter()
            .map(IndexDefinition::name)
            .filter(|name| !held.contains(name))
            .collect::<Vec<_>>();
        outcomes.push((case, first, again, after_reload, on_partitions, missing));
        expected.push((
            case,
            Ok(definitions.len()),
            Ok(0),
            Ok(0),
            Ok(0),
            Vec::<String>::new(),
        ));
    }
    client
        .batch(&format!("DROP SCHEMA \"{pg_schema}\" CASCADE"))
        .await
        .unwrap();
    assert_eq!(outcomes, expected);
}

// ---------------------------------------------------------------------------
// R1: the btree size limit an oversized value is looked for under.

/// A deterministic text pglz can't shrink: no byte sequence repeats often
/// enough for it to save the quarter it asks for.
fn incompressible(length: usize, seed: u64) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    (0..length)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            char::from(ALPHABET[(state % 64) as usize])
        })
        .collect()
}

/// R1 (counterexample, reachable): "a shorter one always does [fit]". A value
/// a little under `BTREE_MAX_ITEM_BYTES` is refused all the same, since the
/// index entry adds its own header and the value's length word to it, so the
/// value behind the refusal is not among those the error names.
#[tokio::test]
#[ignore = "counterexample: a 2700-byte incompressible text in an indexed column is refused with \
            54000, though BTREE_MAX_ITEM_BYTES says anything up to 2704 bytes fits"]
async fn r1_a_value_under_the_btree_limit_always_fits() {
    let client = pg_live::client();
    let pg_schema = format!("final_d_r1_{}", std::process::id());
    client
        .batch(&format!(
            "DROP SCHEMA IF EXISTS \"{pg_schema}\" CASCADE; CREATE SCHEMA \"{pg_schema}\";
             CREATE TABLE \"{pg_schema}\".\"T\"(id text PRIMARY KEY, v text);
             CREATE INDEX ON \"{pg_schema}\".\"T\"(v);"
        ))
        .await
        .unwrap();
    let mut refused = Vec::new();
    for (row, length) in (2680..=index_row::BTREE_MAX_ITEM_BYTES)
        .step_by(4)
        .enumerate()
    {
        let outcome = client
            .execute(
                &format!("INSERT INTO \"{pg_schema}\".\"T\" VALUES ($1, $2)"),
                &[
                    Param::Text(row.to_string()),
                    Param::Text(incompressible(length, row as u64)),
                ],
            )
            .await;
        if let Err(error) = outcome {
            refused.push((length, sql_state(&error).map(str::to_string)));
        }
    }
    client
        .batch(&format!("DROP SCHEMA \"{pg_schema}\" CASCADE"))
        .await
        .unwrap();
    assert_eq!(refused, Vec::new());
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    /// R2: the explanation of an oversized value cuts the id and the value on
    /// a character boundary, keeps a prefix of each, and marks the cut.
    #[test]
    fn r2_an_oversized_value_is_quoted_by_a_marked_prefix(
        id in "[aé\u{1F600}\"]{0,80}",
        value in "[aé\u{1F600}\"]{0,40}",
    ) {
        let explained = explain_insert(
            "T",
            Some(Oversized {
                column: "v".to_string(),
                id: id.clone(),
                value: value.clone(),
                bytes: 3000,
            }),
        );
        let shortened = |text: &str, max: usize| {
            if text.chars().count() > max {
                format!("{}…", text.chars().take(max).collect::<String>())
            } else {
                text.to_string()
            }
        };
        let head = format!("Failed to write T with id \"{}\": ", shortened(&id, 64));
        let tail = format!(" Value: \"{}\"", shortened(&value, 32));
        prop_assert_eq!(
            (explained.starts_with(&head), explained.ends_with(&tail)),
            (true, true)
        );
    }
}

// ---------------------------------------------------------------------------
// E1-E3: what a failure classifies as.

const LOST_CODES: [&str; 8] = [
    "08000", "08001", "08003", "08004", "08006", "57P01", "57P02", "57P03",
];

/// E1: every SQLSTATE a server raises reads back as itself, counts as a lost
/// connection exactly when it is one of `LOST_CODES`, and crosses to
/// JavaScript as `08006` when lost and as itself otherwise. An explanation
/// leads the message whatever context is added above it.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn e1_every_server_code_classifies_as_the_model_says() {
    let client = pg_live::client();
    let codes = LOST_CODES.iter().copied().chain([
        "08007", "08P01", "57000", "57014", "25P02", "23505", "42P07", "54000", "40001", "40P01",
        "53300", "XX000", "P0001", "22P02", "0A000",
    ]);
    let mut actual = Vec::new();
    let mut expected = Vec::new();
    for code in codes {
        let error = client
            .batch(&format!(
                "DO $$ BEGIN RAISE EXCEPTION 'boom' USING ERRCODE = '{code}'; END $$"
            ))
            .await
            .unwrap_err()
            .context("running the statement");
        let lost = is_connection_lost(&error);
        let state = sql_state(&error).map(str::to_string);
        let message = message_of(&error);
        let napi = to_napi(error);
        actual.push((
            code,
            state,
            lost,
            message,
            napi.cause.as_ref().map(|cause| cause.reason.clone()),
        ));
        let is_lost = LOST_CODES.contains(&code);
        expected.push((
            code,
            Some(code.to_string()),
            is_lost,
            "boom".to_string(),
            Some(if is_lost { "08006" } else { code }.to_string()),
        ));
    }
    let explained = client
        .batch("DO $$ BEGIN RAISE EXCEPTION 'boom' USING ERRCODE = '54000'; END $$")
        .await
        .unwrap_err()
        .context(Explained("why".to_string()))
        .context("Failed finalizing indexes");
    actual.push(("explained", None, false, message_of(&explained), None));
    expected.push(("explained", None, false, "why\nboom".to_string(), None));
    assert_eq!(actual, expected);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2048))]

    /// E2: a failure with no server behind it reports every cause in its
    /// chain: a cause left out is spelled out inside one that is kept.
    #[test]
    fn e2_a_cause_chain_keeps_every_cause(causes in prop::collection::vec("[ab: ]{0,5}", 1..6)) {
        let mut error = anyhow::anyhow!(causes[0].clone());
        for cause in &causes[1..] {
            error = error.context(cause.clone());
        }
        let message = message_of(&error);
        let lost = causes
            .iter()
            .filter(|cause| !message.contains(cause.as_str()))
            .collect::<Vec<_>>();
        prop_assert_eq!(lost, Vec::<&String>::new());
    }
}

/// E3: the failures of the client's own each carry exactly the code their
/// doc gives them, under any context, and none reads as a lost connection.
#[test]
fn e3_an_own_failure_carries_only_its_stand_in_code() {
    let classify = |error: anyhow::Error| {
        let error = error.context("outer");
        (
            sql_state(&error).map(str::to_string),
            is_connection_lost(&error),
            was_never_sent(&error),
            to_napi(error)
                .cause
                .as_ref()
                .map(|cause| cause.reason.clone()),
        )
    };
    assert_eq!(
        [
            classify(Aborted("aborted").into()),
            classify(NeverSent("never sent").into()),
            classify(anyhow::anyhow!("plain")),
            classify(std::io::Error::from(std::io::ErrorKind::ConnectionReset).into()),
            classify(std::io::Error::from(std::io::ErrorKind::PermissionDenied).into()),
        ],
        [
            (
                Some("25P02".to_string()),
                false,
                false,
                Some("25P02".to_string())
            ),
            (None, false, true, None),
            (None, false, false, None),
            (None, true, false, Some("08006".to_string())),
            (None, false, false, None),
        ]
    );
}

// ---------------------------------------------------------------------------
// P1-P2: column types, the insert statement, and type names.

fn every_field_type() -> Vec<FieldType> {
    vec![
        FieldType::String,
        FieldType::Boolean,
        FieldType::Int32,
        FieldType::ChainId,
        FieldType::Uint32,
        FieldType::UInt52,
        FieldType::UInt64,
        FieldType::SmallInt,
        FieldType::Bytea,
        FieldType::Number,
        FieldType::BigInt { precision: None },
        FieldType::BigInt {
            precision: Some(76),
        },
        FieldType::BigDecimal { config: None },
        FieldType::BigDecimal {
            config: Some((10, 8)),
        },
        FieldType::Serial,
        FieldType::BigSerial,
        FieldType::Json,
        FieldType::Date,
        FieldType::Enum {
            name: "Kind".to_string(),
            variants: vec!["A".to_string(), "B".to_string()],
        },
    ]
}

fn is_serial(field_type: &FieldType) -> bool {
    matches!(field_type, FieldType::Serial | FieldType::BigSerial)
}

/// What `format_type` prints for the type `pg_field_type` wrote: lower case,
/// no `NULL`, no space after a comma, serials as the integers they are, and an
/// unquoted enum folded to lower case.
fn as_postgres_prints(written: &str) -> String {
    let lowered = written
        .to_lowercase()
        .replace(" null", "")
        .replace(", ", ",")
        .replace('"', "");
    match lowered.as_str() {
        "serial" => "integer".to_string(),
        "bigserial" => "bigint".to_string(),
        _ => lowered,
    }
}

/// P1: for every field type, array or not, nullable or not, under both chain
/// id widths and with numeric arrays stored as text or not: the column is
/// created with the type `pg_field_type` names (as Postgres prints it back),
/// NOT NULL exactly when it is neither nullable nor defaulted nor a serial,
/// and the batch insert statement for the table type-checks against it.
/// Serial arrays are left out: only the internal tables have a serial, and
/// none is an array. So are serials from the insert, which never sends one
/// (see `p1_a_serial_column_takes_the_insert`).
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn p1_every_column_is_created_as_written_and_takes_the_insert() {
    let client = pg_live::client();
    let pg_schema = format!("final_d_p1_{}", std::process::id());
    client
        .batch(&format!(
            "DROP SCHEMA IF EXISTS \"{pg_schema}\" CASCADE; CREATE SCHEMA \"{pg_schema}\";
             CREATE TYPE \"{pg_schema}\".Kind AS ENUM('A', 'B');"
        ))
        .await
        .unwrap();
    let mut actual = Vec::new();
    let mut expected = Vec::new();
    for (table_index, (numeric_as_text, mode)) in
        [(false, ChainIdMode::Int32), (true, ChainIdMode::Int64)]
            .into_iter()
            .enumerate()
    {
        let mut columns = vec![ColumnSpec {
            name: "id".to_string(),
            field_type: FieldType::String,
            is_array: false,
            is_nullable: false,
            is_primary_key: true,
            default_value: None,
        }];
        for (type_index, field_type) in every_field_type().into_iter().enumerate() {
            for is_array in [false, true] {
                if is_array && is_serial(&field_type) {
                    continue;
                }
                for is_nullable in [false, true] {
                    columns.push(ColumnSpec {
                        name: format!("c{type_index}_{is_array}_{is_nullable}"),
                        field_type: field_type.clone(),
                        is_array,
                        is_nullable,
                        is_primary_key: false,
                        default_value: None,
                    });
                }
            }
        }
        let table_name = format!("T{table_index}");
        let spec = TableSpec {
            table_name: table_name.clone(),
            columns: columns.clone(),
            partition_by_column: None,
        };
        client
            .batch(&create_table_query(
                &spec,
                &pg_schema,
                numeric_as_text,
                mode,
            ))
            .await
            .unwrap();
        let (rows, _) = client
            .query(
                &format!(
                    "SELECT attname::text, format_type(atttypid, atttypmod), attnotnull FROM \
                     pg_attribute WHERE attrelid = '\"{pg_schema}\".\"{table_name}\"'::regclass \
                     AND attnum > 0 ORDER BY attnum"
                ),
                &[],
            )
            .await
            .unwrap();
        actual.extend(rows.iter().map(|row| {
            (
                row.get::<_, String>(0),
                row.get::<_, String>(1),
                row.get::<_, bool>(2),
            )
        }));
        expected.extend(columns.iter().map(|column| {
            let written = pg_field_type(
                &column.field_type,
                &pg_schema,
                column.is_array,
                column.is_nullable,
                numeric_as_text,
                mode,
            );
            (
                column.name.clone(),
                as_postgres_prints(&written),
                !column.is_nullable || is_serial(&column.field_type),
            )
        }));
        let sent = columns
            .iter()
            .filter(|column| !is_serial(&column.field_type))
            .cloned()
            .collect::<Vec<_>>();
        for append_only in [false, true] {
            let insert = unnest_query(
                &table_name,
                &sent,
                &pg_schema,
                append_only,
                numeric_as_text,
                mode,
            );
            let prepared = client
                .batch(&format!(
                    "PREPARE final_d_p1 AS {}; DEALLOCATE final_d_p1;",
                    insert.trim_end_matches(';')
                ))
                .await
                .map_err(|error| message_of(&error));
            actual.push((
                format!("insert {table_name} {append_only}"),
                format!("{prepared:?}"),
                true,
            ));
            expected.push((
                format!("insert {table_name} {append_only}"),
                "Ok(())".to_string(),
                true,
            ));
        }
    }
    client
        .batch(&format!("DROP SCHEMA \"{pg_schema}\" CASCADE"))
        .await
        .unwrap();
    assert_eq!(actual, expected);
}

/// P1 (counterexample, unreachable): the insert casts a scalar column's
/// values as an array of the column's DDL type, and `SERIAL[]` is no type, so
/// a statement sending a serial column is refused.
#[tokio::test]
#[ignore = "counterexample: an insert sending a BIGSERIAL column casts it as `BIGSERIAL[]`, which \
            Postgres refuses with `type \"bigserial[]\" does not exist`"]
async fn p1_a_serial_column_takes_the_insert() {
    let client = pg_live::client();
    let pg_schema = format!("final_d_p1s_{}", std::process::id());
    let columns = vec![ColumnSpec {
        name: "serial".to_string(),
        field_type: FieldType::BigSerial,
        is_array: false,
        is_nullable: true,
        is_primary_key: true,
        default_value: None,
    }];
    let spec = TableSpec {
        table_name: "T".to_string(),
        columns: columns.clone(),
        partition_by_column: None,
    };
    client
        .batch(&format!(
            "DROP SCHEMA IF EXISTS \"{pg_schema}\" CASCADE; CREATE SCHEMA \"{pg_schema}\"; {}",
            create_table_query(&spec, &pg_schema, false, ChainIdMode::Int32)
        ))
        .await
        .unwrap();
    let insert = unnest_query("T", &columns, &pg_schema, true, false, ChainIdMode::Int32);
    let prepared = client
        .batch(&format!(
            "PREPARE final_d_p1s AS {}; DEALLOCATE final_d_p1s;",
            insert.trim_end_matches(';')
        ))
        .await
        .map_err(|error| message_of(&error));
    client
        .batch(&format!("DROP SCHEMA \"{pg_schema}\" CASCADE"))
        .await
        .unwrap();
    assert_eq!(prepared, Ok(()));
}

fn initialize_input() -> Initialize {
    Initialize {
        chains: vec![ChainConfig {
            id: 1,
            ecosystem: "evm".to_string(),
            start_block: 0,
            end_block: None,
            max_reorg_depth: 200,
        }],
        envio_info: "{}".to_string(),
        contract_names: Vec::new(),
        addresses: Default::default(),
    }
}

async fn initialize_outcome(
    pg_schema: &str,
    entities: Vec<Entity>,
    enums: Vec<(String, Vec<String>)>,
) -> String {
    let client = pg_live::client();
    client
        .batch(&format!("DROP SCHEMA IF EXISTS \"{pg_schema}\" CASCADE"))
        .await
        .unwrap();
    let schema = Schema {
        entities: entities
            .into_iter()
            .enumerate()
            .map(|(index, entity)| {
                Arc::new(Entity {
                    index,
                    history_table: super::schema::history_table_name(&entity.name, index),
                    clickhouse: None,
                    ..entity
                })
            })
            .collect(),
        enums,
        sequence: Sequence::SharedAcrossChains,
        chain_id_mode: ChainIdMode::Int32,
    };
    let storage = PgStorage::new(
        pg_live::client(),
        PgSettings {
            pg_schema: pg_schema.to_string(),
            pg_user: "postgres".to_string(),
            numeric_array_as_text: false,
            isolated: false,
        },
        Arc::new(schema),
        Arc::new(|_| ()),
    )
    .unwrap();
    let outcome = match storage
        .initialize(&initialize_input(), "instance", false)
        .await
    {
        Ok(_) => "initialized".to_string(),
        Err(error) => format!("{error:#}"),
    };
    client
        .batch(&format!("DROP SCHEMA IF EXISTS \"{pg_schema}\" CASCADE"))
        .await
        .unwrap();
    outcome
}

/// P2 (counterexample, reachable): an enum's type is written unquoted, so
/// Postgres folds its name to lower case, and two names config parsing takes
/// as distinct become one type: `Status` beside `STATUS`, an enum beside the
/// history change type, or an enum `Token` beside an entity `token` (whose
/// table is a type of the same name).
#[tokio::test]
#[ignore = "counterexample: enums `Status` and `STATUS`, an enum `ENVIO_HISTORY_CHANGE`, or enum \
            `Token` beside entity `token` fail initialize with `type ... already exists`"]
async fn p2_distinct_type_names_stay_distinct_in_postgres() {
    let pg_schema = format!("final_d_p2_{}", std::process::id());
    let enum_of = |name: &str| (name.to_string(), vec!["A".to_string()]);
    let outcomes = [
        initialize_outcome(
            &pg_schema,
            Vec::new(),
            vec![enum_of("Status"), enum_of("STATUS")],
        )
        .await,
        initialize_outcome(
            &pg_schema,
            Vec::new(),
            vec![enum_of("ENVIO_HISTORY_CHANGE")],
        )
        .await,
        initialize_outcome(
            &pg_schema,
            vec![entity("token", vec![id()], None)],
            vec![enum_of("Token")],
        )
        .await,
    ];
    assert_eq!(
        outcomes,
        ["initialized", "initialized", "initialized"].map(String::from)
    );
}

/// P3 (counterexample, reachable): an entity may be named like a table or view
/// the indexer keeps beside the entities. `_meta` and `chain_metadata` make
/// initialize fail; `raw_events` is silently taken to be the indexer's own
/// table, whose columns are not the entity's.
#[tokio::test]
#[ignore = "counterexample: entities `_meta` and `chain_metadata` fail initialize, and an entity \
            `raw_events` is left without a table of its own"]
async fn p3_an_entity_never_shares_a_name_with_an_internal_table() {
    let pg_schema = format!("final_d_p3_{}", std::process::id());
    let mut outcomes = Vec::new();
    for name in ["_meta", "chain_metadata"] {
        outcomes.push(
            initialize_outcome(&pg_schema, vec![entity(name, vec![id()], None)], Vec::new()).await,
        );
    }
    let client = pg_live::client();
    let storage_schema = Schema {
        entities: vec![Arc::new(Entity {
            clickhouse: None,
            ..entity(
                "raw_events",
                vec![id(), Field::new("only_mine", FieldType::String)],
                None,
            )
        })],
        enums: Vec::new(),
        sequence: Sequence::SharedAcrossChains,
        chain_id_mode: ChainIdMode::Int32,
    };
    client
        .batch(&format!("DROP SCHEMA IF EXISTS \"{pg_schema}\" CASCADE"))
        .await
        .unwrap();
    let storage = PgStorage::new(
        pg_live::client(),
        PgSettings {
            pg_schema: pg_schema.clone(),
            pg_user: "postgres".to_string(),
            numeric_array_as_text: false,
            isolated: false,
        },
        Arc::new(storage_schema),
        Arc::new(|_| ()),
    )
    .unwrap();
    storage
        .initialize(&initialize_input(), "instance", false)
        .await
        .unwrap();
    let (rows, _) = client
        .query(
            "SELECT count(*)::int FROM information_schema.columns WHERE table_schema = $1 AND \
             table_name = 'raw_events' AND column_name = 'only_mine'",
            &[Param::Text(pg_schema.clone())],
        )
        .await
        .unwrap();
    outcomes.push(format!(
        "raw_events has only_mine: {}",
        rows[0].get::<_, i32>(0) == 1
    ));
    client
        .batch(&format!("DROP SCHEMA \"{pg_schema}\" CASCADE"))
        .await
        .unwrap();
    assert_eq!(
        outcomes,
        [
            "initialized",
            "initialized",
            "raw_events has only_mine: true"
        ]
        .map(String::from)
    );
}

// ---------------------------------------------------------------------------
// C1-C4: ClickHouse table definitions.

fn ch_column(name: &str, column: &str, field_type: FieldType) -> ChColumn {
    let field = Field {
        schema_name: name.to_string(),
        pg_column: column.to_string(),
        ch_column: column.to_string(),
        ..Field::new(column, field_type)
    };
    ChColumn::new(field, ChainIdMode::Int32, "test").unwrap()
}

/// `id`, a renamed reference `owner` stored as `owner_id`, a timestamp and an
/// amount, optionally per chain.
fn ch_entity(order_by: Option<Vec<String>>, per_chain: bool) -> EntitySpec {
    let mut columns = vec![
        ch_column("id", "id", FieldType::String),
        ch_column("owner", "owner_id", FieldType::String),
        ch_column("timestamp", "timestamp", FieldType::Date),
        ch_column("amount", "amount", FieldType::Int32),
    ];
    if per_chain {
        columns.push(ch_column("chainId", "chainId", FieldType::ChainId));
    }
    EntitySpec {
        name: "E".to_string(),
        history_table: "envio_history_E".to_string(),
        columns,
        chain_id_column: per_chain.then(|| "chainId".to_string()),
        partition_by: None,
        order_by,
        ttl: None,
        skipping_indexes: Vec::new(),
    }
}

fn plain() -> Topology {
    Topology {
        replicated: false,
        ddl_on_cluster: false,
    }
}

const CH_FIELDS: [(&str, &str); 4] = [
    ("id", "id"),
    ("owner", "owner_id"),
    ("timestamp", "timestamp"),
    ("amount", "amount"),
];

fn order_by_choice() -> impl Strategy<Value = Option<Vec<usize>>> {
    prop::option::of(
        (
            Just((0..4usize).collect::<Vec<_>>()).prop_shuffle(),
            1..5usize,
        )
            .prop_map(|(order, length)| order.into_iter().take(length).collect()),
    )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    /// C1: a history table sorts by the declared fields' columns then the
    /// checkpoint (by `id` then the checkpoint when none is declared), carries
    /// an id bloom filter exactly when that sort doesn't lead with `id`, and
    /// holds every column the read path dedups by; the same spec renders the
    /// same DDL.
    #[test]
    fn c1_a_history_table_sorts_as_declared(choice in order_by_choice(), per_chain in any::<bool>()) {
        let spec = ch_entity(
            choice.as_ref().map(|fields| fields.iter().map(|&field| CH_FIELDS[field].0.to_string()).collect()),
            per_chain,
        );
        let ddl = create_history_table(&spec, "db", plain()).unwrap();
        let columns = choice.as_ref().map_or_else(
            || vec!["id"],
            |fields| fields.iter().map(|&field| CH_FIELDS[field].1).collect(),
        );
        let order_by = format!(
            "ORDER BY ({}, `envio_checkpoint_id`)",
            columns.iter().map(|column| format!("`{column}`")).collect::<Vec<_>>().join(", ")
        );
        let history = spec.history_columns().into_iter().map(|(name, _)| name).collect::<HashSet<_>>();
        prop_assert_eq!(
            (
                ddl.contains(&order_by),
                ddl.contains("envio_id_bloom_filter"),
                spec.key().iter().all(|column| history.contains(column)),
                create_history_table(&spec, "db", plain()).unwrap() == ddl,
            ),
            (true, columns[0] != "id", true, true)
        );
    }

    /// C2: an expression naming no renamed field is written as it was given.
    #[test]
    fn c2_an_expression_without_a_renamed_field_is_kept(expression in "[a-z0-9_'`\"(), +*x.]{0,30}") {
        let expression = expression.replace("owner", "own");
        let spec = EntitySpec {
            partition_by: Some(expression.clone()),
            ..ch_entity(None, false)
        };
        let ddl = create_history_table(&spec, "db", plain()).unwrap();
        let clause = format!("\nPARTITION BY {expression}\n");
        prop_assert_eq!(ddl.contains(&clause), true);
    }

    /// C3: a database engine's name is its first word, up to a parenthesis or
    /// a space.
    #[test]
    fn c3_a_database_engine_is_named_by_its_first_word(spec in "[ \tA-Za-z(),'/{}]{0,20}") {
        let reference = spec
            .trim()
            .split(['(', ' '])
            .next()
            .unwrap_or_default()
            .trim();
        prop_assert_eq!(database_engine_name(&spec), reference);
    }
}

/// C2 (counterexample, reachable in principle): a number literal's digits are
/// not a token boundary, so the tail of `0x10` or `1e3` is taken for a field
/// of that name and replaced by its column, which breaks the expression.
#[test]
#[ignore = "counterexample: with a reference field `x10` stored as `x10_id`, `intDiv(amount, 0x10)` \
            is written `intDiv(amount, 0`x10_id`)`"]
fn c2_a_number_literal_is_never_taken_for_a_field() {
    let mut spec = ch_entity(None, false);
    spec.columns
        .push(ch_column("x10", "x10_id", FieldType::String));
    spec.partition_by = Some("intDiv(amount, 0x10)".to_string());
    let ddl = create_history_table(&spec, "db", plain()).unwrap();
    assert!(
        ddl.contains("\nPARTITION BY intDiv(amount, 0x10)\n"),
        "{ddl}"
    );
}

/// C4: ClickHouse takes every table and view the DDL writes, and reports back
/// the sorting key and engine the read path relies on: history sorted by the
/// declared key then the checkpoint, chains replacing by version on the chain,
/// checkpoints on the chain then the id.
#[tokio::test]
#[ignore = "needs a ClickHouse server"]
async fn c4_clickhouse_keeps_the_sort_and_engine_the_ddl_declares() {
    let url = ch_live::connection("").url;
    let database = format!("final_d_c4_{}", std::process::id());
    ch_live::drop_database_on(&url, &database).await;
    ch_live::execute_on(&url, format!("CREATE DATABASE `{database}`")).await;
    let chain_id_type = super::clickhouse::ch_type::ChType::Int32;
    let mut statements = vec![
        ch_ddl::create_chains_table(&chain_id_type, &database, plain()),
        ch_ddl::create_checkpoints_table(&chain_id_type, &database, plain()),
        ch_ddl::create_info_table(&database, plain()),
    ];
    let specs = [
        (None, false, "id, envio_checkpoint_id"),
        (
            Some(vec!["owner", "timestamp"]),
            true,
            "owner_id, timestamp, envio_checkpoint_id",
        ),
        (
            Some(vec!["id", "amount"]),
            true,
            "id, amount, envio_checkpoint_id",
        ),
    ];
    let mut expected = BTreeMap::new();
    expected.insert(
        "envio_chains".to_string(),
        ("ReplacingMergeTree".to_string(), "chain_id".to_string()),
    );
    expected.insert(
        "envio_checkpoints".to_string(),
        ("MergeTree".to_string(), "chain_id, id".to_string()),
    );
    expected.insert(
        "envio_info".to_string(),
        ("MergeTree".to_string(), "id".to_string()),
    );
    for (index, (order_by, per_chain, sorting_key)) in specs.into_iter().enumerate() {
        let spec = EntitySpec {
            name: format!("E{index}"),
            history_table: format!("envio_history_E{index}"),
            partition_by: Some("toYYYYMM(timestamp)".to_string()),
            ttl: Some("timestamp + INTERVAL 30 YEAR".to_string()),
            ..ch_entity(
                order_by.map(|fields| fields.into_iter().map(str::to_string).collect()),
                per_chain,
            )
        };
        statements.push(create_history_table(&spec, &database, plain()).unwrap());
        statements.push(ch_ddl::create_view(&spec, &database, plain()));
        expected.insert(
            spec.history_table.clone(),
            ("MergeTree".to_string(), sorting_key.to_string()),
        );
        expected.insert(spec.name, ("View".to_string(), String::new()));
    }
    for statement in statements {
        ch_live::execute_on(&url, statement).await;
    }
    let listed = ch_live::execute_on(
        &url,
        format!(
            "SELECT name, engine, sorting_key FROM system.tables WHERE database = '{database}' \
             FORMAT TabSeparated"
        ),
    )
    .await;
    let mut actual = BTreeMap::new();
    for line in listed.lines() {
        let parts = line.split('\t').collect::<Vec<_>>();
        actual.insert(
            parts[0].to_string(),
            (
                parts[1].to_string(),
                parts.get(2).copied().unwrap_or_default().to_string(),
            ),
        );
    }
    for index in 0..3 {
        ch_live::execute_on(&url, format!("SELECT count() FROM `{database}`.`E{index}`")).await;
    }
    ch_live::drop_database_on(&url, &database).await;
    assert_eq!(actual, expected);
}
