//! Executable checks, against a real Postgres, of the checkpoint statements
//! `internal` writes: a prune keeps what a later rollback reads, consistently
//! with the history prune's anchor; a rollback's progress diff is the SUM and
//! MIN it claims; and how the effect-cache listing takes the schema name.
//!
//! Ignored by a plain `cargo test`, like the other live storage tests: run
//! with `cargo test --lib postgres::internal::argued_invariant_tests --
//! --ignored --test-threads=1`, which starts its own server.

use std::collections::{BTreeMap, BTreeSet};

use proptest::prelude::*;

use super::{effect_cache_tables, prune_checkpoints, quote_ident, rollback_progress_diff};
use crate::storage::postgres::client::PgClient;
use crate::storage::postgres::history::History;
use crate::storage::postgres::live_tests::client;
use crate::storage::postgres::param::Param;
use crate::storage::types::{CHECKPOINTS_TABLE, Sequence};

const SCHEMA: &str = "argued_internal";

/// One chain's checkpoints and history: checkpoint ids with their block and
/// event count, and per key the checkpoints its history rows sit at (0 being
/// the backfill row).
#[derive(Clone, Debug)]
struct ChainData {
    checkpoints: Vec<(i64, i32, i32)>,
    history: BTreeMap<String, BTreeSet<i64>>,
    bound: i64,
}

/// Two chains' data. Under the shared sequence the ids are drawn from one
/// counter, alternating at random; per chain each counts from 1.
fn chains(shared: bool) -> impl Strategy<Value = Vec<ChainData>> {
    let owners = prop::collection::vec(0usize..2, 0..10);
    let per_checkpoint = prop::collection::vec((0i32..50, 0i32..5), 10);
    let keys = prop::collection::vec(prop::collection::vec(0usize..12, 0..5), 6);
    let bounds = (0i64..12, 0i64..12);
    (owners, per_checkpoint, keys, bounds).prop_map(move |(owners, figures, keys, (b0, b1))| {
        let mut ids: [Vec<i64>; 2] = [vec![], vec![]];
        for (position, owner) in owners.iter().enumerate() {
            let id = if shared {
                i64::try_from(position).unwrap() + 1
            } else {
                i64::try_from(ids[*owner].len()).unwrap() + 1
            };
            ids[*owner].push(id);
        }
        (0..2)
            .map(|chain| ChainData {
                checkpoints: ids[chain]
                    .iter()
                    .zip(&figures)
                    .map(|(id, (block, events))| (*id, *block, *events))
                    .collect(),
                history: (0..3)
                    .map(|key| {
                        let picks = &keys[chain * 3 + key];
                        let at: BTreeSet<i64> = picks
                            .iter()
                            .map(|pick| {
                                if *pick == 0 {
                                    0
                                } else {
                                    ids[chain].get(pick - 1).copied().unwrap_or(0)
                                }
                            })
                            .collect();
                        (format!("k{key}"), at)
                    })
                    .collect(),
                bound: if chain == 0 { b0 } else { b1 },
            })
            .collect()
    })
}

fn history() -> History {
    History {
        entity_table: "E".to_string(),
        history_table: "envio_history_E".to_string(),
        data_columns: vec!["id".to_string(), "chainId".to_string()],
        chain_id_column: Some("chainId".to_string()),
        id_pg_type: "TEXT".to_string(),
    }
}

/// The bound parameters as `storage::bound_params` lays them out.
fn params(sequence: Sequence, data: &[ChainData]) -> Vec<Param> {
    match sequence {
        Sequence::SharedAcrossChains => {
            vec![Param::Text(
                data.iter()
                    .map(|chain| chain.bound)
                    .min()
                    .unwrap()
                    .to_string(),
            )]
        }
        Sequence::PerChain => vec![
            Param::Text("{1,2}".to_string()),
            Param::Text(format!("{{{},{}}}", data[0].bound, data[1].bound)),
        ],
    }
}

/// The bound each chain is held to: under one sequence, the lowest.
fn bound_of(sequence: Sequence, data: &[ChainData], chain: usize) -> i64 {
    match sequence {
        Sequence::SharedAcrossChains => data.iter().map(|chain| chain.bound).min().unwrap(),
        Sequence::PerChain => data[chain].bound,
    }
}

