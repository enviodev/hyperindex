use parking_lot::Mutex;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use napi::Env;
use napi::bindgen_prelude::{ArrayBuffer, BigInt, Buffer, Object, PromiseRaw};
use napi_derive::napi;
use serde_json::json;

use super::Indexer;
use crate::config_parsing::indexer_env::HasuraEnv;
use crate::entity_filter::Condition;
use crate::js_number::{checkpoint_id_from_js, count_to_js};
use crate::logger::{BoundLogger, Level};
use crate::storage::Store;
use crate::storage::batch::EffectCacheWrite;
use crate::storage::changes::{self, ChangeSet};
use crate::storage::clickhouse;
use crate::storage::clickhouse::client::{Connection, Tuning};
use crate::storage::columnar::js::StagedLayout;
use crate::storage::columnar::{self, Arena, ColumnKind};
use crate::storage::effect_cache::{CacheEvent, Scope, StoredCache};
use crate::storage::postgres;
use crate::storage::postgres::client::{self, PgConnectionOptions, SslSetting};
use crate::storage::postgres::error::to_napi;
use crate::storage::postgres::hasura::Hasura;
use crate::storage::postgres::indexes::IndexEvent;
use crate::storage::postgres::param::Param;
use crate::storage::rows::ResultSet;
use crate::storage::schema::{Encoding, Field, Schema, effect_cache_fields, raw_event_fields};
use crate::storage::types::{Addresses, Bounds, ChainMeta, Frontier};

#[napi(object)]
#[derive(Clone)]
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
    /// Tracks a schema the storage creates in Hasura, when it is enabled.
    pub hasura: Option<HasuraEnv>,
    pub isolated: bool,
}

#[napi(object)]
#[derive(Clone)]
pub struct ClickHouseOptions {
    pub url: String,
    pub username: String,
    pub password: String,
    pub database: String,
    pub replicated: bool,
    pub database_engine: Option<String>,
}

#[napi(object)]
#[derive(Clone)]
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
    pub contract_ids: Vec<u32>,
    /// Left out for a key.
    pub registration_blocks: Option<Vec<i32>>,
}

/// The addresses a write's batches registered, as columns Rust keeps: what
/// the test indexer's in-memory storage writes.
#[napi]
pub struct RegisteredAddresses {
    columns: Arc<Addresses>,
}

/// One address of a `RegisteredAddresses`.
#[napi(object, object_from_js = false)]
pub struct RegisteredAddressRow {
    pub chain_id: i64,
    pub address: Buffer,
    pub contract_id: u32,
    pub registration_block: i32,
}

impl RegisteredAddresses {
    pub(crate) fn new(columns: Arc<Addresses>) -> Self {
        Self { columns }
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
pub struct EffectCacheWriteInput {
    pub table: String,
    pub create: bool,
    pub rows: u32,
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

    /// Frees batches staged for a write the runtime never took: one whose
    /// next table failed to stage.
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

    /// Stores each chain's metadata as a write would, for a test standing in
    /// for one that lands late.
    #[napi]
    pub async fn set_chain_meta_for_tests(&self, chains: Vec<ChainMeta>) -> napi::Result<()> {
        self.storage()?
            .inner
            .set_chain_meta(&chains)
            .await
            .map_err(to_napi)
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

    /// Takes every arena a staged write names out of the registry before
    /// anything can fail, so a write refused here frees them rather than
    /// leaving them for a `discardStaged` nobody makes.
    pub(crate) fn take_staged(
        &self,
        raw_events: Option<u32>,
        changes: Vec<ChangesInput>,
        effect_caches: Vec<EffectCacheWriteInput>,
    ) -> napi::Result<StagedWrite> {
        let mut problems = Vec::new();
        let raw_events = raw_events.and_then(|handle| self.arena(handle, &mut problems));
        let changes = changes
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
        let effect_caches = effect_caches
            .into_iter()
            .filter_map(|write| {
                Some(EffectCacheWrite {
                    rows: self.arena(write.rows, &mut problems)?,
                    table: write.table,
                    create: write.create,
                })
            })
            .collect();
        match problems.into_iter().next() {
            Some(problem) => Err(problem),
            None => Ok(StagedWrite {
                raw_events,
                changes,
                effect_caches,
            }),
        }
    }
}

/// What JavaScript staged of a write, taken out of the registry.
pub(crate) struct StagedWrite {
    pub raw_events: Option<Arena>,
    pub changes: Vec<Arc<ChangeSet>>,
    pub effect_caches: Vec<EffectCacheWrite>,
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
