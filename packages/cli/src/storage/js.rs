use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use napi::bindgen_prelude::{ArrayBuffer, BigInt, Buffer, Object, PromiseRaw};
use napi::Env;
use napi_derive::napi;
use serde_json::json;

use super::batch::{Batch, EffectCacheWrite, RollbackWrite};
use super::changes::{self, ChangeSet};
use super::effect_cache::{CacheEvent, Scope, StoredCache};
use super::rows::ResultSet;
use super::schema::{effect_cache_fields, raw_event_fields, Encoding, Field, Schema};
use super::types::{
    Addresses, Bounds, ChainConfig, ChainMeta, Checkpoints, DiffCheckpoint, Frontier, Progress,
    ResumedChain,
};
use super::{AddChain, Holding, Initialize, Store, WriteError};
use crate::config_parsing::system_config::ChainIdMode;
use crate::entity_filter::Condition;
use crate::js_number::{count_to_js, exact_integer};
use crate::logger::{BoundLogger, Level, Logger};
use crate::storage::clickhouse;
use crate::storage::clickhouse::client::{Connection, Tuning};
use crate::storage::columnar::js::StagedLayout;
use crate::storage::columnar::{self, Arena, ColumnKind};
use crate::storage::postgres;
use crate::storage::postgres::client::{self, PgConnectionOptions, SslSetting};
use crate::storage::postgres::error::{message_of, to_napi};
use crate::storage::postgres::indexes::IndexEvent;
use crate::storage::postgres::param::Param;

#[napi(object)]
pub struct PostgresOptions {
    pub host: String,
    pub port: u32,
    pub user: String,
    pub password: String,
    pub database: String,
    /// As `ENVIO_PG_SSL_MODE` spells it.
    pub ssl: String,
    pub max_connections: u32,
    pub application_name: String,
    pub pg_schema: String,
    pub is_hasura_enabled: bool,
    pub isolated: bool,
}

#[napi(object)]
pub struct ClickHouseOptions {
    pub url: String,
    pub username: String,
    pub password: String,
    pub database: String,
    pub replicated: bool,
    pub database_engine: Option<String>,
}

#[napi(object)]
pub struct StorageOptions {
    pub postgres: PostgresOptions,
    pub clickhouse: Option<ClickHouseOptions>,
}

/// One value a staged row carries, and how JavaScript has to encode it.
#[napi(object)]
pub struct StagedField {
    pub name: String,
    pub encoding: Encoding,
    /// What a list's elements are encoded as; the field's own for a scalar.
    pub element: Encoding,
    pub is_nullable: bool,
}

impl From<&Field> for StagedField {
    fn from(field: &Field) -> Self {
        Self {
            name: field.name.clone(),
            encoding: field.encoding(),
            element: field.field_type.encoding(),
            is_nullable: field.is_nullable,
        }
    }
}

#[napi(object)]
pub struct EntityLayout {
    pub name: String,
    /// The store the entity is read from; none when no configured store keeps
    /// it, which only an operation on it reports.
    pub home: Option<Store>,
    /// What a change set stages ahead of each change's checkpoint and whether
    /// it deletes.
    pub fields: Vec<StagedField>,
}

#[napi(object)]
pub struct Layouts {
    /// By entity index.
    pub entities: Vec<EntityLayout>,
    pub raw_events: Vec<StagedField>,
    pub effect_cache: Vec<StagedField>,
}

#[napi(string_enum)]
pub enum StagedTable {
    RawEvents,
    EffectCache,
}

/// A result set laid out in the arena, waiting to be read.
///
/// The rows are not in this object: they are in arena memory, and
/// `lendResult` hands JavaScript the buffers to read them from. Only the shape
/// crosses here.
#[napi(object)]
pub struct QueryResult {
    pub handle: u32,
    pub names: Vec<String>,
    /// One per column, as `rows::ReadKind` ordinals. JavaScript picks the view
    /// to build over each buffer from these.
    pub kinds: Vec<u8>,
    /// What a list column's elements are, and null for a column that is not a
    /// list. A list's own ordinal says nothing about what it holds, and the
    /// element column is read exactly as a top-level one of that kind.
    pub element_kinds: Vec<Option<u8>>,
    pub rows: u32,
}

/// A checkpoint id per chain, as two arrays read side by side.
#[napi(object)]
pub struct FrontierInput {
    pub chain_ids: Vec<i64>,
    pub checkpoint_ids: Vec<BigInt>,
}

#[napi(object)]
pub struct AddressesInput {
    pub chain_ids: Vec<i64>,
    pub addresses: Vec<Buffer>,
    pub contract_ids: Vec<i32>,
    /// Left out for a key.
    pub registration_blocks: Option<Vec<i32>>,
}

#[napi(object)]
pub struct InitializeInput {
    pub chains: Vec<ChainConfig>,
    pub envio_info: String,
    pub contract_names: Vec<String>,
    pub addresses: AddressesInput,
}

#[napi(object)]
pub struct AddChainInput {
    pub chain: ChainConfig,
    pub addresses: AddressesInput,
}

#[napi(object)]
pub struct StoredConfigOutput {
    pub envio_info: Option<String>,
    pub contract_names: Option<Vec<String>>,
    pub chains: Vec<ChainConfig>,
}

