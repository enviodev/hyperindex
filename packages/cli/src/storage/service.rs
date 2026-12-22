//! Every configured store, kept in step. Postgres is the store of record: it
//! holds the indexer's own state and every entity the schema puts there.
//! ClickHouse, when configured, keeps the entities the schema puts there and
//! follows what Postgres commits.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Result, anyhow, bail};

use super::batch::Batch;
use super::effect_cache::{self, CacheEvent, CacheFile, EffectCache};
use super::handoff::{Failure, Gate, Handoff, WriteError};
use super::rows::ResultSet;
use super::schema::{Entity, Schema};
use super::types::{
    Bounds, ChainMeta, DeliveryKey, DeliveryOutcomes, EffectMode, Frontier, ProgressDiff,
    ResumedChain, Sequence, StoredConfig, StoredDelivery,
};
use super::{AddChain, Holding, Initialize, Resume, Resumed, Store};
use crate::entity_filter::Condition;
use crate::storage::clickhouse;
use crate::storage::postgres;
use crate::storage::postgres::indexes::{Coverage, Purpose};

pub(crate) struct Storage {
    pub schema: Arc<Schema>,
    pub postgres: Arc<postgres::storage::Storage>,
    pub clickhouse: Option<Arc<clickhouse::storage::Storage>>,
    /// Used by `initialize` alone: the admin rights it needs may only be
    /// granted while a schema is set up, so a resume never contacts Hasura.
    pub hasura: Option<postgres::hasura::Hasura>,
}

/// One initialize's instance, written to both stores so a ClickHouse database
/// is told apart from one built beside another initialize of the same config.
/// Unique to it with overwhelming odds, which is all telling deployments apart
/// needs.
#[expect(
    clippy::disallowed_methods,
    reason = "the wall clock only makes the instance id unique across deployments"
)]
fn new_instance() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    hasher.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_nanos()),
    );
    hasher.write_u32(std::process::id());
    format!("{:016x}", hasher.finish())
}

impl Storage {
    /// The store an entity is read from: Postgres where it keeps one,
    /// ClickHouse otherwise.
    pub(crate) fn home(&self, entity: &Entity) -> Result<Store> {
        match (entity.postgres, &entity.clickhouse, &self.clickhouse) {
            (true, _, _) => Ok(Store::Postgres),
            (false, Some(_), Some(_)) => Ok(Store::ClickHouse),
            _ => Err(anyhow!(
                "\"{}\" is kept in no configured store",
                entity.name
            )),
        }
    }

    fn clickhouse(&self) -> Result<&Arc<clickhouse::storage::Storage>> {
        self.clickhouse
            .as_ref()
            .ok_or_else(|| anyhow!("No ClickHouse is configured"))
    }

    pub(crate) async fn holding(&self) -> Result<Holding> {
        let built = match &self.clickhouse {
            Some(clickhouse) => clickhouse.instance().await?,
            None => None,
        };
        if !self.postgres.is_initialized().await? {
            // Paired, it is another Postgres's, perhaps still running. An
            // initialize that failed leaves one built but unpaired, and so does
            // an older envio, which paired nothing: only the batches tell its
            // data apart from none.
            let stranded = match (&self.clickhouse, &built) {
                (Some(_), Some(_)) => true,
                (Some(clickhouse), None) => clickhouse.holds_batches().await?,
                (None, _) => false,
            };
            return Ok(if stranded {
                Holding::Stranded
            } else {
                Holding::Nothing
            });
        }
        if self.clickhouse.is_none() {
            return Ok(Holding::Initialized);
        }
        Ok(match (self.postgres.instance().await?, built) {
            (Some(instance), Some(built)) if instance == built => Holding::Initialized,
            (None, _) => Holding::Outdated,
            _ => Holding::Diverged,
        })
    }

