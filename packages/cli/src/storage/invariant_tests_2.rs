//! Second pass over storage: what the two stores have to agree on with each
//! other and with a model of the data. The numeric and timestamp decoders
//! against the encoding Postgres writes, the document filter against the
//! document writer, a rollback's pre-image against the history it was written
//! from (through pruning and backfill), every user field type read back from
//! both stores, and read filters against an in-memory model. Ids name the
//! invariants in the audit report.
//!
//! The live cases are ignored by a plain `cargo test`, like the other live
//! storage tests: run with
//! `cargo test --lib storage::invariant_tests_2 -- --ignored --test-threads=1`,
//! with `clickhouse` on PATH.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_precision_loss,
    reason = "test models draw small bounded integers, so the casts are exact"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use proptest::prelude::*;
use proptest::strategy::ValueTree;
use proptest::test_runner::TestRunner;
use tokio_postgres::types::Type;

use super::Initialize;
use super::batch::Batch;
use super::changes::test_support::{Change, change_set};
use super::clickhouse::live_tests as ch_live;
use super::clickhouse::storage::Storage as ChStorage;
use super::columnar::Column;
use super::handoff::{Handoff, WriteError};
use super::postgres::live_tests as pg_live;
use super::postgres::param::Param;
use super::postgres::rows::{decode, numeric_to_string};
use super::postgres::select::load_query;
use super::postgres::storage::{Settings as PgSettings, Storage as PgStorage};
use super::rows::{Cell, ReadKind, ResultSet};
use super::schema::test_support::{entity, id};
use super::schema::{Entity, Field, FieldType, Schema, iso_millis};
use super::types::{Bounds, ChainConfig, Checkpoints, Frontier, Sequence};
use crate::config_parsing::system_config::ChainIdMode;
use crate::entity_filter::{Condition, Operator, ValueKind};

// ---------------------------------------------------------------------------
// PN1: a `numeric` decodes to the text Postgres renders for it.

/// The base-10000 wire form Postgres sends a numeric in (`make_result` in
/// numeric.c): the digits grouped from the decimal point, leading and trailing
/// zero groups dropped, zero as no digits and a positive sign.
fn pg_numeric_wire(negative: bool, whole: &str, fraction: &str) -> Vec<u8> {
    let whole_padded = format!("{}{whole}", "0".repeat((4 - whole.len() % 4) % 4));
    let fraction_padded = format!("{fraction}{}", "0".repeat((4 - fraction.len() % 4) % 4));
    let group = |text: &str| {
        text.as_bytes()
            .chunks(4)
            .map(|chunk| std::str::from_utf8(chunk).unwrap().parse::<i16>().unwrap())
            .collect::<Vec<_>>()
    };
    let mut digits = group(&whole_padded);
    let mut weight = digits.len() as i16 - 1;
    digits.extend(group(&fraction_padded));
    while digits.first() == Some(&0) {
        digits.remove(0);
        weight -= 1;
    }
    while digits.last() == Some(&0) {
        digits.pop();
    }
    let sign: u16 = if digits.is_empty() || !negative {
        0x0000
    } else {
        0x4000
    };
    if digits.is_empty() {
        weight = 0;
    }
    let mut raw = Vec::new();
    raw.extend_from_slice(&(digits.len() as i16).to_be_bytes());
    raw.extend_from_slice(&weight.to_be_bytes());
    raw.extend_from_slice(&sign.to_be_bytes());
    raw.extend_from_slice(&(fraction.len() as i16).to_be_bytes());
    for digit in digits {
        raw.extend_from_slice(&digit.to_be_bytes());
    }
    raw
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4096))]

    #[test]
    fn pn1_a_numeric_decodes_to_the_text_postgres_renders(
        negative in any::<bool>(),
        whole in "(|[1-9][0-9]{0,40})",
        fraction in "[0-9]{0,24}",
    ) {
        let is_zero = whole.is_empty() && fraction.bytes().all(|digit| digit == b'0');
        let expected = format!(
            "{}{}{}",
            if negative && !is_zero { "-" } else { "" },
            if whole.is_empty() { "0" } else { &whole },
            if fraction.is_empty() { String::new() } else { format!(".{fraction}") }
        );
        prop_assert_eq!(
            numeric_to_string(&pg_numeric_wire(negative, &whole, &fraction)).unwrap(),
            expected
        );
    }
}

// ---------------------------------------------------------------------------
// PN2: a timestamp written from a Date's milliseconds decodes to them again.

/// Microseconds between 1970-01-01 and 2000-01-01, which Postgres counts from.
const POSTGRES_EPOCH_MICROS: i64 = 946_684_800_000_000;

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4096))]

    /// The write path renders the milliseconds as `iso_millis` text, which
    /// Postgres stores as microseconds; the read path floors them back. Any
    /// sub-millisecond part a value gains elsewhere floors to its millisecond.
    #[test]
    fn pn2_a_timestamp_decodes_to_the_milliseconds_it_was_written_from(
        ms in -8_640_000_000_000_000i64..=8_640_000_000_000_000,
        micros in 0i64..1000,
    ) {
        let stored = (ms * 1000 + micros - POSTGRES_EPOCH_MICROS).to_be_bytes();
        prop_assert_eq!(
            decode(&Type::TIMESTAMPTZ, &stored).unwrap(),
            Cell::Timestamp(ms as f64)
        );
    }
}

