//! Executable proofs (and counterexamples) of the invariants storage relies on
//! without a type to enforce them: the names it gives tables, the quoting and
//! the literals it writes, the encodings both stores read back, and how a
//! change set collapses to the rows Postgres takes. Ids name the invariants
//! in the audit report.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    reason = "test models draw small bounded integers, so the casts are exact"
)]

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use proptest::prelude::*;

use super::batch::{Batch, RollbackWrite};
use super::changes::test_support::{Change, change_set};
use super::changes::{ChangeSet, Projection};
use super::clickhouse::ch_type::{ChType, stored_as_string};
use super::clickhouse::row_binary::{Value, decode, encode_values};
use super::clickhouse::{literal, quoted};
use super::columnar::{Arena, ColumnKind, ColumnSpec};
use super::effect_cache::{EffectCache, Scope};
use super::postgres::internal::{CONTRACTS, quote_ident};
use super::postgres::write::{Render, Source, runs, unnest_params};
use super::rows::{Cell, ReadKind};
use super::schema::{ChainIdColumn, Entity, Field, FieldType, history_table_name, iso_millis};
use super::types::{Addresses, Bounds, Checkpoints, DiffCheckpoint, Frontier, Sequence};
use crate::config_parsing::system_config::ChainIdMode;

/// What Postgres keeps of an identifier: `NAMEDATALEN - 1` bytes.
const PG_IDENTIFIER_BYTES: usize = 63;

fn entity(name: &str, index: usize, id_type: FieldType, chain_id: bool) -> Arc<Entity> {
    Arc::new(Entity {
        index,
        name: name.to_string(),
        history_table: history_table_name(name, index),
        fields: vec![
            Field {
                is_primary_key: true,
                ..Field::new("id", id_type)
            },
            Field {
                is_nullable: true,
                ..Field::new("owner", FieldType::String)
            },
        ],
        chain_id: chain_id.then(|| ChainIdColumn {
            pg_column: "chainId".to_string(),
            ch_column: "chainId".to_string(),
        }),
        postgres: true,
        clickhouse: None,
        composite_indexes: vec![],
        derived_from: vec![],
        internal: false,
        description: None,
    })
}

// ---------------------------------------------------------------------------
// N1-N2: Postgres table names. Postgres cuts every identifier to 63 bytes on
// its own, so two names are distinct tables only when their first 63 bytes
// differ.

/// A GraphQL entity name as config parsing admits it, drawn from a narrow
/// alphabet with long shared prefixes so truncation is exercised and names
/// collide on their prefix often. Names under `envio_` are N2's subject.
fn entity_name() -> impl Strategy<Value = String> {
    (0usize..62, "[Ab][Ab_0-9]{0,8}")
        .prop_map(|(padding, tail)| format!("{}{tail}", "A".repeat(padding)))
        .prop_filter("an entity name is at most 63 bytes", |name| {
            name.len() <= PG_IDENTIFIER_BYTES
        })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(500))]

    // N1: the history and partition tables generated for a schema's
    // entities fit an identifier, never collide with one another, and never
    // collide with an entity's own table.
    #[test]
    fn n1_generated_table_names_fit_and_are_distinct(
        names in proptest::collection::btree_set(entity_name(), 1..6),
        chain_ids in proptest::collection::btree_set(
            prop_oneof![0i64..200, Just(i64::from(i32::MAX)), Just(9_007_199_254_740_991i64)],
            1..4,
        ),
    ) {
        let entities = names
            .iter()
            .enumerate()
            .map(|(index, name)| entity(name, index, FieldType::String, true))
            .collect::<Vec<_>>();
        let mut generated = Vec::new();
        for entity in &entities {
            generated.push(entity.history_table.clone());
            for &chain_id in &chain_ids {
                generated.push(entity.partition_table_name(chain_id));
            }
        }
        let as_postgres_keeps = |name: &String| name.as_bytes()[..name.len().min(PG_IDENTIFIER_BYTES)].to_vec();
        let distinct = generated
            .iter()
            .chain(names.iter())
            .map(as_postgres_keeps)
            .collect::<HashSet<_>>();
        prop_assert_eq!(
            (
                generated.iter().all(|name| name.len() <= PG_IDENTIFIER_BYTES),
                distinct.len()
            ),
            (true, generated.len() + names.len())
        );
    }
}

