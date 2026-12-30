//! The indexer's Postgres storage: every statement it runs, and the
//! transactions they run in.

use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use anyhow::{Context, Result, anyhow, bail};
use futures_util::StreamExt;
use futures_util::future::join_all;
use tokio_postgres::Row;

use super::client::{PgClient, Transaction};
use super::ddl::{
    ColumnSpec, TableSpec, create_partition_query, create_table_query, delete_chains_query,
    truncate_query,
};
use super::error::{is_connection_lost, sql_state, was_never_sent};
use super::history::{CHANGE_TYPE, History};
use super::index_definition::IndexDefinition;
use super::index_row;
use super::indexes::{IndexEvent, Indexes, Report};
use super::insert;
use super::internal::{self, OutcomeKind};
use super::param::Param;
use super::pg_type::{ChainIdMode, pg_field_type};
use super::rows::{decode_rows, into_result};
use super::schema_indexes;
use super::select;
use super::write::{self, Render, Source, UnnestArray};
use crate::entity_filter::Condition;
use crate::js_number::count_to_js;
use crate::running_batch::RunningBatch;
use crate::storage::changes::ChangeSet;
use crate::storage::columnar::{Arena, Column, ColumnKind};
use crate::storage::effect_cache::{CacheFile, EffectCache, StoredCache};
use crate::storage::rows::{self, ResultSet};
use crate::storage::schema::FieldType;
use crate::storage::schema::{
    self, DELIVERIES_TABLE, Entity, Field, RAW_EVENTS_TABLE, Schema, delivery_fields,
    delivery_outcome_fields, effect_cache_fields, raw_event_fields, raw_events_key,
};
use crate::storage::types::{
    Addresses, Bounds, CHAINS_TABLE, CHANGE_COLUMN, CHECKPOINT_ID_COLUMN, ChainConfig, ChainMeta,
    Checkpoints, DELETE, DELIVERY_ERROR_CHARS, DeliveryKey, DeliveryOutcome, DeliveryOutcomes,
    EffectMode, Frontier, PendingDeliveries, Progress, ProgressDiff, ReorgCheckpoint, ResumedChain,
    ResumedEffects, SET, Sequence, StoredConfig, StoredDelivery, StoredEffect,
};
use crate::storage::{
    AddChain, Batch, Failure, Handoff, Initialize, Resumed, RollbackWrite, WriteError,
};

/// About how many bytes one insert statement carries before its rows are split
/// across several. The client holds a statement whole, more than once, while
/// it is sent, and keeps buffers as large as the largest it sent on every
/// connection.
const STATEMENT_BYTES: usize = 8 * 1024 * 1024;

/// How many of one insert's statements are sent before the first answers:
/// enough that the server always has the next one queued.
const RUNS_IN_FLIGHT: usize = 2;

pub(crate) struct Settings {
    pub pg_schema: String,
    /// Only for the GRANT the schema is created with.
    pub pg_user: String,
    /// Hasura cannot read a `numeric[]`, so a schema it tracks stores those as
    /// `text[]` (issue #788).
    pub numeric_array_as_text: bool,
}

impl ColumnSpec {
    fn of(field: &Field) -> Self {
        ColumnSpec {
            name: field.pg_column.clone(),
            field_type: field.field_type.clone(),
            is_array: field.is_array,
            is_nullable: field.is_nullable,
            is_primary_key: field.is_primary_key,
            default_value: None,
        }
    }
}

/// A table the storage writes, and how a staged batch's columns reach it. An
/// insert binds the spec's leading columns, one per source it is given, so the
/// staged fields lead and what the table fills itself trails.
pub(crate) struct Table {
    pub spec: TableSpec,
    /// The staged fields, in the order a batch lays them out.
    fields: Vec<Field>,
    /// Raw events are only ever appended, so a row already there is one the
    /// batch has seen before rather than one to overwrite.
    append_only: bool,
    entity: Option<EntityHistory>,
}

struct EntityHistory {
    history: History,
    spec: TableSpec,
}

/// The rows an insert takes, as staged for `table`.
#[derive(Clone, Copy)]
struct StagedRows<'a> {
    table: &'a Table,
    columns: &'a [Column],
    /// The table whose indexes the rows go into: the chain's partition for a
    /// per-chain entity.
    stored_in: &'a str,
}

impl Table {
    fn internal(name: &str, fields: Vec<Field>, own: Vec<Field>, append_only: bool) -> Self {
        Self {
            spec: TableSpec {
                table_name: name.to_string(),
                columns: fields.iter().chain(&own).map(ColumnSpec::of).collect(),
                partition_by_column: None,
            },
            fields,
            append_only,
            entity: None,
        }
    }

    pub(crate) fn raw_events() -> Self {
        Self::internal(
            RAW_EVENTS_TABLE,
            raw_event_fields(),
            vec![raw_events_key()],
            true,
        )
    }

    /// Deliveries are only ever appended: a checkpoint id is never handed out
    /// twice, so neither is a delivery's key. What the loop fills in later
    /// starts at its default.
    pub(crate) fn deliveries() -> Self {
        let mut table = Self::internal(
            DELIVERIES_TABLE,
            delivery_fields(),
            delivery_outcome_fields(),
            true,
        );
        for column in &mut table.spec.columns {
            column.default_value = match column.name.as_str() {
                "status" => Some("'pending'".to_string()),
                "attempt_count" => Some("0".to_string()),
                _ => None,
            };
        }
        table
    }

    pub(crate) fn effect_cache(name: &str) -> Self {
        Self::internal(name, effect_cache_fields(), Vec::new(), false)
    }

    fn entity(entity: &Entity, settings: &Settings, chain_id_mode: ChainIdMode) -> Result<Self> {
        let chain_id = entity
            .chain_id
            .as_ref()
            .map(|chain_id| ColumnSpec::of(&chain_id.field()));
        let spec = TableSpec {
            table_name: entity.name.clone(),
            columns: entity
                .fields
                .iter()
                .map(ColumnSpec::of)
                .chain(chain_id.clone())
                .collect(),
            partition_by_column: chain_id.as_ref().map(|column| column.name.clone()),
        };

        let chain_id_column = chain_id.as_ref().map(|column| column.name.clone());
        let is_key = |column: &ColumnSpec| {
            column.name == schema::ID_FIELD || chain_id_column.as_deref() == Some(&column.name)
        };
        // Every data column takes NULL, which is what a delete row holds;
        // the key is what identifies the row, so it never does.
        let as_history = |column: &ColumnSpec| ColumnSpec {
            is_nullable: !is_key(column),
            is_primary_key: is_key(column),
            ..column.clone()
        };
        let checkpoint = ColumnSpec {
            name: CHECKPOINT_ID_COLUMN.to_string(),
            field_type: FieldType::UInt64,
            is_array: false,
            is_nullable: false,
            is_primary_key: true,
            default_value: None,
        };
        let change = ColumnSpec {
            name: CHANGE_COLUMN.to_string(),
            field_type: FieldType::Enum {
                name: CHANGE_TYPE.to_string(),
                variants: vec![SET.to_string(), DELETE.to_string()],
            },
            is_primary_key: false,
            ..checkpoint.clone()
        };
        let (_, id) = entity.id()?;
        let history_table = entity.history_table.clone();
        let history = EntityHistory {
            history: History {
                entity_table: entity.name.clone(),
                history_table: history_table.clone(),
                data_columns: spec.columns.iter().map(|c| c.name.clone()).collect(),
                chain_id_column: chain_id_column.clone(),
                id_pg_type: pg_field_type(
                    &id.field_type,
                    &settings.pg_schema,
                    false,
                    false,
                    false,
                    chain_id_mode,
                ),
            },
            spec: TableSpec {
                table_name: history_table,
                columns: spec
                    .columns
                    .iter()
                    .map(as_history)
                    .chain([checkpoint, change])
                    .collect(),
                partition_by_column: None,
            },
        };
        Ok(Self {
            spec,
            fields: entity.fields.clone(),
            append_only: false,
            entity: Some(history),
        })
    }

    pub(crate) fn name(&self) -> &str {
        &self.spec.table_name
    }

    fn entity_history(&self) -> Result<&EntityHistory> {
        self.entity
            .as_ref()
            .ok_or_else(|| anyhow!("\"{}\" is not an entity table", self.spec.table_name))
    }

    /// The staged columns, rendered as their fields say.
    fn sources<'a>(&self, columns: &'a [Column]) -> Vec<Source<'a>> {
        self.fields
            .iter()
            .zip(columns)
            .map(|(field, column)| Source::Staged {
                column,
                render: Render::of(field.encoding(), field.field_type.encoding()),
            })
            .collect()
    }
}

/// Under one shared sequence the single id is bound as `$1`; per chain, the
/// chains and their ids are the two arrays the joined relation unnests.
fn bound_params(bounds: &Bounds) -> Vec<Param> {
    match bounds.sequence {
        Sequence::SharedAcrossChains => vec![Param::Text(bounds.shared_id().to_string())],
        Sequence::PerChain => frontier_params(&bounds.frontier),
    }
}

/// The chains and their checkpoint ids, as two arrays read side by side.
fn frontier_params(frontier: &Frontier) -> Vec<Param> {
    vec![
        array_literal(frontier.keys().map(|id| Some(id.to_string()))),
        array_literal(frontier.values().map(|id| Some(id.to_string()))),
    ]
}

