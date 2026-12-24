//! Postgres with ClickHouse following it, against real servers.
//!
//! Run with `cargo test --lib storage::live -- --ignored`, which starts its own
//! servers.

use std::sync::Arc;

use pretty_assertions::assert_eq;

use super::batch::EffectCacheWrite;
use super::schema::{ClickHouseOptions, Entity, Schema};
use super::types::{Addresses, ChainConfig, Checkpoints, Frontier, Progress, ResumedChain};
use super::{Batch, Holding, Initialize, Storage};
use crate::entity_filter::{Condition, Operator, ValueKind};
use crate::storage::clickhouse;
use crate::storage::columnar::{Arena, ColumnKind};
use crate::storage::postgres;

struct Live {
    storage: Storage,
    name: String,
}

/// An account ClickHouse alone keeps.
fn account() -> Entity {
    Entity {
        postgres: false,
        ..clickhouse::live_tests::account_input()
    }
}

impl Live {
    fn new(name: &str) -> Self {
        Self::with(name, Vec::new())
    }

    fn with(name: &str, entities: Vec<Entity>) -> Self {
        let name = format!("envio_composite_{name}_{}", std::process::id());
        let schema: std::sync::Arc<Schema> = clickhouse::live_tests::schema_of(entities);
        let postgres = postgres::storage::Storage::new(
            postgres::live_tests::client(),
            postgres::storage::Settings {
                pg_schema: name.clone(),
                pg_user: "postgres".to_string(),
                numeric_array_as_text: false,
                isolated: false,
            },
            schema.clone(),
            Arc::new(|_| ()),
        )
        .unwrap();
        let clickhouse = clickhouse::live_tests::store_on(
            clickhouse::live_tests::connection(&name),
            false,
            schema.clone(),
        );
        Self {
            storage: Storage {
                schema,
                postgres: Arc::new(postgres),
                clickhouse: Some(Arc::new(clickhouse)),
                hasura: None,
            },
            name,
        }
    }

    async fn initialize(&self) {
        self.storage
            .initialize(clickhouse::live_tests::initialize_input())
            .await
            .unwrap();
        let resumed = self.storage.resume(&[1]).await.unwrap();
        self.storage
            .take_over_clickhouse(
                resumed
                    .chains
                    .iter()
                    .map(|chain| (chain.id, chain.checkpoint_id))
                    .collect(),
            )
            .await
            .unwrap();
    }

    /// Where Postgres and ClickHouse each hold chain 1's frontier.
    async fn frontiers(&self) -> (String, String) {
        let (rows, _) = postgres::live_tests::client()
            .query(
                &format!(
                    "SELECT \"checkpoint_id\"::text FROM \"{}\".\"envio_chains\" WHERE \"id\" = 1",
                    self.name
                ),
                &[],
            )
            .await
            .unwrap();
        let clickhouse = self
            .clickhouse_statement(format!(
                "SELECT checkpoint_id FROM `{}`.envio_chains FINAL WHERE chain_id = 1 FORMAT \
                 TabSeparated",
                self.name
            ))
            .await;
        (rows.first().unwrap().get::<_, String>(0), clickhouse)
    }

    async fn clickhouse_statement(&self, statement: String) -> String {
        clickhouse::live_tests::execute_on(&clickhouse::live_tests::connection("").url, statement)
            .await
    }

    async fn drop_clickhouse(&self) {
        clickhouse::live_tests::drop_database_on(
            &clickhouse::live_tests::connection("").url,
            &self.name,
        )
        .await;
    }

    async fn drop_all(&self) {
        self.drop_clickhouse().await;
        postgres::live_tests::client()
            .batch(&format!("DROP SCHEMA IF EXISTS \"{}\" CASCADE", self.name))
            .await
            .unwrap();
    }
}

/// A storage that keeps everything in Postgres, under the schema `name`.
fn postgres_only(client: &postgres::client::PgClient, name: &str, schema: Arc<Schema>) -> Storage {
    Storage {
        schema: schema.clone(),
        postgres: Arc::new(
            postgres::storage::Storage::new(
                client.clone(),
                postgres::storage::Settings {
                    pg_schema: name.to_string(),
                    pg_user: "postgres".to_string(),
                    numeric_array_as_text: false,
                    isolated: false,
                },
                schema,
                Arc::new(|_| ()),
            )
            .unwrap(),
        ),
        clickhouse: None,
        hasura: None,
    }
}

