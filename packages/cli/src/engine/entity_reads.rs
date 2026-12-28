//! The entity rows between batches, as the engine keeps and serves them: each
//! batch's staged changes are kept, and a handler's read is answered from what
//! is kept and storage, merged.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

use anyhow::{Context as _, Result};
use parking_lot::MutexGuard;

use serde_json::json;

use super::commits::{DiffCheckpoint, StagedPart, StagedTable};
use super::entities::filter::{Filter, Shape};
use super::entities::value::{Key, Row};
use super::entities::{Found, Frontier, Restored, Snapshot, Table};
use super::entity_rows::{
    StagedChanges, ids_result, result_rows, rollback_changes, shape_of, staged_rollback, write_row,
};
use super::host::{HostRequest, ReadTime, Refusal, RolledBackRows};
use super::row_loader::{Landed, RowsQuery};
use super::tasks::{Failure, Outcome};
use super::write::{
    LOST_CONNECTION_MESSAGE, RETRY_DEADLINE_MS, UNREACHABLE_MESSAGE, retry_delay_ms,
};
use super::{Engine, TaskError, TaskResult};
use crate::entity_filter::{Condition, Operator};
use crate::js_number::{count_to_js, u64_to_js};
use crate::js_value::JsTape;
use crate::logger::Level;
use crate::storage::columnar::Arena;
use crate::storage::postgres::error::{is_connection_lost, message_of};
use crate::storage::rows::ResultSet;
use crate::storage::schema::{Entity, Schema};
use crate::storage::stores::Stores;
use crate::storage::types::Bounds;

/// The values of a filter an error names.
const MAX_VALUES_NAMED: usize = 3;

