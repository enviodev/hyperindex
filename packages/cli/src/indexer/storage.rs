use parking_lot::Mutex;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use napi::Env;
use napi::bindgen_prelude::{
    ArrayBuffer, BigInt, Buffer, FromNapiRef, FromNapiValue, Object, PromiseRaw,
};
use napi::sys;
use napi_derive::napi;
use serde_json::json;

use super::Indexer;
use super::config::StartupConfig;
use crate::config_parsing::indexer_config::VERSION;
use crate::config_parsing::run_settings::{ClickHouseSettings, HasuraSettings, RunSettings};
use crate::entity_filter::Condition;
use crate::js_number::{checkpoint_id_from_js, count_to_js, exact_integer};
use crate::logger::{BoundLogger, Level};
use crate::storage::batch::{Batch, EffectCacheWrite, RollbackWrite};
use crate::storage::changes::{self, ChangeSet};
use crate::storage::clickhouse;
use crate::storage::clickhouse::client::{Connection, Tuning};
use crate::storage::columnar::js::StagedLayout;
use crate::storage::columnar::{self, Arena, ColumnKind};
use crate::storage::effect_cache::{CacheEvent, Scope, StoredCache};
use crate::storage::postgres;
use crate::storage::postgres::client::{self, PgConnectionOptions, SslSetting};
use crate::storage::postgres::error::{message_of, to_napi};
use crate::storage::postgres::hasura::Hasura;
use crate::storage::postgres::indexes::IndexEvent;
use crate::storage::postgres::param::Param;
use crate::storage::rows::ResultSet;
use crate::storage::schema::{
    Encoding, Field, Schema, delivery_fields, effect_cache_fields, raw_event_fields,
};
use crate::storage::types::{
    Addresses, Bounds, ChainMeta, Checkpoints, DeliveryKey, DeliveryOutcome, DeliveryOutcomes,
    DiffCheckpoint, EffectMode, Frontier, Progress, ResumedEffects, StoredDelivery, StoredEffect,
};
use crate::storage::{Failure, Store, WriteError};

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PostgresOptions {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: String,
    pub database: String,
    /// As `ENVIO_PG_SSL_MODE` spells it.
    pub ssl: String,
    pub max_connections: u32,
    /// What `pg_stat_activity`, and a pooler's or provider's list of who is
    /// connected, shows the indexer's connections as.
    pub application_name: String,
    pub pg_schema: String,
    /// Tracks a schema the storage creates in Hasura, when it is enabled.
    pub hasura: Option<HasuraSettings>,
    /// An `envio start --chain` process: builds and looks for a per-chain
    /// entity's indexes on its own chains' partitions only.
    pub isolated: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ClickHouseOptions {
    pub url: String,
    pub username: String,
    pub password: String,
    pub database: String,
    pub replicated: bool,
    pub database_engine: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct StorageOptions {
    pub postgres: PostgresOptions,
    pub clickhouse: Option<ClickHouseOptions>,
}

/// What a test points a storage at instead of what the environment names.
#[napi(object, object_to_js = false)]
#[derive(Default)]
pub(crate) struct StorageOverrides {
    pub pg_schema: Option<String>,
    pub max_connections: Option<u32>,
    pub port: Option<u32>,
    /// Keeps no ClickHouse store even where the config keeps entities there:
    /// a storage for what a test reads or sets up in Postgres itself.
    pub postgres_alone: Option<bool>,
}

impl StorageOptions {
    /// The stores the environment names for a config's entities: Postgres,
    /// and ClickHouse when the config keeps entities there. Without a config
    /// (`startup`), Postgres alone.
    pub(crate) fn of(
        settings: &RunSettings,
        startup: Option<&StartupConfig>,
        overrides: StorageOverrides,
    ) -> Result<Self, String> {
        let db = &settings.db;
        let port = match overrides.port {
            Some(port) => u16::try_from(port).map_err(|_| format!("`{port}` is not a port"))?,
            None => db.port,
        };
        let postgres = PostgresOptions {
            host: db.host.clone(),
            port,
            user: db.user.clone(),
            password: db.password.clone(),
            database: db.database.clone(),
            ssl: db.ssl_mode.to_string(),
            max_connections: overrides.max_connections.unwrap_or(db.max_connections),
            application_name: format!("hyperindex/{VERSION}"),
            pg_schema: overrides.pg_schema.unwrap_or_else(|| db.schema.clone()),
            hasura: startup.map(|_| settings.hasura.clone()),
            isolated: startup.is_some_and(|startup| startup.isolated),
        };
        let clickhouse = startup
            .filter(|startup| startup.has_clickhouse && overrides.postgres_alone != Some(true))
            .map(|_| clickhouse_options(&settings.click_house))
            .transpose()?;
        Ok(StorageOptions {
            postgres,
            clickhouse,
        })
    }
}

/// Every connection setting has to be there: an unset one would otherwise
/// reach the server as an empty value and fail there, for a reason naming
/// neither.
fn clickhouse_options(settings: &ClickHouseSettings) -> Result<ClickHouseOptions, String> {
    let mut missing = vec![];
    let mut required = |value: &Option<String>, name: &'static str| {
        value.clone().unwrap_or_else(|| {
            missing.push(name);
            String::new()
        })
    };
    let url = required(&settings.host, "ENVIO_CLICKHOUSE_HOST");
    let username = required(&settings.username, "ENVIO_CLICKHOUSE_USERNAME");
    let password = required(&settings.password, "ENVIO_CLICKHOUSE_PASSWORD");
    let database = required(&settings.database, "ENVIO_CLICKHOUSE_DATABASE");
    if !missing.is_empty() {
        return Err(format!(
            "ClickHouse storage is enabled but required env vars are not set: {}. Please set them, disable clickhouse in the `storage` config, or run `envio dev` for a pre-configured local ClickHouse.",
            missing.join(", ")
        ));
    }
    Ok(ClickHouseOptions {
        url,
        username,
        password,
        database,
        replicated: settings.replicated,
        database_engine: settings.database_engine.clone(),
    })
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
    pub deliveries: Vec<StagedField>,
}

#[napi(string_enum)]
pub enum StagedTable {
    RawEvents,
    EffectCache,
    Deliveries,
}

/// An effect this run creates.
#[napi(object)]
pub struct EffectRegistration {
    pub name: String,
    pub mode: EffectMode,
}

#[napi(object, object_from_js = false)]
pub struct StoredEffectOutput {
    pub name: String,
    pub id: i32,
}

#[napi(object, object_from_js = false)]
pub struct PendingDeliveriesOutput {
    pub effect_id: i32,
    pub chain_id: i64,
    pub count: u32,
}

#[napi(object, object_from_js = false)]
pub struct DeliveryOutput {
    pub chain_id: i64,
    pub checkpoint_id: BigInt,
    pub index: i32,
    pub effect_id: i32,
    pub is_rollback_boundary: bool,
    /// JSON text.
    pub input: String,
    pub attempt_count: i32,
    /// Unix milliseconds.
    pub first_attempted_at: Option<f64>,
    /// Unix milliseconds.
    pub last_attempted_at: Option<f64>,
}

/// A delivery's place in its chain's order.
#[napi(object, object_to_js = false)]
pub struct DeliveryKeyInput {
    pub checkpoint_id: BigInt,
    pub index: i32,
}

#[napi(object, object_from_js = false)]
pub struct ResumedEffectsOutput {
    /// Every effect any run registered.
    pub effects: Vec<StoredEffectOutput>,
    /// Pending deliveries per effect and chain, but those called from
    /// onRollback.
    pub pending: Vec<PendingDeliveriesOutput>,
    /// The pending deliveries called from onRollback, in key order.
    pub rollback_boundaries: Vec<DeliveryOutput>,
}

#[napi(object, object_to_js = false)]
pub struct DeliveryOutcomeInput {
    pub chain_id: i64,
    pub checkpoint_id: BigInt,
    pub index: i32,
    pub attempt_count: i32,
    /// Unix milliseconds.
    pub first_attempted_at: f64,
    /// Unix milliseconds.
    pub last_attempted_at: f64,
    /// Unix milliseconds.
    pub attempt_ended_at: f64,
    pub error: Option<String>,
}

fn delivery_key(key: Option<DeliveryKeyInput>) -> napi::Result<Option<DeliveryKey>> {
    key.map(|key| {
        Ok(DeliveryKey {
            checkpoint_id: checkpoint_id_from_js(&key.checkpoint_id)?,
            index: key.index,
        })
    })
    .transpose()
}

fn delivery_output(delivery: StoredDelivery) -> DeliveryOutput {
    DeliveryOutput {
        chain_id: delivery.chain_id,
        checkpoint_id: BigInt::from(delivery.checkpoint_id),
        index: delivery.index,
        effect_id: delivery.effect_id,
        is_rollback_boundary: delivery.is_rollback_boundary,
        input: delivery.input,
        attempt_count: delivery.attempt_count,
        first_attempted_at: delivery.first_attempted_at,
        last_attempted_at: delivery.last_attempted_at,
    }
}

fn stored_effect_output(effect: &StoredEffect) -> StoredEffectOutput {
    StoredEffectOutput {
        name: effect.name.clone(),
        id: effect.id,
    }
}

pub(crate) fn resumed_effects_output(resumed: &ResumedEffects) -> ResumedEffectsOutput {
    ResumedEffectsOutput {
        effects: resumed.effects.iter().map(stored_effect_output).collect(),
        pending: resumed
            .pending
            .iter()
            .map(|pending| PendingDeliveriesOutput {
                effect_id: pending.effect_id,
                chain_id: pending.chain_id,
                count: count_to_js(pending.count),
            })
            .collect(),
        rollback_boundaries: resumed
            .rollback_boundaries
            .iter()
            .cloned()
            .map(delivery_output)
            .collect(),
    }
}

fn delivery_outcomes(outcomes: Vec<DeliveryOutcomeInput>) -> napi::Result<Vec<DeliveryOutcome>> {
    outcomes
        .into_iter()
        .map(|outcome| {
            Ok(DeliveryOutcome {
                chain_id: outcome.chain_id,
                checkpoint_id: checkpoint_id_from_js(&outcome.checkpoint_id)?,
                index: outcome.index,
                attempt_count: outcome.attempt_count,
                first_attempted_at: outcome.first_attempted_at,
                last_attempted_at: outcome.last_attempted_at,
                attempt_ended_at: outcome.attempt_ended_at,
                error: outcome.error,
            })
        })
        .collect()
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
    pub contract_ids: Vec<u32>,
    /// Left out for a key.
    pub registration_blocks: Option<Vec<i32>>,
}

/// The addresses a batch registered, as columns Rust keeps. JavaScript only
/// carries it from the batch to `writeBatch`, which writes it with the batch.
#[napi]
pub struct RegisteredAddresses {
    columns: Arc<Addresses>,
}

/// One address of a `RegisteredAddresses`, for the test indexer's in-memory
/// storage.
#[napi(object, object_from_js = false)]
pub struct RegisteredAddressRow {
    pub chain_id: i64,
    pub address: Buffer,
    pub contract_id: u32,
    pub registration_block: i32,
}

impl RegisteredAddresses {
    pub(crate) fn new(columns: Addresses) -> Self {
        Self {
            columns: Arc::new(columns),
        }
    }
}

#[napi]
impl RegisteredAddresses {
    #[napi]
    pub fn rows(&self) -> Vec<RegisteredAddressRow> {
        let columns = &self.columns;
        (0..columns.chain_ids.len())
            .map(|index| RegisteredAddressRow {
                chain_id: columns.chain_ids[index],
                address: columns.addresses[index].clone().into(),
                contract_id: columns.contract_ids[index],
                registration_block: columns.registration_blocks[index],
            })
            .collect()
    }
}

/// The columns of a `RegisteredAddresses` a write takes. Shared, not moved: a
/// write that fails is made again with the same one.
pub struct RegisteredAddressesInput(Arc<Addresses>);

impl FromNapiValue for RegisteredAddressesInput {
    unsafe fn from_napi_value(env: sys::napi_env, value: sys::napi_value) -> napi::Result<Self> {
        // SAFETY: `env` and `value` are the ones this call was given.
        let held = unsafe { RegisteredAddresses::from_napi_ref(env, value)? };
        Ok(Self(held.columns.clone()))
    }
}

pub(crate) fn stored_effect_cache(stored: StoredCache) -> StoredEffectCache {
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

#[napi(object, object_from_js = false)]
#[derive(Clone)]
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
    /// Unix milliseconds: when the deliveries it cancels finished.
    pub cancelled_at: f64,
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

#[napi(object, object_to_js = false)]
pub struct BatchInput {
    pub rollback: Option<RollbackWriteInput>,
    pub progress: Vec<Progress>,
    pub raw_events: Option<u32>,
    pub deliveries: Option<u32>,
    pub changes: Vec<ChangesInput>,
    pub chain_meta: Vec<ChainMeta>,
    /// One per batch the write takes in that registered an address.
    pub registered_addresses: Vec<RegisteredAddressesInput>,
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

/// The stores an indexer writes to, and what JavaScript holds of them between
/// calls.
pub(crate) struct StorageHandle {
    pub(crate) inner: Arc<crate::storage::Storage>,
    pub(crate) logger: BoundLogger,
    /// Result sets handed out but not yet read and released. An entry lives
    /// only between the call that returned it and `releaseResult`.
    results: Mutex<HashMap<u32, Arena>>,
    /// Batches lent to JavaScript to fill, and then waiting to be written.
    staged: columnar::js::Stages,
    next_handle: AtomicU32,
}

impl StorageHandle {
    /// The storage of `schema`'s entities. Logs what Postgres's indexes are doing and what
    /// ClickHouse retried through `logger`.
    pub(crate) fn connect(
        options: StorageOptions,
        schema: Arc<Schema>,
        logger: BoundLogger,
    ) -> napi::Result<Self> {
        let pg = options.postgres;
        let hasura = pg
            .hasura
            .filter(|settings| settings.enabled)
            .map(|settings| Hasura::new(settings, pg.pg_schema.clone(), logger.clone()))
            .transpose()
            .map_err(to_napi)?;
        let client = client::PgClient::connect(PgConnectionOptions {
            host: pg.host,
            port: pg.port,
            user: pg.user.clone(),
            password: pg.password,
            database: pg.database,
            ssl: SslSetting::parse(&pg.ssl).map_err(to_napi)?,
            max_connections: pg.max_connections as usize,
            application_name: Some(pg.application_name),
            extra_ca_file: crate::config_parsing::process_env::ProcessEnv::read()
                .node_extra_ca_certs
                .map(Into::into),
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
                    numeric_array_as_text: hasura.is_some(),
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
            inner: Arc::new(crate::storage::Storage {
                schema,
                postgres,
                clickhouse,
                hasura,
            }),
            results: Mutex::new(HashMap::new()),
            staged: Default::default(),
            next_handle: AtomicU32::new(0),
        })
    }
}

/// The storage calls. An indexer whose entities JavaScript keeps in memory
/// has no stores, and refuses them.
#[expect(
    clippy::unused_async,
    reason = "JavaScript awaits `close` as a promise, as it does every storage call"
)]
#[napi]
impl Indexer {
    /// How every batch JavaScript stages is laid out.
    #[napi]
    pub fn layouts(&self) -> napi::Result<Layouts> {
        let storage = self.storage()?;
        Ok(Layouts {
            entities: storage
                .inner
                .schema
                .entities
                .iter()
                .map(|entity| EntityLayout {
                    name: entity.name.clone(),
                    home: storage.inner.home(entity).ok(),
                    fields: entity.fields.iter().map(StagedField::from).collect(),
                })
                .collect(),
            raw_events: raw_event_fields().iter().map(StagedField::from).collect(),
            effect_cache: effect_cache_fields()
                .iter()
                .map(StagedField::from)
                .collect(),
            deliveries: delivery_fields().iter().map(StagedField::from).collect(),
        })
    }

    /// Lays out an entity's change set and lends JavaScript the memory to fill
    /// it in. Nothing may await between here and `commitStage`: see the phase
    /// rules in `columnar`.
    #[napi]
    pub fn begin_changes<'env>(
        &self,
        env: &'env Env,
        entity: u32,
        rows: u32,
    ) -> napi::Result<Object<'env>> {
        let storage = self.storage()?;
        let (names, kinds) = changes::layout(storage.inner.schema.entity(entity).map_err(to_napi)?);
        storage.begin(env, rows, &kinds, names, StagedLayout::Changes(entity))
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
            StagedTable::Deliveries => (delivery_fields(), StagedLayout::Deliveries),
        };
        let (names, kinds): (Vec<String>, Vec<ColumnKind>) = fields
            .iter()
            .map(|field| (field.name.clone(), field.encoding().kind()))
            .unzip();
        self.storage()?.begin(env, rows, &kinds, names, layout)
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
        self.storage()?
            .staged
            .grow(env, handle, column, needed, stale)
    }

    #[napi]
    pub fn commit_stage(&self, handle: u32, buffers: Vec<ArrayBuffer>) -> napi::Result<()> {
        self.storage()?.staged.commit(handle, buffers)
    }

    /// Gives up on a batch. Whatever sent the caller here is the error worth
    /// reading, so a batch that cannot be handed back is abandoned rather than
    /// reported over the top of it.
    #[napi]
    pub fn abort_stage(&self, handle: u32, buffers: Vec<ArrayBuffer>) {
        if let Ok(storage) = self.storage() {
            let _ = storage.staged.abort(handle, buffers);
        }
    }

    /// Frees batches staged for a write the addon never took: one whose next
    /// table failed to stage, or one `writeBatch` refused before reading.
    #[napi]
    pub fn discard_staged(&self, handles: Vec<u32>) {
        if let Ok(storage) = self.storage() {
            for handle in handles {
                let _ = storage.staged.take_sealed(handle);
            }
        }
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
        let storage = self.storage()?;
        let params = params
            .into_iter()
            .map(|param| param.map_or(Param::Null, Param::Text))
            .collect::<Vec<_>>();
        let (rows, columns) = storage
            .inner
            .postgres
            .client
            .query(&sql, &params)
            .await
            .map_err(to_napi)?;
        Ok(storage.hold(postgres::rows::into_result(&rows, &columns).map_err(to_napi)?))
    }

    /// Every committed history row of an entity ClickHouse keeps, for tests to
    /// read back.
    #[napi]
    pub async fn history_for_tests(&self, entity: u32) -> napi::Result<QueryResult> {
        let storage = self.storage()?;
        let entity = storage.entity(entity)?;
        let result = storage
            .inner
            .clickhouse_history(&entity)
            .await
            .map_err(to_napi)?;
        Ok(storage.hold(result))
    }

    /// Every current row of an entity's ClickHouse copy, wherever it is read
    /// from, for tests to hold it to Postgres's.
    #[napi]
    pub async fn clickhouse_rows_for_tests(&self, entity: u32) -> napi::Result<QueryResult> {
        let storage = self.storage()?;
        let entity = storage.entity(entity)?;
        let result = storage
            .inner
            .clickhouse_rows(&entity)
            .await
            .map_err(to_napi)?;
        Ok(storage.hold(result))
    }

    #[napi]
    pub async fn load_where(
        &self,
        entity: u32,
        conditions: Vec<Condition>,
    ) -> napi::Result<QueryResult> {
        let storage = self.storage()?;
        let entity = storage.entity(entity)?;
        let result = storage
            .inner
            .load_where(&entity, conditions)
            .await
            .map_err(to_napi)?;
        Ok(storage.hold(result))
    }

    #[napi]
    pub async fn load_effect_cache(
        &self,
        table: String,
        conditions: Vec<Condition>,
    ) -> napi::Result<QueryResult> {
        let storage = self.storage()?;
        let result = storage
            .inner
            .load_effect_cache(&table, conditions)
            .await
            .map_err(to_napi)?;
        Ok(storage.hold(result))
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
        let mut results = self.storage()?.results.lock();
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
        let mut results = self.storage()?.results.lock();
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
    pub async fn read_frontier(&self) -> napi::Result<FrontierRead> {
        let frontier = self
            .storage()?
            .inner
            .read_frontier()
            .await
            .map_err(to_napi)?;
        Ok(FrontierRead {
            chain_ids: frontier.keys().copied().collect(),
            checkpoint_ids: frontier.values().map(|&id| BigInt::from(id)).collect(),
        })
    }

    #[napi]
    pub async fn set_chain_meta(&self, chains: Vec<ChainMeta>) -> napi::Result<()> {
        self.storage()?
            .inner
            .set_chain_meta(&chains)
            .await
            .map_err(to_napi)
    }

    /// Builds every index the schema promises for the chains, then stamps
    /// them ready at `readyAt`, in unix milliseconds.
    #[napi]
    pub async fn finalize_backfill(&self, chain_ids: Vec<i64>, ready_at: f64) -> napi::Result<()> {
        self.storage()?
            .inner
            .finalize_backfill(&chain_ids, ready_at)
            .await
            .map_err(to_napi)
    }

    /// Restores whatever the schema promises and Postgres no longer has.
    /// Rejects only without stores: a failed build is reported, and its
    /// queries run unindexed until the next restart.
    #[napi]
    pub async fn ensure_schema_indexes(&self, chain_ids: Vec<i64>) -> napi::Result<()> {
        self.storage()?
            .inner
            .ensure_schema_indexes(&chain_ids)
            .await;
        Ok(())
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
        let storage = self.storage()?;
        let entity = storage.entity(entity)?;
        match storage
            .inner
            .ensure_query_indexes(&entity, chain_id, columns)
        {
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
        let storage = self.storage()?;
        let bounds = storage.bounds(bounds)?;
        storage
            .inner
            .prune_checkpoints(&bounds)
            .await
            .map_err(to_napi)
    }

    #[napi]
    pub async fn prune_history(&self, entity: u32, bounds: FrontierInput) -> napi::Result<()> {
        let storage = self.storage()?;
        let entity = storage.entity(entity)?;
        let bounds = storage.bounds(bounds)?;
        storage
            .inner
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
            .storage()?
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
        let storage = self.storage()?;
        let bounds = storage.bounds(bounds)?;
        Ok(storage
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
        let storage = self.storage()?;
        let entity = storage.entity(entity)?;
        let bounds = storage.bounds(bounds)?;
        let (removed, restored) = storage
            .inner
            .rollback_data(&entity, &bounds)
            .await
            .map_err(to_napi)?;
        Ok(RollbackDataOutput {
            removed: storage.hold(removed),
            restored: storage.hold(restored),
        })
    }

    /// Registers the effects this run creates and returns the id of each, in
    /// their order. Storage is written only for an effect no run registered,
    /// or one whose mode changed: the start read the rest.
    #[napi]
    pub async fn register_effects(
        &self,
        effects: Vec<EffectRegistration>,
    ) -> napi::Result<Vec<i32>> {
        let known = &self.indexing()?.effects.effects;
        let mut new_or_changed: Vec<(String, EffectMode)> = vec![];
        for effect in &effects {
            let is_known = known
                .iter()
                .any(|stored| stored.name == effect.name && stored.mode == effect.mode);
            let is_listed = new_or_changed.iter().any(|(name, _)| *name == effect.name);
            if !is_known && !is_listed {
                new_or_changed.push((effect.name.clone(), effect.mode));
            }
        }
        let registered = if new_or_changed.is_empty() {
            vec![]
        } else {
            self.storage()?
                .inner
                .register_effects(&new_or_changed)
                .await
                .map_err(to_napi)?
        };
        effects
            .iter()
            .map(|effect| {
                registered
                    .iter()
                    .find(|(name, _)| *name == effect.name)
                    .map(|(_, id)| *id)
                    .or_else(|| {
                        known
                            .iter()
                            .find(|stored| stored.name == effect.name)
                            .map(|stored| stored.id)
                    })
                    .ok_or_else(|| {
                        napi::Error::from_reason(format!(
                            "Internal error: the effect \"{}\" got no id from storage.",
                            effect.name
                        ))
                    })
            })
            .collect()
    }

    /// Up to `limit` of an effect's pending deliveries on a chain, in the
    /// order they were called, after `after` when given.
    #[napi]
    pub async fn read_pending_deliveries(
        &self,
        effect_id: i32,
        chain_id: i64,
        after: Option<DeliveryKeyInput>,
        limit: u32,
    ) -> napi::Result<Vec<DeliveryOutput>> {
        let after = delivery_key(after)?;
        Ok(self
            .storage()?
            .inner
            .read_pending_deliveries(effect_id, chain_id, after, limit)
            .await
            .map_err(to_napi)?
            .into_iter()
            .map(delivery_output)
            .collect())
    }

    /// How many of an effect's pending deliveries on a chain storage holds in
    /// call order after `after` when given, up to checkpoint `up_to`.
    #[napi]
    pub async fn count_pending_deliveries(
        &self,
        effect_id: i32,
        chain_id: i64,
        after: Option<DeliveryKeyInput>,
        up_to: BigInt,
    ) -> napi::Result<u32> {
        let after = delivery_key(after)?;
        let up_to = checkpoint_id_from_js(&up_to)?;
        Ok(count_to_js(
            self.storage()?
                .inner
                .count_pending_deliveries(effect_id, chain_id, after, up_to)
                .await
                .map_err(to_napi)?,
        ))
    }

    /// Records where deliveries' attempts got to, in one transaction: sent,
    /// failed and retried, given up. A sent or given-up one is finished at its
    /// `attempt_ended_at`.
    #[napi]
    pub async fn record_delivery_outcomes(
        &self,
        succeeded: Vec<DeliveryOutcomeInput>,
        failed: Vec<DeliveryOutcomeInput>,
        given_up: Vec<DeliveryOutcomeInput>,
    ) -> napi::Result<()> {
        let outcomes = DeliveryOutcomes {
            succeeded: delivery_outcomes(succeeded)?,
            failed: delivery_outcomes(failed)?,
            given_up: delivery_outcomes(given_up)?,
        };
        self.storage()?
            .inner
            .record_delivery_outcomes(&outcomes)
            .await
            .map_err(to_napi)
    }

    /// Rejects only without stores: a dump that doesn't finish is logged.
    #[napi]
    pub async fn dump_effect_cache(&self, cache_dir: String) -> napi::Result<()> {
        let storage = self.storage()?;
        let cache_dir = PathBuf::from(cache_dir);
        let report = |event: CacheEvent| event.log(&storage.logger, &cache_dir);
        storage.inner.dump_effect_cache(&cache_dir, &report).await;
        Ok(())
    }

    #[napi]
    pub async fn reset(&self) -> napi::Result<()> {
        self.storage()?.inner.reset().await.map_err(to_napi)
    }

    /// Writes a batch to every store, answering how long each one took. A
    /// failed write rejects with what it was doing as the message, and the
    /// store's own error as the `cause`; one the connection cut off resolves
    /// as `unwritten` or `uncertain` instead.
    #[napi]
    pub async fn write_batch(&self, batch: BatchInput) -> napi::Result<WriteOutcome> {
        let storage = self.storage()?;
        let batch = storage.to_batch(batch)?;
        let describe =
            |failure: &Failure| format!("{}: {}", failure.context, message_of(&failure.error));
        match storage.inner.write_batch(batch).await {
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
        if let Ok(storage) = self.storage() {
            storage.inner.close();
        }
    }
}

impl StorageHandle {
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

    fn entity(&self, index: u32) -> napi::Result<Arc<crate::storage::schema::Entity>> {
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
        self.results.lock().insert(result.handle, arena);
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

    /// Takes every batch a write names out of the registry before anything
    /// can fail, so a write refused here frees them rather than leaving them
    /// for a `discardStaged` nobody makes.
    fn to_batch(&self, batch: BatchInput) -> napi::Result<Batch> {
        let mut problems = Vec::new();
        let raw_events = batch
            .raw_events
            .and_then(|handle| self.arena(handle, &mut problems));
        let deliveries = batch
            .deliveries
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
            .collect();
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
                                checkpoint_id: checkpoint_id_from_js(&diff.checkpoint_id)?,
                                block_number: diff.block_number,
                            })
                        })
                        .collect::<napi::Result<_>>()?,
                    cancelled_at: rollback.cancelled_at,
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
            deliveries,
            changes,
            chain_meta: batch.chain_meta,
            addresses: registered_addresses(&batch.registered_addresses),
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

fn checkpoint_ids(ids: Vec<BigInt>) -> napi::Result<Vec<i64>> {
    ids.iter().map(checkpoint_id_from_js).collect()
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

pub(crate) fn addresses(addresses: AddressesInput) -> napi::Result<Addresses> {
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

fn registered_addresses(registered: &[RegisteredAddressesInput]) -> Addresses {
    let mut addresses = Addresses::default();
    for RegisteredAddressesInput(columns) in registered {
        addresses.extend_from(columns);
    }
    addresses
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

    const CLICKHOUSE_CONFIG: &str = r#"
name: indexer
storage:
  postgres:
    default: true
  clickhouse:
    default: true
contracts:
  - name: Gravatar
    events:
      - event: NewGravatar()
chains:
  - id: 1
    start_block: 0
    rpc:
      url: http://localhost:8545
      for: sync
    contracts:
      - name: Gravatar
"#;

    // A start with ClickHouse storage and nowhere to reach it names every
    // variable it is missing at once.
    #[test]
    fn clickhouse_storage_needs_every_connection_setting() {
        let config = crate::indexer::config::tests::config_of(
            CLICKHOUSE_CONFIG,
            "type Tally @storage(clickhouse: true) { id: ID! }",
            |_| {},
        );
        assert_eq!(
            StorageOptions::of(
                &config.settings,
                Some(&config.startup),
                StorageOverrides::default()
            ),
            Err("ClickHouse storage is enabled but required env vars are not set: ENVIO_CLICKHOUSE_HOST, ENVIO_CLICKHOUSE_USERNAME, ENVIO_CLICKHOUSE_PASSWORD, ENVIO_CLICKHOUSE_DATABASE. Please set them, disable clickhouse in the `storage` config, or run `envio dev` for a pre-configured local ClickHouse.".to_string())
        );
    }

    #[test]
    fn a_storage_without_a_config_is_postgres_alone_as_the_environment_names_it() {
        let settings = crate::indexer::config::tests::test_settings();
        assert_eq!(
            StorageOptions::of(
                &settings,
                None,
                StorageOverrides {
                    pg_schema: Some("envio_test".to_string()),
                    max_connections: Some(1),
                    ..StorageOverrides::default()
                }
            ),
            Ok(StorageOptions {
                postgres: PostgresOptions {
                    host: "localhost".to_string(),
                    port: 5433,
                    user: "postgres".to_string(),
                    password: "testing".to_string(),
                    database: "envio-dev".to_string(),
                    ssl: "false".to_string(),
                    max_connections: 1,
                    application_name: format!("hyperindex/{VERSION}"),
                    pg_schema: "envio_test".to_string(),
                    hasura: None,
                    isolated: false,
                },
                clickhouse: None,
            })
        );
    }
}