/// Two deployments of one config each pair a Postgres schema with the
/// ClickHouse database built alongside it. Crossing them resumes neither.
#[tokio::test]
#[ignore = "needs a Postgres and a ClickHouse server"]
async fn a_clickhouse_built_alongside_another_postgres_schema_has_diverged() {
    let (a, b) = (Live::new("pair_a"), Live::new("pair_b"));
    a.initialize().await;
    b.initialize().await;
    let crossed = Storage {
        schema: a.storage.schema.clone(),
        postgres: a.storage.postgres.clone(),
        clickhouse: b.storage.clickhouse.clone(),
        hasura: None,
    };

    let holding = crossed.holding().await;

    a.drop_all().await;
    b.drop_all().await;
    assert_eq!(
        holding.map_err(|error| format!("{error:#}")),
        Ok(Holding::Diverged)
    );
}

/// ClickHouse only ever holds what Postgres committed, so one whose Postgres
/// schema is gone holds data nothing says how far it got, or is another
/// deployment's, still backfilling towards its first event and holding no
/// batch yet.
#[tokio::test]
#[ignore = "needs a Postgres and a ClickHouse server"]
async fn a_clickhouse_without_its_postgres_is_stranded() {
    let live = Live::new("stranded");
    live.initialize().await;
    live.storage.postgres.reset().await.unwrap();

    let holding = live.storage.holding().await;

    live.drop_all().await;
    assert_eq!(
        holding.map_err(|error| format!("{error:#}")),
        Ok(Holding::Stranded)
    );
}

/// The run starts its checkpoint sequence where its resume read the frontier,
/// so ClickHouse could only be taken back to that same frontier. A batch
/// another process committed after the read would then be trimmed from
/// ClickHouse while Postgres keeps it, so the takeover refuses and trims
/// nothing.
#[tokio::test]
#[ignore = "needs a Postgres and a ClickHouse server"]
async fn a_take_over_refuses_a_frontier_another_process_moved() {
    let live = Live::new("take_over_frontier");
    live.initialize().await;
    let resumed = live.storage.resume(&[1]).await.unwrap();
    let written = live
        .storage
        .write_batch(&Batch {
            progress: vec![Progress {
                chain_id: 1,
                progress_block: 10,
                progress_block_time: None,
                events_processed: 1.0,
                source_block: 10,
            }],
            frontier: Frontier::from([(1, 1)]),
            checkpoints: Checkpoints {
                ids: vec![1],
                chain_ids: vec![1],
                block_numbers: vec![10],
                block_hashes: vec![None],
                events_processed: vec![1],
                keeps_history: vec![false],
            },
            ..Batch::default()
        })
        .await
        .is_ok();

    let taken_over = live
        .storage
        .take_over_clickhouse(
            resumed
                .chains
                .iter()
                .map(|chain| (chain.id, chain.checkpoint_id))
                .collect(),
        )
        .await
        .map_err(|error| format!("{error:#}"));
    let clickhouse_checkpoints = live
        .clickhouse_statement(format!(
            "SELECT id FROM `{}`.envio_checkpoints WHERE chain_id = 1 ORDER BY id FORMAT \
             TabSeparated",
            live.name
        ))
        .await;

    live.drop_all().await;
    assert_eq!(
        (
            written,
            taken_over,
            clickhouse_checkpoints.trim().to_string()
        ),
        (
            true,
            Err(
                "Another process changed chain 1 after this one read where it stands. \
                 Stop the other indexer writing to this database, then start this one again."
                    .to_string()
            ),
            "1".to_string()
        )
    );
}