#[napi(object)]
pub struct ResumedChainOutput {
    pub id: i64,
    pub start_block: i32,
    pub end_block: Option<i32>,
    pub max_reorg_depth: i32,
    pub first_event_block: Option<i32>,
    /// Unix milliseconds.
    pub ready_at: Option<f64>,
    pub events_processed: f64,
    pub progress_block: i32,
    /// Unix seconds.
    pub progress_block_time: Option<f64>,
    pub source_block: i32,
    pub checkpoint_id: BigInt,
}

#[napi(object)]
pub struct ReorgCheckpointOutput {
    pub id: BigInt,
    pub chain_id: i64,
    pub block_number: i32,
    pub block_hash: String,
}

#[napi(object)]
pub struct ResumedOutput {
    pub chains: Vec<ResumedChainOutput>,
    pub addresses: QueryResult,
    pub reorg_checkpoints: Vec<ReorgCheckpointOutput>,
    pub caches: Vec<StoredEffectCache>,
}

fn resumed_chain_output(chain: ResumedChain) -> ResumedChainOutput {
    ResumedChainOutput {
        id: chain.id,
        start_block: chain.start_block,
        end_block: chain.end_block,
        max_reorg_depth: chain.max_reorg_depth,
        first_event_block: chain.first_event_block,
        ready_at: chain.ready_at,
        events_processed: chain.events_processed,
        progress_block: chain.progress_block,
        progress_block_time: chain.progress_block_time,
        source_block: chain.source_block,
        checkpoint_id: BigInt::from(chain.checkpoint_id),
    }
}

fn stored_effect_cache(stored: StoredCache) -> StoredEffectCache {
    StoredEffectCache {
        table_name: stored.cache.table_name(),
        chain_id: match stored.cache.scope {
            Scope::CrossChain => None,
            Scope::Chain(chain_id) => Some(chain_id as f64),
        },
        effect_name: stored.cache.effect_name,
        rows: stored.rows,
    }
}

#[napi(object)]
pub struct ProgressDiffOutput {
    pub chain_id: i64,
    pub events_processed: String,
    pub progress_block: i32,
}

#[napi(object)]
pub struct RollbackDataOutput {
    pub removed: QueryResult,
    pub restored: QueryResult,
}

#[napi(object)]
pub struct StoredEffectCache {
    pub effect_name: String,
    /// The chain whose cache it is, for a per-chain one.
    pub chain_id: Option<f64>,
    pub table_name: String,
    pub rows: i32,
}

/// One entity's changes within one chain scope, staged.
#[napi(object)]
pub struct ChangesInput {
    pub entity: u32,
    /// The scope's chain, for a per-chain entity.
    pub chain_id: Option<i64>,
    pub keeps_history: bool,
    pub changes: u32,
}

/// EXPERIMENT: one entity's changes within one chain scope from one processed
/// batch, staged for the entity store.
#[napi(object)]
pub struct PendInput {
    pub entity: u32,
    pub chain_id: Option<i64>,
    pub changes: u32,
}

/// EXPERIMENT: one entity's changes within one chain scope that the entity
/// store holds, from the stages that wrote them, oldest first.
#[napi(object)]
pub struct PendingChangesInput {
    pub entity: u32,
    pub chain_id: Option<i64>,
    pub keeps_history: bool,
    pub stages: Vec<u32>,
}

#[napi(object)]
pub struct DiffCheckpointInput {
    pub chain_id: i64,
    pub checkpoint_id: BigInt,
    pub block_number: i32,
}

#[napi(object)]
pub struct RollbackWriteInput {
    pub bounds: FrontierInput,
    pub progress: Vec<Progress>,
    pub removed_addresses: AddressesInput,
    pub diff_checkpoints: Vec<DiffCheckpointInput>,
}

#[napi(object)]
pub struct CheckpointsInput {
    pub ids: Vec<BigInt>,
    pub chain_ids: Vec<i64>,
    pub block_numbers: Vec<i32>,
    pub block_hashes: Vec<Option<String>>,
    pub events_processed: Vec<f64>,
    pub keeps_history: Vec<bool>,
}

#[napi(object)]
pub struct EffectCacheWriteInput {
    pub table: String,
    pub create: bool,
    pub rows: u32,
}

#[napi(object)]
pub struct BatchInput {
    pub rollback: Option<RollbackWriteInput>,
    pub progress: Vec<Progress>,
    pub raw_events: Option<u32>,
    pub changes: Vec<ChangesInput>,
    pub pending_changes: Option<Vec<PendingChangesInput>>,
    pub chain_meta: Vec<ChainMeta>,
    pub addresses: AddressesInput,
    pub frontier: FrontierInput,
    pub checkpoints: CheckpointsInput,
    pub effect_caches: Vec<EffectCacheWriteInput>,
}

#[napi(object)]
pub struct WriteTiming {
    pub store: Store,
    pub seconds: f64,
}

#[napi(object)]
pub struct WriteOutcome {
    pub timings: Vec<WriteTiming>,
    /// Set, with no timings, when the connection went before anything of the
    /// batch committed: what failed, for the caller to log before writing the
    /// same batch again.
    pub unwritten: Option<String>,
    /// Set, with no timings, when the connection went while the COMMIT was on
    /// its way: what failed. Whether the batch landed is for `readFrontier` to
    /// say once the database answers.
    pub uncertain: Option<String>,
}

#[napi(object)]
pub struct FrontierRead {
    pub chain_ids: Vec<i64>,
    pub checkpoint_ids: Vec<BigInt>,
}