async fn load(client: &PgClient, data: &[ChainData]) {
    let mut sql = format!(
        "DROP SCHEMA IF EXISTS {SCHEMA} CASCADE; CREATE SCHEMA {SCHEMA};\n\
         CREATE TABLE {SCHEMA}.{CHECKPOINTS_TABLE} (chain_id INTEGER NOT NULL, id BIGINT NOT NULL, \
         block_number INTEGER NOT NULL, block_hash TEXT, events_processed INTEGER NOT NULL);\n\
         CREATE TABLE {SCHEMA}.\"envio_history_E\" (id TEXT NOT NULL, \"chainId\" INTEGER NOT NULL, \
         envio_checkpoint_id BIGINT NOT NULL, envio_change TEXT NOT NULL);\n"
    );
    for (chain, chain_data) in data.iter().enumerate() {
        let chain_id = chain + 1;
        for (id, block, events) in &chain_data.checkpoints {
            sql.push_str(&format!(
                "INSERT INTO {SCHEMA}.{CHECKPOINTS_TABLE} VALUES ({chain_id}, {id}, {block}, NULL, {events});\n"
            ));
        }
        for (key, at) in &chain_data.history {
            for checkpoint in at {
                sql.push_str(&format!(
                    "INSERT INTO {SCHEMA}.\"envio_history_E\" VALUES ('{key}', {chain_id}, {checkpoint}, 'SET');\n"
                ));
            }
        }
    }
    client.batch(&sql).await.unwrap();
}

async fn ids(client: &PgClient, sql: &str) -> Vec<(i64, String, i64)> {
    let (rows, _) = client.query(sql, &[]).await.unwrap();
    rows.iter()
        .map(|row| {
            (
                row.get::<_, i64>(0),
                row.get::<_, String>(1),
                row.get::<_, i64>(2),
            )
        })
        .collect()
}

/// For a rollback to `target`: whether the key changed after it, and the
/// checkpoint of the row it is restored from.
fn restore(at: &BTreeSet<i64>, target: i64) -> (bool, Option<i64>) {
    (
        at.range(target + 1..).next().is_some(),
        at.range(..=target).next_back().copied(),
    )
}

fn check_prune(sequence: Sequence, data: &[ChainData]) {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    runtime.block_on(async {
        let client = client();
        load(&client, data).await;
        let params = params(sequence, data);
        client
            .execute(&prune_checkpoints(SCHEMA, sequence).unwrap(), &params)
            .await
            .unwrap();
        client
            .execute(&history().prune(SCHEMA, sequence).unwrap(), &params)
            .await
            .unwrap();
        let kept_checkpoints = ids(
            &client,
            &format!("SELECT chain_id::int8, '', id FROM {SCHEMA}.{CHECKPOINTS_TABLE}"),
        )
        .await;
        let kept_history = ids(
            &client,
            &format!("SELECT \"chainId\"::int8, id, envio_checkpoint_id FROM {SCHEMA}.\"envio_history_E\""),
        )
        .await;
        for (chain, chain_data) in data.iter().enumerate() {
            let chain_id = i64::try_from(chain).unwrap() + 1;
            let bound = bound_of(sequence, data, chain);
            let remaining: BTreeSet<i64> = kept_checkpoints
                .iter()
                .filter(|(owner, _, _)| *owner == chain_id)
                .map(|(_, _, id)| *id)
                .collect();
            let expected: BTreeSet<i64> = chain_data
                .checkpoints
                .iter()
                .map(|(id, _, _)| *id)
                .filter(|id| *id >= bound)
                .collect();
            assert_eq!(remaining, expected, "{sequence:?} chain {chain_id} kept checkpoints");
            for (key, at) in &chain_data.history {
                let pruned: BTreeSet<i64> = kept_history
                    .iter()
                    .filter(|(owner, name, _)| *owner == chain_id && name == key)
                    .map(|(_, _, checkpoint)| *checkpoint)
                    .collect();
                for target in &remaining {
                    assert_eq!(
                        restore(&pruned, *target).0,
                        restore(at, *target).0,
                        "{sequence:?} chain {chain_id} {key} {at:?} -> {pruned:?} at {target}"
                    );
                    if restore(at, *target).0 {
                        assert_eq!(
                            restore(&pruned, *target).1,
                            restore(at, *target).1,
                            "{sequence:?} chain {chain_id} {key} {at:?} -> {pruned:?} at {target}"
                        );
                    }
                }
            }
        }
    });
}