/// A chain the resume read and Postgres no longer holds, as when another
/// process reset the schema meanwhile, is refused as well: its frontier would
/// otherwise be written to ClickHouse for a chain Postgres has forgotten.
#[tokio::test]
#[ignore = "needs a Postgres and a ClickHouse server"]
async fn a_take_over_refuses_a_chain_postgres_dropped_since_the_resume() {
    let live = Live::new("take_over_dropped");
    live.initialize().await;
    let resumed = live.storage.resume(&[1]).await.unwrap();
    postgres::live_tests::client()
        .batch(&format!(
            "DELETE FROM \"{}\".\"envio_chains\" WHERE \"id\" = 1",
            live.name
        ))
        .await
        .unwrap();

    let taken_over = live
        .storage
        .take_over_clickhouse(
            resumed
                .chains
                .iter()
                .map(|chain| (chain.id, chain.checkpoint_id))
                .collect(),
        )
        .await
        .map_err(|error| format!("{error:#}"));

    live.drop_all().await;
    assert_eq!(
        taken_over,
        Err(
            "Another process changed chain 1 after this one read where it stands. Stop the \
             other indexer writing to this database, then start this one again."
                .to_string()
        )
    );
}

/// ClickHouse commits once Postgres has: an effect cache write failing after
/// the transaction committed fails the batch, not ClickHouse's half of it.
#[tokio::test]
#[ignore = "needs a Postgres and a ClickHouse server"]
async fn clickhouse_commits_what_postgres_committed_whatever_its_caches_do() {
    let live = Live::with("cache_after_commit", vec![account()]);
    live.initialize().await;
    let account = live.storage.schema.entities[0].clone();
    let mut cached = Arena::new(1, &[ColumnKind::Text, ColumnKind::Text]).unwrap();
    cached.set_bytes(0, 0, b"k");
    cached.set_bytes(1, 0, b"{}");
    cached
        .seal_unlent(&["id".to_string(), "output".to_string()])
        .unwrap();

    let written = live
        .storage
        .write_batch(&Batch {
            progress: vec![Progress {
                chain_id: 1,
                progress_block: 10,
                progress_block_time: None,
                events_processed: 1.0,
                source_block: 10,
            }],
            frontier: Frontier::from([(1, 1)]),
            changes: vec![Arc::new(clickhouse::live_tests::history(
                &account,
                &[("a", Some(("alice", "1")), 1)],
            ))],
            // Never created, so the insert into it fails.
            effect_caches: vec![EffectCacheWrite {
                table: "envio_effect_price".to_string(),
                create: false,
                rows: cached,
            }],
            ..Batch::default()
        })
        .await;
    let frontiers = live.frontiers().await;

    live.drop_all().await;
    assert_eq!(
        (written.is_err(), frontiers),
        (true, ("1".to_string(), "1".to_string()))
    );
}

/// What a user writes into a ClickHouse table's definition (a `ttl`, an
/// `orderBy`) only the server checks. ClickHouse is built first, so a table it
/// refuses leaves Postgres as it was, and the next start sets both up again
/// rather than refusing them as diverged.
#[tokio::test]
#[ignore = "needs a Postgres and a ClickHouse server"]
async fn a_table_clickhouse_refuses_leaves_postgres_unset() {
    let live = Live::with(
        "refused_table",
        vec![Entity {
            clickhouse: Some(ClickHouseOptions {
                ttl: Some("no_such_column + INTERVAL 1 DAY".to_string()),
                ..ClickHouseOptions::default()
            }),
            ..account()
        }],
    );

    let initialized = live
        .storage
        .initialize(clickhouse::live_tests::initialize_input())
        .await
        .is_ok();
    let holding = live
        .storage
        .holding()
        .await
        .map_err(|error| format!("{error:#}"));

    live.drop_all().await;
    assert_eq!((initialized, holding), (false, Ok(Holding::Nothing)));
}