#[napi(js_name = "Storage")]
pub struct JsStorage {
    inner: super::Storage,
    logger: BoundLogger,
    /// Result sets handed out but not yet read and released. An entry lives
    /// only between the call that returned it and `releaseResult`.
    results: Mutex<HashMap<u32, Arena>>,
    /// Batches lent to JavaScript to fill, and then waiting to be written.
    staged: columnar::js::Stages,
    next_handle: AtomicU32,
    /// EXPERIMENT: what each stage the entity store holds ahead of Postgres
    /// changed, by entity index, until a write settles it.
    pending: Mutex<BTreeMap<u32, Vec<(u32, ChangeSet)>>>,
}

#[napi]
impl JsStorage {
    /// The storage of the entities `configJson` — the config the CLI wrote —
    /// declares, or of none. Logs what Postgres's indexes are doing and what
    /// ClickHouse retried through `logger`, with `boundFieldsJson` as the
    /// JavaScript logger binds them.
    #[napi(factory)]
    pub fn create(
        options: StorageOptions,
        config_json: Option<String>,
        logger: &Logger,
        bound_fields_json: Vec<String>,
    ) -> napi::Result<Self> {
        let logger = logger.bind(bound_fields_json);
        let schema = Arc::new(match config_json {
            Some(json) => Schema::from_config_json(&json).map_err(to_napi)?,
            None => Schema::empty(ChainIdMode::Int32),
        });
        let pg = options.postgres;
        let port = u16::try_from(pg.port)
            .map_err(|_| napi::Error::from_reason(format!("`{}` is not a port", pg.port)))?;
        let client = client::PgClient::connect(PgConnectionOptions {
            host: pg.host,
            port,
            user: pg.user.clone(),
            password: pg.password,
            database: pg.database,
            ssl: SslSetting::parse(&pg.ssl).map_err(to_napi)?,
            max_connections: pg.max_connections as usize,
            application_name: Some(pg.application_name),
            extra_ca_file: crate::env::var_os("NODE_EXTRA_CA_CERTS").map(Into::into),
            connect_timeout: std::time::Duration::from_secs(30),
            keepalive: client::Keepalive::default(),
        })
        .map_err(to_napi)?;
        let postgres = Arc::new(
            postgres::storage::Storage::new(
                client,
                postgres::storage::Settings {
                    pg_schema: pg.pg_schema.clone(),
                    pg_user: pg.user,
                    numeric_array_as_text: pg.is_hasura_enabled,
                    isolated: pg.isolated,
                },
                schema.clone(),
                Arc::new({
                    let logger = logger.clone();
                    move |event: IndexEvent| event.log(&logger, &pg.pg_schema)
                }),
            )
            .map_err(to_napi)?,
        );
        let clickhouse = options
            .clickhouse
            .map(|options| -> napi::Result<_> {
                Ok(Arc::new(
                    clickhouse::storage::Storage::new(
                        Connection {
                            url: options.url,
                            username: options.username,
                            password: options.password,
                            database: options.database,
                        },
                        Tuning::default(),
                        Arc::new({
                            let logger = logger.clone();
                            move |message: &str| {
                                logger.log(Level::WARN, message, &json!({"storage": "clickhouse"}));
                            }
                        }),
                        clickhouse::storage::Settings {
                            replicated: options.replicated,
                            database_engine: options.database_engine,
                        },
                        schema.clone(),
                    )
                    .map_err(to_napi)?,
                ))
            })
            .transpose()?;
        Ok(Self {
            logger,
            inner: super::Storage {
                schema,
                postgres,
                clickhouse,
            },
            results: Mutex::new(HashMap::new()),
            staged: Default::default(),
            next_handle: AtomicU32::new(0),
            pending: Mutex::new(BTreeMap::new()),
        })
    }

    /// How every batch JavaScript stages is laid out.
    #[napi]
    pub fn layouts(&self) -> Layouts {
        Layouts {
            entities: self
                .inner
                .schema
                .entities
                .iter()
                .map(|entity| EntityLayout {
                    name: entity.name.clone(),
                    home: self.inner.home(entity).ok(),
                    fields: entity.fields.iter().map(StagedField::from).collect(),
                })
                .collect(),
            raw_events: raw_event_fields().iter().map(StagedField::from).collect(),
            effect_cache: effect_cache_fields()
                .iter()
                .map(StagedField::from)
                .collect(),
        }
    }

