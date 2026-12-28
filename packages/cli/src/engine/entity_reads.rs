//! The entity rows between batches, as the engine keeps and serves them: each
//! batch's staged changes are kept, and a handler's read is answered from what
//! is kept and storage, merged.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

use anyhow::{Context as _, Result};
use parking_lot::MutexGuard;
use tokio::sync::oneshot;

use serde_json::json;

use super::commits::{DiffCheckpoint, StagedPart, StagedTable};
use super::entities::filter::{Filter, Shape};
use super::entities::value::{Key, Row};
use super::entities::{Found, Frontier, Held, Restored, Snapshot, Table};
use super::entity_rows::{
    StagedChanges, held_result, ids_result, result_rows, rollback_changes, shape_of,
    staged_rollback, write_row,
};
use super::host::{
    Answered, BroughtRows, HostRequest, NewestRows, ReadTime, Refusal, RolledBackRows, RowsToRead,
    RunsAhead, WantedRows,
};
use super::row_loader::{FrontRead, Landed, NamedRow, RowsQuery};
use super::tasks::{Failure, Outcome};
use super::write::{
    LOST_CONNECTION_MESSAGE, RETRY_DEADLINE_MS, UNREACHABLE_MESSAGE, retry_delay_ms,
};
use super::{Engine, TaskError, TaskResult};
use crate::entity_filter::{Condition, Operator};
use crate::indexer::storage::QueryResult;
use crate::js_number::chain_id_from_js;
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

/// Takes the values out of a read by id, for others to be named instead.
/// Rows taken in or looked up at once: JavaScript looks up rows of its own in
/// between.
const ROWS_PER_HOLD: usize = 32;

fn take_ids(conditions: &mut [Condition]) -> Vec<String> {
    conditions
        .iter_mut()
        .filter(|condition| !condition.is_chain_id)
        .flat_map(|condition| std::mem::take(&mut condition.values))
        .filter_map(|elements| elements.into_iter().next().flatten())
        .collect()
}