/// N2: the history table name is only distinct from an entity's table while
/// no entity is named under `envio_`.
#[test]
#[ignore = "counterexample: an entity named `envio_history_Foo` beside `Foo`, or `envio_contracts`, \
            claims a table storage already uses"]
fn n2_entity_tables_never_collide_with_storage_tables() {
    let storage_tables = [history_table_name("Foo", 0), CONTRACTS.to_string()];
    let entity_tables = ["envio_history_Foo", "envio_contracts"];
    assert_eq!(
        entity_tables
            .iter()
            .filter(|name| storage_tables.iter().any(|table| table == *name))
            .collect::<Vec<_>>(),
        Vec::<&&str>::new()
    );
}

// ---------------------------------------------------------------------------
// E1-E2: an effect cache's table name.

const MAX_CHAIN_ID: u64 = 9_007_199_254_740_991;

fn effect_cache() -> impl Strategy<Value = EffectCache> {
    (
        // `effectNameRe` in packages/envio/src/Envio.res.
        "[A-Za-z0-9_-][A-Za-z0-9_.-]{0,40}",
        prop_oneof![
            Just(Scope::CrossChain),
            (0..=MAX_CHAIN_ID).prop_map(Scope::Chain),
            (0u64..20).prop_map(Scope::Chain),
        ],
    )
        .prop_map(|(effect_name, scope)| EffectCache { effect_name, scope })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    // E1: a cache's table name reads back as that cache, whatever the name
    // `createEffect` accepts, including one starting with digits or with
    // `effect_` inside it.
    #[test]
    fn e1_an_effect_cache_table_name_reads_back_as_its_cache(cache in effect_cache()) {
        prop_assert_eq!(EffectCache::from_table_name(&cache.table_name()), Some(cache));
    }

    // E1: a chain id spelled other than canonically names no cache.
    #[test]
    fn e1_a_non_canonical_chain_id_names_no_cache(id in 0u64..1000, name in "[a-z]{1,4}") {
        prop_assert_eq!(
            EffectCache::from_table_name(&format!("envio_0{id}_effect_{name}")),
            None
        );
    }
}

/// E2: an effect's table is its own only while its name keeps the table name
/// within what Postgres keeps of an identifier.
#[test]
#[ignore = "counterexample: two effects whose names share their first 50 characters share one \
            Postgres cache table once Postgres truncates the name to 63 bytes"]
fn e2_effect_cache_tables_are_distinct_as_postgres_keeps_them() {
    let prefix = "a".repeat(50);
    let first = EffectCache {
        effect_name: format!("{prefix}_first"),
        scope: Scope::CrossChain,
    };
    let second = EffectCache {
        effect_name: format!("{prefix}_second"),
        scope: Scope::CrossChain,
    };
    let kept = |cache: &EffectCache| cache.table_name()[..PG_IDENTIFIER_BYTES].to_string();
    assert_ne!(kept(&first), kept(&second));
}

// ---------------------------------------------------------------------------
// D1-D2: a Date as the ISO instant Postgres reads.

const YEAR_1_MS: i64 = -62_135_596_800_000;
const YEAR_10000_MS: i64 = 253_402_300_800_000;

proptest! {
    #![proptest_config(ProptestConfig::with_cases(5000))]

    // D1: the civil-date arithmetic agrees with chrono over years 1..=9999.
    #[test]
    fn d1_iso_millis_agrees_with_chrono(ms in YEAR_1_MS..YEAR_10000_MS) {
        let expected = chrono::DateTime::from_timestamp_millis(ms)
            .unwrap()
            .format("%Y-%m-%dT%H:%M:%S%.3fZ")
            .to_string();
        prop_assert_eq!(iso_millis(ms), expected);
    }
}