    /// Lays out an entity's change set and lends JavaScript the memory to fill
    /// it in. Nothing may await between here and `commitStage` — see the phase
    /// rules in `columnar`.
    #[napi]
    pub fn begin_changes<'env>(
        &self,
        env: &'env Env,
        entity: u32,
        rows: u32,
    ) -> napi::Result<Object<'env>> {
        let (names, kinds) = changes::layout(self.inner.schema.entity(entity).map_err(to_napi)?);
        self.begin(env, rows, &kinds, names, StagedLayout::Changes(entity))
    }

    #[napi]
    pub fn begin_rows<'env>(
        &self,
        env: &'env Env,
        table: StagedTable,
        rows: u32,
    ) -> napi::Result<Object<'env>> {
        let (fields, layout) = match table {
            StagedTable::RawEvents => (raw_event_fields(), StagedLayout::RawEvents),
            StagedTable::EffectCache => (effect_cache_fields(), StagedLayout::EffectCache),
        };
        let (names, kinds): (Vec<String>, Vec<ColumnKind>) = fields
            .iter()
            .map(|field| (field.name.clone(), field.encoding().kind()))
            .unzip();
        self.begin(env, rows, &kinds, names, layout)
    }

    #[napi]
    pub fn grow_stage<'env>(
        &self,
        env: &'env Env,
        handle: u32,
        column: u32,
        needed: u32,
        stale: ArrayBuffer,
    ) -> napi::Result<ArrayBuffer<'env>> {
        self.staged.grow(env, handle, column, needed, stale)
    }

    #[napi]
    pub fn commit_stage(&self, handle: u32, buffers: Vec<ArrayBuffer>) -> napi::Result<()> {
        self.staged.commit(handle, buffers)
    }

    /// Gives up on a batch. Whatever sent the caller here is the error worth
    /// reading, so a batch that cannot be handed back is abandoned rather than
    /// reported over the top of it.
    #[napi]
    pub fn abort_stage(&self, handle: u32, buffers: Vec<ArrayBuffer>) {
        let _ = self.staged.abort(handle, buffers);
    }

    /// Frees batches staged for a write the addon never took: one whose next
    /// table failed to stage, or one `writeBatch` refused before reading.
    #[napi]
    pub fn discard_staged(&self, handles: Vec<u32>) {
        for handle in handles {
            let _ = self.staged.take_sealed(handle);
        }
    }

    /// EXPERIMENT: whether the entity store keeps the entity, so its changes
    /// go to `pendBatch` rather than stay in JavaScript.
    #[napi]
    pub fn entity_store_keeps(&self, entity: u32) -> bool {
        self.inner
            .postgres
            .entity_store()
            .is_some_and(|store| store.keeps(entity as usize))
    }

    /// EXPERIMENT: hands a processed batch's changes to the entity store,
    /// which answers loads from them at once and holds them until a write
    /// takes them by the returned stage.
    #[napi]
    pub fn pend_batch(&self, changes: Vec<PendInput>) -> napi::Result<u32> {
        let mut problems = Vec::new();
        let change_sets = changes
            .into_iter()
            .filter_map(|input| {
                let rows = self.arena(input.changes, &mut problems)?;
                let entity = self
                    .entity(input.entity)
                    .map_err(|error| problems.push(error))
                    .ok()?;
                ChangeSet::new(entity, input.chain_id, false, rows)
                    .map(|changes| (input.entity, changes))
                    .map_err(|error| problems.push(to_napi(error)))
                    .ok()
            })
            .collect::<Vec<_>>();
        if let Some(problem) = problems.into_iter().next() {
            return Err(problem);
        }
        let store = self.inner.postgres.entity_store().ok_or_else(|| {
            napi::Error::from_reason("The entity store is off, so there is nothing to pend to")
        })?;
        let stage = store
            .pend(
                change_sets
                    .iter()
                    .map(|(entity, changes)| (*entity as usize, changes)),
            )
            .map_err(to_napi)?;
        self.pending.lock().unwrap().insert(stage, change_sets);
        Ok(stage)
    }

    /// EXPERIMENT: Postgres holds every stage up to `stage`.
    #[napi]
    pub fn settle_pending(&self, stage: u32) {
        let mut pending = self.pending.lock().unwrap();
        let kept = pending.split_off(&(stage + 1));
        *pending = kept;
        drop(pending);
        if let Some(store) = self.inner.postgres.entity_store() {
            store.settle(stage);
            if let Ok(path) = std::env::var("ENVIO_EXPERIMENT_ENTITY_STORE_STATS") {
                let _ = std::fs::write(path, store.stats());
            }
        }
    }

    /// EXPERIMENT: whether the entity store is on, which
    /// `ENVIO_EXPERIMENT_ENTITY_STORE` decides.
    #[napi]
    pub fn has_entity_store(&self) -> bool {
        self.inner.postgres.entity_store().is_some()
    }

    /// EXPERIMENT: whether the changes the entity store holds that no write
    /// has settled reach `ENVIO_EXPERIMENT_PENDING_BYTES` (256 MiB unless
    /// set), for processing to wait on a write.
    #[napi]
    pub fn is_pending_full(&self) -> bool {
        let budget = std::env::var("ENVIO_EXPERIMENT_PENDING_BYTES")
            .ok()
            .and_then(|bytes| bytes.parse().ok())
            .unwrap_or(256 * 1024 * 1024usize);
        self.pending
            .lock()
            .unwrap()
            .values()
            .flatten()
            .map(|(_, changes)| changes.rows.allocated_bytes())
            .sum::<usize>()
            >= budget
    }

    /// Any statement at all against Postgres, for tests to set a database up
    /// and read it back. The indexer itself only ever calls the operations
    /// below.
    #[napi]
    pub async fn query_for_tests(
        &self,
        sql: String,
        params: Vec<Option<String>>,
    ) -> napi::Result<QueryResult> {
        let params = params
            .into_iter()
            .map(|param| param.map_or(Param::Null, Param::Text))
            .collect::<Vec<_>>();
        let (rows, columns) = self
            .inner
            .postgres
            .client
            .query(&sql, &params)
            .await
            .map_err(to_napi)?;
        Ok(self.hold(postgres::rows::into_result(&rows, &columns).map_err(to_napi)?))
    }

    /// Every committed history row of an entity ClickHouse keeps, for tests to
    /// read back.
    #[napi]
    pub async fn history_for_tests(&self, entity: u32) -> napi::Result<QueryResult> {
        let entity = self.entity(entity)?;
        let result = self
            .inner
            .clickhouse_history(&entity)
            .await
            .map_err(to_napi)?;
        Ok(self.hold(result))
    }

    /// Every current row of an entity's ClickHouse copy, wherever it is read
    /// from, for tests to hold it to Postgres's.
    #[napi]
    pub async fn clickhouse_rows_for_tests(&self, entity: u32) -> napi::Result<QueryResult> {
        let entity = self.entity(entity)?;
        let result = self.inner.clickhouse_rows(&entity).await.map_err(to_napi)?;
        Ok(self.hold(result))
    }

    #[napi]
    pub async fn load_where(
        &self,
        entity: u32,
        conditions: Vec<Condition>,
    ) -> napi::Result<QueryResult> {
        let entity = self.entity(entity)?;
        let result = self
            .inner
            .load_where(&entity, conditions)
            .await
            .map_err(to_napi)?;
        Ok(self.hold(result))
    }

    #[napi]
    pub async fn load_effect_cache(
        &self,
        table: String,
        conditions: Vec<Condition>,
    ) -> napi::Result<QueryResult> {
        let result = self
            .inner
            .load_effect_cache(&table, conditions)
            .await
            .map_err(to_napi)?;
        Ok(self.hold(result))
    }

    /// The buffers a result's columns live in. They stay valid until
    /// `releaseResult` takes them back, and reading through one after that is
    /// what detaching prevents.
    #[napi]
    pub fn lend_result<'env>(
        &self,
        env: &'env Env,
        handle: u32,
    ) -> napi::Result<Vec<ArrayBuffer<'env>>> {
        let mut results = self.results.lock().unwrap();
        let arena = results
            .get_mut(&handle)
            .ok_or_else(|| napi::Error::from_reason(format!("Unknown result {handle}")))?;
        let lent = columnar::js::lend_for_reading(env, arena);
        if lent.is_err() {
            drop_unless_lent(&mut results, handle);
        }
        lent
    }

    /// Detaches a result's buffers and frees it. A result that cannot hand them
    /// all back still has a JavaScript view into its memory, so that memory is
    /// abandoned rather than freed.
    #[napi]
    pub fn release_result(&self, handle: u32, buffers: Vec<ArrayBuffer>) -> napi::Result<()> {
        let mut results = self.results.lock().unwrap();
        let Some(arena) = results.get_mut(&handle) else {
            return Ok(());
        };
        match columnar::js::detach_all(arena, buffers) {
            Ok(()) => {
                results.remove(&handle);
                Ok(())
            }
            Err(failed) => {
                std::mem::forget(results.remove(&handle));
                Err(failed)
            }
        }
    }

    #[napi]
    pub async fn holding(&self) -> napi::Result<Holding> {
        self.inner.holding().await.map_err(to_napi)
    }

    #[napi]
    pub async fn initialize(&self, input: InitializeInput) -> napi::Result<()> {
        let input = Initialize {
            chains: input.chains,
            envio_info: input.envio_info,
            contract_names: input.contract_names,
            addresses: addresses(input.addresses)?,
        };
        self.inner.initialize(input).await.map_err(to_napi)
    }

    #[napi]
    pub async fn add_chain(&self, input: AddChainInput) -> napi::Result<()> {
        let input = AddChain {
            chain: input.chain,
            addresses: addresses(input.addresses)?,
        };
        self.inner.add_chain(input).await.map_err(to_napi)
    }

    #[napi]
    pub async fn read_stored_config(&self) -> napi::Result<StoredConfigOutput> {
        let stored = self.inner.read_stored_config().await.map_err(to_napi)?;
        Ok(StoredConfigOutput {
            envio_info: stored.envio_info,
            contract_names: stored.contract_names,
            chains: stored.chains,
        })
    }

    /// Resumes the chains this process indexes.
    #[napi]
    pub async fn resume(&self, chain_ids: Vec<i64>) -> napi::Result<ResumedOutput> {
        let resumed = self.inner.resume(&chain_ids).await.map_err(to_napi)?;
        Ok(ResumedOutput {
            chains: resumed
                .chains
                .into_iter()
                .map(resumed_chain_output)
                .collect(),
            addresses: self.hold(resumed.addresses),
            reorg_checkpoints: resumed
                .reorg_checkpoints
                .into_iter()
                .map(|checkpoint| ReorgCheckpointOutput {
                    id: BigInt::from(checkpoint.id),
                    chain_id: checkpoint.chain_id,
                    block_number: checkpoint.block_number,
                    block_hash: checkpoint.block_hash,
                })
                .collect(),
            caches: resumed
                .caches
                .into_iter()
                .map(stored_effect_cache)
                .collect(),
        })
    }

    #[napi]
    pub async fn take_over_clickhouse(&self, committed: FrontierInput) -> napi::Result<()> {
        let committed = frontier("committed frontier", committed)?;
        self.inner
            .take_over_clickhouse(committed)
            .await
            .map_err(to_napi)
    }

    #[napi]
    pub async fn read_chain_progress(
        &self,
        chain_ids: Vec<i64>,
    ) -> napi::Result<Vec<ResumedChainOutput>> {
        let chains = self
            .inner
            .read_chain_progress(&chain_ids)
            .await
            .map_err(to_napi)?;
        Ok(chains.into_iter().map(resumed_chain_output).collect())
    }

    #[napi]
    pub async fn read_frontier(&self) -> napi::Result<FrontierRead> {
        let frontier = self.inner.read_frontier().await.map_err(to_napi)?;
        Ok(FrontierRead {
            chain_ids: frontier.keys().copied().collect(),
            checkpoint_ids: frontier.values().map(|&id| BigInt::from(id)).collect(),
        })
    }

    #[napi]
    pub async fn set_chain_meta(&self, chains: Vec<ChainMeta>) -> napi::Result<()> {
        self.inner.set_chain_meta(&chains).await.map_err(to_napi)
    }

    /// Builds every index the schema promises for the chains, then stamps
    /// them ready at `readyAt`, in unix milliseconds.
    #[napi]
    pub async fn finalize_backfill(&self, chain_ids: Vec<i64>, ready_at: f64) -> napi::Result<()> {
        self.inner
            .finalize_backfill(&chain_ids, ready_at)
            .await
            .map_err(to_napi)
    }

    /// Restores whatever the schema promises and Postgres no longer has. Never
    /// rejects: a failed build is reported, and its queries run unindexed
    /// until the next restart.
    #[napi]
    pub async fn ensure_schema_indexes(&self, chain_ids: Vec<i64>) {
        self.inner.ensure_schema_indexes(&chain_ids).await
    }

    /// The single-column indexes a getWhere on `columns` wants. Null when the
    /// catalog already covers them, which is every call but the first: this
    /// runs on every batched load, so it answers without leaving the thread.
    /// Never rejects: a failed build is reported, and the query runs without
    /// it.
    #[napi]
    pub fn ensure_query_indexes<'env>(
        &self,
        env: &'env Env,
        entity: u32,
        chain_id: Option<i64>,
        columns: Vec<String>,
    ) -> napi::Result<Option<PromiseRaw<'env, ()>>> {
        let entity = self.entity(entity)?;
        match self.inner.ensure_query_indexes(&entity, chain_id, columns) {
            None => Ok(None),
            Some(building) => env
                .spawn_future(async move {
                    building.await;
                    Ok(())
                })
                .map(Some),
        }
    }

    #[napi]
    pub async fn prune_checkpoints(&self, bounds: FrontierInput) -> napi::Result<()> {
        let bounds = self.bounds(bounds)?;
        self.inner.prune_checkpoints(&bounds).await.map_err(to_napi)
    }

    #[napi]
    pub async fn prune_history(&self, entity: u32, bounds: FrontierInput) -> napi::Result<()> {
        let entity = self.entity(entity)?;
        let bounds = self.bounds(bounds)?;
        self.inner
            .prune_history(&entity, &bounds)
            .await
            .map_err(to_napi)
    }

    #[napi]
    pub async fn rollback_target_checkpoint(
        &self,
        chain_id: i64,
        block_number: i32,
    ) -> napi::Result<Option<BigInt>> {
        Ok(self
            .inner
            .rollback_target_checkpoint(chain_id, block_number)
            .await
            .map_err(to_napi)?
            .map(BigInt::from))
    }

    #[napi]
    pub async fn rollback_progress_diff(
        &self,
        bounds: FrontierInput,
    ) -> napi::Result<Vec<ProgressDiffOutput>> {
        let bounds = self.bounds(bounds)?;
        Ok(self
            .inner
            .rollback_progress_diff(&bounds)
            .await
            .map_err(to_napi)?
            .into_iter()
            .map(|diff| ProgressDiffOutput {
                chain_id: diff.chain_id,
                events_processed: diff.events_processed.to_string(),
                progress_block: diff.progress_block,
            })
            .collect())
    }

    #[napi]
    pub async fn rollback_data(
        &self,
        entity: u32,
        bounds: FrontierInput,
    ) -> napi::Result<RollbackDataOutput> {
        let entity = self.entity(entity)?;
        let bounds = self.bounds(bounds)?;
        let (removed, restored) = self
            .inner
            .rollback_data(&entity, &bounds)
            .await
            .map_err(to_napi)?;
        Ok(RollbackDataOutput {
            removed: self.hold(removed),
            restored: self.hold(restored),
        })
    }

    /// Uploads the caches saved under `cacheDir`, then returns those serving
    /// the chains.
    #[napi]
    pub async fn upload_effect_cache(
        &self,
        cache_dir: String,
        chain_ids: Vec<i64>,
    ) -> napi::Result<Vec<StoredEffectCache>> {
        let cache_dir = PathBuf::from(cache_dir);
        let report = |event: CacheEvent| event.log(&self.logger, &cache_dir);
        let stored = self
            .inner
            .upload_effect_cache(&cache_dir, &chain_ids, &report)
            .await
            .map_err(to_napi)?;
        Ok(stored.into_iter().map(stored_effect_cache).collect())
    }

    /// Never rejects: a dump that doesn't finish is logged.
    #[napi]
    pub async fn dump_effect_cache(&self, cache_dir: String) {
        let cache_dir = PathBuf::from(cache_dir);
        let report = |event: CacheEvent| event.log(&self.logger, &cache_dir);
        self.inner.dump_effect_cache(&cache_dir, &report).await
    }

    #[napi]
    pub async fn reset(&self) -> napi::Result<()> {
        self.inner.reset().await.map_err(to_napi)
    }

    /// Writes a batch to every store, answering how long each one took. A
    /// failed write rejects with what it was doing as the message, and the
    /// store's own error as the `cause`; one the connection cut off resolves
    /// as `unwritten` or `uncertain` instead.
    #[napi]
    pub async fn write_batch(&self, batch: BatchInput) -> napi::Result<WriteOutcome> {
        let batch = self.to_batch(batch)?;
        let describe = |failure: &super::Failure| {
            format!("{}: {}", failure.context, message_of(&failure.error))
        };
        match self.inner.write_batch(batch).await {
            Ok(timings) => Ok(WriteOutcome {
                timings: timings
                    .into_iter()
                    .map(|(store, seconds)| WriteTiming { store, seconds })
                    .collect(),
                unwritten: None,
                uncertain: None,
            }),
            Err(WriteError::Unwritten(failure)) => Ok(WriteOutcome {
                timings: Vec::new(),
                unwritten: Some(describe(&failure)),
                uncertain: None,
            }),
            Err(WriteError::Uncertain(failure)) => Ok(WriteOutcome {
                timings: Vec::new(),
                unwritten: None,
                uncertain: Some(describe(&failure)),
            }),
            Err(WriteError::Failed(failure)) => {
                let mut failed = napi::Error::from_reason(failure.context);
                failed.set_cause(to_napi(failure.error));
                Err(failed)
            }
            Err(WriteError::Gated) => unreachable!("the storage reports a gated store as failed"),
        }
    }

    #[napi]
    pub async fn close(&self) {
        self.inner.close();
    }
}