    /// Both stores start from nothing. Each is checked before either is
    /// touched, so a refusal leaves both as they were.
    ///
    /// ClickHouse's tables first: what a user writes into them (a `ttl`, an
    /// `orderBy`) only its server checks, and a table it refuses then leaves
    /// Postgres untouched. Its pairing record last, once Postgres committed:
    /// a ClickHouse built for a Postgres that then failed is left unpaired,
    /// which the next start sets up again.
    ///
    /// Hasura, when it is on, has its metadata cleared once both stores pass
    /// their checks, so a start Hasura refuses creates nothing, while one the
    /// stores refuse leaves Hasura serving what it served. It tracks the
    /// schema once both are built.
    pub(crate) async fn initialize(&self, input: Initialize) -> Result<()> {
        let is_empty_schema = self.postgres.check_schema_for_initialize().await?;
        if let Some(clickhouse) = &self.clickhouse {
            clickhouse.check_for_initialize().await?;
        }
        if let Some(hasura) = &self.hasura {
            hasura.clear_metadata().await?;
        }
        if let Some(clickhouse) = &self.clickhouse {
            clickhouse.build(&input).await?;
        }
        let instance = new_instance();
        self.postgres
            .initialize(&input, &instance, is_empty_schema)
            .await?;
        if let Some(clickhouse) = &self.clickhouse {
            clickhouse.seal(&instance).await?;
        }
        if let Some(hasura) = &self.hasura {
            hasura.track(&self.schema).await;
        }
        Ok(())
    }

    pub(crate) async fn add_chain(&self, input: AddChain) -> Result<()> {
        self.postgres.add_chain(&input).await
    }

    /// ClickHouse is left to `take_over_clickhouse`, which every run starts with:
    /// the chains' frontier is back at 0, so it trims all their rows, and does
    /// so on the next start should this one die in between.
    pub(crate) async fn reset_chains(&self, inputs: &[AddChain]) -> Result<()> {
        self.postgres.reset_chains(inputs).await
    }

    pub(crate) async fn read_stored_config(&self) -> Result<StoredConfig> {
        self.postgres.read_stored_config().await
    }

    /// Postgres keeps only the checkpoints anchoring its history, and its
    /// backfill holds what came before them. Other rows carry every batch's
    /// checkpoint: those of `envio_deliveries`, and of ClickHouse with it. A
    /// rollback below every kept checkpoint must not revert the batches
    /// before the reorg threshold, which no chain's progress is rewound to
    /// redo: the rollback only replays what Postgres keeps. So it lands on the
    /// last checkpoint below those Postgres keeps: every chain's under a
    /// shared counter, where one chain's rollback reverts them all. Without
    /// ClickHouse, None when Postgres keeps no checkpoint at all: the rollback
    /// reverts no batch.
    pub(crate) async fn rollback_target_checkpoint(
        &self,
        chain_id: i64,
        block_number: i32,
    ) -> Result<Option<i64>> {
        let target = self
            .postgres
            .rollback_target_checkpoint(chain_id, block_number)
            .await?;
        if target.is_some() {
            return Ok(target);
        }
        let chain_id = match self.schema.sequence {
            Sequence::PerChain => Some(chain_id),
            Sequence::SharedAcrossChains => None,
        };
        let kept_from = self.postgres.lowest_checkpoint(chain_id).await?;
        match &self.clickhouse {
            // No ClickHouse checkpoint below the kept ones: every batch
            // ClickHouse holds is one the rollback replays, so all revert.
            Some(clickhouse) => Ok(Some(
                clickhouse
                    .last_checkpoint_below(chain_id, kept_from)
                    .await?
                    .unwrap_or(0),
            )),
            // Checkpoint ids only grow, so every batch below the first kept
            // checkpoint is at or below the one before it.
            None => Ok(kept_from.map(|kept_from| kept_from - 1)),
        }
    }

    pub(crate) async fn rollback_progress_diff(
        &self,
        bounds: &Bounds,
    ) -> Result<Vec<ProgressDiff>> {
        self.postgres.rollback_progress_diff(bounds).await
    }

    /// What the chains resume from. Only reads, so a resume refused on what it
    /// finds leaves every store as it was.
    pub(crate) async fn resume(&self, chain_ids: &[i64]) -> Result<Resumed> {
        self.postgres.resume(chain_ids).await
    }

    /// Takes ClickHouse back to `committed`, the frontier the resume read for
    /// the chains this process indexes: a batch ClickHouse landed but Postgres
    /// never committed is trimmed away, and writes another process still makes
    /// are fenced off. The run issues checkpoint ids from that frontier, and
    /// ClickHouse must keep every batch Postgres holds, so a frontier another
    /// process moved since the read is refused rather than trimmed below.
    /// Nothing holds other writers off between this check and the trim: it
    /// catches what they did before it, which is when a second indexer started
    /// on the same chains would be found.
    pub(crate) async fn take_over_clickhouse(&self, committed: Frontier) -> Result<()> {
        let Some(clickhouse) = &self.clickhouse else {
            return Ok(());
        };
        let chain_ids = committed.keys().copied().collect::<Vec<_>>();
        let now = self
            .postgres
            .read_chain_progress(&chain_ids)
            .await?
            .into_iter()
            .map(|chain| (chain.id, chain.checkpoint_id))
            .collect::<Frontier>();
        if let Some(chain_id) = committed
            .iter()
            .find(|(chain_id, checkpoint_id)| now.get(chain_id) != Some(checkpoint_id))
            .map(|(chain_id, _)| chain_id)
        {
            bail!(
                "Another process changed chain {chain_id} after this one read where it stands. \
                 Stop the other indexer writing to this database, then start this one again."
            );
        }
        clickhouse.resume(&Resume { committed }).await
    }