// https://github.com/enviodev/hyperindex/issues/1862
/// A process of a split run resumes only the chains it indexes: their rows,
/// addresses and effect caches, and every cross-chain cache. Its supervisor,
/// which indexes none, reads only where every chain stands.
#[tokio::test]
#[ignore = "needs a Postgres and a ClickHouse server"]
async fn a_resume_reads_only_the_chains_it_indexes() {
    let live = Live::new("resume_scoped");
    let chain = |id| ChainConfig {
        id,
        ..clickhouse::live_tests::initialize_input().chains[0].clone()
    };
    live.storage
        .initialize(Initialize {
            chains: vec![chain(1), chain(137)],
            contract_names: vec!["Token".to_string()],
            addresses: Addresses {
                chain_ids: vec![1, 137, 137],
                addresses: vec![vec![1; 20], vec![2; 20], vec![3; 20]],
                contract_ids: vec![0, 0, 0],
                registration_blocks: vec![5, 5, 6],
            },
            ..clickhouse::live_tests::initialize_input()
        })
        .await
        .unwrap();
    for (table, rows) in [
        ("envio_1_effect_price", 1),
        ("envio_137_effect_price", 2),
        ("envio_effect_price", 3),
    ] {
        postgres::live_tests::client()
            .batch(&format!(
                "CREATE TABLE \"{schema}\".\"{table}\" (\"id\" TEXT PRIMARY KEY, \"output\" JSONB); \
                 INSERT INTO \"{schema}\".\"{table}\" SELECT g::text, '1' FROM generate_series(1, {rows}) g",
                schema = live.name
            ))
            .await
            .unwrap();
    }
    let chain_ids =
        |chains: &[ResumedChain]| chains.iter().map(|chain| chain.id).collect::<Vec<_>>();
    let read = |resumed: super::Resumed| {
        (
            chain_ids(&resumed.chains),
            resumed
                .addresses
                .chain_ids
                .iter()
                .zip(&resumed.addresses.addresses)
                .map(|(&chain_id, address)| (chain_id as f64, address.clone()))
                .collect::<Vec<_>>(),
            resumed
                .caches
                .iter()
                .map(|stored| (stored.cache.table_name(), stored.rows))
                .collect::<Vec<_>>(),
        )
    };

    let worker = live.storage.resume(&[1]).await.map(read);
    let supervisor = live
        .storage
        .read_chain_progress(&[1, 137])
        .await
        .map(|chains| chain_ids(&chains));

    live.drop_all().await;
    assert_eq!(
        (
            worker.map_err(|error| format!("{error:#}")),
            supervisor.map_err(|error| format!("{error:#}")),
        ),
        (
            Ok((
                vec![1],
                vec![(1.0, vec![1; 20])],
                vec![
                    ("envio_1_effect_price".to_string(), 1),
                    ("envio_effect_price".to_string(), 3),
                ],
            )),
            Ok(vec![1, 137]),
        )
    );
}

// https://github.com/enviodev/hyperindex/issues/1862
/// The address table can hold tens of millions of rows, and its config rows
/// have no index of their own. A worker reads it once, for its own chains, and
/// finds the config's addresses among them. Its supervisor never reads it.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn startup_reads_the_address_table_only_to_resume_a_chain() {
    let name = format!("envio_address_scans_{}", std::process::id());
    let client = postgres::live_tests::pinned_client();
    let schema: Arc<Schema> = clickhouse::live_tests::schema_of(Vec::new());
    let storage = postgres_only(&client, &name, schema);
    let chain = |id| ChainConfig {
        id,
        ..clickhouse::live_tests::initialize_input().chains[0].clone()
    };
    storage
        .initialize(Initialize {
            chains: vec![chain(1), chain(137)],
            contract_names: vec!["Token".to_string()],
            addresses: Addresses {
                chain_ids: vec![1, 137],
                addresses: vec![vec![1; 20], vec![2; 20]],
                contract_ids: vec![0, 0],
                registration_blocks: vec![-1, -1],
            },
            ..clickhouse::live_tests::initialize_input()
        })
        .await
        .unwrap();
    // The one connection is the backend that ran the reads: its counts reach
    // the shared statistics at the next transaction boundary once forced.
    let scans = || async {
        client
            .query("SELECT pg_stat_force_next_flush()", &[])
            .await
            .unwrap();
        client.query("SELECT 1", &[]).await.unwrap();
        let (rows, _) = client
            .query(
                &format!(
                    "SELECT (seq_scan + coalesce(idx_scan, 0))::int8 FROM pg_stat_user_tables \
                     WHERE schemaname = '{name}' AND relname = 'envio_addresses'"
                ),
                &[],
            )
            .await
            .unwrap();
        rows[0].get::<_, i64>(0)
    };

    let before = scans().await;
    storage.read_stored_config().await.unwrap();
    storage.resume(&[1]).await.unwrap();
    let after_worker = scans().await;
    storage.read_stored_config().await.unwrap();
    storage.read_chain_progress(&[1, 137]).await.unwrap();
    let after_supervisor = scans().await;

    client
        .batch(&format!("DROP SCHEMA IF EXISTS \"{name}\" CASCADE"))
        .await
        .unwrap();
    assert_eq!(
        (after_worker - before, after_supervisor - after_worker),
        (1, 0)
    );
}