impl JsStorage {
    fn begin<'env>(
        &self,
        env: &'env Env,
        rows: u32,
        kinds: &[ColumnKind],
        names: Vec<String>,
        layout: StagedLayout,
    ) -> napi::Result<Object<'env>> {
        let handle = self.next_handle.fetch_add(1, Ordering::Relaxed);
        self.staged.begin(env, handle, rows, kinds, names, layout)
    }

    fn entity(&self, index: u32) -> napi::Result<Arc<super::schema::Entity>> {
        self.inner.schema.entity(index).cloned().map_err(to_napi)
    }

    fn hold(&self, result: ResultSet) -> QueryResult {
        let ResultSet { columns, arena } = result;
        let result = QueryResult {
            handle: self.next_handle.fetch_add(1, Ordering::Relaxed),
            names: columns.iter().map(|column| column.name.clone()).collect(),
            kinds: columns.iter().map(|column| column.kind as u8).collect(),
            element_kinds: columns
                .iter()
                .map(|column| column.element.map(|kind| kind as u8))
                .collect(),
            rows: count_to_js(arena.rows()),
        };
        self.results.lock().unwrap().insert(result.handle, arena);
        result
    }

    fn bounds(&self, bounds: FrontierInput) -> napi::Result<Bounds> {
        Ok(Bounds {
            sequence: self.inner.schema.sequence,
            frontier: frontier("bound", bounds)?,
        })
    }

    fn arena(&self, handle: u32, problems: &mut Vec<napi::Error>) -> Option<Arena> {
        match self.staged.take_sealed(handle) {
            Ok(staged) => Some(staged.arena),
            Err(error) => {
                problems.push(error);
                None
            }
        }
    }

    /// EXPERIMENT: one entity's pending changes in one chain scope across the
    /// stages a write takes, joined in stage order. They stay registered until
    /// the write settles, so a write that has to run again finds them.
    fn pending_change_set(&self, input: PendingChangesInput) -> napi::Result<ChangeSet> {
        let entity = self.entity(input.entity)?;
        let pending = self.pending.lock().unwrap();
        let mut parts = Vec::new();
        for stage in &input.stages {
            let Some(changes) = pending.get(stage) else {
                return Err(napi::Error::from_reason(format!(
                    "The entity store holds no stage {stage} to write"
                )));
            };
            parts.extend(
                changes
                    .iter()
                    .filter(|(index, changes)| {
                        *index == input.entity && changes.chain_id == input.chain_id
                    })
                    .map(|(_, changes)| &changes.rows),
            );
        }
        let rows = Arena::concat(&parts).map_err(to_napi)?;
        drop(pending);
        ChangeSet::new(entity, input.chain_id, input.keeps_history, rows).map_err(to_napi)
    }

    /// Takes every batch a write names out of the registry before anything
    /// can fail, so a write refused here frees them rather than leaving them
    /// for a `discardStaged` nobody makes.
    fn to_batch(&self, batch: BatchInput) -> napi::Result<Batch> {
        let mut problems = Vec::new();
        let raw_events = batch
            .raw_events
            .and_then(|handle| self.arena(handle, &mut problems));
        let changes = batch
            .changes
            .into_iter()
            .filter_map(|input| {
                let rows = self.arena(input.changes, &mut problems)?;
                let entity = self
                    .entity(input.entity)
                    .map_err(|error| problems.push(error))
                    .ok()?;
                ChangeSet::new(entity, input.chain_id, input.keeps_history, rows)
                    .map(Arc::new)
                    .map_err(|error| problems.push(to_napi(error)))
                    .ok()
            })
            .collect::<Vec<_>>();
        let mut changes = changes;
        for input in batch.pending_changes.into_iter().flatten() {
            match self.pending_change_set(input) {
                Ok(joined) => changes.push(Arc::new(joined)),
                Err(error) => problems.push(error),
            }
        }
        let effect_caches = batch
            .effect_caches
            .into_iter()
            .filter_map(|write| {
                Some(EffectCacheWrite {
                    rows: self.arena(write.rows, &mut problems)?,
                    table: write.table,
                    create: write.create,
                })
            })
            .collect();
        if let Some(problem) = problems.into_iter().next() {
            return Err(problem);
        }
        let rollback = batch
            .rollback
            .map(|rollback| -> napi::Result<RollbackWrite> {
                Ok(RollbackWrite {
                    bounds: self.bounds(rollback.bounds)?,
                    progress: rollback.progress,
                    removed_addresses: addresses(rollback.removed_addresses)?,
                    diff_checkpoints: rollback
                        .diff_checkpoints
                        .into_iter()
                        .map(|diff| {
                            Ok(DiffCheckpoint {
                                chain_id: diff.chain_id,
                                checkpoint_id: checkpoint_id(&diff.checkpoint_id)?,
                                block_number: diff.block_number,
                            })
                        })
                        .collect::<napi::Result<_>>()?,
                })
            })
            .transpose()?;
        let checkpoints = &batch.checkpoints;
        same_length(
            "checkpoint",
            &[
                checkpoints.ids.len(),
                checkpoints.chain_ids.len(),
                checkpoints.block_numbers.len(),
                checkpoints.block_hashes.len(),
                checkpoints.events_processed.len(),
                checkpoints.keeps_history.len(),
            ],
        )?;
        Ok(Batch {
            rollback,
            progress: batch.progress,
            raw_events,
            changes,
            chain_meta: batch.chain_meta,
            addresses: addresses(batch.addresses)?,
            frontier: frontier("frontier", batch.frontier)?,
            checkpoints: Checkpoints {
                ids: checkpoint_ids(batch.checkpoints.ids)?,
                chain_ids: batch.checkpoints.chain_ids,
                block_numbers: batch.checkpoints.block_numbers,
                block_hashes: batch.checkpoints.block_hashes,
                events_processed: batch
                    .checkpoints
                    .events_processed
                    .into_iter()
                    .map(|count| {
                        exact_integer(count).ok_or_else(|| {
                            napi::Error::from_reason(format!(
                                "A checkpoint's events processed count {count} is not a whole \
                                 number below 2^53."
                            ))
                        })
                    })
                    .collect::<napi::Result<_>>()?,
                keeps_history: batch.checkpoints.keeps_history,
            },
            effect_caches,
        })
    }
}