/// D2: every instant a JavaScript Date holds renders to text a
/// `timestamptz` reads. Postgres has no year 0 and no negative years: it
/// reads `0001-12-31T23:59:59.999Z BC` but refuses both renderings below.
#[test]
#[ignore = "counterexample: a Date before 0001-01-01 renders as year 0000 or a negative year, \
            which Postgres refuses"]
fn d2_a_date_before_year_one_renders_as_postgres_reads_it() {
    let renders = [YEAR_1_MS - 1, -8_640_000_000_000_000].map(iso_millis);
    assert_eq!(
        renders
            .iter()
            .filter(|text| text.starts_with('-') || text.starts_with("0000"))
            .collect::<Vec<_>>(),
        Vec::<&String>::new()
    );
}

// ---------------------------------------------------------------------------
// W1-W2: the size estimate that splits a Postgres write into statements.

/// One sealed row of `kind`, written by `fill`.
fn one_row(spec: ColumnSpec, fill: impl FnOnce(&mut Arena)) -> Arena {
    let mut arena = Arena::new_filled(1, &[spec]);
    fill(&mut arena);
    arena.seal(&["c".to_string()]).unwrap();
    arena
}

/// Whether the estimate for row 0 covers what it renders to. `runs` is
/// given the row twice under a budget of one byte less than two rendered
/// rows: it splits them exactly when the estimate is at least the rendered
/// size, which is the bound `row_bytes` promises (postgres/write.rs:238).
/// `None` when the cell is refused at render time.
fn estimate_covers_render(arena: &Arena, render: Render) -> Option<bool> {
    let source = Source::Staged {
        column: &arena.columns()[0],
        render,
    };
    let sources = std::slice::from_ref(&source);
    let params = unnest_params(sources, &[0]).ok()?;
    let super::postgres::param::Param::Text(literal) = &params[0] else {
        unreachable!("an unnest array is never NULL")
    };
    // `{cell}`: the row is its cell and the comma after it.
    let rendered = literal.len() - 2 + 1;
    Some(runs(sources, &[0, 0], 2 * rendered - 1).len() == 2)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(3000))]

    // W1: never less than the row renders to, for every slot a cell can be.
    #[test]
    fn w1_a_float_estimate_covers_its_render(bits in any::<u64>()) {
        let arena = one_row(ColumnSpec::Scalar(ColumnKind::F64), |arena| {
            arena.set_f64(0, 0, f64::from_bits(bits));
        });
        prop_assert_eq!(estimate_covers_render(&arena, Render::Plain), Some(true));
    }

    #[test]
    fn w1_a_date_estimate_covers_its_render(ms in -8.64e15f64..=8.64e15) {
        let arena = one_row(ColumnSpec::Scalar(ColumnKind::F64), |arena| {
            arena.set_f64(0, 0, ms.trunc());
        });
        prop_assert_eq!(estimate_covers_render(&arena, Render::Date), Some(true));
    }

    #[test]
    fn w1_a_text_estimate_covers_its_render(text in "[a\"\\\\\0é]{0,600}") {
        let arena = one_row(ColumnSpec::Scalar(ColumnKind::Text), |arena| {
            arena.set_bytes(0, 0, text.as_bytes());
        });
        prop_assert_eq!(estimate_covers_render(&arena, Render::Plain), Some(true));
    }

    #[test]
    fn w1_a_bytes_and_integer_estimate_covers_its_render(
        bytes in proptest::collection::vec(any::<u8>(), 0..64),
        word in prop_oneof![any::<u64>(), Just(u64::MAX), Just(i64::MIN.cast_unsigned())],
    ) {
        let blob = one_row(ColumnSpec::Scalar(ColumnKind::Bytes), |arena| {
            arena.set_bytes(0, 0, &bytes);
        });
        let unsigned = one_row(ColumnSpec::Scalar(ColumnKind::U64), |arena| {
            arena.set_u64(0, 0, word);
        });
        let signed = one_row(ColumnSpec::Scalar(ColumnKind::I64), |arena| {
            arena.set_i64(0, 0, word.cast_signed());
        });
        let null = one_row(ColumnSpec::Scalar(ColumnKind::Text), |arena| arena.mark_null(0, 0));
        prop_assert_eq!(
            [&blob, &unsigned, &signed, &null].map(|arena| estimate_covers_render(arena, Render::Plain)),
            [Some(true); 4]
        );
    }

    // W2: the runs are the rows in order, cut into non-empty pieces.
    #[test]
    fn w2_runs_partition_the_rows_in_order(
        texts in proptest::collection::vec("[a-z\"]{0,40}", 1..30),
        picked in proptest::collection::vec(0usize..30, 0..40),
        budget in 0usize..400,
    ) {
        let mut arena = Arena::new_filled(texts.len(), &[ColumnSpec::Scalar(ColumnKind::Text)]);
        for (row, text) in texts.iter().enumerate() {
            arena.set_bytes(0, row, text.as_bytes());
        }
        arena.seal(&["c".to_string()]).unwrap();
        let rows = picked.iter().map(|row| row % texts.len()).collect::<Vec<_>>();
        let source = Source::Staged { column: &arena.columns()[0], render: Render::Plain };
        let cut = runs(std::slice::from_ref(&source), &rows, budget);
        prop_assert_eq!(
            (cut.concat(), cut.iter().all(|run| !run.is_empty())),
            (rows.clone(), true)
        );
    }
}