/// Every store is checked before any is reset, as before an initialize: a
/// refusal leaves them all as they were.
#[tokio::test]
#[ignore = "needs a Postgres and a ClickHouse server"]
async fn a_reset_one_store_refuses_touches_neither() {
    let live = Live::new("reset_refused");
    live.initialize().await;
    live.drop_clickhouse().await;
    live.clickhouse_statement(format!("CREATE DATABASE `{}`", live.name))
        .await;
    live.clickhouse_statement(format!(
        "CREATE TABLE `{}`.someone_elses (x UInt8) ENGINE = MergeTree ORDER BY x",
        live.name
    ))
    .await;

    let refused = live.storage.reset().await.is_err();
    let kept = (
        live.storage.postgres.is_initialized().await.unwrap(),
        live.clickhouse_statement(format!(
            "SELECT count() FROM system.tables WHERE database = '{}' AND name = 'someone_elses'",
            live.name
        ))
        .await,
    );

    live.drop_all().await;
    assert_eq!((refused, kept), (true, (true, "1".to_string())));
}

/// The prune keeps, per id and chain, the latest history row at or below the
/// safe checkpoint, and only where that chain still has a row above it.
/// Grouping by id alone would take one chain's anchor as the other's and delete
/// the row a later rollback needs, which no entity table would show.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_prune_keeps_each_chains_own_anchor() {
    use crate::config_parsing::indexer_config::ChainIdMode;
    use crate::storage::clickhouse::table::test_support::{column, entity_input};
    use crate::storage::schema::{ChainIdColumn, history_table_name};
    use crate::storage::types::{Bounds, Sequence};

    let name = format!("envio_prune_anchor_{}", std::process::id());
    let client = postgres::live_tests::client();
    let counter = |entity_name: &str, index: usize, chain_id: Option<ChainIdColumn>| Entity {
        index,
        history_table: history_table_name(entity_name, index),
        chain_id,
        clickhouse: None,
        ..entity_input(
            entity_name,
            vec![column("id", "String"), column("count", "Int32")],
        )
    };
    let schema: Arc<Schema> = Arc::new(Schema {
        entities: vec![
            Arc::new(counter(
                "Counter",
                0,
                Some(ChainIdColumn {
                    pg_column: "chainId".to_string(),
                    ch_column: "chain_id".to_string(),
                }),
            )),
            Arc::new(counter("GlobalCounter", 1, None)),
        ],
        enums: Vec::new(),
        sequence: Sequence::SharedAcrossChains,
        chain_id_mode: ChainIdMode::Int32,
    });
    let storage = postgres_only(&client, &name, schema.clone());
    storage
        .initialize(clickhouse::live_tests::initialize_input())
        .await
        .unwrap();
    let per_chain = &schema.entities[0];
    let global = &schema.entities[1];
    // Chain 137 straddles the safe checkpoint (10 below, 40 above), chain 1's
    // "shared" sits entirely below it and its "above" entirely above. The
    // global table holds the same three shapes without a chain column.
    client
        .batch(&format!(
            "INSERT INTO \"{name}\".\"{per_chain_history}\" (\"id\", \"count\", \"chainId\", \
             \"envio_checkpoint_id\", \"envio_change\") VALUES ('shared', 1, 137, 10, 'SET'), \
             ('shared', 2, 137, 40, 'SET'), ('shared', 3, 1, 20, 'SET'), ('above', 4, 1, 50, \
             'SET'); INSERT INTO \"{name}\".\"{global_history}\" (\"id\", \"count\", \
             \"envio_checkpoint_id\", \"envio_change\") VALUES ('straddle', 1, 10, 'SET'), \
             ('straddle', 2, 40, 'SET'), ('below', 3, 20, 'SET'), ('above', 4, 50, 'SET')",
            per_chain_history = per_chain.history_table,
            global_history = global.history_table,
        ))
        .await
        .unwrap();

    let bounds = Bounds {
        sequence: Sequence::SharedAcrossChains,
        frontier: Frontier::from([(1, 30)]),
    };
    storage.prune_history(per_chain, &bounds).await.unwrap();
    storage.prune_history(global, &bounds).await.unwrap();

    let remaining = |query: String| {
        let client = client.clone();
        async move {
            let (rows, _) = client.query(&query, &[]).await.unwrap();
            rows.iter()
                .map(|row| (row.get::<_, String>(0), row.get::<_, String>(1)))
                .collect::<Vec<_>>()
        }
    };
    let per_chain_remaining = remaining(format!(
        "SELECT \"chainId\"::text, \"envio_checkpoint_id\"::text FROM \"{name}\".\"{}\" ORDER BY \
         \"chainId\", \"envio_checkpoint_id\"",
        per_chain.history_table
    ))
    .await;
    let global_remaining = remaining(format!(
        "SELECT \"id\", \"envio_checkpoint_id\"::text FROM \"{name}\".\"{}\" ORDER BY \"id\", \
         \"envio_checkpoint_id\"",
        global.history_table
    ))
    .await;
    client
        .batch(&format!("DROP SCHEMA IF EXISTS \"{name}\" CASCADE"))
        .await
        .unwrap();

    let pairs = |rows: &[(&str, &str)]| {
        rows.iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        (per_chain_remaining, global_remaining),
        (
            // Nothing of chain 1's "above" is stale yet, and chain 137 keeps its
            // anchor at 10 because it has a later row at 40.
            pairs(&[("1", "50"), ("137", "10"), ("137", "40")]),
            pairs(&[("above", "50"), ("straddle", "10"), ("straddle", "40")]),
        )
    );
}