/// Rows cross as one list per column, which every store reads by index
/// together: lists of different lengths are refused here rather than read past.
fn same_length(rows: &str, lengths: &[usize]) -> napi::Result<()> {
    if lengths.windows(2).all(|pair| pair[0] == pair[1]) {
        Ok(())
    } else {
        Err(napi::Error::from_reason(format!(
            "Internal error: the {rows} columns have different lengths, {lengths:?}"
        )))
    }
}

fn checkpoint_id(id: &BigInt) -> napi::Result<i64> {
    match id.get_i64() {
        (id, true) => Ok(id),
        (_, false) => Err(napi::Error::from_reason(
            "A checkpoint id is out of the 64-bit range",
        )),
    }
}

fn checkpoint_ids(ids: Vec<BigInt>) -> napi::Result<Vec<i64>> {
    ids.iter().map(checkpoint_id).collect()
}

fn frontier(rows: &str, input: FrontierInput) -> napi::Result<Frontier> {
    same_length(rows, &[input.chain_ids.len(), input.checkpoint_ids.len()])?;
    let chains = input.chain_ids.len();
    let frontier = input
        .chain_ids
        .into_iter()
        .zip(checkpoint_ids(input.checkpoint_ids)?)
        .collect::<Frontier>();
    if frontier.len() != chains {
        return Err(napi::Error::from_reason(format!(
            "Internal error: the {rows} names a chain twice"
        )));
    }
    Ok(frontier)
}