// ---------------------------------------------------------------------------
// A1: a staged column reads back what was written into it.

proptest! {
    #![proptest_config(ProptestConfig::with_cases(500))]

    #[test]
    fn a1_a_variable_column_reads_back_every_row(
        rows in proptest::collection::vec(
            proptest::option::of(proptest::collection::vec(any::<u8>(), 0..300)),
            0..40,
        ),
        words in proptest::collection::vec(any::<u64>(), 0..40),
    ) {
        let mut arena = Arena::new_filled(
            rows.len(),
            &[ColumnSpec::Scalar(ColumnKind::Bytes)],
        );
        for (row, value) in rows.iter().enumerate() {
            match value {
                Some(bytes) => arena.set_bytes(0, row, bytes),
                None => arena.mark_null(0, row),
            }
        }
        arena.seal(&["c".to_string()]).unwrap();
        let column = &arena.columns()[0];
        let read = (0..rows.len())
            .map(|row| (!column.is_null(row)).then(|| column.bytes_at(row).to_vec()))
            .collect::<Vec<_>>();

        let mut fixed = Arena::new_filled(words.len(), &[ColumnSpec::Scalar(ColumnKind::U64)]);
        for (row, &word) in words.iter().enumerate() {
            fixed.set_u64(0, row, word);
        }
        fixed.seal(&["c".to_string()]).unwrap();
        let read_words = (0..words.len())
            .map(|row| fixed.columns()[0].u64_at(row))
            .collect::<Vec<_>>();

        prop_assert_eq!((read, read_words), (rows, words));
    }
}

// ---------------------------------------------------------------------------
// C1-C2: a change set collapses to the rows Postgres takes.

#[derive(Clone, Debug)]
struct ModelChange {
    key: u8,
    delete: bool,
    checkpoint: i64,
}

/// The projection as `ChangeSet::project` documents it (changes.rs:132).
fn model_projection(changes: &[ModelChange], keeps_history: bool, diff: Option<i64>) -> Projection {
    let mut order = Vec::new();
    let mut latest = HashMap::new();
    let mut restored = BTreeSet::new();
    let mut projection = Projection::default();
    for (row, change) in changes.iter().enumerate() {
        if latest.insert(change.key, row).is_none() {
            order.push(change.key);
        }
        if keeps_history {
            if Some(change.checkpoint) == diff {
                restored.insert(change.key);
            } else if change.delete {
                projection.history_deletes.push(row);
            } else {
                projection.history_sets.push(row);
            }
        }
    }
    for key in order {
        let row = latest[&key];
        if changes[row].delete {
            projection.deletes.push(row);
        } else {
            projection.sets.push(row);
        }
        if keeps_history && !restored.contains(&key) {
            projection.backfill.push(row);
        }
    }
    projection
}