// ---------------------------------------------------------------------------
// J1: a document filter is spelled as the document writer stored it, with
// every NUL escape left out and nothing else changed.

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4096))]

    #[test]
    fn j1_a_document_filter_drops_exactly_the_nul_escapes(
        text in "[a\\\\\"\0u0é\u{1}/]{0,24}",
        key in "[a\\\\\0u]{0,6}",
    ) {
        let document = serde_json::json!({ key.as_str(): [text.as_str(), "\\u0000"] });
        let stored = serde_json::json!({
            key.replace('\0', ""): [text.replace('\0', ""), "\\u0000"]
        });
        let (_, params) = load_query(
            "public",
            "Doc",
            vec![Condition {
                column: "doc".to_string(),
                operator: Operator::Eq,
                values: vec![vec![Some(document.to_string())]],
                kind: ValueKind::Json,
                is_list: false,
                enum_name: None,
                is_chain_id: false,
            }],
        )
        .unwrap();
        prop_assert_eq!(params, vec![Param::Text(stored.to_string())]);
    }
}

// ---------------------------------------------------------------------------
// Results as comparable values.

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Out {
    Null,
    Num(String),
    Str(String),
    Bytes(Vec<u8>),
    List(Vec<Out>),
}

fn out_of(column: &Column, row: usize, kind: ReadKind) -> Out {
    if column.is_null(row) {
        return Out::Null;
    }
    match kind {
        ReadKind::Float | ReadKind::Bool | ReadKind::Timestamp | ReadKind::Tape => {
            Out::Num(column.f64_at(row).to_string())
        }
        ReadKind::Text | ReadKind::Json | ReadKind::BigInt => {
            Out::Str(column.str_at(row).unwrap().to_string())
        }
        ReadKind::Bytes => Out::Bytes(column.bytes_at(row).to_vec()),
        ReadKind::List => panic!("a list inside a list"),
    }
}