fn check_progress_diff(sequence: Sequence, data: &[ChainData]) {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    runtime.block_on(async {
        let client = client();
        load(&client, data).await;
        let (rows, _) = client
            .query(
                &rollback_progress_diff(SCHEMA, sequence).unwrap(),
                &params(sequence, data),
            )
            .await
            .unwrap();
        let observed: BTreeSet<(i64, i64, i32)> = rows
            .iter()
            .map(|row| {
                (
                    row.get::<_, i64>(0),
                    row.get::<_, i64>(1),
                    row.get::<_, i32>(2),
                )
            })
            .collect();
        let expected: BTreeSet<(i64, i64, i32)> = data
            .iter()
            .enumerate()
            .filter_map(|(chain, chain_data)| {
                let bound = bound_of(sequence, data, chain);
                let above: Vec<&(i64, i32, i32)> = chain_data
                    .checkpoints
                    .iter()
                    .filter(|(id, _, _)| *id > bound)
                    .collect();
                (!above.is_empty()).then(|| {
                    (
                        i64::try_from(chain).unwrap() + 1,
                        above.iter().map(|(_, _, events)| i64::from(*events)).sum(),
                        above.iter().map(|(_, block, _)| *block).min().unwrap() - 1,
                    )
                })
            })
            .collect();
        assert_eq!(observed, expected, "{sequence:?}");
    });
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(40))]

    /// A prune keeps every checkpoint at or above the safe one and no other,
    /// and the history it keeps answers a rollback to any checkpoint left
    /// exactly as the unpruned history would: whether each key changed after
    /// it, and the row it is restored from. Under one shared sequence and
    /// per chain.
    #[test]
    #[ignore = "needs a Postgres server"]
    fn a_prune_keeps_what_a_rollback_to_a_kept_checkpoint_reads(
        shared in chains(true),
        per_chain in chains(false),
    ) {
        check_prune(Sequence::SharedAcrossChains, &shared);
        check_prune(Sequence::PerChain, &per_chain);
    }

    /// A rollback's progress diff is, per chain with a checkpoint above its
    /// bound, the SUM of those checkpoints' events and one below the MIN of
    /// their blocks, and names no other chain.
    #[test]
    #[ignore = "needs a Postgres server"]
    fn a_progress_diff_sums_the_checkpoints_above_the_bound(
        shared in chains(true),
        per_chain in chains(false),
    ) {
        check_progress_diff(Sequence::SharedAcrossChains, &shared);
        check_progress_diff(Sequence::PerChain, &per_chain);
    }
}

/// `effect_cache_tables` writes the schema name into a string literal
/// unescaped. `ENVIO_PG_SCHEMA` is taken as given
/// (`config_parsing/indexer_env.rs:411`), so a name holding `'` ends the
/// literal early and the statement fails; every other statement here puts the
/// name between double quotes unescaped, which a `"` breaks the same way.
#[tokio::test]
#[ignore = "counterexample: ENVIO_PG_SCHEMA=o'neil makes the effect-cache listing a syntax error"]
async fn the_effect_cache_listing_takes_any_schema_name() {
    let client = client();
    let schema = "o'neil";
    client
        .batch(&format!(
            "DROP SCHEMA IF EXISTS {quoted} CASCADE; CREATE SCHEMA {quoted};\n\
             CREATE TABLE {quoted}.\"envio_effect_price\" (id TEXT, output JSONB);",
            quoted = quote_ident(schema)
        ))
        .await
        .unwrap();
    let listed = client
        .query(&effect_cache_tables(schema), &[])
        .await
        .map(|(rows, _)| {
            rows.iter()
                .map(|row| row.get::<_, String>(0))
                .collect::<Vec<_>>()
        })
        .map_err(|error| format!("{error:#}"));
    assert_eq!(listed, Ok(vec!["envio_effect_price".to_string()]));
}