fn staged(changes: &[ModelChange], keeps_history: bool) -> ChangeSet {
    let ids = changes
        .iter()
        .map(|change| format!("id{}", change.key))
        .collect::<Vec<_>>();
    let values = ids
        .iter()
        .map(|id| [Some(id.as_str()), Some("v")])
        .collect::<Vec<_>>();
    let staged = changes
        .iter()
        .enumerate()
        .map(|(row, change)| {
            if change.delete {
                Change::Delete(&ids[row], change.checkpoint)
            } else {
                Change::Set(&values[row], change.checkpoint)
            }
        })
        .collect::<Vec<_>>();
    change_set(
        entity("Account", 0, FieldType::String, false),
        None,
        keeps_history,
        &staged,
    )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1000))]

    // C1: each id's last write wins, in the order ids first changed; every
    // change outside the rollback's diff is a history row; every id the diff
    // did not restore is backfilled from its latest row.
    #[test]
    fn c1_a_change_set_projects_to_each_ids_last_write(
        changes in proptest::collection::vec(
            (0u8..4, any::<bool>(), 0i64..4)
                .prop_map(|(key, delete, checkpoint)| ModelChange { key, delete, checkpoint }),
            1..20,
        ),
        keeps_history in any::<bool>(),
        diff in proptest::option::of(0i64..4),
    ) {
        prop_assert_eq!(
            staged(&changes, keeps_history).project(diff),
            model_projection(&changes, keeps_history, diff)
        );
    }
}

/// C2: an `Int` id of 0 and of -0 is one entity: JavaScript keys both as
/// `"0"` (packages/envio/src/storage/db/Table.res:164) and Postgres stores
/// both as 0, but `Key::Bits` tells them apart.
#[test]
#[ignore = "counterexample: Int ids 0 and -0 project to two sets of one row, which one \
            INSERT ... ON CONFLICT DO UPDATE refuses to apply"]
fn c2_an_int_id_of_negative_zero_is_the_same_entity_as_zero() {
    let changes = change_set(
        entity("Counter", 0, FieldType::Int32, false),
        None,
        false,
        &[
            Change::Set(&[Some("0"), Some("first")], 1),
            Change::Set(&[Some("-0"), Some("second")], 2),
        ],
    );
    assert_eq!(
        changes.project(None),
        Projection {
            sets: vec![1],
            ..Projection::default()
        }
    );
}

// ---------------------------------------------------------------------------
// K1: checkpoints stay parallel columns.

fn checkpoints() -> impl Strategy<Value = Checkpoints> {
    proptest::collection::vec(
        (
            0i64..100,
            0i64..3,
            0i32..100,
            any::<bool>(),
            0i64..9,
            any::<bool>(),
        ),
        0..12,
    )
    .prop_map(|rows| {
        let mut checkpoints = Checkpoints::default();
        for (id, chain_id, block, hash, events, keeps) in rows {
            checkpoints.ids.push(id);
            checkpoints.chain_ids.push(chain_id);
            checkpoints.block_numbers.push(block);
            checkpoints
                .block_hashes
                .push(hash.then(|| format!("0x{block:x}")));
            checkpoints.events_processed.push(events);
            checkpoints.keeps_history.push(keeps);
        }
        checkpoints
    })
}

type CheckpointRow = (i64, i64, i32, Option<String>, i64, bool);

fn checkpoint_rows(checkpoints: &Checkpoints) -> Vec<CheckpointRow> {
    (0..checkpoints.len())
        .map(|row| {
            (
                checkpoints.ids[row],
                checkpoints.chain_ids[row],
                checkpoints.block_numbers[row],
                checkpoints.block_hashes[row].clone(),
                checkpoints.events_processed[row],
                checkpoints.keeps_history[row],
            )
        })
        .collect()
}