/// Every row of a result, sorted, as the values JavaScript would read.
fn rows_of(result: &ResultSet) -> Vec<Vec<Out>> {
    let mut rows = (0..result.arena.rows())
        .map(|row| {
            result
                .arena
                .columns()
                .iter()
                .zip(&result.columns)
                .map(|(column, read)| {
                    if read.kind != ReadKind::List {
                        return out_of(column, row, read.kind);
                    }
                    if column.is_null(row) {
                        return Out::Null;
                    }
                    let (elements, ends) = column.list().unwrap();
                    let start = if row == 0 { 0 } else { ends[row - 1] as usize };
                    Out::List(
                        (start..ends[row] as usize)
                            .map(|element| out_of(elements, element, read.element.unwrap()))
                            .collect(),
                    )
                })
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    rows.sort();
    rows
}

fn str_out(text: &str) -> Out {
    Out::Str(text.to_string())
}

fn num_out(value: f64) -> Out {
    Out::Num(value.to_string())
}

// ---------------------------------------------------------------------------
// Live stores, each in a schema or database of its own.

fn chain(id: i64) -> ChainConfig {
    ChainConfig {
        id,
        ecosystem: "evm".to_string(),
        start_block: 0,
        end_block: None,
        max_reorg_depth: 200,
    }
}

fn initialize_input() -> Initialize {
    Initialize {
        chains: vec![chain(1), chain(2)],
        envio_info: "{}".to_string(),
        contract_names: Vec::new(),
        addresses: Default::default(),
    }
}

fn schema(
    entities: Vec<Entity>,
    sequence: Sequence,
    enums: Vec<(String, Vec<String>)>,
) -> Arc<Schema> {
    Arc::new(Schema {
        entities: entities
            .into_iter()
            .enumerate()
            .map(|(index, entity)| Arc::new(Entity { index, ..entity }))
            .collect(),
        enums,
        sequence,
        chain_id_mode: ChainIdMode::Int32,
    })
}

async fn pg_store(pg_schema: &str, schema: Arc<Schema>) -> PgStorage {
    pg_live::client()
        .batch(&format!("DROP SCHEMA IF EXISTS \"{pg_schema}\" CASCADE"))
        .await
        .unwrap();
    let storage = PgStorage::new(
        pg_live::client(),
        PgSettings {
            pg_schema: pg_schema.to_string(),
            pg_user: "postgres".to_string(),
            numeric_array_as_text: false,
            isolated: false,
        },
        schema,
        Arc::new(|_| ()),
    )
    .unwrap();
    storage
        .initialize(&initialize_input(), "instance", false)
        .await
        .unwrap();
    storage
}

async fn drop_pg(pg_schema: &str) {
    pg_live::client()
        .batch(&format!("DROP SCHEMA \"{pg_schema}\" CASCADE"))
        .await
        .unwrap();
}

fn ch_database(name: &str) -> String {
    format!("envio_inv2_{name}_{}", std::process::id())
}

async fn ch_store(database: &str, schema: Arc<Schema>) -> ChStorage {
    ch_live::drop_database_on(&ch_live::connection("").url, database).await;
    let storage = ch_live::store_on(ch_live::connection(database), false, schema);
    storage.initialize(&initialize_input()).await.unwrap();
    storage
}

fn unwrap_write(outcome: std::result::Result<(), WriteError>) {
    if let Err(error) = outcome {
        match error {
            WriteError::Failed(failure)
            | WriteError::Unwritten(failure)
            | WriteError::Uncertain(failure) => panic!("{}: {:#}", failure.context, failure.error),
            WriteError::Gated => panic!("gated"),
        }
    }
}

/// A batch of `changes`, committing `checkpoints` (id, chain) as the frontier.
fn batch_of(
    changes: Vec<Arc<super::changes::ChangeSet>>,
    checkpoints: &[(i64, i64)],
    keeps_history: bool,
) -> Batch {
    let mut frontier = Frontier::new();
    for (checkpoint, chain) in checkpoints {
        frontier.insert(*chain, *checkpoint);
    }
    Batch {
        changes,
        frontier,
        checkpoints: Checkpoints {
            ids: checkpoints.iter().map(|(id, _)| *id).collect(),
            chain_ids: checkpoints.iter().map(|(_, chain)| *chain).collect(),
            block_numbers: checkpoints.iter().map(|(id, _)| *id as i32).collect(),
            block_hashes: checkpoints.iter().map(|_| None).collect(),
            events_processed: checkpoints.iter().map(|_| 1).collect(),
            keeps_history: checkpoints.iter().map(|_| keeps_history).collect(),
        },
        ..Batch::default()
    }
}

/// Draws `cases` values of `strategy`, reproducibly.
fn draw<S: Strategy>(strategy: &S, cases: usize) -> Vec<S::Value> {
    let mut runner = TestRunner::deterministic();
    (0..cases)
        .map(|_| strategy.new_tree(&mut runner).unwrap().current())
        .collect()
}

// ---------------------------------------------------------------------------
// H1-H3: a rollback reads back the state each key had at its target, through
// pruning, backfill and history kept only from some batch on; and the entity
// table holds every key's latest state.

#[derive(Clone, Debug)]
enum Op {
    Delete,
    Set(Option<i32>),
}

#[derive(Clone, Debug)]
enum Step {
    /// One batch on a lane: a block per checkpoint, at most one change per
    /// key in a block (`Change.res`: one block leaves one change per entity).
    Write {
        lane: usize,
        blocks: Vec<Vec<(u8, Op)>>,
    },
    /// How far behind each lane's last checkpoint its safe checkpoint is, for
    /// the lanes pruned.
    Prune { lags: Vec<Option<i64>> },
}

#[derive(Clone, Debug)]
struct HistoryCase {
    per_chain: bool,
    /// Batches before this one keep no history: a chain enters its reorg
    /// threshold once and stays there.
    history_from: usize,
    /// One later batch that keeps no history after all.
    gap: Option<usize>,
    steps: Vec<Step>,
}

fn history_case() -> impl Strategy<Value = HistoryCase> {
    let op = prop_oneof![
        Just(Op::Delete),
        proptest::option::of(-2i32..3).prop_map(Op::Set)
    ];
    let block = proptest::collection::btree_map(0u8..4, op, 0..3)
        .prop_map(|changes| changes.into_iter().collect::<Vec<_>>());
    let write = (0usize..2, proptest::collection::vec(block, 1..4))
        .prop_map(|(lane, blocks)| Step::Write { lane, blocks });
    let prune = proptest::collection::vec(proptest::option::of(0i64..4), 2)
        .prop_map(|lags| Step::Prune { lags });
    (
        any::<bool>(),
        0usize..3,
        proptest::collection::vec(prop_oneof![3 => write, 1 => prune], 1..10),
    )
        .prop_map(|(per_chain, history_from, steps)| HistoryCase {
            per_chain,
            history_from,
            gap: None,
            steps,
        })
}

#[derive(Default, Clone)]
struct Lane {
    last: i64,
    /// The lowest target a rollback may name: no batch past it went without
    /// history, and no prune went past it.
    floor: i64,
    /// The state after each checkpoint, from checkpoint 0's empty one.
    states: Vec<(i64, BTreeMap<u8, Option<i32>>)>,
    changed: Vec<(i64, u8)>,
}

impl Lane {
    fn new() -> Self {
        Self {
            states: vec![(0, BTreeMap::new())],
            ..Self::default()
        }
    }

    fn state_at(&self, target: i64) -> &BTreeMap<u8, Option<i32>> {
        &self
            .states
            .iter()
            .rev()
            .find(|(checkpoint, _)| *checkpoint <= target)
            .unwrap()
            .1
    }
}

fn key_name(key: u8) -> String {
    format!("k{key}")
}

/// What a rollback of one lane to `target` removes and restores, as rows of
/// (id, value[, chain]) and (id[, chain]).
fn expected_rollback(
    lane: &Lane,
    chain: Option<i64>,
    target: i64,
) -> (Vec<Vec<Out>>, Vec<Vec<Out>>) {
    let touched = lane
        .changed
        .iter()
        .filter(|(checkpoint, _)| *checkpoint > target)
        .map(|(_, key)| *key)
        .collect::<BTreeSet<_>>();
    let state = lane.state_at(target);
    let chain_out = chain.map(|chain| num_out(chain as f64));
    let mut removed = Vec::new();
    let mut restored = Vec::new();
    for key in touched {
        match state.get(&key) {
            Some(value) => restored.push(
                [
                    str_out(&key_name(key)),
                    value.map_or(Out::Null, |value| num_out(f64::from(value))),
                ]
                .into_iter()
                .chain(chain_out.clone())
                .collect::<Vec<_>>(),
            ),
            None => removed.push(
                std::iter::once(str_out(&key_name(key)))
                    .chain(chain_out.clone())
                    .collect::<Vec<_>>(),
            ),
        }
    }
    removed.sort();
    restored.sort();
    (removed, restored)
}

fn counter_entity(per_chain: bool) -> Entity {
    entity(
        "Counter",
        vec![
            id(),
            Field {
                is_nullable: true,
                ..Field::new("value", FieldType::Int32)
            },
        ],
        per_chain.then_some("chainId"),
    )
}

/// The change set one block run of a lane stages.
fn lane_changes(
    entity: &Arc<Entity>,
    chain: Option<i64>,
    keeps_history: bool,
    blocks: &[(i64, Vec<(u8, Op)>)],
) -> super::changes::ChangeSet {
    let values = blocks
        .iter()
        .flat_map(|(_, changes)| changes)
        .map(|(key, op)| match op {
            Op::Delete => None,
            Op::Set(value) => Some([Some(key_name(*key)), value.map(|value| value.to_string())]),
        })
        .collect::<Vec<_>>();
    let refs = values
        .iter()
        .map(|value| {
            value
                .as_ref()
                .map(|[id, value]| [id.as_deref(), value.as_deref()])
        })
        .collect::<Vec<_>>();
    let names = blocks
        .iter()
        .flat_map(|(_, changes)| changes)
        .map(|(key, _)| key_name(*key))
        .collect::<Vec<_>>();
    let staged = blocks
        .iter()
        .flat_map(|(checkpoint, changes)| changes.iter().map(move |_| *checkpoint))
        .zip(&refs)
        .zip(&names)
        .map(|((checkpoint, value), name)| match value {
            Some(value) => Change::Set(value, checkpoint),
            None => Change::Delete(name, checkpoint),
        })
        .collect::<Vec<_>>();
    change_set(entity.clone(), chain, keeps_history, &staged)
}

/// Runs one case against Postgres (with pruning) or ClickHouse (which keeps
/// every change and prunes nothing), and returns every mismatch with the model.
async fn run_history_case(case: &HistoryCase, store: &str, name: &str) -> Vec<String> {
    let sequence = if case.per_chain {
        Sequence::PerChain
    } else {
        Sequence::SharedAcrossChains
    };
    let schema = schema(vec![counter_entity(case.per_chain)], sequence, Vec::new());
    let counter = schema.entities[0].clone();
    let lane_chain = |lane: usize| if case.per_chain { lane as i64 + 1 } else { 1 };
    let lane_count = if case.per_chain { 2 } else { 1 };
    let mut lanes = vec![Lane::new(); lane_count];
    let pg = if store == "postgres" {
        Some(pg_store(name, schema.clone()).await)
    } else {
        None
    };
    let ch = if store == "clickhouse" {
        Some(ch_store(name, schema.clone()).await)
    } else {
        None
    };
    let mut writes = 0;
    for step in &case.steps {
        match step {
            Step::Write { lane, blocks } => {
                let lane_index = lane % lane_count;
                let keeps_history =
                    (writes >= case.history_from && case.gap != Some(writes)) || ch.is_some();
                writes += 1;
                let model = &mut lanes[lane_index];
                let mut numbered = Vec::new();
                for block in blocks {
                    model.last += 1;
                    let checkpoint = model.last;
                    let mut state = model.states.last().unwrap().1.clone();
                    for (key, op) in block {
                        match op {
                            Op::Delete => state.remove(key),
                            Op::Set(value) => state.insert(*key, *value),
                        };
                        model.changed.push((checkpoint, *key));
                    }
                    model.states.push((checkpoint, state));
                    if !keeps_history {
                        model.floor = checkpoint;
                    }
                    numbered.push((checkpoint, block.clone()));
                }
                let chain = lane_chain(lane_index);
                let changes = lane_changes(
                    &counter,
                    case.per_chain.then_some(chain),
                    keeps_history,
                    &numbered,
                );
                let checkpoints = numbered
                    .iter()
                    .map(|(checkpoint, _)| (*checkpoint, chain))
                    .collect::<Vec<_>>();
                let batch = batch_of(vec![Arc::new(changes)], &checkpoints, keeps_history);
                if let Some(pg) = &pg {
                    unwrap_write(pg.write_batch(&batch, Handoff::default()).await);
                }
                if let Some(ch) = &ch {
                    unwrap_write(ch.write_batch(&batch, Handoff::default()).await);
                }
            }
            Step::Prune { lags } => {
                let Some(pg) = &pg else { continue };
                let mut frontier = Frontier::new();
                for (lane_index, lag) in lags.iter().enumerate().take(lane_count) {
                    if let Some(lag) = lag {
                        let model = &mut lanes[lane_index];
                        let safe = (model.last - lag).max(0);
                        model.floor = model.floor.max(safe);
                        frontier.insert(lane_chain(lane_index), safe);
                    }
                }
                if frontier.is_empty() {
                    continue;
                }
                pg.prune_history(&counter, &Bounds { sequence, frontier })
                    .await
                    .unwrap();
            }
        }
    }

    let mut mismatches = Vec::new();
    for (lane_index, lane) in lanes.iter().enumerate() {
        let chain = lane_chain(lane_index);
        for target in lane.floor..=lane.last {
            let bounds = Bounds {
                sequence,
                frontier: Frontier::from([(chain, target)]),
            };
            let (removed, restored) = match (&pg, &ch) {
                (Some(pg), _) => pg.rollback_data(&counter, &bounds).await.unwrap(),
                (_, Some(ch)) => ch.rollback_data(&counter, &bounds).await.unwrap(),
                (None, None) => unreachable!(),
            };
            let actual = (rows_of(&removed), rows_of(&restored));
            let expected = expected_rollback(lane, case.per_chain.then_some(chain), target);
            if actual != expected {
                mismatches.push(format!(
                    "chain {chain} to {target}: {actual:?} where the model has {expected:?}"
                ));
            }
        }
    }
    let latest = match (&pg, &ch) {
        (Some(pg), _) => pg.load_where("Counter", Vec::new()).await.unwrap(),
        (_, Some(ch)) => ch.load_where(&counter, Vec::new()).await.unwrap(),
        (None, None) => unreachable!(),
    };
    let mut expected_latest = lanes
        .iter()
        .enumerate()
        .flat_map(|(lane_index, lane)| {
            let chain = case
                .per_chain
                .then(|| num_out(lane_chain(lane_index) as f64));
            lane.states
                .last()
                .unwrap()
                .1
                .iter()
                .map(move |(key, value)| {
                    [
                        str_out(&key_name(*key)),
                        value.map_or(Out::Null, |value| num_out(f64::from(value))),
                    ]
                    .into_iter()
                    .chain(chain.clone())
                    .collect::<Vec<_>>()
                })
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    expected_latest.sort();
    if rows_of(&latest) != expected_latest {
        mismatches.push(format!(
            "latest rows {:?} where the model has {expected_latest:?}",
            rows_of(&latest)
        ));
    }
    if pg.is_some() {
        drop_pg(name).await;
    }
    if ch.is_some() {
        ch_live::drop_database_on(&ch_live::connection("").url, name).await;
    }
    mismatches
}

const HISTORY_CASES: usize = 120;

#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn h1_a_postgres_rollback_restores_each_keys_state_at_the_target() {
    let mut failures = Vec::new();
    for (index, case) in draw(&history_case(), HISTORY_CASES).iter().enumerate() {
        let mismatches = run_history_case(case, "postgres", &format!("inv2_history_{index}")).await;
        if !mismatches.is_empty() {
            failures.push(format!("{case:?}: {mismatches:#?}"));
        }
    }
    assert_eq!(failures, Vec::<String>::new());
}

#[tokio::test]
#[ignore = "needs a ClickHouse server"]
async fn h2_a_clickhouse_rollback_restores_each_keys_state_at_the_target() {
    let mut failures = Vec::new();
    for (index, case) in draw(&history_case(), HISTORY_CASES / 3).iter().enumerate() {
        let mismatches = run_history_case(
            case,
            "clickhouse",
            &ch_database(&format!("history_{index}")),
        )
        .await;
        if !mismatches.is_empty() {
            failures.push(format!("{case:?}: {mismatches:#?}"));
        }
    }
    assert_eq!(failures, Vec::<String>::new());
}

/// History has to be kept without a break from the target on: a batch that
/// keeps none between two that do leaves the key's older history row standing,
/// so the backfill that would have copied the gap's state is skipped and the
/// rollback restores the state from before the gap.
#[tokio::test]
#[ignore = "counterexample: a batch without history between two with it makes a rollback restore \
            the state from before the gap"]
async fn h3_a_rollback_after_a_batch_without_history_restores_the_state_at_the_target() {
    let set = |key: u8, value: i32| Step::Write {
        lane: 0,
        blocks: vec![vec![(key, Op::Set(Some(value)))]],
    };
    let case = HistoryCase {
        per_chain: false,
        history_from: 0,
        gap: Some(1),
        steps: vec![set(0, 1), set(0, 2), set(1, 9), set(0, 3)],
    };
    assert_eq!(
        run_history_case(&case, "postgres", "inv2_history_gap").await,
        Vec::<String>::new()
    );
}

// ---------------------------------------------------------------------------
// X1-X2: every user field type reads back from Postgres and from ClickHouse
// as the same column kind and the same value, which is what the staged batch
// held.

fn kinds_entity() -> Entity {
    let field = |name: &str, field_type: FieldType| Field::new(name, field_type);
    let list = |name: &str, field_type: FieldType| Field {
        is_array: true,
        ..Field::new(name, field_type)
    };
    entity(
        "Kinds",
        vec![
            id(),
            field("int", FieldType::Int32),
            field("flag", FieldType::Boolean),
            field("float", FieldType::Number),
            field("big", FieldType::BigInt { precision: None }),
            field(
                "bounded",
                FieldType::BigInt {
                    precision: Some(30),
                },
            ),
            field("decimal", FieldType::BigDecimal { config: None }),
            field(
                "scaled",
                FieldType::BigDecimal {
                    config: Some((20, 4)),
                },
            ),
            field("at", FieldType::Date),
            field("blob", FieldType::Bytea),
            field(
                "kind",
                FieldType::Enum {
                    name: "Kind".to_string(),
                    variants: vec!["A".to_string(), "B".to_string()],
                },
            ),
            Field {
                is_nullable: true,
                ..field("maybe", FieldType::String)
            },
            Field {
                is_nullable: true,
                ..field("maybeAt", FieldType::Date)
            },
            list("tags", FieldType::String),
            list("ints", FieldType::Int32),
            list("bigs", FieldType::BigInt { precision: None }),
            list("flags", FieldType::Boolean),
            list("stamps", FieldType::Date),
        ],
        None,
    )
}

/// Two rows of every kind, as JavaScript stages them.
const KINDS_ROWS: [[Option<&str>; 18]; 2] = [
    [
        Some("a"),
        Some("-7"),
        Some("1"),
        Some("0.1"),
        Some("-115792089237316195423570985008687907853269984665640564039457584007913129639935"),
        Some("123456789012345678901234567890"),
        Some("-1.5"),
        Some("12.3400"),
        Some("1700000000123"),
        Some("\u{0}\u{1}\u{ff}"),
        Some("B"),
        Some("it's \\ \"quoted\""),
        Some("-1"),
        Some(r#"["x,\"y\"","{z}",""]"#),
        Some("[1,-2147483648]"),
        Some(r#"["-1","340282366920938463463374607431768211456"]"#),
        Some("[true,false]"),
        Some("[0,-1]"),
    ],
    [
        Some("b"),
        Some("2147483647"),
        Some("0"),
        Some("-1e300"),
        Some("0"),
        Some("-1"),
        Some("0.000000000000000000000000000001"),
        Some("-0.5"),
        Some("-1000"),
        Some(""),
        Some("A"),
        None,
        None,
        Some("[]"),
        Some("[]"),
        Some("[]"),
        Some("[]"),
        Some("[]"),
    ],
];

/// What both stores read the kinds back as: the column names, each column's
/// read, and the rows.
type ReadBack = (Vec<(String, ReadKind, Option<ReadKind>)>, Vec<Vec<Out>>);

fn read_back(result: &ResultSet) -> ReadBack {
    (
        result
            .columns
            .iter()
            .map(|column| (column.name.clone(), column.kind, column.element))
            .collect(),
        rows_of(result),
    )
}

fn kinds_batch(entity: &Arc<Entity>, rows: &[[Option<&str>; 18]]) -> Batch {
    let changes = rows
        .iter()
        .map(|row| Change::Set(row, 1))
        .collect::<Vec<_>>();
    batch_of(
        vec![Arc::new(change_set(entity.clone(), None, true, &changes))],
        &[(1, 1)],
        true,
    )
}

async fn kinds_in_both_stores(
    entity: Entity,
    rows: &[[Option<&str>; 18]],
    name: &str,
) -> (ReadBack, ReadBack) {
    let schema = schema(
        vec![entity],
        Sequence::SharedAcrossChains,
        vec![("Kind".to_string(), vec!["A".to_string(), "B".to_string()])],
    );
    let kinds = schema.entities[0].clone();
    let pg = pg_store(&format!("inv2_{name}"), schema.clone()).await;
    let database = ch_database(name);
    let ch = ch_store(&database, schema.clone()).await;
    unwrap_write(
        pg.write_batch(&kinds_batch(&kinds, rows), Handoff::default())
            .await,
    );
    unwrap_write(
        ch.write_batch(&kinds_batch(&kinds, rows), Handoff::default())
            .await,
    );
    let from_pg = read_back(&pg.load_where(&kinds.name, Vec::new()).await.unwrap());
    let from_ch = read_back(&ch.load_where(&kinds, Vec::new()).await.unwrap());
    drop_pg(&format!("inv2_{name}")).await;
    ch_live::drop_database_on(&ch_live::connection("").url, &database).await;
    (from_pg, from_ch)
}

#[tokio::test]
#[ignore = "needs Postgres and ClickHouse servers"]
async fn x1_every_field_type_reads_back_the_same_from_either_store() {
    let (from_pg, from_ch) = kinds_in_both_stores(kinds_entity(), &KINDS_ROWS, "kinds").await;
    let expected_rows = vec![
        vec![
            str_out("a"),
            num_out(-7.0),
            num_out(1.0),
            num_out(0.1),
            str_out(
                "-115792089237316195423570985008687907853269984665640564039457584007913129639935",
            ),
            str_out("123456789012345678901234567890"),
            str_out("-1.5"),
            str_out("12.3400"),
            num_out(1_700_000_000_123.0),
            Out::Bytes(vec![0, 1, 0xc3, 0xbf]),
            str_out("B"),
            str_out("it's \\ \"quoted\""),
            num_out(-1.0),
            Out::List(vec![str_out("x,\"y\""), str_out("{z}"), str_out("")]),
            Out::List(vec![num_out(1.0), num_out(-2_147_483_648.0)]),
            Out::List(vec![
                str_out("-1"),
                str_out("340282366920938463463374607431768211456"),
            ]),
            Out::List(vec![num_out(1.0), num_out(0.0)]),
            Out::List(vec![num_out(0.0), num_out(-1.0)]),
        ],
        vec![
            str_out("b"),
            num_out(2_147_483_647.0),
            num_out(0.0),
            num_out(-1e300),
            str_out("0"),
            str_out("-1"),
            str_out("0.000000000000000000000000000001"),
            str_out("-0.5000"),
            num_out(-1000.0),
            Out::Bytes(vec![]),
            str_out("A"),
            Out::Null,
            Out::Null,
            Out::List(vec![]),
            Out::List(vec![]),
            Out::List(vec![]),
            Out::List(vec![]),
            Out::List(vec![]),
        ],
    ];
    let expected_columns = kinds_entity()
        .fields
        .iter()
        .map(|field| {
            let kind = field.read_kind(ChainIdMode::Int32);
            if field.is_array {
                (field.name.clone(), ReadKind::List, Some(kind))
            } else {
                (field.name.clone(), kind, None)
            }
        })
        .collect::<Vec<_>>();
    assert_eq!(
        (from_pg, from_ch),
        (
            (expected_columns.clone(), expected_rows.clone()),
            (expected_columns, expected_rows)
        )
    );
}

/// A document is staged with its keys sorted and no spaces. ClickHouse keeps
/// that text; Postgres keeps a `jsonb`, which reorders keys by length and
/// respaces the text it hands back.
#[tokio::test]
#[ignore = "counterexample: a Json field reads back as different text from Postgres (jsonb) than \
            from ClickHouse"]
async fn x2_a_document_reads_back_as_the_same_text_from_either_store() {
    let document = Entity {
        fields: vec![id(), Field::new("doc", FieldType::Json)],
        ..entity("Doc", Vec::new(), None)
    };
    let schema = schema(vec![document], Sequence::SharedAcrossChains, Vec::new());
    let doc = schema.entities[0].clone();
    let pg = pg_store("inv2_doc", schema.clone()).await;
    let database = ch_database("doc");
    let ch = ch_store(&database, schema.clone()).await;
    let batch = || {
        batch_of(
            vec![Arc::new(change_set(
                doc.clone(),
                None,
                true,
                &[Change::Set(
                    &[Some("a"), Some(r#"{"aa":1,"b":[1.0,2]}"#)],
                    1,
                )],
            ))],
            &[(1, 1)],
            true,
        )
    };
    unwrap_write(pg.write_batch(&batch(), Handoff::default()).await);
    unwrap_write(ch.write_batch(&batch(), Handoff::default()).await);
    let from_pg = rows_of(&pg.load_where("Doc", Vec::new()).await.unwrap());
    let from_ch = rows_of(&ch.load_where(&doc, Vec::new()).await.unwrap());
    drop_pg("inv2_doc").await;
    ch_live::drop_database_on(&ch_live::connection("").url, &database).await;
    assert_eq!(from_pg, from_ch);
}

// ---------------------------------------------------------------------------
// F1: a load filter selects exactly the rows an in-memory model of the same
// comparison does, in either store.

#[derive(Clone, Debug)]
struct ItemRow {
    int: i32,
    big: i128,
    /// Unscaled digits and how many of them are places.
    decimal: (i64, u32),
    float: f64,
    text: String,
    at: i64,
    maybe: Option<String>,
}

const FLOATS: [f64; 8] = [-2.5, -1.0, 0.0, 0.1, 1.0, 3.75, 1e21, -1e-7];

fn big_value() -> impl Strategy<Value = i128> {
    prop_oneof![
        -3i128..4,
        any::<i64>().prop_map(i128::from),
        any::<i128>(),
        Just(10i128.pow(20)),
        Just(-(10i128.pow(20))),
    ]
}

fn decimal_value() -> impl Strategy<Value = (i64, u32)> {
    (-2000i64..2000, 0u32..4).prop_map(|(digits, scale)| {
        // Kept canonical, as BigDecimal.js writes one: no trailing zero.
        let (mut digits, mut scale) = (digits, scale);
        while scale > 0 && digits % 10 == 0 {
            digits /= 10;
            scale -= 1;
        }
        (digits, scale)
    })
}

fn decimal_text(value: (i64, u32)) -> String {
    let (digits, scale) = value;
    if scale == 0 {
        return digits.to_string();
    }
    let negative = digits < 0;
    let padded = format!(
        "{:0>width$}",
        digits.unsigned_abs(),
        width = scale as usize + 1
    );
    let (whole, fraction) = padded.split_at(padded.len() - scale as usize);
    format!("{}{whole}.{fraction}", if negative { "-" } else { "" })
}

fn decimal_cmp(left: (i64, u32), right: (i64, u32)) -> std::cmp::Ordering {
    let scale = left.1.max(right.1);
    let at = |(digits, own): (i64, u32)| i128::from(digits) * 10i128.pow(scale - own);
    at(left).cmp(&at(right))
}

fn item_row() -> impl Strategy<Value = ItemRow> {
    (
        -3i32..4,
        big_value(),
        decimal_value(),
        0usize..FLOATS.len(),
        "[ab]{0,2}",
        prop_oneof![
            -2i64..3,
            Just(1_700_000_000_123i64),
            Just(-1_000_000_000_000i64)
        ],
        proptest::option::of("[ab]{0,1}"),
    )
        .prop_map(|(int, big, decimal, float, text, at, maybe)| ItemRow {
            int,
            big,
            decimal,
            float: FLOATS[float],
            text,
            at,
            maybe,
        })
}

#[derive(Clone, Debug)]
struct Filter {
    /// Which field: 0 int, 1 big, 2 decimal, 3 float, 4 text, 5 at, 6 maybe.
    field: usize,
    operator: Operator,
    /// Rows the values are taken from, so they hit stored values often.
    values: Vec<ItemRow>,
}

fn filter() -> impl Strategy<Value = Filter> {
    let operator = prop_oneof![
        Just(Operator::Eq),
        Just(Operator::Gt),
        Just(Operator::Lt),
        Just(Operator::Gte),
        Just(Operator::Lte),
        Just(Operator::In),
    ];
    (
        0usize..7,
        operator,
        proptest::collection::vec(item_row(), 0..4),
    )
        .prop_map(|(field, operator, mut values)| {
            if operator != Operator::In {
                values.truncate(1);
                if values.is_empty() {
                    values.push(ItemRow {
                        int: 0,
                        big: 0,
                        decimal: (0, 0),
                        float: 0.0,
                        text: String::new(),
                        at: 0,
                        maybe: Some(String::new()),
                    });
                }
            }
            Filter {
                field,
                operator,
                values,
            }
        })
}

const ITEM_FIELDS: [&str; 7] = ["int", "big", "decimal", "float", "text", "at", "maybe"];

fn item_entity() -> Entity {
    entity(
        "Item",
        vec![
            id(),
            Field::new("int", FieldType::Int32),
            Field::new("big", FieldType::BigInt { precision: None }),
            Field::new("decimal", FieldType::BigDecimal { config: None }),
            Field::new("float", FieldType::Number),
            Field::new("text", FieldType::String),
            Field::new("at", FieldType::Date),
            Field {
                is_nullable: true,
                ..Field::new("maybe", FieldType::String)
            },
        ],
        None,
    )
}

/// A field of a row as the filter spells it, or `None` for a null.
fn filter_text(row: &ItemRow, field: usize) -> Option<String> {
    Some(match field {
        0 => row.int.to_string(),
        1 => row.big.to_string(),
        2 => decimal_text(row.decimal),
        3 => row.float.to_string(),
        4 => row.text.clone(),
        5 => iso_millis(row.at),
        _ => row.maybe.clone()?,
    })
}

fn field_cmp(left: &ItemRow, right: &ItemRow, field: usize) -> Option<std::cmp::Ordering> {
    Some(match field {
        0 => left.int.cmp(&right.int),
        1 => left.big.cmp(&right.big),
        2 => decimal_cmp(left.decimal, right.decimal),
        3 => left.float.partial_cmp(&right.float)?,
        4 => left.text.as_bytes().cmp(right.text.as_bytes()),
        5 => left.at.cmp(&right.at),
        _ => left
            .maybe
            .as_ref()?
            .as_bytes()
            .cmp(right.maybe.as_ref()?.as_bytes()),
    })
}

/// SQL's reading of the comparison: a null on either side matches nothing.
fn model_matches(row: &ItemRow, filter: &Filter) -> bool {
    use std::cmp::Ordering::{Equal, Greater, Less};
    filter.values.iter().any(
        |value| match (field_cmp(row, value, filter.field), filter.operator) {
            (None, _) => false,
            (Some(order), Operator::Eq | Operator::In) => order == Equal,
            (Some(order), Operator::Gt) => order == Greater,
            (Some(order), Operator::Lt) => order == Less,
            (Some(order), Operator::Gte) => order != Less,
            (Some(order), Operator::Lte) => order != Greater,
        },
    )
}

fn condition_of(filter: &Filter) -> Condition {
    Condition {
        column: ITEM_FIELDS[filter.field].to_string(),
        operator: filter.operator,
        values: filter
            .values
            .iter()
            .map(|value| vec![filter_text(value, filter.field)])
            .collect(),
        kind: match filter.field {
            0..=3 => ValueKind::Number,
            5 => ValueKind::Timestamp,
            _ => ValueKind::Text,
        },
        is_list: false,
        enum_name: None,
        is_chain_id: false,
    }
}

fn item_changes(entity: &Arc<Entity>, rows: &[ItemRow]) -> super::changes::ChangeSet {
    let values = rows
        .iter()
        .enumerate()
        .map(|(index, row)| {
            [
                Some(format!("r{index}")),
                Some(row.int.to_string()),
                Some(row.big.to_string()),
                Some(decimal_text(row.decimal)),
                Some(row.float.to_string()),
                Some(row.text.clone()),
                Some(row.at.to_string()),
                row.maybe.clone(),
            ]
        })
        .collect::<Vec<_>>();
    let refs = values
        .iter()
        .map(|row| row.each_ref().map(Option::as_deref))
        .collect::<Vec<_>>();
    let changes = refs
        .iter()
        .map(|row| Change::Set(row.as_slice(), 1))
        .collect::<Vec<_>>();
    change_set(entity.clone(), None, true, &changes)
}

fn ids_of(result: &ResultSet) -> BTreeSet<String> {
    let id = &result.arena.columns()[0];
    (0..result.arena.rows())
        .map(|row| id.str_at(row).unwrap().to_string())
        .collect()
}

const FILTER_ROWS: usize = 40;
const FILTERS: usize = 400;

#[tokio::test]
#[ignore = "needs Postgres and ClickHouse servers"]
async fn f1_a_filter_selects_what_the_model_compares_in_either_store() {
    let rows = draw(&proptest::collection::vec(item_row(), FILTER_ROWS), 1).remove(0);
    let filters = draw(&filter(), FILTERS);
    let schema = schema(
        vec![item_entity()],
        Sequence::SharedAcrossChains,
        Vec::new(),
    );
    let item = schema.entities[0].clone();
    let pg = pg_store("inv2_filters", schema.clone()).await;
    let database = ch_database("filters");
    let ch = ch_store(&database, schema.clone()).await;
    let batch = || batch_of(vec![Arc::new(item_changes(&item, &rows))], &[(1, 1)], true);
    unwrap_write(pg.write_batch(&batch(), Handoff::default()).await);
    unwrap_write(ch.write_batch(&batch(), Handoff::default()).await);
    let mut mismatches = Vec::new();
    for filter in &filters {
        let expected = rows
            .iter()
            .enumerate()
            .filter(|(_, row)| model_matches(row, filter))
            .map(|(index, _)| format!("r{index}"))
            .collect::<BTreeSet<_>>();
        let from_pg = pg
            .load_where("Item", vec![condition_of(filter)])
            .await
            .map(|result| ids_of(&result))
            .map_err(|error| format!("{error:#}"));
        let from_ch = ch
            .load_where(&item, vec![condition_of(filter)])
            .await
            .map(|result| ids_of(&result))
            .map_err(|error| format!("{error:#}"));
        for (store, actual) in [("postgres", from_pg), ("clickhouse", from_ch)] {
            if actual.as_ref() != Ok(&expected) {
                mismatches.push(format!(
                    "{store} {:?}: {actual:?} where the model has {expected:?}",
                    condition_of(filter)
                ));
            }
        }
    }
    drop_pg("inv2_filters").await;
    ch_live::drop_database_on(&ch_live::connection("").url, &database).await;
    assert_eq!(mismatches, Vec::<String>::new());
}