/// What a load filtered on, for an error to name.
pub(super) fn describe(conditions: &[Condition]) -> String {
    conditions
        .iter()
        .filter(|condition| !condition.is_chain_id)
        .map(|condition| {
            let mut values: Vec<String> = condition
                .values
                .iter()
                .take(MAX_VALUES_NAMED)
                .map(|elements| {
                    elements
                        .iter()
                        .map(|element| element.as_deref().unwrap_or("null"))
                        .collect::<Vec<_>>()
                        .join(",")
                })
                .collect();
            let unnamed = condition.values.len() - values.len();
            if unnamed > 0 {
                values.push(format!("{unnamed} more"));
            }
            format!(
                "\"{}\" {:?} {}",
                condition.column,
                condition.operator,
                values.join(", ")
            )
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// Every entity of the schema with how its fields compare, by index.
pub(super) fn shaped_entities(schema: &Schema) -> Result<Vec<(Arc<Entity>, Shape)>> {
    schema
        .entities
        .iter()
        .map(|entity| Ok((entity.clone(), shape_of(entity, schema.chain_id_mode)?)))
        .collect()
}

/// What storage may not have yet of the tables a read asks for, as it starts.
struct UncommittedView {
    tables: BTreeMap<Table, Arc<Snapshot<StagedChanges>>>,
    /// The last batch storage has.
    committed: u64,
}

/// Rows taken in or looked up at once: JavaScript looks up rows of its own in
/// between.
const ROWS_PER_HOLD: usize = 32;

fn name_ids(mut template: Vec<Condition>, ids: Vec<Vec<Option<String>>>) -> Vec<Condition> {
    if let Some(condition) = template.iter_mut().find(|condition| !condition.is_chain_id) {
        condition.operator = Operator::In;
        condition.values = ids;
    }
    template
}

/// A query of the row loader's, from when it is taken. However it ends, dropped half
/// way included, what waited for it goes on, and what waited for a turn gets one.
struct QueryUnderWay {
    engine: Arc<Engine>,
    query: RowsQuery,
    has_landed: bool,
}

impl QueryUnderWay {
    fn new(engine: &Arc<Engine>, query: RowsQuery) -> Self {
        Self {
            engine: engine.clone(),
            query,
            has_landed: false,
        }
    }

    fn land(&mut self) -> Landed {
        self.has_landed = true;
        self.engine.state().row_loader.landed(self.query.number)
    }

    /// The query told nothing: others are to read what runs ahead want of it.
    fn put_back(&mut self) {
        self.has_landed = true;
        self.engine.state().row_loader.put_back(self.query.number);
    }
}

impl Drop for QueryUnderWay {
    fn drop(&mut self) {
        if !self.has_landed {
            self.put_back();
        }
        if !self.engine.state().stopped {
            self.engine.start_wanted();
        }
    }
}

impl Engine {
    pub(super) fn entity_of(&self, index: u32) -> Result<&(Arc<Entity>, Shape)> {
        self.entities
            .get(index as usize)
            .with_context(|| format!("No entity is numbered {index}"))
    }

    /// The row by id where memory knows it: undefined where only storage can
    /// say, null where there is none, its values in field order otherwise.
    /// Called from JavaScript as its handlers run, once per row a batch reads.
    pub(crate) fn find_row(
        &self,
        entity_index: u32,
        chain_id: Option<u64>,
        id: &str,
    ) -> Result<JsTape> {
        let (_, shape) = self.entity_of(entity_index)?;
        let table = Table {
            entity: entity_index,
            chain_id,
        };
        let mut tape = JsTape::new();
        let Some(key) = shape.key_of_text(id) else {
            tape.undefined();
            return Ok(tape);
        };
        let found = {
            let mut state = self.state();
            let row = state.planning.rows_stored.get(table, &key);
            match row {
                Some(row) => Found::Known(row),
                None => state.entities.find_one(table, key)?,
            }
        };
        match &found {
            Found::Unknown => tape.undefined(),
            Found::Known(None) => tape.null(),
            Found::Known(Some(row)) => write_row(&mut tape, row)?,
        }
        if let Found::Known(row) = &found {
            self.state().planning.rows_found.push_back(row.clone());
        }
        Ok(tape)
    }

    /// Keeps what a batch changed as the newest rows, and stages the rows a
    /// rollback restored ahead of the batch's own changes: the batch carrying
    /// the rollback writes them. Frees rows past the budget.
    pub(super) fn keep_batch(
        &self,
        staged: &mut Vec<StagedPart<Arena>>,
        frontier: Frontier,
        diff_checkpoints: &[DiffCheckpoint],
    ) -> Result<()> {
        let schema = self.commit.stores.schema().clone();
        let mut changes = Vec::new();
        for part in staged.iter() {
            if let StagedTable::Changes { entity, chain_id } = part.table {
                let rows =
                    StagedChanges::copy(schema.entity(entity)?, &part.rows, schema.chain_id_mode)?;
                changes.push((Table { entity, chain_id }, Arc::new(rows)));
            }
        }
        let mut state = self.state();
        if let Some(restored) = state.entities.take_rollback(&frontier) {
            for (table, rows) in restored.iter() {
                let checkpoint_id = match table.chain_id {
                    Some(chain_id) => diff_checkpoints
                        .iter()
                        .find(|diff| diff.chain_id == chain_id),
                    None => diff_checkpoints.last(),
                }
                .context(
                    "Internal error: a rollback restored rows for a chain its diff never moved.",
                )?
                .checkpoint_id;
                let Some(mut diff) =
                    staged_rollback(schema.entity(table.entity)?, rows, checkpoint_id)?
                else {
                    continue;
                };
                let staged_table = StagedTable::Changes {
                    entity: table.entity,
                    chain_id: table.chain_id,
                };
                match staged.iter_mut().find(|part| part.table == staged_table) {
                    Some(part) => {
                        diff.append(std::mem::replace(&mut part.rows, Arena::new_filled(0, &[])))?;
                        part.rows = diff;
                    }
                    None => staged.push(StagedPart {
                        table: staged_table,
                        creates: false,
                        rows: diff,
                    }),
                }
            }
        }
        if !changes.is_empty() {
            state.entities.push_batch(frontier, changes)?;
        }
        state.entities.evict()
    }

    /// Taken once for all a read asks for, so filters over one table share what
    /// it takes to find its newest changes.
    fn uncommitted(&self, tables: impl Iterator<Item = Table>) -> UncommittedView {
        let tables: BTreeSet<Table> = tables.collect();
        let mut state = self.state();
        UncommittedView {
            tables: tables
                .into_iter()
                .map(|table| (table, state.entities.snapshot(table)))
                .collect(),
            committed: state.entities.last_committed(),
        }
    }

    /// Reads the query's rows into memory, and tells the planner. A lost connection is waited
    /// out.
    async fn read_rows_of(self: Arc<Self>, mut under_way: QueryUnderWay, template: Vec<Condition>) {
        let RowsQuery { table, .. } = under_way.query;
        let ids: Vec<Vec<Option<String>>> = std::mem::take(&mut under_way.query.rows)
            .into_iter()
            .map(|(_, id)| vec![Some(id)])
            .collect();
        let count = ids.len();
        let started_ms = self.clock.now_ms();
        let committed = self.state().entities.last_committed();
        let conditions = name_ids(template, ids);
        let answer = self
            .until_reachable(
                || self.operation_of(table, "get"),
                |engine| {
                    let conditions = conditions.clone();
                    async move {
                        let (entity, _) = engine.entity_of(table.entity)?;
                        engine.load_stored(entity, table.chain_id, conditions).await
                    }
                },
            )
            .await;
        let stored = match answer {
            Ok(stored) => Ok(stored),
            Err(TaskError::Failed(error)) => Err(error),
            Err(TaskError::Stopped) => return,
        };
        let Landed { rows, reads } = under_way.land();
        let refusal = match stored {
            Err(error) => Some(Refusal {
                message: self.refused(table, "id"),
                reason: message_of(&error),
            }),
            Ok(stored) => {
                let of_chain = table.chain_id.map(|chain_id| format!(".{chain_id}"));
                self.host.tell(HostRequest::StorageRead {
                    entity: table.entity,
                    operation: self.operation_of(table, "get") + &of_chain.unwrap_or_default(),
                    time: self.read_since(started_ms),
                    queries: 1,
                    values: count_to_js(count),
                    rows: count_to_js(stored.len()),
                });
                let mut by_key: HashMap<Key, Row> = stored.into_iter().collect();
                let mut rows = rows.into_iter().map(|(key, until)| {
                    let row = by_key.remove(&key);
                    (key, row, until)
                });
                loop {
                    let some: Vec<_> = rows.by_ref().take(ROWS_PER_HOLD).collect();
                    if some.is_empty() {
                        break;
                    }
                    let mut state = self.state();
                    state.entities.remember(table, committed, some);
                    MutexGuard::unlock_fair(state);
                }
                None
            }
        };
        self.reads_landed(reads, refusal);
    }

    async fn read_where(
        &self,
        entity: &Entity,
        shape: &Shape,
        filter: &Filter,
        table: Table,
        conditions: Vec<Condition>,
        uncommitted: &UncommittedView,
    ) -> Result<Vec<Row>> {
        if let Stores::Memory(_) = &self.commit.stores {
            return self.state().entities.matching(table, shape, filter);
        }
        let stored = self.load_stored(entity, table.chain_id, conditions).await?;
        self.state().entities.remember(
            table,
            uncommitted.committed,
            stored
                .iter()
                .map(|(key, row)| (key.clone(), Some(row.clone()), 0)),
        );
        let snapshot = uncommitted
            .tables
            .get(&table)
            .context("A table was read with no view of its changes")?;
        snapshot.merge(shape, filter, stored)
    }

    /// The rows of the table that match any of the queries, each with its key, as `read_rows`
    /// answers them. One may come twice.
    pub(super) async fn read_where_any(
        self: &Arc<Self>,
        table: Table,
        queries: &[Vec<Condition>],
    ) -> TaskResult<Vec<(Key, Row)>> {
        let queries: Arc<[Vec<Condition>]> = queries.into();
        self.until_reachable(
            || self.operation_of(table, "getWhere"),
            |engine| {
                let queries = queries.clone();
                async move {
                    let (entity, shape) = engine.entity_of(table.entity)?;
                    let uncommitted = &engine.uncommitted(std::iter::once(table));
                    let read = queries.iter().map(async |query| {
                        let filter = Filter::compile(shape, query)?;
                        engine
                            .read_where(entity, shape, &filter, table, query.clone(), uncommitted)
                            .await
                            .with_context(|| engine.refused(table, &describe(query)))
                    });
                    let rows = futures_util::future::try_join_all(read).await?;
                    rows.into_iter()
                        .flatten()
                        .map(|row| {
                            let key = Key::of(&row[shape.id]);
                            Ok((key.context("A row storage has has no id")?, row))
                        })
                        .collect()
                }
            },
        )
        .await
    }

    async fn load_stored(
        &self,
        entity: &Entity,
        chain_id: Option<u64>,
        conditions: Vec<Condition>,
    ) -> Result<Vec<(Key, Row)>> {
        match self.query_stored(entity, chain_id, conditions).await? {
            Some(result) => result_rows(entity, &result),
            None => Ok(Vec::new()),
        }
    }

    /// None when memory is all the storage there is.
    async fn query_stored(
        &self,
        entity: &Entity,
        chain_id: Option<u64>,
        conditions: Vec<Condition>,
    ) -> Result<Option<ResultSet>> {
        let Stores::Database(storage) = &self.commit.stores else {
            return Ok(None);
        };
        // Any field can be filtered on, so the columns a getWhere reads are
        // indexed on demand before it runs rather than promised by the schema.
        let columns: Vec<String> = conditions
            .iter()
            .filter(|condition| !condition.is_chain_id)
            .map(|condition| condition.column.clone())
            .collect();
        if let Some(building) = storage.ensure_query_indexes(
            entity,
            chain_id.and_then(|chain_id| i64::try_from(chain_id).ok()),
            columns,
        ) {
            building.await;
        }
        storage.load_where(entity, conditions).await.map(Some)
    }

    /// The read as handlers write it.
    fn operation_of(&self, table: Table, operator: &str) -> String {
        let entity = self.entity_of(table.entity);
        let name = entity.map_or("an entity", |(entity, _)| &entity.name);
        format!("{name}.{operator}")
    }

    /// What a read that failed was, for its error, which says why after it.
    pub(super) fn refused(&self, table: Table, described: &str) -> String {
        let entity = self
            .entity_of(table.entity)
            .map_or("an entity", |(entity, _)| &entity.name);
        let of_chain = table
            .chain_id
            .map_or_else(String::new, |chain_id| format!(" on chain {chain_id}"));
        format!(
            "Check the value the handler reads by, then restart the indexer. Failed loading \
             \"{entity}\" from storage by {described}{of_chain}"
        )
    }

    pub(super) fn read_since(&self, started_ms: f64) -> ReadTime {
        ReadTime {
            started_ms,
            seconds: (self.clock.now_ms() - started_ms) / 1000.,
        }
    }

    pub(super) fn start_wanted(self: &Arc<Self>) {
        loop {
            let (query, template) = {
                let mut state = self.state();
                let Some(query) = state.row_loader.next() else {
                    return;
                };
                let template = state.row_templates.get(&query.table).cloned();
                (query, template.unwrap_or_default())
            };
            let query = QueryUnderWay::new(self, query);
            self.clock
                .spawn(Box::pin(self.clone().read_rows_of(query, template)));
        }
    }

    /// Reads storage off the JavaScript thread, again and again while the
    /// connection to it is lost, as a write is. `operation` names the read for
    /// the warning.
    pub(super) async fn until_reachable<T, F>(
        self: &Arc<Self>,
        operation: impl Fn() -> String,
        read: impl Fn(Arc<Self>) -> F,
    ) -> TaskResult<T>
    where
        T: Send + 'static,
        F: Future<Output = Result<T>> + Send + 'static,
    {
        let mut first_failed_at: Option<f64> = None;
        let mut attempt = 0u32;
        loop {
            let error = match self.on_runtime(read(self.clone())).await {
                Ok(answer) => return Ok(answer),
                Err(_) if self.state().stopped => return Err(TaskError::Stopped),
                Err(error) => error,
            };
            if !is_connection_lost(&error) {
                return Err(TaskError::Failed(error));
            }
            let now = self.clock.now_ms();
            let failed_at = *first_failed_at.get_or_insert(now);
            let left_ms = RETRY_DEADLINE_MS - (now - failed_at).trunc();
            if left_ms <= 0. {
                self.drive(Outcome::Failed(Failure::new(
                    UNREACHABLE_MESSAGE,
                    Some(message_of(&error)),
                )));
                return Err(TaskError::Stopped);
            }
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "positive and below the deadline"
            )]
            let left_ms = left_ms as u64;
            let delay_ms = crate::clock::jitter(&*self.clock, retry_delay_ms(attempt)).min(left_ms);
            self.logger.log(
                Level::WARN,
                LOST_CONNECTION_MESSAGE,
                &json!({
                    "operation": operation(),
                    "err": message_of(&error),
                    "attempt": attempt + 1,
                    "retryInMillis": delay_ms,
                    "stopsInSeconds": left_ms.div_ceil(1000),
                }),
            );
            self.clock.sleep("Storage retry", delay_ms).await;
            if self.state().stopped {
                return Err(TaskError::Stopped);
            }
            attempt += 1;
        }
    }

    /// Reads what a rollback to `bounds` changes from storage and keeps it as
    /// all there is over storage, for the batch that carries the rollback to
    /// write. Every entity row it changed, by table.
    pub(super) async fn restore_rows(&self, bounds: &Bounds) -> TaskResult<Vec<RolledBackRows>> {
        let schema = self.commit.stores.schema().clone();
        let read = futures_util::future::try_join_all(schema.entities.iter().map(|entity| {
            let stores = self.commit.stores.clone();
            let read = (entity.clone(), bounds.clone());
            self.storage_call(
                "getRollbackData",
                || json!({ "entity": entity.name }),
                async move { stores.rollback_data(&read.0, &read.1).await },
            )
        }))
        .await?;
        let mut restored = Restored::new();
        for (entity, changed) in schema.entities.iter().zip(read) {
            let Some((removed, rows)) = changed else {
                continue;
            };
            let entity_index = u32::try_from(entity.index).context("An entity index past u32")?;
            for (chain_id, key, row) in rollback_changes(entity, &removed, &rows)? {
                restored
                    .entry(Table {
                        entity: entity_index,
                        chain_id,
                    })
                    .or_default()
                    .insert(key, row);
            }
        }
        let changed = restored
            .iter()
            .map(|(table, rows)| {
                let keys: Vec<Key> = rows.keys().cloned().collect();
                let ids = ids_result(
                    schema.entity(table.entity)?,
                    table.chain_id,
                    schema.chain_id_mode,
                    &keys,
                )?;
                Ok(RolledBackRows {
                    entity: table.entity,
                    chain_id: table.chain_id.map(u64_to_js),
                    ids: self.commit.staging.hold(ids),
                })
            })
            .collect::<Result<Vec<_>>>()?;
        self.state().entities.reset_for_rollback(restored);
        Ok(changed)
    }

    /// Rows a store already holds, for a run whose store is memory: the test
    /// indexer's entities from before it started.
    pub(crate) fn seed_entities(
        &self,
        entity_index: u32,
        chain_id: Option<u64>,
        staged: &Arena,
    ) -> Result<()> {
        let schema = self.commit.stores.schema().clone();
        let rows = StagedChanges::copy(schema.entity(entity_index)?, staged, schema.chain_id_mode)?;
        self.state().entities.seed(
            Table {
                entity: entity_index,
                chain_id,
            },
            Arc::new(rows),
        )
    }
}