fn lengths(checkpoints: &Checkpoints) -> [usize; 6] {
    [
        checkpoints.ids.len(),
        checkpoints.chain_ids.len(),
        checkpoints.block_numbers.len(),
        checkpoints.block_hashes.len(),
        checkpoints.events_processed.len(),
        checkpoints.keeps_history.len(),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(500))]

    #[test]
    fn k1_checkpoints_stay_parallel_through_filtering_and_the_diff(
        checkpoints in checkpoints(),
        diffs in proptest::collection::vec((0i64..3, 0i64..100, 0i32..100), 0..3),
    ) {
        let kept = checkpoints.keeping_history();
        let batch = Batch {
            rollback: Some(RollbackWrite {
                bounds: Bounds {
                    sequence: Sequence::PerChain,
                    frontier: Frontier::new(),
                },
                progress: Vec::new(),
                removed_addresses: Addresses::default(),
                diff_checkpoints: diffs
                    .iter()
                    .map(|&(chain_id, checkpoint_id, block_number)| DiffCheckpoint {
                        chain_id,
                        checkpoint_id,
                        block_number,
                    })
                    .collect(),
            }),
            checkpoints: checkpoints.clone(),
            ..Batch::default()
        };
        let with_diff = batch.checkpoints_with_diff();
        let rows = checkpoint_rows(&checkpoints);
        let expected_with_diff = rows
            .iter()
            .cloned()
            .chain(diffs.iter().map(|&(chain_id, id, block)| (id, chain_id, block, None, 0, false)))
            .collect::<Vec<_>>();
        prop_assert_eq!(
            (
                lengths(&kept),
                checkpoint_rows(&kept),
                lengths(&with_diff),
                checkpoint_rows(&with_diff),
            ),
            (
                [kept.len(); 6],
                rows.iter().filter(|row| row.5).cloned().collect::<Vec<_>>(),
                [expected_with_diff.len(); 6],
                expected_with_diff,
            )
        );
    }
}

// ---------------------------------------------------------------------------
// Q1: quoting reads back as exactly what was quoted.

/// Reads a quoted token back the way the server would, ending at the first
/// closing quote: `None` if that is not the end of the text.
fn unquote(text: &str, quote: char, backslash_escapes: bool) -> Option<String> {
    let mut chars = text.strip_prefix(quote)?.chars();
    let mut read = String::new();
    while let Some(next) = chars.next() {
        if backslash_escapes && next == '\\' {
            read.push(chars.next()?);
        } else if next == quote {
            let mut rest = chars.clone();
            if rest.next() == Some(quote) {
                read.push(quote);
                chars = rest;
            } else {
                return chars.as_str().is_empty().then_some(read);
            }
        } else {
            read.push(next);
        }
    }
    None
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(3000))]

    #[test]
    fn q1_quoted_text_reads_back_as_itself(text in "[a'`\"\\\\\0\t]{0,24}") {
        prop_assert_eq!(
            (
                unquote(&literal(&text), '\'', true),
                unquote(&quoted(&text), '`', true),
                unquote(&quote_ident(&text), '"', false),
            ),
            (Some(text.replace('\0', "")), Some(text.clone()), Some(text.clone()))
        );
    }
}

// ---------------------------------------------------------------------------
// R1-R5: RowBinary as ClickHouse reads it.

fn round_trip(ch_type: &ChType, value: Value, kind: ReadKind) -> anyhow::Result<Cell<'static>> {
    let encoded = encode_values(std::slice::from_ref(ch_type), &[vec![value]])?;
    let mut cells = decode(&encoded.body, &[(ch_type.clone(), kind)])?;
    anyhow::ensure!(cells.len() == 1, "{} cells for one value", cells.len());
    Ok(cells.remove(0).into_owned())
}