/// `ready_at` is stamped by the finalization, while chain metadata is written
/// on a throttle of its own. A snapshot taken before the stamp can reach the
/// database after it, and must not clear it.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn chain_metadata_from_before_the_ready_stamp_keeps_it() {
    use crate::storage::types::ChainMeta;

    let name = format!("envio_ready_at_stale_meta_{}", std::process::id());
    let client = postgres::live_tests::client();
    let storage = postgres_only(
        &client,
        &name,
        clickhouse::live_tests::schema_of(Vec::new()),
    );
    storage
        .initialize(clickhouse::live_tests::initialize_input())
        .await
        .unwrap();
    let before_ready = ChainMeta {
        chain_id: 1,
        first_event_block: None,
        buffer_block: 100,
        ready_at: None,
        is_hyper_sync: false,
    };
    storage.finalize_backfill(&[1], 1_000.0).await.unwrap();
    storage.set_chain_meta(&[before_ready]).await.unwrap();

    let (rows, _) = client
        .query(
            &format!(
                "SELECT (extract(epoch FROM \"ready_at\") * 1000)::int8 FROM \"{name}\".\"envio_chains\" \
                 WHERE \"id\" = 1"
            ),
            &[],
        )
        .await
        .unwrap();
    client
        .batch(&format!("DROP SCHEMA IF EXISTS \"{name}\" CASCADE"))
        .await
        .unwrap();
    assert_eq!(rows[0].get::<_, Option<i64>>(0), Some(1_000));
}