fn name_ids(mut template: Vec<Condition>, ids: Vec<Vec<Option<String>>>) -> Vec<Condition> {
    if let Some(condition) = template.iter_mut().find(|condition| !condition.is_chain_id) {
        // The front's may name one row only.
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

    /// The query is over, and with it the last batch whose changes are known.
    fn land(&mut self) -> (Landed<oneshot::Sender<()>>, u64) {
        self.has_landed = true;
        let mut state = self.engine.state();
        let landed = state.row_loader.landed(self.query.number);
        (landed, state.entities.last_batch())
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
            let planning = &mut self.state().planning;
            if planning.is_used {
                planning.rows_found.push_back(row.clone());
            }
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
        let mut changed_bytes = 0;
        for part in staged.iter() {
            if let StagedTable::Changes { entity, chain_id } = part.table {
                changed_bytes += part.rows.bytes();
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
        state.changed_bytes = changed_bytes;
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

    /// The rows of the table that `conditions` name, as
    /// the run's handlers see them: what earlier batches wrote, committed or
    /// not.
    async fn read_entities(
        self: &Arc<Self>,
        table: Table,
        conditions: Vec<Condition>,
        uncommitted: &UncommittedView,
    ) -> Result<ResultSet> {
        let (entity, shape) = self.entity_of(table.entity)?;
        let mode = self.commit.stores.schema().chain_id_mode;
        let filter = Filter::compile(shape, &conditions)?;
        let rows = match filter.ids(shape) {
            Some(keys) => {
                self.read_at_front(entity, shape, table, keys, conditions)
                    .await?
            }
            None => {
                let rows = self
                    .read_where(entity, shape, &filter, table, conditions, uncommitted)
                    .await?;
                rows.into_iter().map(Held::Read).collect()
            }
        };
        held_result(entity, table.chain_id, mode, &rows)
    }

    /// The rows by id, what only storage has of them read beside what runs ahead
    /// want next.
    async fn read_at_front(
        self: &Arc<Self>,
        entity: &Entity,
        shape: &Shape,
        table: Table,
        keys: Vec<Key>,
        conditions: Vec<Condition>,
    ) -> Result<Vec<Held<StagedChanges>>> {
        let (mut rows, missing) = self.known(table, keys)?;
        if missing.is_empty() || matches!(self.commit.stores, Stores::Memory(_)) {
            return Ok(rows);
        }
        let mut template = conditions;
        let ids = take_ids(&mut template);
        let named: Vec<NamedRow> = ids
            .into_iter()
            .filter_map(|id| {
                let key = shape.key_of(&[Some(id.clone())])?;
                missing.contains(&key).then_some((key, id))
            })
            .collect();
        let mut waited: BTreeMap<Key, String> = named.iter().cloned().collect();
        let FrontRead { waits, query } =
            self.state()
                .row_loader
                .read_at_front(table, named, tokio::sync::oneshot::channel);
        if let Some(query) = query.map(|query| QueryUnderWay::new(self, query)) {
            for (key, _) in &query.query.rows[..query.query.for_front] {
                waited.remove(key);
            }
            let read = self.read_rows_of(entity, query, template.clone()).await?;
            rows.extend(
                read.into_iter()
                    .filter(|(key, _)| missing.contains(key) && !waited.contains_key(key))
                    .map(|(_, row)| Held::Read(row)),
            );
        }
        if waits.is_empty() {
            return Ok(rows);
        }
        futures_util::future::join_all(waits).await;
        let (found, missing) = self.known(table, waited.keys().cloned().collect())?;
        rows.extend(found);
        if !missing.is_empty() {
            // The query failed, or memory let go of them already.
            let ids = missing.iter().map(|key| vec![waited.remove(key)]).collect();
            let stored = self
                .load_stored(entity, table.chain_id, name_ids(template, ids))
                .await?;
            rows.extend(stored.into_iter().map(|(_, row)| Held::Read(row)));
        }
        Ok(rows)
    }

    /// The rows memory has of the keys, and the keys only storage can answer.
    fn known(
        &self,
        table: Table,
        keys: Vec<Key>,
    ) -> Result<(Vec<Held<StagedChanges>>, BTreeSet<Key>)> {
        let mut rows = Vec::with_capacity(keys.len());
        let mut missing = BTreeSet::new();
        let mut asked = keys.iter();
        self.state()
            .entities
            .find(table, keys.iter().map(Key::as_ref), |found| {
                let key = asked.next();
                match found {
                    Found::Known(Some(row)) => rows.push(row),
                    Found::Known(None) => {}
                    Found::Unknown => missing.extend(key.cloned()),
                }
            })?;
        Ok((rows, missing))
    }

    /// Reads the query's rows into memory, and wakes who waits for them. The rows
    /// there are.
    async fn read_rows_of(
        self: &Arc<Self>,
        entity: &Entity,
        mut under_way: QueryUnderWay,
        template: Vec<Condition>,
    ) -> Result<Vec<(Key, Row)>> {
        let RowsQuery {
            table, for_front, ..
        } = under_way.query;
        let rows = std::mem::take(&mut under_way.query.rows);
        let ahead = rows.len() - for_front;
        let started_ms = self.clock.now_ms();
        let committed = self.state().entities.last_committed();
        let ids_text: Vec<String> = rows.iter().map(|(_, id)| id.clone()).collect();
        let ids = rows.into_iter().map(|(_, id)| vec![Some(id)]).collect();
        let conditions = name_ids(template, ids);
        let answer = if for_front > 0 {
            // The front waits a lost connection out, and asks again.
            self.query_stored(entity, table.chain_id, conditions).await
        } else {
            let answer = self
                .until_reachable(
                    || format!("{}.get", entity.name),
                    |engine| {
                        let conditions = conditions.clone();
                        async move {
                            let (entity, _) = engine.entity_of(table.entity)?;
                            engine
                                .query_stored(entity, table.chain_id, conditions)
                                .await
                        }
                    },
                )
                .await;
            match answer {
                Ok(answer) => Ok(answer),
                Err(TaskError::Failed(error)) => Err(error),
                Err(TaskError::Stopped) => return Ok(Vec::new()),
            }
        };
        if let Err(error) = &answer
            && is_connection_lost(error)
        {
            under_way.put_back();
        }
        let (result, stored) = match answer {
            Ok(Some(result)) => {
                let rows = result_rows(entity, &result);
                (Some(result), rows)
            }
            Ok(None) => (None, Ok(Vec::new())),
            Err(error) => (None, Err(error)),
        };
        let by_key: HashMap<&Key, usize> = stored
            .iter()
            .flatten()
            .enumerate()
            .map(|(place, (key, _))| (key, place))
            .collect();
        let (mut landed, batch) = under_way.land();
        let mut newest = None;
        if let Ok(stored_rows) = &stored {
            let rows = std::mem::take(&mut landed.rows);
            let places: Vec<Option<usize>> = rows
                .iter()
                .map(|(key, _)| by_key.get(key).copied())
                .collect();
            let mut kept = Vec::with_capacity(rows.len());
            let mut rows = rows
                .into_iter()
                .zip(&places)
                .map(|((key, until), place)| {
                    let row = place.map(|place| stored_rows[place].1.clone());
                    (key, row, until)
                })
                .peekable();
            let mut is_last_batch = true;
            while rows.peek().is_some() {
                let mut state = self.state();
                is_last_batch = state.entities.last_batch() == batch;
                kept.extend(state.entities.remember(
                    table,
                    committed,
                    rows.by_ref().take(ROWS_PER_HOLD),
                ));
                MutexGuard::unlock_fair(state);
            }
            if ahead > 0
                && is_last_batch
                && kept.contains(&true)
                && kept.len() == ids_text.len()
                && let Some(result) = result
            {
                let asked = || places.iter().zip(&kept);
                let outdated = asked()
                    .filter(|&(_, is_kept)| !is_kept)
                    .filter_map(|(place, _)| place.map(count_to_js))
                    .collect();
                let missing = asked()
                    .zip(ids_text)
                    .filter(|((place, is_kept), _)| place.is_none() && **is_kept)
                    .map(|(_, id)| id)
                    .collect();
                newest = Some(self.newest_rows(batch, result, outdated, missing));
            }
        }
        for waiting in landed.waiting {
            let _ = waiting.send(());
        }
        let refusal = stored.as_ref().err().map(|error| Refusal {
            message: self.refused(table, "id"),
            reason: message_of(error),
        });
        self.reads_landed(&mut landed.reads, refusal);
        // A run ahead may wait for a row the front asked for first.
        if ahead > 0 || !landed.reads.is_empty() {
            self.host.tell(HostRequest::RowsBrought {
                reads: landed.reads,
                entity: table.entity,
                chain_id: table.chain_id.map(u64_to_js),
                ids: count_to_js(ahead),
                // The front records its own.
                queries: u32::from(for_front == 0),
                brought: stored.as_ref().ok().map(|rows| BroughtRows {
                    count: count_to_js(rows.len().saturating_sub(for_front)),
                    time: self.read_since(started_ms),
                    newest,
                }),
            });
        }
        stored
    }

    /// Rows for JavaScript to have at hand without looking each up.
    fn newest_rows(
        &self,
        batch: u64,
        rows: ResultSet,
        outdated: Vec<u32>,
        missing: Vec<String>,
    ) -> NewestRows {
        #[expect(clippy::cast_precision_loss, reason = "both are far below 2^53")]
        let (batch, bytes) = (batch as f64, rows.arena.bytes() as f64);
        NewestRows {
            batch,
            rows: self.commit.staging.hold(rows),
            bytes,
            outdated,
            missing,
        }
    }

    pub(crate) fn answered(&self) -> Answered {
        let state = self.state();
        #[expect(clippy::cast_precision_loss, reason = "both are far below 2^53")]
        let (last_batch, changed_bytes) = (
            state.entities.last_batch() as f64,
            state.changed_bytes as f64,
        );
        Answered {
            last_batch,
            changed_bytes,
        }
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
            || {
                let named = queries.iter().map(|query| (table.entity, query.as_slice()));
                self.operations_of(named)
            },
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

    /// The reads as the handlers wrote them, for a warning to name:
    /// `Pool.get` for a read by id, `Pool.getWhere` for one by filter.
    pub(super) fn operations_of<'a>(
        &self,
        reads: impl Iterator<Item = (u32, &'a [Condition])>,
    ) -> String {
        let mut operations: Vec<String> = reads
            .filter_map(|(entity, conditions)| {
                let (entity, shape) = self.entity_of(entity).ok()?;
                let by_id = Filter::compile(shape, conditions)
                    .is_ok_and(|filter| filter.ids(shape).is_some());
                Some(format!(
                    "{}.{}",
                    entity.name,
                    if by_id { "get" } else { "getWhere" }
                ))
            })
            .collect();
        operations.sort();
        operations.dedup();
        operations.join(", ")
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

    /// Reads what a batch's handlers missed while they go on running, and
    /// tells JavaScript the rows as `read`, or what storage refused: a run ahead
    /// of the front may ask for what the one at the front never would. Several
    /// are in flight at once. A database that stays away stops the run, which
    /// JavaScript hears instead.
    pub(crate) fn start_read(self: &Arc<Self>, read: u32, reads: Vec<RowsToRead>) {
        let engine = self.clone();
        // On the runtime, not the JavaScript thread: the read starts now,
        // while the handlers go on, rather than once they yield.
        self.clock.spawn(Box::pin(async move {
            let (rows, times, refusal) = match engine.read_rows(reads).await {
                Ok(read) => {
                    let (rows, times) = read.into_iter().unzip();
                    (rows, times, None)
                }
                Err(TaskError::Stopped) => return,
                Err(TaskError::Failed(error)) => {
                    let refusal = Refusal {
                        message: error.to_string(),
                        reason: message_of(&error),
                    };
                    (Vec::new(), Vec::new(), Some(refusal))
                }
            };
            engine.host.tell(HostRequest::RowsAnswer {
                read,
                rows,
                times,
                refusal,
            });
        }));
    }

    /// Runs ahead of the front want these rows in memory. The last event stored is the
    /// one at `front`.
    ///
    /// JavaScript hears once the rows of a named read are there. Nobody has to have
    /// them: what storage refuses is left to the run at the front that asks for it.
    pub(crate) fn look_ahead(
        self: &Arc<Self>,
        front: u64,
        runs_ahead: RunsAhead,
        wanted: Vec<WantedRows>,
    ) {
        let engine = self.clone();
        // Off the JavaScript thread, which goes on running handlers.
        self.clock.spawn(Box::pin(async move {
            let reaches_further = {
                let mut state = engine.state();
                state.entities.front_reached(front);
                let has_room = state.entities.has_room(state.row_loader.rows_owed());
                let runs_ahead = if runs_ahead == RunsAhead::GoOn && !has_room {
                    RunsAhead::AreOver
                } else {
                    runs_ahead
                };
                state.row_loader.front_reached(front, runs_ahead);
                let events = if has_room {
                    state.row_loader.events_ahead()
                } else {
                    0
                };
                let before = std::mem::replace(&mut state.events_ahead, events);
                if before != events {
                    engine.host.tell(HostRequest::LookAhead {
                        events: u64_to_js(events),
                    });
                }
                events > before
            };
            if reaches_further {
                engine.drive(Outcome::ReachedFurther);
            }
            for rows in wanted {
                engine.want_rows(rows);
            }
            engine.start_wanted();
        }));
    }

    fn want_rows(&self, wanted: WantedRows) {
        let WantedRows {
            read,
            position,
            wanted_until,
            entity,
            chain_id,
            conditions,
            ids,
        } = wanted;
        let wanted_until = wanted_until.cast_unsigned();
        let (Ok((entity_schema, shape)), Ok(chain)) = (
            self.entity_of(entity),
            chain_id.map(chain_id_from_js).transpose(),
        ) else {
            return;
        };
        let table = Table {
            entity,
            chain_id: chain,
        };
        let mut held = Vec::new();
        let mut absent = Vec::new();
        let (is_owed, batch) = {
            let mut missing = Vec::new();
            let mut state = self.state();
            for id in ids.split('\0') {
                let Some(key) = shape.key_of_text(id) else {
                    continue;
                };
                match state.entities.want(table, &key, wanted_until) {
                    Found::Known(Some(row)) => held.push(row),
                    Found::Known(None) => absent.push(id.to_owned()),
                    Found::Unknown => {
                        let key = key.into_owned();
                        missing.push((key, id.to_owned()));
                    }
                }
            }
            state.row_templates.entry(table).or_insert(conditions);
            let is_owed =
                state
                    .row_loader
                    .want(table, missing, position.cast_unsigned(), wanted_until, read);
            (is_owed, state.entities.last_batch())
        };
        let has_known = !held.is_empty() || !absent.is_empty();
        if is_owed && !has_known {
            return;
        }
        let mode = self.commit.stores.schema().chain_id_mode;
        // What fails here, the lookup of the run that needs the row reports.
        let newest = has_known
            .then(|| held_result(entity_schema, table.chain_id, mode, &held).ok())
            .flatten()
            .map(|rows| self.newest_rows(batch, rows, Vec::new(), absent));
        self.host.tell(HostRequest::RowsBrought {
            reads: if is_owed { Vec::new() } else { vec![read] },
            entity,
            chain_id,
            ids: 0,
            queries: 0,
            brought: Some(BroughtRows {
                count: 0,
                time: self.read_since(self.clock.now_ms()),
                newest,
            }),
        });
    }

    pub(super) fn start_wanted(self: &Arc<Self>) {
        loop {
            let (query, template) = {
                let mut state = self.state();
                let is_planned = state.planning.is_used;
                let Some(query) = state.row_loader.next_or_for_front(is_planned) else {
                    return;
                };
                let template = state.row_templates.get(&query.table).cloned();
                (query, template.unwrap_or_default())
            };
            let engine = self.clone();
            let query = QueryUnderWay::new(self, query);
            self.clock.spawn(Box::pin(async move {
                let Ok((entity, _)) = engine.entity_of(query.query.table.entity) else {
                    return;
                };
                // A lost connection is waited out by whoever has to have rows: the
                // front, or a write.
                let _ = engine.read_rows_of(entity, query, template).await;
            }));
        }
    }

    /// Each read answered from the rows kept and storage, merged.
    /// Storage is read off the JavaScript thread, and a lost connection is
    /// waited out as a write's is.
    async fn read_rows(
        self: &Arc<Self>,
        reads: Vec<RowsToRead>,
    ) -> TaskResult<Vec<(QueryResult, ReadTime)>> {
        let reads: Vec<(Table, Vec<Condition>)> = reads
            .into_iter()
            .map(|read| {
                let table = Table {
                    entity: read.entity,
                    chain_id: read.chain_id.map(chain_id_from_js).transpose()?,
                };
                Ok((table, read.conditions))
            })
            .collect::<napi::Result<_>>()
            .map_err(|error| anyhow::anyhow!("{}", error.reason))?;
        let started_ms = self.clock.now_ms();
        let results = self
            .until_reachable(
                || {
                    let named = reads
                        .iter()
                        .map(|(table, conditions)| (table.entity, conditions.as_slice()));
                    self.operations_of(named)
                },
                |engine| {
                    let reads = reads.clone();
                    async move {
                        let engine = &engine;
                        let uncommitted =
                            &engine.uncommitted(reads.iter().map(|(table, _)| *table));
                        futures_util::future::try_join_all(reads.into_iter().map(
                            async |(table, conditions)| {
                                let described = describe(&conditions);
                                let rows = engine
                                    .read_entities(table, conditions, uncommitted)
                                    .await
                                    .with_context(|| engine.refused(table, &described))?;
                                Ok((rows, engine.read_since(started_ms)))
                            },
                        ))
                        .await
                    }
                },
            )
            .await?;
        Ok(results
            .into_iter()
            .map(|(result, time)| (self.commit.staging.hold(result), time))
            .collect())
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