/// R1: an integer column takes exactly the values its width holds and reads
/// them back unchanged.
#[test]
fn r1_an_integer_column_takes_exactly_its_range() {
    let ranges: [(ChType, i128, i128); 4] = [
        (ChType::Int32, i32::MIN.into(), i32::MAX.into()),
        (ChType::UInt32, 0, u32::MAX.into()),
        (ChType::Int64, i64::MIN.into(), i64::MAX.into()),
        (ChType::UInt64, 0, u64::MAX.into()),
    ];
    let mut mismatches = Vec::new();
    for (ch_type, min, max) in ranges {
        for value in [min - 1, min, min + 1, -1, 0, 1, max - 1, max, max + 1] {
            let read = round_trip(&ch_type, Value::Int(value), ReadKind::Text).ok();
            let expected = (min..=max)
                .contains(&value)
                .then(|| Cell::Str(value.to_string().into()));
            if read != expected {
                mismatches.push((ch_type.clone(), value, read));
            }
        }
    }
    assert_eq!(mismatches, Vec::new());
}

/// R2: the DateTime64 bounds are exactly 1900-01-01 through 2299-12-31, as
/// the refusal says.
#[test]
fn r2_a_datetime64_column_takes_exactly_1900_through_2299() {
    let millis = |text: &str| {
        i128::from(
            chrono::DateTime::parse_from_rfc3339(text)
                .unwrap()
                .timestamp_millis(),
        )
    };
    let (min, max) = (
        millis("1900-01-01T00:00:00.000Z"),
        millis("2299-12-31T23:59:59.999Z"),
    );
    assert_eq!(
        [min - 1, min, max, max + 1].map(|ms| round_trip(
            &ChType::DateTime64,
            Value::Int(ms),
            ReadKind::Timestamp
        )
        .ok()),
        [
            None,
            Some(Cell::Timestamp(min as f64)),
            Some(Cell::Timestamp(max as f64)),
            None
        ]
    );
}

/// R3: an enum's declared width (`Enum8`/`Enum16` in its DDL) is the width
/// its values are encoded in, and every variant reads back as itself.
#[test]
fn r3_an_enum_is_encoded_in_the_width_its_ddl_declares() {
    let mut mismatches = Vec::new();
    for count in [
        1usize,
        2,
        126,
        127,
        128,
        129,
        255,
        256,
        1000,
        i16::MAX as usize,
    ] {
        let variants = (0..count).map(|n| format!("v{n}")).collect::<Vec<_>>();
        let ch_type = ChType::Enum {
            variants: variants.clone(),
        };
        let declared = if ch_type.to_string().starts_with("Enum8(") {
            1
        } else {
            2
        };
        for variant in [0, count / 2, count - 1].map(|n| &variants[n]) {
            let encoded = encode_values(
                std::slice::from_ref(&ch_type),
                &[vec![Value::Text(variant.clone())]],
            )
            .unwrap();
            let read = round_trip(&ch_type, Value::Text(variant.clone()), ReadKind::Text).ok();
            if encoded.body.len() != declared || read != Some(Cell::Str(variant.clone().into())) {
                mismatches.push((count, variant.clone(), encoded.body.len(), read));
            }
        }
    }
    assert_eq!(mismatches, Vec::new());
}

/// R4: a numeric field gets a `Decimal` exactly where `stored_as_string` says
/// it does not get `String`, and every such Decimal is one the encoder has
/// the width ClickHouse gives it for.
#[test]
fn r4_the_decimal_a_field_gets_is_one_the_encoder_can_write() {
    let clickhouse_width = |precision: u32| match precision {
        1..=9 => 4,
        10..=18 => 8,
        19..=38 => 16,
        _ => 32,
    };
    let mut mismatches = Vec::new();
    for precision in 0..=80 {
        for scale in 0..=80 {
            let ch_type = Field::new(
                "value",
                FieldType::BigDecimal {
                    config: Some((precision, scale)),
                },
            )
            .ch_type(ChainIdMode::Int32)
            .unwrap();
            let agrees = match &ch_type {
                ChType::String => stored_as_string(Some(precision), scale),
                ChType::Decimal { .. } => {
                    !stored_as_string(Some(precision), scale)
                        && encode_values(
                            std::slice::from_ref(&ch_type),
                            &[vec![Value::Text("0".to_string())]],
                        )
                        .map(|encoded| encoded.body.len())
                        .ok()
                            == Some(clickhouse_width(precision))
                }
                ChType::Int32
                | ChType::Int64
                | ChType::UInt32
                | ChType::UInt64
                | ChType::Float64
                | ChType::Bool
                | ChType::Bytes
                | ChType::DateTime64
                | ChType::Enum { .. }
                | ChType::Nullable(_)
                | ChType::Array(_) => false,
            };
            if !agrees {
                mismatches.push((precision, scale, ch_type));
            }
        }
    }
    assert_eq!(mismatches, Vec::new());
}