/// Adjacent batches that keep the same history merge into one write, whose
/// change sets are theirs appended in order. Both stores then hold what writing
/// the batches one after the other leaves, an id the two both touch included.
#[tokio::test]
#[ignore = "needs a Postgres and a ClickHouse server"]
async fn a_merged_write_stores_what_its_batches_store_in_order() {
    use crate::storage::changes::ChangeSet;
    use clickhouse::live_tests::{Change, account_input, batch};

    let first_changes = [("a", Some(("alice", "1")), 1), ("b", Some(("bob", "2")), 1)];
    let second_changes = [("a", Some(("carol", "3")), 2), ("b", None, 2)];
    let first_checkpoints = [(1, 1, 10)];
    let second_checkpoints = [(2, 1, 20)];

    // Keyed by its id, as every entity schema.graphql declares.
    let keyed_account = || {
        let mut account = account_input();
        account.fields[0].is_primary_key = true;
        account
    };
    let in_order = Live::with("merge_in_order", vec![keyed_account()]);
    in_order.initialize().await;
    let account = in_order.storage.schema.entities[0].clone();
    for (changes, checkpoints, frontier) in [
        (&first_changes, &first_checkpoints, 1),
        (&second_changes, &second_checkpoints, 2),
    ] {
        in_order
            .storage
            .write_batch(&batch(&account, changes, checkpoints, (1, frontier)))
            .await
            .unwrap_or_else(|_| panic!("batch {frontier} is written"));
    }

    let merged = Live::with("merge_merged", vec![keyed_account()]);
    merged.initialize().await;
    let account = merged.storage.schema.entities[0].clone();
    let staged_rows = |changes: &[Change<'_>]| {
        let staged = batch(&account, changes, &[], (1, 0)).changes.remove(0);
        Arc::try_unwrap(staged).ok().unwrap().rows
    };
    let mut arena = staged_rows(&first_changes);
    arena.append(staged_rows(&second_changes)).unwrap();
    let both_checkpoints = [first_checkpoints, second_checkpoints].concat();
    merged
        .storage
        .write_batch(&Batch {
            changes: vec![Arc::new(
                ChangeSet::new(account.clone(), None, true, arena).unwrap(),
            )],
            ..batch(&account, &[], &both_checkpoints, (1, 2))
        })
        .await
        .unwrap_or_else(|_| panic!("the merged batch is written"));

    let written_in_order = stored_accounts(&in_order).await;
    let written_merged = stored_accounts(&merged).await;

    in_order.drop_all().await;
    merged.drop_all().await;
    assert_eq!(written_merged, written_in_order);
}

type StoredRows = (
    Vec<Vec<String>>,
    Vec<String>,
    Vec<Vec<String>>,
    Vec<Vec<String>>,
);

/// The accounts and their history, as Postgres and then ClickHouse hold them.
async fn stored_accounts(live: &Live) -> StoredRows {
    use clickhouse::live_tests::rows;

    let storage = &live.storage;
    let account = &storage.schema.entities[0];
    let (history, _) = postgres::live_tests::client()
        .query(
            &format!(
                "SELECT row_to_json(h)::text FROM \"{}\".\"{}\" h ORDER BY \"envio_checkpoint_id\", \
                 \"id\"",
                live.name, account.history_table
            ),
            &[],
        )
        .await
        .unwrap();
    (
        rows(&storage.load_where(account, Vec::new()).await.unwrap()),
        history.iter().map(|row| row.get::<_, String>(0)).collect(),
        rows(&storage.clickhouse_rows(account).await.unwrap()),
        rows(&storage.clickhouse_history(account).await.unwrap()),
    )
}