fn addresses(addresses: AddressesInput) -> napi::Result<Addresses> {
    let mut lengths = vec![
        addresses.chain_ids.len(),
        addresses.addresses.len(),
        addresses.contract_ids.len(),
    ];
    lengths.extend(addresses.registration_blocks.as_ref().map(Vec::len));
    same_length("address", &lengths)?;
    Ok(Addresses {
        chain_ids: addresses.chain_ids,
        addresses: addresses
            .addresses
            .into_iter()
            .map(|bytes| bytes.to_vec())
            .collect(),
        contract_ids: addresses.contract_ids,
        registration_blocks: addresses.registration_blocks.unwrap_or_default(),
    })
}

/// After a failed lend. A result already lent out still has JavaScript views
/// into it, and only `releaseResult` may free it, having detached them; one
/// that never reached JavaScript has nothing pointing into it and goes now.
fn drop_unless_lent(results: &mut HashMap<u32, Arena>, handle: u32) {
    if results.get(&handle).is_some_and(|arena| !arena.is_lent()) {
        results.remove(&handle);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_lend_frees_only_a_result_javascript_holds_nothing_of() {
        let lent = Arena::new(1, &[ColumnKind::F64]).unwrap();
        let mut sealed = Arena::new(1, &[ColumnKind::F64]).unwrap();
        sealed.seal_for_test().unwrap();
        let mut results = HashMap::from([(1, lent), (2, sealed)]);
        drop_unless_lent(&mut results, 1);
        drop_unless_lent(&mut results, 2);
        assert_eq!(results.keys().copied().collect::<Vec<_>>(), vec![1]);
    }
}