/// The decimal `digits` at `scale` places, as Postgres renders a
/// `numeric(P, S)`.
fn decimal_text(value: i128, scale: u32) -> String {
    let digits = value.unsigned_abs().to_string();
    let sign = if value < 0 { "-" } else { "" };
    if scale == 0 {
        return format!("{sign}{digits}");
    }
    let padded = format!("{digits:0>width$}", width = scale as usize + 1);
    let (whole, fraction) = padded.split_at(padded.len() - scale as usize);
    format!("{sign}{whole}.{fraction}")
}

/// `numerator / 10^shift` rounded half away from zero.
fn round_half_away(numerator: i128, shift: u32) -> i128 {
    let divisor = 10i128.pow(shift);
    let (quotient, remainder) = (numerator / divisor, numerator % divisor);
    if remainder.unsigned_abs() * 2 >= divisor.unsigned_abs() && shift > 0 {
        quotient + numerator.signum()
    } else {
        quotient
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(5000))]

    // R5: a decimal's text lands in a Decimal(P, S) rounded half away from
    // zero, as Postgres rounds a numeric(P, S), and is refused past P digits.
    #[test]
    fn r5_a_decimal_rounds_as_postgres_does(
        negative in any::<bool>(),
        whole in "[0-9]{0,9}",
        fraction in proptest::option::of("[0-9]{0,9}"),
        exponent in proptest::option::of(-6i32..=6),
        precision in 1u32..=38,
        scale_seed in 0u32..=38,
    ) {
        prop_assume!(!whole.is_empty() || fraction.as_ref().is_some_and(|f| !f.is_empty()));
        let scale = scale_seed % (precision + 1);
        let text = format!(
            "{}{whole}{}{}",
            if negative { "-" } else { "" },
            fraction.as_ref().map(|f| format!(".{f}")).unwrap_or_default(),
            exponent.map(|e| format!("e{e}")).unwrap_or_default(),
        );
        // The value is `mantissa * 10^(exponent - fraction digits)`; at the
        // column's scale, `mantissa * 10^(scale + exponent - fraction digits)`.
        let fraction_digits = fraction.as_ref().map_or(0, String::len) as i32;
        let mantissa: i128 = format!("{whole}{}", fraction.unwrap_or_default())
            .parse()
            .unwrap();
        let mantissa = if negative { -mantissa } else { mantissa };
        let shift = scale as i32 + exponent.unwrap_or(0) - fraction_digits;
        let at_scale = if mantissa == 0 {
            Some(0)
        } else if shift >= 0 {
            10i128
                .checked_pow(shift as u32)
                .and_then(|power| mantissa.checked_mul(power))
        } else {
            Some(round_half_away(mantissa, (-shift) as u32))
        };
        let expected = at_scale
            .filter(|value| value.unsigned_abs() < 10u128.pow(precision))
            .map(|value| Cell::Str(decimal_text(value, scale).into()));
        let ch_type = ChType::Decimal { precision, scale };
        prop_assert_eq!(
            round_trip(&ch_type, Value::Text(text.clone()), ReadKind::Text).ok(),
            expected,
            "{}", text
        );
    }

    // R6: a string's length prefix reads back across every varint width.
    #[test]
    fn r6_a_string_of_any_length_reads_back(
        length in prop_oneof![0usize..300, 16_000usize..16_800, 2_097_000usize..2_097_300],
    ) {
        let text = "x".repeat(length);
        prop_assert_eq!(
            round_trip(&ChType::String, Value::Text(text.clone()), ReadKind::Text).ok(),
            Some(Cell::Str(text.into()))
        );
    }
}