    /// Postgres holds the chains' progress of record.
    pub(crate) async fn read_chain_progress(&self, chain_ids: &[i64]) -> Result<Vec<ResumedChain>> {
        self.postgres.read_chain_progress(chain_ids).await
    }

    /// Postgres holds the frontier of record; ClickHouse follows it.
    pub(crate) async fn read_frontier(&self) -> Result<Frontier> {
        self.postgres.read_frontier().await
    }

    /// Deliveries live in Postgres alone: they are the indexer's own state,
    /// which no other store follows.
    pub(crate) async fn register_effects(
        &self,
        effects: &[(String, EffectMode)],
    ) -> Result<Vec<(String, i32)>> {
        self.postgres.register_effects(effects).await
    }

    pub(crate) async fn read_pending_deliveries(
        &self,
        effect_id: i32,
        chain_id: i64,
        after: Option<DeliveryKey>,
        limit: u32,
    ) -> Result<Vec<StoredDelivery>> {
        self.postgres
            .read_pending_deliveries(effect_id, chain_id, after, limit)
            .await
    }

    pub(crate) async fn count_pending_deliveries(
        &self,
        effect_id: i32,
        chain_id: i64,
        after: Option<DeliveryKey>,
        up_to: i64,
    ) -> Result<i64> {
        self.postgres
            .count_pending_deliveries(effect_id, chain_id, after, up_to)
            .await
    }

    pub(crate) async fn record_delivery_outcomes(&self, outcomes: &DeliveryOutcomes) -> Result<()> {
        self.postgres.record_delivery_outcomes(outcomes).await
    }

    pub(crate) async fn set_chain_meta(&self, chains: &[ChainMeta]) -> Result<()> {
        self.postgres.set_chain_meta(chains).await
    }

    pub(crate) async fn finalize_backfill(&self, chain_ids: &[i64], ready_at: f64) -> Result<()> {
        self.postgres.finalize_backfill(chain_ids, ready_at).await
    }

    /// Restores whatever the schema promises and Postgres no longer has. A
    /// failed build is reported, and its queries run unindexed until the next
    /// restart.
    pub(crate) async fn ensure_schema_indexes(&self, chain_ids: &[i64]) {
        self.postgres
            .indexes
            .ensure(self.postgres.schema_indexes(chain_ids), Purpose::Schema)
            .await;
    }