fn chain_ids_param(chain_ids: &[i64]) -> Param {
    array_literal(chain_ids.iter().map(|id| Some(id.to_string())))
}

fn address_params(addresses: &Addresses, with_registration_blocks: bool) -> Vec<Param> {
    let mut params = vec![
        array_literal(addresses.chain_ids.iter().map(|id| Some(id.to_string()))),
        array_literal(addresses.addresses.iter().map(|bytes| Some(bytea(bytes)))),
        array_literal(addresses.contract_ids.iter().map(|id| Some(id.to_string()))),
    ];
    if with_registration_blocks {
        params.push(array_literal(
            addresses
                .registration_blocks
                .iter()
                .map(|block| Some(block.to_string())),
        ));
    }
    params
}

/// One statement of a batch, pending, and what it reports if it fails.
type Statement<'a> = Pin<Box<dyn Future<Output = std::result::Result<(), Failure>> + Send + 'a>>;

fn execute<'a>(
    transaction: &'a Transaction,
    context: impl Into<String>,
    sql: String,
    params: Vec<Param>,
) -> Statement<'a> {
    let context = context.into();
    Box::pin(async move {
        transaction
            .execute(&sql, &params)
            .await
            .map(|_| ())
            .map_err(|error| Failure::new(context, error))
    })
}

pub(crate) struct Storage {
    pub client: PgClient,
    settings: Settings,
    schema: Arc<Schema>,
    pub indexes: Arc<Indexes<PgClient>>,
    /// By entity index: None for an entity Postgres doesn't keep.
    entities: Vec<Option<Arc<Table>>>,
    raw_events: Table,
    deliveries: Table,
    /// An effect's cache is written and read before anything else names it.
    caches: Mutex<HashMap<String, Arc<Table>>>,
    /// The effect caches the schema holds, by table name: those a run resumed,
    /// and those it has written since.
    stored_caches: Mutex<HashSet<String>>,
    /// Held while they are saved. A save after they ended would read as a kill
    /// to the next start.
    have_running_batches_ended: tokio::sync::Mutex<bool>,
}

/// The rows to upsert out of an effect cache's: handler threads can make the
/// same call each, and one statement can't upsert a row twice.
fn last_of_each_id(rows: &Arena) -> Vec<usize> {
    let ids = &rows.columns()[0];
    let mut seen = HashSet::new();
    let mut last_rows = (0..rows.rows())
        .rev()
        .filter(|&row| seen.insert(ids.bytes_at(row)))
        .collect::<Vec<_>>();
    last_rows.reverse();
    last_rows
}

/// The failure worth reporting out of a transaction's: the first one that is
/// not the aborted-transaction cascade another one set off in every statement
/// after it.
fn first_cause<T>(
    failures: impl IntoIterator<Item = T>,
    error: impl Fn(&T) -> &anyhow::Error,
) -> Option<T> {
    let is_cascade = |failure: &T| sql_state(error(failure)) == Some("25P02");
    let mut failures = failures.into_iter();
    let first = failures.next()?;
    if !is_cascade(&first) {
        return Some(first);
    }
    Some(
        failures
            .find(|failure| !is_cascade(failure))
            .unwrap_or(first),
    )
}

/// The batch's outcome from its transaction's and its effect caches'.
///
/// The caches are upserts of the same rows, so writing them again is
/// harmless; only a failure of their own that isn't the connection would come
/// back the same, and then it is what stops the batch.
fn batch_outcome(
    written: std::result::Result<(), WriteError>,
    cached: std::result::Result<(), Failure>,
) -> std::result::Result<(), WriteError> {
    match (written, cached) {
        (Err(WriteError::Unwritten(_) | WriteError::Uncertain(_)), Err(cache_failure))
            if !is_connection_lost(&cache_failure.error) =>
        {
            Err(WriteError::Failed(cache_failure))
        }
        (Err(error), _) => Err(error),
        (Ok(()), cached) => Ok(cached?),
    }
}

/// The cause among a set of statements' outcomes, if any of them failed.
fn settle<T>(outcomes: Vec<std::result::Result<T, Failure>>) -> std::result::Result<(), Failure> {
    match first_cause(
        outcomes.into_iter().filter_map(|outcome| outcome.err()),
        |failure| &failure.error,
    ) {
        Some(failure) => Err(failure),
        None => Ok(()),
    }
}