/// Reads a table by a field and by id on one connection, more often than Postgres
/// waits before it keeps a plan, while the table has next to no rows and once it has
/// grown, with nothing analyzing it.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_read_by_a_field_finds_an_index_once_the_table_has_grown() {
    const READS: usize = 8;
    const OWNERS: usize = 300;
    // As long as an address.
    const OWNER: &str = "0x00000000000000000000000000000000000";
    let client = postgres::live_tests::pinned_client();
    let name = format!("envio_read_plans_{}", std::process::id());
    let position = Entity {
        name: "Position".to_string(),
        clickhouse: None,
        ..clickhouse::live_tests::account_input()
    };
    let schema = clickhouse::live_tests::schema_of(vec![position]);
    let position = schema.entities[0].clone();
    let storage = postgres_only(&client, &name, schema);
    client
        .batch(&format!(
            r#"DROP SCHEMA IF EXISTS "{name}" CASCADE;
               CREATE SCHEMA "{name}";
               CREATE TABLE "{name}"."Position" (
                   "id" text, "owner" text, "amount" numeric, "chain_id" int4,
                   PRIMARY KEY ("id", "chain_id")
               ) PARTITION BY LIST ("chain_id");
               CREATE TABLE "{name}"."Position$1" PARTITION OF "{name}"."Position"
                   FOR VALUES IN (1) WITH (autovacuum_enabled = false);
               CREATE INDEX ON "{name}"."Position" ("owner");"#
        ))
        .await
        .unwrap();
    let read = async |column: &str, values: usize, prefix: &str| {
        let condition = |column: &str, operator, values, is_chain_id| Condition {
            column: column.to_string(),
            operator,
            values,
            kind: ValueKind::Text,
            is_list: false,
            enum_name: None,
            is_chain_id,
        };
        let values = (0..values)
            .map(|value| vec![Some(format!("{prefix}{value}"))])
            .collect();
        let conditions = vec![
            condition("chain_id", Operator::Eq, vec![vec![Some("1".into())]], true),
            condition(column, Operator::In, values, false),
        ];
        let found = storage.load_where(&position, conditions).await;
        found.unwrap().arena.rows()
    };
    let mut found = Vec::new();
    for (from, to) in [(0, 100), (100, 20_000), (20_000, 21_000)] {
        client
            .batch(&format!(
                r#"INSERT INTO "{name}"."Position"
                   SELECT 'id' || n, '{OWNER}' || n, 1, 1 FROM generate_series({from}, {to} - 1) n"#
            ))
            .await
            .unwrap();
        let table = storage.postgres.entity_table(position.index).unwrap();
        table.count_written(to - from);
        for _ in 0..READS {
            // Few owners at a time while there is next to nothing stored.
            let owners = if to == 100 { 3 } else { OWNERS };
            found.push((
                read("owner", owners, OWNER).await,
                read("id", OWNERS, "id").await,
            ));
        }
    }
    // Each statement the connection has, the last prepared last.
    let (rows, _) = client
        .query(
            r#"SELECT name, statement LIKE '%"owner" = ANY%'
               FROM pg_prepared_statements WHERE statement LIKE 'SELECT * FROM %"Position"%'
               ORDER BY prepare_time"#,
            &[],
        )
        .await
        .unwrap();
    let (by_owner, by_id): (Vec<_>, Vec<_>) = rows
        .iter()
        .map(|row| (row.get::<_, String>(0), row.get::<_, bool>(1)))
        .partition(|&(_, is_by_owner)| is_by_owner);
    let last = by_owner.last().unwrap();
    let (rows, _) = client
        .query(
            &format!(r#"EXPLAIN EXECUTE "{}" ('{{owner1,owner2}}')"#, last.0),
            &[],
        )
        .await
        .unwrap();
    let plan: String = rows
        .iter()
        .map(|row| row.get::<_, String>(0) + "\n")
        .collect();
    client
        .batch(&format!(r#"DROP SCHEMA "{name}" CASCADE"#))
        .await
        .unwrap();

    assert_eq!(
        (
            found,
            by_owner.len(),
            by_id.len(),
            // Made for whatever values, and still by the index.
            plan.contains("owner_idx") && plan.contains("ANY ($1)"),
        ),
        (
            [vec![(3, 100); READS], vec![(OWNERS, OWNERS); 2 * READS]].concat(),
            // Another once it has grown, and none for the thousand rows after that.
            2,
            1,
            true
        ),
        "{plan}"
    );
}

/// A run that resumes knows which tables have grown already.
#[tokio::test]
#[ignore = "needs a Postgres server"]
async fn a_resume_takes_the_size_each_table_has() {
    let client = postgres::live_tests::client();
    let name = format!("envio_resumed_sizes_{}", std::process::id());
    let entity = |name: &str| Entity {
        name: name.to_string(),
        history_table: format!("envio_history_{name}"),
        clickhouse: None,
        postgres: true,
        ..clickhouse::live_tests::account_input()
    };
    let schema = clickhouse::live_tests::schema_of(vec![entity("Grown"), entity("Empty")]);
    let started = postgres_only(&client, &name, schema.clone());
    started
        .initialize(clickhouse::live_tests::initialize_input())
        .await
        .unwrap();
    client
        .batch(&format!(
            r#"INSERT INTO "{name}"."Grown" ("id", "owner", "balance")
               SELECT n::text, 'owner', n FROM generate_series(1, 20000) n"#
        ))
        .await
        .unwrap();
    let resumed = postgres_only(&client, &name, schema);
    resumed.resume(&[1]).await.unwrap();
    let has_grown = |storage: &Storage| {
        [0, 1].map(|index| {
            let table = storage.postgres.entity_table(index).unwrap();
            table.size_note().is_some()
        })
    };
    client
        .batch(&format!(r#"DROP SCHEMA "{name}" CASCADE"#))
        .await
        .unwrap();
    assert_eq!(
        (has_grown(&started), has_grown(&resumed)),
        ([false, false], [true, false])
    );
}