    /// The build a getWhere on `columns` still needs, if any. None when the
    /// catalog already covers them, which is every call but the first, and
    /// every call for an entity Postgres doesn't keep, which builds none.
    pub(crate) fn ensure_query_indexes(
        &self,
        entity: &Entity,
        chain_id: Option<i64>,
        columns: Vec<String>,
    ) -> Option<impl std::future::Future<Output = ()> + Send + 'static> {
        if !entity.postgres {
            return None;
        }
        let definitions = self.postgres.query_indexes(entity, chain_id, columns);
        let indexes = &self.postgres.indexes;
        if indexes.covers_all(&definitions, Coverage::LeadingColumns) {
            return None;
        }
        let indexes = indexes.clone();
        Some(async move { indexes.ensure(definitions, Purpose::Query).await })
    }

    pub(crate) async fn prune_checkpoints(&self, bounds: &Bounds) -> Result<()> {
        self.postgres.prune_checkpoints(bounds).await
    }

    /// ClickHouse keeps every history row: its reads resolve the entities from
    /// them.
    pub(crate) async fn prune_history(&self, entity: &Entity, bounds: &Bounds) -> Result<()> {
        self.postgres.prune_history(entity, bounds).await
    }

    pub(crate) async fn load_where(
        &self,
        entity: &Entity,
        conditions: Vec<Condition>,
    ) -> Result<ResultSet> {
        match self.home(entity)? {
            Store::Postgres => self.postgres.load_where(&entity.name, conditions).await,
            Store::ClickHouse => self.clickhouse()?.load_where(entity, conditions).await,
        }
    }

    pub(crate) async fn load_effect_cache(
        &self,
        table: &str,
        conditions: Vec<Condition>,
    ) -> Result<ResultSet> {
        if EffectCache::from_table_name(table).is_none() {
            bail!("\"{table}\" is neither an entity nor an effect cache.");
        }
        self.postgres.load_where(table, conditions).await
    }

    /// The keys a rollback removes, and the rows it restores.
    pub(crate) async fn rollback_data(
        &self,
        entity: &Entity,
        bounds: &Bounds,
    ) -> Result<(ResultSet, ResultSet)> {
        match self.home(entity)? {
            Store::Postgres => self.postgres.rollback_data(entity, bounds).await,
            Store::ClickHouse => self.clickhouse()?.rollback_data(entity, bounds).await,
        }
    }

    /// Every current row of an entity ClickHouse keeps.
    pub(crate) async fn clickhouse_rows(&self, entity: &Entity) -> Result<ResultSet> {
        self.clickhouse()?.load_where(entity, Vec::new()).await
    }

    /// Every committed history row of an entity ClickHouse keeps.
    pub(crate) async fn clickhouse_history(&self, entity: &Entity) -> Result<ResultSet> {
        self.clickhouse()?.history(entity).await
    }

    /// Uploads the caches saved under `cache_dir` that `wanted` keeps. A
    /// failed upload is reported, and the run goes on without them.
    pub(crate) async fn upload_effect_cache(
        &self,
        cache_dir: &Path,
        wanted: impl Fn(&EffectCache) -> bool,
        report: &(dyn Fn(CacheEvent) + Sync),
    ) -> Result<()> {
        let files = effect_cache::saved(cache_dir)
            .await?
            .into_iter()
            .filter(|(cache, _)| wanted(cache))
            .map(|(cache, path)| CacheFile {
                table: cache.table_name(),
                path: path.to_string_lossy().into_owned(),
            })
            .collect::<Vec<_>>();
        report(if files.is_empty() {
            CacheEvent::NothingSaved
        } else {
            match self.postgres.upload_effect_cache(&files).await {
                Ok(()) => CacheEvent::Uploaded,
                Err(error) => CacheEvent::UploadFailed(error),
            }
        });
        Ok(())
    }

    /// Saves every cache holding an output under `cache_dir`. Never fails: a
    /// dump that doesn't finish is reported and leaves the files it would
    /// replace.
    pub(crate) async fn dump_effect_cache(
        &self,
        cache_dir: &Path,
        report: &(dyn Fn(CacheEvent) + Sync),
    ) {
        let dumped = async {
            let caches = self
                .postgres
                .effect_caches(|_| true)
                .await?
                .into_iter()
                .filter(|stored| stored.rows > 0)
                .collect::<Vec<_>>();
            if caches.is_empty() {
                return Ok(false);
            }
            let dumps = caches
                .iter()
                .map(|stored| CacheFile {
                    table: stored.cache.table_name(),
                    path: stored.cache.file(cache_dir).to_string_lossy().into_owned(),
                })
                .collect::<Vec<_>>();
            report(CacheEvent::Dumping(caches));
            self.postgres.dump_effect_cache(&dumps).await?;
            Ok(true)
        }
        .await;
        match dumped {
            Ok(true) => report(CacheEvent::Dumped),
            Ok(false) => {}
            Err(error) => report(CacheEvent::DumpFailed(error)),
        }
    }

    /// ClickHouse first, and it refuses a database it may not empty before
    /// Postgres is touched. Failing after it, Postgres keeps data ClickHouse
    /// no longer holds, which the next start refuses until a reset finishes.
    pub(crate) async fn reset(&self) -> Result<()> {
        if let Some(clickhouse) = &self.clickhouse {
            clickhouse.reset().await?;
        }
        self.postgres.reset().await
    }

    /// Writes a batch to every store, and says how long each took. ClickHouse
    /// lands its half first and Postgres commits only once it has: a batch
    /// either reaches both, or Postgres never commits it and a restart trims
    /// ClickHouse back. Past Postgres's COMMIT, ClickHouse can still fail to
    /// move its frontier: the batch is reported failed though Postgres holds
    /// it, and only a restart, raising the frontier to what Postgres
    /// committed, makes its rows readable. So with ClickHouse a failed write
    /// is never retried by the process that made it, and comes back `Failed`
    /// even when Postgres alone would call it `Unwritten` or `Uncertain`: ClickHouse may hold
    /// the batch's rows already, and only a resume trims them away.
    ///
    /// Never `Gated`: a store told not to commit is reported as the other
    /// store's failure.
    pub(crate) async fn write_batch(
        &self,
        batch: &Batch,
    ) -> std::result::Result<Vec<(Store, f64)>, WriteError> {
        let Some(clickhouse) = &self.clickhouse else {
            let started = Instant::now();
            return match self.postgres.write_batch(batch, Handoff::default()).await {
                Ok(()) => Ok(vec![(Store::Postgres, started.elapsed().as_secs_f64())]),
                Err(WriteError::Gated) => unreachable!("a write with no gate is never gated"),
                Err(error) => Err(error),
            };
        };
        let (landed, clickhouse_landed) = tokio::sync::oneshot::channel();
        let (committed, postgres_committed) = tokio::sync::oneshot::channel();
        let (postgres_gate, postgres_waited) = waited_on(clickhouse_landed);
        let (clickhouse_gate, clickhouse_waited) = waited_on(postgres_committed);
        let started = Instant::now();
        let own_seconds = |waited: &AtomicU64| {
            started
                .elapsed()
                .saturating_sub(Duration::from_nanos(waited.load(Ordering::Relaxed)))
                .as_secs_f64()
        };
        let clickhouse_write = async {
            clickhouse
                .write_batch(
                    batch,
                    Handoff {
                        landed: Some(landed),
                        commit: Some(clickhouse_gate),
                        committed: None,
                    },
                )
                .await
                .map(|()| own_seconds(&clickhouse_waited))
        };
        let postgres_write = async {
            self.postgres
                .write_batch(
                    batch,
                    Handoff {
                        landed: None,
                        commit: Some(postgres_gate),
                        committed: Some(committed),
                    },
                )
                .await
                .map(|()| own_seconds(&postgres_waited))
        };
        let (clickhouse_outcome, postgres_outcome) = tokio::join!(clickhouse_write, postgres_write);
        use WriteError::{Failed, Gated, Uncertain, Unwritten};
        // A store told not to commit was told so because the other failed,
        // and that failure is the one reported.
        let outcome = match (clickhouse_outcome, postgres_outcome) {
            (
                Err(Failed(on_clickhouse) | Unwritten(on_clickhouse) | Uncertain(on_clickhouse)),
                Err(Failed(on_postgres) | Unwritten(on_postgres) | Uncertain(on_postgres)),
            ) => Err(Failure::new(
                "Both stores failed writing the batch",
                anyhow!(
                    "{}: {}\n{}: {}",
                    on_clickhouse.context,
                    postgres::error::message_of(&on_clickhouse.error),
                    on_postgres.context,
                    postgres::error::message_of(&on_postgres.error)
                ),
            )),
            (Err(Failed(failure) | Unwritten(failure) | Uncertain(failure)), _)
            | (_, Err(Failed(failure) | Unwritten(failure) | Uncertain(failure))) => Err(failure),
            (Err(Gated), _) | (_, Err(Gated)) => Err(Failure::new(
                "Failed writing the batch",
                anyhow!("a store refused its half of the batch"),
            )),
            (Ok(clickhouse_seconds), Ok(postgres_seconds)) => Ok(vec![
                (Store::ClickHouse, clickhouse_seconds),
                (Store::Postgres, postgres_seconds),
            ]),
        };
        outcome.map_err(WriteError::Failed)
    }

    pub(crate) fn close(&self) {
        self.postgres.client.close();
    }
}

/// A gate on the other store's word, and how long a store spent waiting on
/// it: that time is the other store's, not the waiting one's. No word, its
/// sender dropped, is a no.
fn waited_on(word: tokio::sync::oneshot::Receiver<bool>) -> (Gate, Arc<AtomicU64>) {
    let waited = Arc::new(AtomicU64::new(0));
    let gate: Gate = Box::pin({
        let waited = waited.clone();
        async move {
            let started = Instant::now();
            let go = word.await.unwrap_or(false);
            let waited_nanos = u64::try_from(started.elapsed().as_nanos()).unwrap_or(u64::MAX);
            waited.store(waited_nanos, Ordering::Relaxed);
            go
        }
    });
    (gate, waited)
}