impl Storage {
    pub(crate) fn new(
        client: PgClient,
        settings: Settings,
        schema: Arc<Schema>,
        report: Report,
    ) -> Result<Self> {
        let entities = schema
            .entities
            .iter()
            .map(|entity| {
                entity
                    .postgres
                    .then(|| Table::entity(entity, &settings, schema.chain_id_mode).map(Arc::new))
                    .transpose()
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Self {
            indexes: Arc::new(Indexes::new(
                client.clone(),
                settings.pg_schema.clone(),
                report,
            )),
            client,
            settings,
            schema,
            entities,
            raw_events: Table::raw_events(),
            deliveries: Table::deliveries(),
            caches: Mutex::new(HashMap::new()),
            stored_caches: Mutex::new(HashSet::new()),
            have_running_batches_ended: tokio::sync::Mutex::new(false),
        })
    }

    fn schema(&self) -> &str {
        &self.settings.pg_schema
    }

    fn chain_id_mode(&self) -> ChainIdMode {
        self.schema.chain_id_mode
    }

    pub(crate) fn entity_table(&self, index: usize) -> Option<&Arc<Table>> {
        self.entities.get(index).and_then(Option::as_ref)
    }

    fn entity_table_or_err(&self, entity: &Entity) -> Result<&Arc<Table>> {
        self.entity_table(entity.index)
            .ok_or_else(|| anyhow!("\"{}\" is not stored in Postgres", entity.name))
    }

    pub(crate) fn effect_cache_table(&self, name: &str) -> Arc<Table> {
        self.caches
            .lock()
            .entry(name.to_string())
            .or_insert_with(|| Arc::new(Table::effect_cache(name)))
            .clone()
    }

    fn create_table(&self, spec: &TableSpec) -> String {
        create_table_query(
            spec,
            self.schema(),
            self.settings.numeric_array_as_text,
            self.chain_id_mode(),
        )
    }

    /// The per-chain entities Postgres keeps.
    fn partitioned_entities(&self) -> impl Iterator<Item = &Entity> {
        self.schema
            .entities
            .iter()
            .map(Arc::as_ref)
            .filter(|entity| entity.postgres && entity.chain_id.is_some())
    }

    /// One partition per chain of every per-chain entity Postgres keeps.
    fn create_partitions(&self, chain_ids: &[i64]) -> Vec<String> {
        self.partitioned_entities()
            .flat_map(|entity| {
                chain_ids.iter().map(|&chain_id| {
                    create_partition_query(
                        self.schema(),
                        &entity.name,
                        &entity.partition_table_name(chain_id),
                        chain_id,
                    )
                })
            })
            .collect()
    }

    async fn table_names(&self) -> Result<Vec<String>> {
        let (rows, _) = self
            .client
            .query(
                "SELECT table_name::TEXT FROM information_schema.tables WHERE table_schema = $1;",
                &[Param::Text(self.schema().to_string())],
            )
            .await?;
        rows.iter().map(|row| cell::<String>(row, 0)).collect()
    }

    /// Whether the schema holds an indexer's tables. `event_sync_state` is what
    /// an envio before 2.28 created.
    fn has_indexer_tables(names: &[String]) -> bool {
        names
            .iter()
            .any(|name| name == CHAINS_TABLE || name == "event_sync_state")
    }

    pub(crate) async fn is_initialized(&self) -> Result<bool> {
        Ok(Self::has_indexer_tables(&self.table_names().await?))
    }

    /// Whether the schema is empty, refusing one that holds anything but an
    /// indexer's tables: initializing drops it.
    pub(crate) async fn check_schema_for_initialize(&self) -> Result<bool> {
        let names = self.table_names().await?;
        if !names.is_empty() && !Self::has_indexer_tables(&names) {
            bail!(
                "Cannot run Envio migrations on PostgreSQL schema \"{schema}\" because it contains \
                 non-Envio tables. Running migrations would delete all data in this schema.\n\nTo \
                 resolve this:\n1. If you want to use this schema, first backup any important \
                 data, then drop it with: \"pnpm envio local db-migrate down\"\n2. Or specify a \
                 different schema name by setting the \"ENVIO_PG_SCHEMA\" environment variable\n3. \
                 Or manually drop the schema in your database if you're certain the data is not \
                 needed.",
                schema = self.schema()
            );
        }
        Ok(names.is_empty())
    }

    /// Creates the schema from scratch in one transaction, the config record,
    /// contract mapping and config addresses included: a schema never comes up
    /// without the record a resume checks it against.
    ///
    /// Only tables, keys, views and chain rows. The schema's read indexes make
    /// backfill writes far dearer, so they come later, from
    /// `finalizeBackfill`.
    pub(crate) async fn initialize(
        &self,
        input: &Initialize,
        instance: &str,
        is_empty_schema: bool,
    ) -> Result<()> {
        let schema = self.schema();
        let tables = [&self.raw_events, &self.deliveries]
            .into_iter()
            .chain(self.entities.iter().flatten().map(Arc::as_ref))
            .collect::<Vec<_>>();
        let chain_ids = input
            .chains
            .iter()
            .map(|chain| chain.id)
            .collect::<Vec<_>>();
        let mut ddl = Vec::new();
        // A hosted database already has a `public` schema it won't let us
        // drop, so an empty one is reused. `IF NOT EXISTS` covers one that was
        // dropped before.
        if is_empty_schema && schema == "public" {
            ddl.push(format!("CREATE SCHEMA IF NOT EXISTS \"{schema}\";"));
        } else {
            ddl.push(format!(
                "DROP SCHEMA IF EXISTS \"{schema}\" CASCADE;\nCREATE SCHEMA \"{schema}\";"
            ));
        }
        ddl.push(format!(
            "GRANT ALL ON SCHEMA \"{schema}\" TO \"{}\";",
            self.settings.pg_user
        ));
        for (name, variants) in &self.schema.enums {
            ddl.push(format!(
                "CREATE TYPE \"{schema}\".{} AS ENUM({});",
                name,
                variants
                    .iter()
                    .map(|variant| format!("'{variant}'"))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        ddl.push(format!(
            "CREATE TYPE \"{schema}\".{CHANGE_TYPE} AS ENUM('{SET}', '{DELETE}');"
        ));
        ddl.extend(internal::enum_types(schema));
        for spec in internal::tables(self.schema.sequence) {
            ddl.push(self.create_table(&spec));
        }
        for table in &tables {
            ddl.push(self.create_table(&table.spec));
        }
        ddl.extend(self.create_partitions(&chain_ids));
        // History stays unpartitioned: it is only ever read by checkpoint,
        // never by chain, so partitioning it would route every write and prune
        // nothing.
        for table in &tables {
            if let Some(entity) = &table.entity {
                ddl.push(self.create_table(&entity.spec));
            }
        }
        ddl.push(internal::pending_deliveries_index(schema));
        ddl.push(internal::views(schema));
        ddl.extend(internal::insert_chains(schema, &input.chains));

        let transaction = self.client.begin().await?;
        let outcome = async {
            transaction.batch(&ddl.join("\n")).await?;
            transaction
                .execute(
                    &internal::write_info(schema),
                    &[
                        Param::Text(input.envio_info.clone()),
                        Param::Text(instance.to_string()),
                    ],
                )
                .await?;
            transaction
                .execute(
                    &internal::insert_contracts(schema),
                    &[
                        array_literal(
                            (0..input.contract_names.len()).map(|id| Some(id.to_string())),
                        ),
                        array_literal(input.contract_names.iter().map(|name| Some(name.as_str()))),
                    ],
                )
                .await?;
            self.insert_addresses(&transaction, &input.addresses)
                .await?;
            anyhow::Ok(())
        }
        .await;
        finish(transaction, outcome).await?;
        self.indexes.reload().await
    }

    async fn insert_addresses(
        &self,
        transaction: &Transaction,
        addresses: &Addresses,
    ) -> Result<()> {
        if addresses.chain_ids.is_empty() {
            return Ok(());
        }
        transaction
            .execute(
                &internal::insert_addresses(self.schema(), self.chain_id_mode()),
                &address_params(addresses, true),
            )
            .await?;
        Ok(())
    }

    /// Brings a chain the schema doesn't have yet: its partitions, its config
    /// addresses and its row. Only one process ever adds a given chain.
    pub(crate) async fn add_chain(&self, input: &AddChain) -> Result<()> {
        let transaction = self.client.begin().await?;
        let outcome = self.insert_chain(&transaction, input).await;
        finish(transaction, outcome).await
    }

    async fn insert_chain(&self, transaction: &Transaction, input: &AddChain) -> Result<()> {
        for partition in self.create_partitions(&[input.chain.id]) {
            transaction.batch(&partition).await?;
        }
        self.insert_addresses(transaction, &input.addresses).await?;
        if let Some(insert) =
            internal::insert_chains(self.schema(), std::slice::from_ref(&input.chain))
        {
            transaction.batch(&insert).await?;
        }
        Ok(())
    }

    /// Deletes every row and cached effect output of the chains and brings each
    /// back as `add_chain` does, in one transaction. Sibling processes keep writing
    /// their own chains meanwhile: it only locks these chains' rows and
    /// partitions. Dropping a partition would wait on every sibling's
    /// transaction to lock the parent table, so it is truncated and its own
    /// indexes dropped, which leaves it as good as new for the backfill. Both
    /// come last, so a query over every chain waits on their locks only briefly.
    ///
    /// Returns whether the schema is of an older version, and got what it lacked.
    pub(crate) async fn reset_chains(&self, inputs: &[AddChain]) -> Result<bool> {
        let schema = self.schema();
        let chain_ids = inputs
            .iter()
            .map(|input| input.chain.id)
            .collect::<Vec<_>>();
        let internal_tables = internal::tables(self.schema.sequence);
        let entity_histories = self
            .entities
            .iter()
            .flatten()
            .filter_map(|table| table.entity.as_ref())
            .map(|entity| &entity.spec);
        let deletes = internal_tables
            .iter()
            .chain([&self.raw_events.spec, &self.deliveries.spec])
            .chain(entity_histories)
            .filter_map(|spec| delete_chains_query(spec, schema, &chain_ids))
            .collect::<Vec<_>>();
        let partitions = self
            .partitioned_entities()
            .flat_map(|entity| chain_ids.iter().map(|&id| entity.partition_table_name(id)))
            .collect::<Vec<_>>();
        let (index_drops, _) = self
            .client
            .query(&internal::drop_partition_indexes(schema, &partitions), &[])
            .await?;
        let index_drops = index_drops
            .iter()
            .map(|row| cell::<String>(row, 0))
            .collect::<Result<Vec<_>>>()?;
        let mut emptied = partitions;
        emptied.extend(
            self.effect_cache_names(|cache| cache.belongs_to(&chain_ids))
                .await?
                .iter()
                .map(EffectCache::table_name),
        );

        // Not otherwise: a new column waits for every write another process is in
        // the middle of.
        let read_running = internal::read_running_batches(schema);
        let params = [chain_ids_param(&[])];
        let is_of_older_version = missing_as_none(self.client.query(&read_running, &params))
            .await?
            .is_none();
        if is_of_older_version {
            self.add_what_older_versions_lack().await?;
        }
        let transaction = self.client.begin().await?;
        let outcome = async {
            for delete in &deletes {
                transaction.batch(delete).await?;
            }
            for input in inputs {
                self.insert_chain(&transaction, input).await?;
            }
            if let Some(truncate) = truncate_query(schema, &emptied) {
                transaction.batch(&truncate).await?;
            }
            for index_drop in &index_drops {
                transaction.batch(index_drop).await?;
            }
            anyhow::Ok(())
        }
        .await;
        finish(transaction, outcome).await?;
        Ok(is_of_older_version)
    }

    /// None for a schema an older envio built, which keeps none.
    pub(crate) async fn instance(&self) -> Result<Option<String>> {
        match self
            .client
            .query(&internal::read_instance(self.schema()), &[])
            .await
        {
            Ok((rows, _)) => rows.first().map(|row| cell(row, 0)).transpose(),
            // The table, or the column, an older envio didn't create.
            Err(error) if matches!(sql_state(&error), Some("42P01" | "42703")) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// The record a resume is checked against. A chain's config addresses are
    /// checked by the process that resumes it, from the rows it reads anyway.
    pub(crate) async fn read_stored_config(&self) -> Result<StoredConfig> {
        let schema = self.schema();
        let (read_info, read_contracts) = (
            internal::read_info(schema),
            internal::read_contracts(schema),
        );
        let (info, contracts) = futures_util::try_join!(
            missing_as_none(self.client.query(&read_info, &[])),
            missing_as_none(self.client.query(&read_contracts, &[])),
        )?;
        let envio_info = info
            .and_then(|(rows, _)| rows.first().map(|row| cell(row, 0)))
            .transpose()?;
        let contract_names = contracts
            .map(|(rows, _)| rows.iter().map(|row| cell(row, 0)).collect::<Result<_>>())
            .transpose()?;
        // Both join the schema in one transaction. Without either, an older
        // envio wrote it, and the address rows are shaped differently.
        if envio_info.is_none() || contract_names.is_none() {
            return Ok(StoredConfig {
                envio_info: None,
                contract_names: None,
                chains: vec![],
            });
        }
        let (chains, _) = self
            .client
            .query(&internal::read_stored_chains(schema), &[])
            .await?;
        Ok(StoredConfig {
            envio_info,
            contract_names,
            chains: chains
                .iter()
                .map(|row| {
                    Ok(ChainConfig {
                        id: cell(row, 0)?,
                        ecosystem: cell(row, 1)?,
                        start_block: cell(row, 2)?,
                        end_block: cell(row, 3)?,
                        max_reorg_depth: cell(row, 4)?,
                    })
                })
                .collect::<Result<_>>()?,
        })
    }

    /// Each chain's frontier as committed: the checkpoint its rows are readable
    /// up to.
    pub(crate) async fn read_frontier(&self) -> Result<Frontier> {
        let (rows, _) = self
            .client
            .query(&internal::read_frontier(self.schema()), &[])
            .await?;
        rows.iter()
            .map(|row| Ok((cell(row, 0)?, cell(row, 1)?)))
            .collect()
    }

    /// Where each of the chains stands, without anything a process indexing
    /// them needs besides.
    pub(crate) async fn read_chain_progress(&self, chain_ids: &[i64]) -> Result<Vec<ResumedChain>> {
        let (rows, _) = self
            .client
            .query(
                &internal::read_resumed_chains(self.schema()),
                &[chain_ids_param(chain_ids)],
            )
            .await?;
        rows.iter()
            .map(|row| {
                Ok(ResumedChain {
                    id: cell(row, 0)?,
                    start_block: cell(row, 1)?,
                    end_block: cell(row, 2)?,
                    max_reorg_depth: cell(row, 3)?,
                    first_event_block: cell(row, 4)?,
                    ready_at: cell(row, 5)?,
                    events_processed: cell(row, 6)?,
                    progress_block: cell(row, 7)?,
                    progress_block_time: cell(row, 8)?,
                    source_block: cell(row, 9)?,
                    checkpoint_id: cell(row, 10)?,
                })
            })
            .collect()
    }

    /// Everything a process indexing the chains starts from, and nothing of
    /// the chains it doesn't: a sibling process reads its own, and a table of
    /// tens of millions of addresses costs every process that reads it whole.
    pub(crate) async fn resume(&self, chain_ids: &[i64]) -> Result<Resumed> {
        let schema = self.schema();
        let read_running = internal::read_running_batches(schema);
        let (read_addresses, read_checkpoints, read_effects, read_counts, read_boundaries) = (
            internal::read_addresses_of_chains(schema),
            internal::read_reorg_checkpoints(schema),
            internal::read_effects(schema),
            internal::pending_delivery_counts(schema),
            internal::pending_rollback_boundaries(schema),
        );
        let params = [chain_ids_param(chain_ids)];
        let (
            chains,
            (address_rows, _),
            (checkpoints, _),
            (effect_rows, _),
            (count_rows, _),
            (boundary_rows, _),
            running,
            caches,
            (),
        ) = futures_util::try_join!(
            self.read_chain_progress(chain_ids),
            self.client.query(&read_addresses, &params),
            self.client.query(&read_checkpoints, &params),
            self.client.query(&read_effects, &[]),
            self.client.query(&read_counts, &params),
            self.client.query(&read_boundaries, &params),
            missing_as_none(self.client.query(&read_running, &params)),
            self.effect_caches(|cache| cache.serves(chain_ids)),
            self.indexes.reload(),
        )?;
        let has_added_what_older_versions_lack = running.is_none();
        if has_added_what_older_versions_lack {
            self.add_what_older_versions_lack().await?;
        }
        let mut addresses = Addresses::default();
        for row in &address_rows {
            addresses.chain_ids.push(cell(row, 0)?);
            addresses.addresses.push(cell(row, 1)?);
            addresses
                .contract_ids
                .push(u32::try_from(cell::<i32>(row, 2)?)?);
            addresses.registration_blocks.push(cell(row, 3)?);
        }
        Ok(Resumed {
            chains,
            addresses,
            reorg_checkpoints: checkpoints
                .iter()
                .map(|row| {
                    Ok(ReorgCheckpoint {
                        id: cell(row, 0)?,
                        chain_id: cell(row, 1)?,
                        block_number: cell(row, 2)?,
                        block_hash: cell(row, 3)?,
                    })
                })
                .collect::<Result<_>>()?,
            caches,
            effects: ResumedEffects {
                effects: effect_rows
                    .iter()
                    .map(|row| {
                        Ok(StoredEffect {
                            name: cell(row, 0)?,
                            id: cell(row, 1)?,
                            mode: EffectMode::from_stored_name(&cell::<String>(row, 2)?)?,
                        })
                    })
                    .collect::<Result<_>>()?,
                pending: count_rows
                    .iter()
                    .map(|row| {
                        Ok(PendingDeliveries {
                            effect_id: cell(row, 0)?,
                            chain_id: cell(row, 1)?,
                            count: cell(row, 2)?,
                        })
                    })
                    .collect::<Result<_>>()?,
                rollback_boundaries: deliveries(&boundary_rows)?,
            },
            left_running: running
                .map(|(rows, _)| rows)
                .unwrap_or_default()
                .iter()
                .map(|row| {
                    Ok(RunningBatch {
                        chain_id: cell(row, 0)?,
                        from_block: cell(row, 1)?,
                        to_block: cell(row, 2)?,
                        is_on_its_own: cell(row, 3)?,
                    })
                })
                .collect::<Result<_>>()?,
            has_added_what_older_versions_lack,
        })
    }

    /// For a schema an envio before indexing errors created, which its data
    /// needs no resync for.
    async fn add_what_older_versions_lack(&self) -> Result<()> {
        let schema = self.schema();
        let created = self
            .client
            .batch(&format!(
                "{}\n{}\n{}\n{}",
                internal::lock_views(schema),
                self.create_table(&internal::running_batches()),
                internal::add_indexing_error_block(schema),
                internal::views(schema)
            ))
            .await;
        match created {
            // Another process that indexes other chains created it meanwhile,
            // which `IF NOT EXISTS` doesn't see.
            Err(error) if matches!(sql_state(&error), Some("42P07" | "23505")) => Ok(()),
            created => created,
        }
    }

    /// Saves what a handler thread runs now, in place of what it ran before on
    /// `ended_chain_ids`, none of which it runs now.
    pub(crate) async fn replace_running_batches(
        &self,
        ended_chain_ids: &[i64],
        running: &[RunningBatch],
    ) -> Result<()> {
        let have_ended = self.have_running_batches_ended.lock().await;
        if *have_ended {
            return Ok(());
        }
        let column = |value: fn(&RunningBatch) -> i64| {
            array_literal(running.iter().map(|batch| Some(value(batch).to_string())))
        };
        self.client
            .execute(
                &internal::replace_running_batches(self.schema()),
                &[
                    chain_ids_param(ended_chain_ids),
                    column(|batch| batch.chain_id),
                    column(|batch| batch.from_block),
                    column(|batch| batch.to_block),
                    array_literal(
                        running
                            .iter()
                            .map(|batch| Some(batch.is_on_its_own.to_string())),
                    ),
                ],
            )
            .await?;
        Ok(())
    }

    /// The process ends, and not because of what it ran. A chain with an
    /// indexing error gets one more start on its block, as whoever starts it
    /// again may have changed what stopped it.
    pub(crate) async fn end_running_batches(
        &self,
        ended_chain_ids: &[i64],
        chain_ids_with_indexing_error: &[i64],
    ) -> Result<()> {
        // Handlers still run, so this waits for the save under way.
        *self.have_running_batches_ended.lock().await = true;
        let schema = self.schema();
        self.client
            .execute(
                &internal::delete_running_batches(schema),
                &[chain_ids_param(ended_chain_ids)],
            )
            .await?;
        self.client
            .execute(
                &internal::give_running_batches_another_start(schema),
                &[chain_ids_param(chain_ids_with_indexing_error)],
            )
            .await?;
        Ok(())
    }

    /// Registers effects, as (name, mode), and returns each with the id
    /// storage gave it.
    pub(crate) async fn register_effects(
        &self,
        effects: &[(String, EffectMode)],
    ) -> Result<Vec<(String, i32)>> {
        // In name order, so two processes registering the same effects lock
        // their rows in the same order.
        let mut effects = effects.to_vec();
        effects.sort();
        let (rows, _) = self
            .client
            .query(
                &internal::upsert_effects(self.schema()),
                &[
                    array_literal(effects.iter().map(|(name, _)| Some(name.as_str()))),
                    array_literal(effects.iter().map(|(_, mode)| Some(mode.stored_name()))),
                ],
            )
            .await?;
        rows.iter()
            .map(|row| Ok((cell(row, 0)?, cell(row, 1)?)))
            .collect()
    }

    /// Up to `limit` of one effect's pending deliveries on a chain, in key
    /// order after `after`.
    pub(crate) async fn read_pending_deliveries(
        &self,
        effect_id: i32,
        chain_id: i64,
        after: Option<DeliveryKey>,
        limit: u32,
    ) -> Result<Vec<StoredDelivery>> {
        let after = after.unwrap_or(DeliveryKey::BEFORE_ALL);
        let (rows, _) = self
            .client
            .query(
                &internal::read_pending_deliveries(self.schema()),
                &[
                    Param::Text(effect_id.to_string()),
                    Param::Text(chain_id.to_string()),
                    Param::Text(after.checkpoint_id.to_string()),
                    Param::Text(after.index.to_string()),
                    Param::Text(limit.to_string()),
                ],
            )
            .await?;
        deliveries(&rows)
    }

    /// How many of one effect's pending deliveries on a chain storage holds
    /// in key order after `after`, up to checkpoint `up_to`.
    pub(crate) async fn count_pending_deliveries(
        &self,
        effect_id: i32,
        chain_id: i64,
        after: Option<DeliveryKey>,
        up_to: i64,
    ) -> Result<i64> {
        let after = after.unwrap_or(DeliveryKey::BEFORE_ALL);
        let (rows, _) = self
            .client
            .query(
                &internal::count_pending_deliveries(self.schema()),
                &[
                    Param::Text(effect_id.to_string()),
                    Param::Text(chain_id.to_string()),
                    Param::Text(after.checkpoint_id.to_string()),
                    Param::Text(after.index.to_string()),
                    Param::Text(up_to.to_string()),
                ],
            )
            .await?;
        let row = rows
            .first()
            .ok_or_else(|| anyhow!("Counting the pending deliveries returned no row"))?;
        cell(row, 0)
    }

    /// Records where deliveries' attempts got to, in one transaction.
    pub(crate) async fn record_delivery_outcomes(&self, outcomes: &DeliveryOutcomes) -> Result<()> {
        let schema = self.schema();
        // Failures first: a row the same call finishes keeps their last
        // error, and takes its final attempt from the finishing update.
        let mut updates = Vec::new();
        if !outcomes.failed.is_empty() {
            updates.push((
                internal::record_failed_deliveries(schema),
                outcome_params(&outcomes.failed, OutcomeKind::Failed),
            ));
        }
        if !outcomes.succeeded.is_empty() {
            updates.push((
                internal::record_succeeded_deliveries(schema),
                outcome_params(&outcomes.succeeded, OutcomeKind::Succeeded),
            ));
        }
        if !outcomes.given_up.is_empty() {
            updates.push((
                internal::record_given_up_deliveries(schema),
                outcome_params(&outcomes.given_up, OutcomeKind::GivenUp),
            ));
        }
        let transaction = self.client.begin().await?;
        let outcome = async {
            for (sql, params) in &updates {
                transaction.execute(sql, params).await?;
            }
            anyhow::Ok(())
        }
        .await;
        finish(transaction, outcome).await
    }

    pub(crate) async fn set_chain_meta(&self, chains: &[ChainMeta]) -> Result<()> {
        let sql = internal::set_meta(self.schema());
        let params = chains.iter().map(meta_params).collect::<Vec<_>>();
        let updates = params
            .iter()
            .map(|params| self.client.execute(&sql, params));
        for outcome in join_all(updates).await {
            outcome?;
        }
        Ok(())
    }

    /// One transaction for every chain: they caught up together, and a crash
    /// part way through would leave some stamped and some not.
    async fn set_ready_at(&self, chain_ids: &[i64], ready_at: f64) -> Result<()> {
        let sql = internal::set_ready_at(self.schema());
        let transaction = self.client.begin().await?;
        let outcome = async {
            for chain_id in chain_ids {
                transaction
                    .execute(
                        &sql,
                        &[
                            Param::Text(ready_at.to_string()),
                            Param::Text(chain_id.to_string()),
                        ],
                    )
                    .await?;
            }
            anyhow::Ok(())
        }
        .await;
        finish(transaction, outcome).await
    }

    /// Each index commits on its own rather than in one transaction with `ready_at`: a
    /// build that dies half way through a large schema would otherwise roll
    /// back every index before it and make the retry start over. Readiness is
    /// stamped only once every one is verified, so a crash either leaves it
    /// unset and the retry finds the indexes built, or commits readiness the
    /// schema backs.
    pub(crate) async fn finalize_backfill(&self, chain_ids: &[i64], ready_at: f64) -> Result<()> {
        let start = std::time::Instant::now();
        let built = self
            .indexes
            .finalize(self.schema_indexes(chain_ids))
            .await?;
        self.set_ready_at(chain_ids, ready_at).await?;
        // Only when something was built: the wait this closes is the build,
        // and the stamp on its own is not one anybody waited through.
        if built > 0 {
            self.indexes.report(IndexEvent::Committed {
                count: count_to_js(built),
                seconds: start.elapsed().as_secs_f64(),
            });
        }
        Ok(())
    }

    /// Every index the schema promises for the given chains.
    pub(crate) fn schema_indexes(&self, chain_ids: &[i64]) -> Vec<IndexDefinition> {
        schema_indexes::schema_indexes(&self.schema, chain_ids)
    }

    pub(crate) async fn prune_checkpoints(&self, bounds: &Bounds) -> Result<()> {
        self.client
            .execute(
                &internal::prune_checkpoints(self.schema(), bounds.sequence)?,
                &bound_params(bounds),
            )
            .await?;
        Ok(())
    }

    pub(crate) async fn prune_history(&self, entity: &Entity, bounds: &Bounds) -> Result<()> {
        let entity = self.entity_table_or_err(entity)?.entity_history()?;
        self.client
            .execute(
                &entity.history.prune(self.schema(), bounds.sequence)?,
                &bound_params(bounds),
            )
            .await?;
        Ok(())
    }

    pub(crate) async fn rollback_target_checkpoint(
        &self,
        chain_id: i64,
        block_number: i32,
    ) -> Result<Option<i64>> {
        let (rows, _) = self
            .client
            .query(
                &internal::rollback_target_checkpoint(self.schema()),
                &[
                    Param::Text(chain_id.to_string()),
                    Param::Text(block_number.to_string()),
                ],
            )
            .await?;
        rows.first().map(|row| cell(row, 0)).transpose()
    }

    pub(crate) async fn rollback_progress_diff(
        &self,
        bounds: &Bounds,
    ) -> Result<Vec<ProgressDiff>> {
        let (rows, _) = self
            .client
            .query(
                &internal::rollback_progress_diff(self.schema(), bounds.sequence)?,
                &bound_params(bounds),
            )
            .await?;
        rows.iter()
            .map(|row| {
                Ok(ProgressDiff {
                    chain_id: cell(row, 0)?,
                    events_processed: cell(row, 1)?,
                    progress_block: cell(row, 2)?,
                })
            })
            .collect()
    }

    /// The ids a rollback removes, and the history rows it restores from.
    pub(crate) async fn rollback_data(
        &self,
        entity: &Entity,
        bounds: &Bounds,
    ) -> Result<(ResultSet, ResultSet)> {
        let history = &self.entity_table_or_err(entity)?.entity_history()?.history;
        let params = bound_params(bounds);
        let removed = history.removed_ids(self.schema(), bounds.sequence)?;
        let restored = history.pre_target_rows(self.schema(), bounds.sequence)?;
        let ((removed, removed_columns), (restored, restored_columns)) = futures_util::try_join!(
            self.client.query(&removed, &params),
            self.client.query(&restored, &params),
        )?;
        rows::rollback(
            decode_rows(&removed, &removed_columns)?,
            decode_rows(&restored, &restored_columns)?,
        )
    }

    /// The effect caches the schema holds that `wanted` keeps.
    async fn effect_cache_names(
        &self,
        wanted: impl Fn(&EffectCache) -> bool,
    ) -> Result<Vec<EffectCache>> {
        let (rows, _) = self
            .client
            .query(&internal::effect_cache_tables(self.schema()), &[])
            .await?;
        Ok(rows
            .iter()
            .map(|row| cell::<String>(row, 0))
            .collect::<Result<Vec<_>>>()?
            .iter()
            .filter_map(|table_name| EffectCache::from_table_name(table_name))
            .filter(|cache| wanted(cache))
            .collect())
    }

    /// The effect caches the schema holds that `wanted` keeps, each with its
    /// row count. Only those are counted: a count is a scan of the table.
    pub(crate) async fn effect_caches(
        &self,
        wanted: impl Fn(&EffectCache) -> bool,
    ) -> Result<Vec<StoredCache>> {
        let schema = self.schema();
        let caches = self.effect_cache_names(wanted).await?;
        self.stored_caches
            .lock()
            .extend(caches.iter().map(EffectCache::table_name));
        let counts_sql = caches
            .iter()
            .map(|cache| internal::count_rows(schema, &cache.table_name()))
            .collect::<Vec<_>>();
        let counts = join_all(counts_sql.iter().map(|sql| self.client.query(sql, &[]))).await;
        caches
            .into_iter()
            .zip(counts)
            .map(|(cache, counted)| {
                let (rows, _) = counted?;
                Ok(StoredCache {
                    cache,
                    rows: rows.first().map_or(Ok(0), |row| cell(row, 0))?,
                })
            })
            .collect()
    }

    /// Whether an effect's outputs can be read from its cache.
    pub(crate) fn holds_effect_cache(&self, table: &str) -> bool {
        self.stored_caches.lock().contains(table)
    }

    pub(crate) async fn upload_effect_cache(&self, files: &[CacheFile]) -> Result<()> {
        let schema = self.schema();
        let uploads = files.iter().map(|file| async move {
            let table = self.effect_cache_table(&file.table);
            self.client.batch(&self.create_table(&table.spec)).await?;
            self.client
                .copy_in(
                    &format!(
                        "COPY \"{schema}\".\"{}\" FROM STDIN WITH (FORMAT text, HEADER)",
                        table.name()
                    ),
                    &file.path,
                )
                .await
                .with_context(|| format!("Failed uploading {}", file.path))
        });
        for outcome in join_all(uploads).await {
            outcome?;
        }
        Ok(())
    }

    pub(crate) async fn dump_effect_cache(&self, files: &[CacheFile]) -> Result<()> {
        let schema = self.schema();
        let dumps = files.iter().map(|dump| {
            let sql = format!(
                "COPY {}.{} TO STDOUT WITH (FORMAT text, HEADER)",
                internal::quote_ident(schema),
                internal::quote_ident(&dump.table)
            );
            async move {
                dump.replace_with(async |file| self.client.copy_out(&sql, file).await)
                    .await
            }
        });
        for outcome in join_all(dumps).await {
            outcome?;
        }
        Ok(())
    }

    pub(crate) async fn load_where(
        &self,
        table_name: &str,
        conditions: Vec<Condition>,
    ) -> Result<ResultSet> {
        let (sql, params) = select::load_query(self.schema(), table_name, conditions)?;
        let (rows, columns) = self.client.query(&sql, &params).await?;
        into_result(&rows, &columns)
    }

    pub(crate) async fn reset(&self) -> Result<()> {
        self.client
            .batch(&format!(
                "DROP SCHEMA IF EXISTS \"{}\" CASCADE;",
                self.schema()
            ))
            .await?;
        // The schema's types are gone with it, and a statement prepared against
        // them cannot be executed again.
        self.client.forget_prepared();
        Ok(())
    }

    /// Writes a batch in one transaction, and the effect caches beside it.
    ///
    /// The caches stay outside: they are never rolled back, and keeping them
    /// out keeps their writes off the connection the batch holds.
    ///
    /// Nothing commits unless every statement succeeded and the handoff says
    /// to.
    ///
    /// A connection lost before the COMMIT went out is `Unwritten`: the server
    /// rolls back a transaction whose session ends. So is a COMMIT held back
    /// because the connection was already known gone. One lost while the
    /// COMMIT was in flight is `Uncertain`: the server may have committed before
    /// it went. Neither is one whose caches failed for another reason, which
    /// writing again would only repeat.
    pub(crate) async fn write_batch(
        &self,
        batch: &Batch,
        mut handoff: Handoff,
    ) -> std::result::Result<(), WriteError> {
        let before_commit = |error: WriteError| match error {
            WriteError::Failed(failure) if is_connection_lost(&failure.error) => {
                WriteError::Unwritten(failure)
            }
            error @ (WriteError::Failed(_)
            | WriteError::Gated
            | WriteError::Unwritten(_)
            | WriteError::Uncertain(_)) => error,
        };
        // Moved in, so the handoff goes as soon as the transaction is done and a
        // store waiting on its word never waits on the caches too.
        let transactional = async move {
            let transaction = self.client.begin().await.map_err(|error| {
                before_commit(Failure::new("Failed opening the batch's transaction", error).into())
            })?;
            let outcome = async {
                if let Some(rollback) = &batch.rollback {
                    self.write_rollback(&transaction, rollback).await?;
                }
                self.write_changes(&transaction, batch).await?;
                if !handoff.ready_to_commit().await {
                    return Err(WriteError::Gated);
                }
                Ok(())
            }
            .await;
            match outcome {
                Ok(()) => {
                    let committed = transaction.commit().await;
                    handoff.report_commit(committed.is_ok());
                    committed.map_err(|error| {
                        let never_sent = was_never_sent(&error);
                        let lost = is_connection_lost(&error);
                        let failure = Failure::new("Failed committing the batch", error);
                        if never_sent {
                            WriteError::Unwritten(failure)
                        } else if lost {
                            WriteError::Uncertain(failure)
                        } else {
                            failure.into()
                        }
                    })
                }
                Err(error) => {
                    // The statement that failed is what to report; a rollback
                    // failing after it would only say the connection is gone.
                    let _ = transaction.rollback().await;
                    Err(before_commit(error))
                }
            }
        };
        let caches = async {
            let writes = batch.effect_caches.iter().map(|write| async move {
                let table = self.effect_cache_table(&write.table);
                if !self.holds_effect_cache(&write.table) {
                    let fail = |error| Failure::new(insert_context(table.name()), error);
                    let create = self.create_table(&table.spec);
                    self.client.batch(&create).await.map_err(fail)?;
                }
                self.insert_rows(None, &table, &write.rows, &last_of_each_id(&write.rows))
                    .await?;
                self.stored_caches.lock().insert(write.table.clone());
                Ok(())
            });
            settle(join_all(writes).await)
        };
        let (written, cached) = tokio::join!(transactional, caches);
        batch_outcome(written, cached)
    }

    async fn write_rollback(
        &self,
        transaction: &Transaction,
        rollback: &RollbackWrite,
    ) -> std::result::Result<(), Failure> {
        let schema = self.schema();
        let params = bound_params(&rollback.bounds);
        let mut statements = Vec::new();
        for table in self.entities.iter().flatten() {
            let sql = table
                .entity_history()
                .and_then(|entity| entity.history.rollback(schema, rollback.bounds.sequence))
                .map_err(|error| Failure::new("Failed rolling back the history", error))?;
            statements.push(execute(
                transaction,
                format!("Failed rolling back the history of \"{}\"", table.name()),
                sql,
                params.clone(),
            ));
        }
        statements.push(execute(
            transaction,
            "Failed rolling back the checkpoints",
            internal::rollback_checkpoints(schema, rollback.bounds.sequence)
                .map_err(|error| Failure::new("Failed rolling back the checkpoints", error))?,
            params.clone(),
        ));
        // Before the batch's own inserts, so the deliveries of the blocks it
        // replays are never taken for those of the blocks it removed.
        let mut cancel_params = params;
        cancel_params.push(Param::Text(rollback.cancelled_at.to_string()));
        statements.push(execute(
            transaction,
            "Failed cancelling the deliveries of the rolled back blocks",
            internal::cancel_deliveries(schema, rollback.bounds.sequence).map_err(|error| {
                Failure::new(
                    "Failed cancelling the deliveries of the rolled back blocks",
                    error,
                )
            })?,
            cancel_params,
        ));
        // Before the batch's own progress write, so a chain the batch also
        // progressed keeps the batch's later value.
        let progress_sql = internal::set_progress(schema);
        for progress in &rollback.progress {
            statements.push(execute(
                transaction,
                "Failed rolling back the chains' progress",
                progress_sql.clone(),
                progress_params(progress),
            ));
        }
        // Before the batch's own inserts, so an address registered again lands
        // after its old row is gone.
        if !rollback.removed_addresses.chain_ids.is_empty() {
            statements.push(execute(
                transaction,
                "Failed rolling back the registered addresses",
                internal::delete_addresses(schema, self.chain_id_mode()),
                address_params(&rollback.removed_addresses, false),
            ));
        }
        settle(join_all(statements).await)
    }

    async fn write_changes(
        &self,
        transaction: &Transaction,
        batch: &Batch,
    ) -> std::result::Result<(), Failure> {
        let schema = self.schema();
        let chain_id_mode = self.chain_id_mode();
        let mut statements: Vec<Statement<'_>> = Vec::new();

        let progress_sql = internal::set_progress(schema);
        for progress in &batch.progress {
            statements.push(execute(
                transaction,
                "Failed writing the chains' progress",
                progress_sql.clone(),
                progress_params(progress),
            ));
        }
        if let Some(rows) = &batch.raw_events {
            statements.push(Box::pin(self.insert(
                Some(transaction),
                &self.raw_events,
                rows,
            )));
        }
        if let Some(rows) = &batch.deliveries {
            statements.push(Box::pin(self.insert(
                Some(transaction),
                &self.deliveries,
                rows,
            )));
        }
        for changes in &batch.changes {
            if changes.entity.postgres {
                statements.push(Box::pin(self.write_entity(
                    transaction,
                    changes,
                    batch.diff_checkpoint(changes.chain_id),
                )));
            }
        }
        let meta_sql = internal::set_meta(schema);
        for meta in &batch.chain_meta {
            statements.push(execute(
                transaction,
                "Failed writing the chains' metadata",
                meta_sql.clone(),
                meta_params(meta),
            ));
        }
        if !batch.addresses.chain_ids.is_empty() {
            statements.push(execute(
                transaction,
                "Failed writing the registered addresses",
                internal::insert_addresses(schema, chain_id_mode),
                address_params(&batch.addresses, true),
            ));
        }
        if !batch.frontier.is_empty() {
            statements.push(execute(
                transaction,
                "Failed writing the chains' checkpoint",
                internal::set_frontier(schema, chain_id_mode),
                frontier_params(&batch.frontier),
            ));
        }
        // Only the checkpoints a rollback can reach back to: those anchoring
        // history a chain keeps.
        let checkpoints = batch.checkpoints.keeping_history();
        if !checkpoints.ids.is_empty() {
            statements.push(execute(
                transaction,
                "Failed writing the checkpoints",
                internal::insert_checkpoints(schema, chain_id_mode),
                checkpoint_params(&checkpoints),
            ));
        }

        settle(join_all(statements).await)
    }

    /// One entity's share of the batch: the latest state of every id it
    /// changed, and when its scope keeps history, every change leading to it.
    /// The backfill runs first: it copies the rows the other statements are
    /// about to change.
    async fn write_entity(
        &self,
        transaction: &Transaction,
        changes: &ChangeSet,
        diff: Option<i64>,
    ) -> std::result::Result<(), Failure> {
        let schema = self.schema();
        let entity = &changes.entity;
        let history_context = || format!("Failed writing the history of \"{}\"", entity.name);
        let insert_failure = |error| Failure::new(insert_context(&entity.name), error);
        let table = self.entity_table_or_err(entity).map_err(insert_failure)?;
        let history = table.entity_history().map_err(insert_failure)?;
        let projection = changes.project(diff);
        let stored_in = entity.table_name_in_scope(changes.chain_id);
        let staged = StagedRows {
            table,
            columns: changes.fields(),
            stored_in: &stored_in,
        };
        let ids = |rows: &[usize]| -> Result<Param> {
            let id = Source::Staged {
                column: changes.id_column(),
                render: Render::Plain,
            };
            Ok(write::unnest_params(&[id], rows)?.remove(0))
        };
        let chain_id = changes.chain_id.map(|chain_id| chain_id.to_string());

        if !projection.backfill.is_empty() {
            let backfill = ids(&projection.backfill)
                .map_err(|error| Failure::new(history_context(), error))?;
            transaction
                .execute(
                    &history.history.backfill(schema, changes.chain_id),
                    &[backfill],
                )
                .await
                .map_err(|error| Failure::new(history_context(), error))?;
        }
        let mut statements: Vec<Statement<'_>> = Vec::new();
        if !projection.history_deletes.is_empty() {
            let mut params = vec![
                ids(&projection.history_deletes)
                    .map_err(|error| Failure::new(history_context(), error))?,
                array_literal(
                    projection
                        .history_deletes
                        .iter()
                        .map(|&row| Some(changes.checkpoint(row).to_string())),
                ),
            ];
            if let Some(chain_id) = &chain_id {
                params.push(Param::Text(chain_id.clone()));
            }
            statements.push(execute(
                transaction,
                history_context(),
                history
                    .history
                    .insert_delete_rows(schema, chain_id.is_some()),
                params,
            ));
        }
        if !projection.history_sets.is_empty() {
            let mut sources = table.sources(changes.rows.columns());
            sources.extend(chain_id.as_deref().map(Source::Repeated));
            sources.push(Source::Staged {
                column: changes.checkpoints(),
                render: Render::Plain,
            });
            sources.push(Source::Repeated(SET));
            statements.push(Box::pin(self.run_insert(
                Some(transaction),
                &history.spec,
                sources,
                &projection.history_sets,
                staged,
            )));
        }
        if !projection.sets.is_empty() {
            let mut sources = table.sources(changes.rows.columns());
            sources.extend(chain_id.as_deref().map(Source::Repeated));
            statements.push(Box::pin(self.run_insert(
                Some(transaction),
                &table.spec,
                sources,
                &projection.sets,
                staged,
            )));
        }
        if !projection.deletes.is_empty() {
            let deletes = ids(&projection.deletes).map_err(insert_failure)?;
            statements.push(execute(
                transaction,
                format!("Failed deleting \"{}\" from storage by ids", entity.name),
                history.history.delete_entities(schema, changes.chain_id),
                vec![deletes],
            ));
        }
        settle(join_all(statements).await)
    }

    /// Inserts every staged row into a table, in the transaction when there
    /// is one.
    async fn insert(
        &self,
        transaction: Option<&Transaction>,
        table: &Table,
        rows: &Arena,
    ) -> std::result::Result<(), Failure> {
        let all = (0..rows.rows()).collect::<Vec<_>>();
        self.insert_rows(transaction, table, rows, &all).await
    }

    async fn insert_rows(
        &self,
        transaction: Option<&Transaction>,
        table: &Table,
        rows: &Arena,
        inserted: &[usize],
    ) -> std::result::Result<(), Failure> {
        self.run_insert(
            transaction,
            &table.spec,
            table.sources(rows.columns()),
            inserted,
            StagedRows {
                table,
                columns: rows.columns(),
                stored_in: table.name(),
            },
        )
        .await
    }

    async fn run_insert(
        &self,
        transaction: Option<&Transaction>,
        spec: &TableSpec,
        sources: Vec<Source<'_>>,
        rows: &[usize],
        staged: StagedRows<'_>,
    ) -> std::result::Result<(), Failure> {
        let target = &spec.table_name;
        let fail = |error| Failure::new(insert_context(target), error);
        let columns = spec.columns.get(..sources.len()).ok_or_else(|| {
            fail(anyhow!(
                "Internal error: {} values for {} columns",
                sources.len(),
                spec.columns.len()
            ))
        })?;
        let sql = insert::unnest_query(
            &spec.table_name,
            columns,
            self.schema(),
            staged.table.append_only,
            self.settings.numeric_array_as_text,
            self.chain_id_mode(),
        );
        // A few at a time: all at once, every run's message would be encoded
        // before the first is sent; one at a time, the server would wait while
        // the next is encoded. Outcomes arrive in order, so the first failure
        // is the cause and not the aborted-transaction cascade after it.
        let runs = write::runs(&sources, rows, STATEMENT_BYTES);
        // Built up front, a statement is still encoded only when it is polled.
        let statements = runs
            .iter()
            .map(|run| self.insert_run(transaction, &sql, &sources, run))
            .collect::<Vec<_>>();
        let mut outcomes = futures_util::stream::iter(statements).buffered(RUNS_IN_FLIGHT);
        while let Some((run, outcome)) = outcomes.next().await {
            outcome.map_err(|error| {
                if sql_state(&error) == Some(index_row::PROGRAM_LIMIT_EXCEEDED) {
                    let oversized = self.oversized_value(staged, run);
                    Failure::new(index_row::explain_insert(target, oversized), error)
                } else {
                    fail(error)
                }
            })?;
        }
        Ok(())
    }

    /// One run of an insert's rows, as a statement of its own.
    async fn insert_run<'r>(
        &self,
        transaction: Option<&Transaction>,
        sql: &str,
        sources: &[Source<'_>],
        run: &'r [usize],
    ) -> (&'r [usize], Result<u64>) {
        let params = sources
            .iter()
            .map(|source| UnnestArray { source, rows: run })
            .collect::<Vec<_>>();
        let outcome = match transaction {
            Some(transaction) => transaction.execute(sql, &params).await,
            None => self.client.execute(sql, &params).await,
        };
        (run, outcome)
    }

    /// The first indexed value among the rows over the btree limit.
    fn oversized_value(
        &self,
        staged: StagedRows<'_>,
        rows: &[usize],
    ) -> Option<index_row::Oversized> {
        let StagedRows {
            table,
            columns,
            stored_in,
        } = staged;
        let indexed = self.indexes.btree_columns(stored_in);
        let id = table
            .fields
            .iter()
            .position(|field| field.name == schema::ID_FIELD)?;
        rows.iter().find_map(|&row| {
            table
                .fields
                .iter()
                .zip(columns)
                .find_map(|(field, column)| {
                    // A fixed-width or null cell has no bytes to count.
                    let value = column.bytes_at(row);
                    (value.len() > index_row::BTREE_MAX_ITEM_BYTES
                        && indexed.contains(&field.pg_column))
                    .then(|| index_row::Oversized {
                        column: field.pg_column.clone(),
                        id: String::from_utf8_lossy(columns[id].bytes_at(row)).into_owned(),
                        value: match column.kind() {
                            ColumnKind::Bytes => value
                                .iter()
                                .fold("0x".to_string(), |hex, byte| hex + &format!("{byte:02x}")),
                            ColumnKind::F64
                            | ColumnKind::U64
                            | ColumnKind::I64
                            | ColumnKind::Text
                            | ColumnKind::List => String::from_utf8_lossy(value).into_owned(),
                        },
                        bytes: value.len(),
                    })
                })
        })
    }
}

fn deliveries(rows: &[Row]) -> Result<Vec<StoredDelivery>> {
    rows.iter()
        .map(|row| {
            Ok(StoredDelivery {
                chain_id: cell(row, 0)?,
                checkpoint_id: cell(row, 1)?,
                index: cell(row, 2)?,
                effect_id: cell(row, 3)?,
                is_rollback_boundary: cell(row, 4)?,
                input: cell(row, 5)?,
                attempt_count: cell(row, 6)?,
                first_attempted_at: cell(row, 7)?,
                last_attempted_at: cell(row, 8)?,
            })
        })
        .collect()
}

/// The outcomes as the arrays `internal::delivery_outcomes(kind)` unnests, in
/// its order, each error cut to what a delivery keeps.
fn outcome_params(outcomes: &[DeliveryOutcome], kind: OutcomeKind) -> Vec<Param> {
    let mut params = vec![
        array_literal(outcomes.iter().map(|o| Some(o.chain_id.to_string()))),
        array_literal(outcomes.iter().map(|o| Some(o.checkpoint_id.to_string()))),
        array_literal(outcomes.iter().map(|o| Some(o.index.to_string()))),
        array_literal(outcomes.iter().map(|o| Some(o.attempt_count.to_string()))),
        array_literal(
            outcomes
                .iter()
                .map(|o| Some(o.first_attempted_at.to_string())),
        ),
        array_literal(
            outcomes
                .iter()
                .map(|o| Some(o.last_attempted_at.to_string())),
        ),
    ];
    if kind.records_end() {
        params.push(array_literal(
            outcomes
                .iter()
                .map(|o| Some(o.attempt_ended_at.to_string())),
        ));
    }
    if kind.records_error() {
        params.push(array_literal(outcomes.iter().map(|o| {
            o.error
                .as_ref()
                .map(|error| error.chars().take(DELIVERY_ERROR_CHARS).collect::<String>())
        })));
    }
    params
}

/// A cell as the type its reader expects, or an error naming the column. A
/// schema holding something else would otherwise panic, which reaches
/// JavaScript as "Panic in async function" and nothing more.
pub(super) fn cell<'a, T: tokio_postgres::types::FromSql<'a>>(
    row: &'a Row,
    index: usize,
) -> Result<T> {
    row.try_get(index).with_context(|| {
        let column = row.columns().get(index).map_or("?", |column| column.name());
        format!("Failed reading the stored \"{column}\" column")
    })
}

fn insert_context(table_name: &str) -> String {
    format!("Failed to insert items into table \"{table_name}\"")
}

fn checkpoint_params(checkpoints: &Checkpoints) -> Vec<Param> {
    vec![
        array_literal(checkpoints.ids.iter().map(|id| Some(id.to_string()))),
        array_literal(checkpoints.chain_ids.iter().map(|id| Some(id.to_string()))),
        array_literal(
            checkpoints
                .block_numbers
                .iter()
                .map(|block| Some(block.to_string())),
        ),
        array_literal(checkpoints.block_hashes.iter().map(Option::as_ref)),
        array_literal(
            checkpoints
                .events_processed
                .iter()
                .map(|count| Some(count.to_string())),
        ),
    ]
}

fn progress_params(progress: &Progress) -> Vec<Param> {
    vec![
        Param::Text(progress.chain_id.to_string()),
        Param::Text(progress.progress_block.to_string()),
        progress
            .progress_block_time
            .map_or(Param::Null, |time| Param::Text(time.to_string())),
        Param::Text(progress.events_processed.to_string()),
        Param::Text(progress.source_block.to_string()),
    ]
}

fn meta_params(meta: &ChainMeta) -> Vec<Param> {
    vec![
        Param::Text(meta.chain_id.to_string()),
        Param::Text(meta.buffer_block.to_string()),
        meta.first_event_block
            .map_or(Param::Null, |block| Param::Text(block.to_string())),
        meta.ready_at
            .map_or(Param::Null, |time| Param::Text(time.to_string())),
        Param::Text(meta.is_hyper_sync.to_string()),
        meta.indexing_error_block
            .map_or(Param::Null, |block| Param::Text(block.to_string())),
    ]
}

/// Commits a transaction whose statements all succeeded, and otherwise rolls
/// it back and reports what failed.
async fn finish(transaction: Transaction, outcome: Result<()>) -> Result<()> {
    match outcome {
        Ok(()) => transaction.commit().await,
        Err(error) => {
            let _ = transaction.rollback().await;
            Err(error)
        }
    }
}

/// What a read gets from a schema an older envio initialized without the
/// table.
async fn missing_as_none<T>(read: impl Future<Output = Result<T>>) -> Result<Option<T>> {
    match read.await {
        Ok(value) => Ok(Some(value)),
        Err(error) if sql_state(&error) == Some("42P01") => Ok(None),
        Err(error) => Err(error),
    }
}

/// An array literal of already-rendered elements, each quoted: inside quotes
/// only the quote and the backslash mean anything, so this doesn't have to
/// know what the element type treats as special.
pub(crate) fn array_literal<S: AsRef<str>>(elements: impl IntoIterator<Item = Option<S>>) -> Param {
    let mut literal = String::from("{");
    for (index, element) in elements.into_iter().enumerate() {
        if index > 0 {
            literal.push(',');
        }
        match element {
            None => literal.push_str("NULL"),
            Some(element) => {
                literal.push('"');
                for character in element.as_ref().chars() {
                    if character == '"' || character == '\\' {
                        literal.push('\\');
                    }
                    literal.push(character);
                }
                literal.push('"');
            }
        }
    }
    literal.push('}');
    Param::Text(literal)
}

fn bytea(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(2 + bytes.len() * 2);
    text.push_str("\\x");
    for byte in bytes {
        text.push_str(&format!("{byte:02x}"));
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::schema::test_support;

    fn counter(chain_id_column: Option<&str>) -> Table {
        let entity = test_support::entity(
            "Counter",
            vec![
                test_support::id(),
                Field::new("count", FieldType::BigInt { precision: None }),
            ],
            chain_id_column,
        );
        Table::entity(
            &entity,
            &Settings {
                pg_schema: "public".to_string(),
                pg_user: "postgres".to_string(),
                numeric_array_as_text: false,
            },
            ChainIdMode::Int32,
        )
        .unwrap()
    }

    /// A per-chain entity's rows are only comparable within a chain, so its
    /// history is keyed by the chain too, which a delete row never nulls.
    #[test]
    fn history_is_keyed_by_the_entitys_chain_and_the_checkpoint() {
        let history_ddl = |table: Table| {
            create_table_query(
                &table.entity.unwrap().spec,
                "public",
                false,
                ChainIdMode::Int32,
            )
        };
        assert_eq!(
            (
                history_ddl(counter(Some("chainId"))),
                history_ddl(counter(None)),
            ),
            (
                "CREATE TABLE IF NOT EXISTS \"public\".\"envio_history_Counter\"(\"id\" TEXT NOT \
                 NULL, \"count\" NUMERIC, \"chainId\" INTEGER NOT NULL, \"envio_checkpoint_id\" \
                 BIGINT NOT NULL, \"envio_change\" \"public\".ENVIO_HISTORY_CHANGE NOT NULL, \
                 PRIMARY KEY(\"id\", \"chainId\", \"envio_checkpoint_id\"));"
                    .to_string(),
                "CREATE TABLE IF NOT EXISTS \"public\".\"envio_history_Counter\"(\"id\" TEXT NOT \
                 NULL, \"count\" NUMERIC, \"envio_checkpoint_id\" BIGINT NOT NULL, \
                 \"envio_change\" \"public\".ENVIO_HISTORY_CHANGE NOT NULL, PRIMARY KEY(\"id\", \
                 \"envio_checkpoint_id\"));"
                    .to_string(),
            )
        );
    }

    #[test]
    fn an_element_is_quoted_and_a_missing_one_is_null() {
        assert_eq!(
            array_literal([Some("a\"b\\c"), None, Some("")]),
            Param::Text("{\"a\\\"b\\\\c\",NULL,\"\"}".to_string())
        );
    }

    #[test]
    fn bytes_are_written_as_a_hex_bytea() {
        assert_eq!(
            array_literal([Some(bytea(&[0, 255, 16]))]),
            Param::Text("{\"\\\\x00ff10\"}".to_string())
        );
    }

    fn outcome_of(outcome: std::result::Result<(), WriteError>) -> String {
        match outcome {
            Ok(()) => "written".to_string(),
            Err(WriteError::Unwritten(failure)) => format!("unwritten: {}", failure.context),
            Err(WriteError::Uncertain(failure)) => format!("uncertain: {}", failure.context),
            Err(WriteError::Failed(failure)) => format!("failed: {}", failure.context),
            Err(WriteError::Gated) => "gated".to_string(),
        }
    }

    fn connection_lost(context: &str) -> Failure {
        Failure::new(
            context,
            anyhow::Error::new(std::io::Error::from(std::io::ErrorKind::ConnectionReset)),
        )
    }

    /// The batch is written again only when nothing of it can fail the same
    /// way twice. A cache insert the server refused for good is what stops it,
    /// so that is the failure an operator has to see.
    #[test]
    fn a_cache_failure_that_would_repeat_is_the_one_reported() {
        let refused = || {
            Failure::new(
                "Failed to insert items into table \"envio_effect_price\"",
                anyhow!("permission denied for table envio_effect_price"),
            )
        };
        let unwritten = || {
            Err(WriteError::Unwritten(connection_lost(
                "Failed opening the batch's transaction",
            )))
        };

        assert_eq!(
            (
                outcome_of(batch_outcome(unwritten(), Err(refused()))),
                outcome_of(batch_outcome(
                    unwritten(),
                    Err(connection_lost(
                        "Failed to insert items into table \"envio_effect_price\""
                    ))
                )),
                outcome_of(batch_outcome(Ok(()), Err(refused()))),
            ),
            (
                "failed: Failed to insert items into table \"envio_effect_price\"".to_string(),
                "unwritten: Failed opening the batch's transaction".to_string(),
                "failed: Failed to insert items into table \"envio_effect_price\"".to_string(),
            )
        );
    }

    fn bounds(sequence: Sequence) -> Bounds {
        Bounds {
            sequence,
            frontier: Frontier::from([(1, 9), (137, 2)]),
        }
    }

    /// The two arrays are read positionally by the unnest relation, so a chain
    /// paired with another chain's bound would narrow the wrong rows.
    #[test]
    fn per_chain_bounds_pair_each_chain_with_its_own_id() {
        assert_eq!(
            bound_params(&bounds(Sequence::PerChain)),
            vec![
                Param::Text("{\"1\",\"137\"}".to_string()),
                Param::Text("{\"9\",\"2\"}".to_string()),
            ]
        );
    }

    /// Every chain is held to one id under a shared sequence, and it has to be
    /// the lowest: a higher one would leave another chain's rows above its own
    /// bound.
    #[test]
    fn shared_bounds_collapse_to_the_lowest_id() {
        assert_eq!(
            bound_params(&bounds(Sequence::SharedAcrossChains)),
            vec![Param::Text("2".to_string())]
        );
    }

    #[test]
    fn the_cascade_is_never_the_failure_reported() {
        let cascade = Failure::new(
            "second",
            anyhow::Error::new(super::super::error::Aborted("aborted")),
        );
        let cause = Failure::new("first", anyhow!("value out of range"));
        assert_eq!(
            first_cause(vec![cascade, cause], |failure| &failure.error)
                .map(|failure| failure.context),
            Some("first".to_string())
        );
    }
}
