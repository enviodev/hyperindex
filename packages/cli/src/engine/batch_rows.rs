//! The rows a batch arrives with: those its handlers will read by id, as
//! `learned_reads` names them, found in memory or read from storage before
//! JavaScript has the batch.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use anyhow::Result;
use indexmap::IndexMap;

use super::entities::filter::{Compare, Shape};
use super::entities::value::Row;
use super::entities::{EntityRows, Found, Held, Table};
use super::entity_rows::{StagedChanges, held_result};
use super::host::{RowsOfBatch, StorageRead, UnreadRows};
use super::learned_reads::{KnownRows, Named, Recipe, RecipeId, predict, stages};
use super::state::IndexerState;
use super::{Engine, TaskError, TaskResult};
use crate::chain_buffer::EventValues;
use crate::entity_filter::{Condition, Operator, ValueKind};
use crate::indexer::storage::Staging;
use crate::js_number::{chain_id_from_js, count_to_js, u64_to_js};
use crate::storage::rows::ResultSet;
use crate::storage::schema::Entity;

/// A batch's events by chain, in the order its items run, none for an item
/// that is no event with params.
type BatchEvents = Vec<(u64, Arc<[Option<EventValues>]>)>;

/// Ids looked up at a time: a batch is prepared while the handlers of the one
/// before it run, and they wait for the state meanwhile.
const IDS_PER_LOOK: usize = 512;

/// The batch JavaScript runs now, for what its runs ask for to be learned from.
#[derive(Default)]
pub(crate) struct RunningBatch {
    number: u64,
    events: BatchEvents,
    /// What named each row it arrived with.
    named_by: NamedBy,
}

type NamedBy = BTreeMap<Table, IndexMap<String, RecipeId>>;

impl RunningBatch {
    pub(super) fn next(&self, events: BatchEvents, named_by: NamedBy) -> RunningBatch {
        RunningBatch {
            number: self.number + 1,
            events,
            named_by,
        }
    }

    /// The event of the batch's item, with its chain.
    fn event(&self, mut item: usize) -> Option<(u64, &EventValues)> {
        for (chain_id, events) in &self.events {
            match events.get(item) {
                Some(event) => return event.as_ref().map(|event| (*chain_id, event)),
                None => item -= events.len(),
            }
        }
        None
    }
}

/// The rows of a table the batch arrives with, not yet held for JavaScript: a
/// batch a reorg made stale is dropped with them.
pub(super) struct BroughtRows {
    table: Table,
    rows: ResultSet,
    absent: Vec<String>,
}

impl BroughtRows {
    pub(super) fn hand_over(self, staging: &Staging) -> RowsOfBatch {
        RowsOfBatch {
            entity: self.table.entity,
            chain_id: self.table.chain_id.map(u64_to_js),
            rows: staging.hold(self.rows),
            absent: self.absent,
        }
    }
}

/// The ids of the rows a batch's handlers will read, each once, with the first
/// recipe that named it.
pub(super) type ExpectedRows = BTreeMap<Table, Vec<(String, RecipeId)>>;

/// By id, with what named it and, where some handler takes a field of it, the
/// row.
type RowsById = IndexMap<String, (RecipeId, Option<Row>)>;

fn read_out(held: &Held<StagedChanges>) -> Option<Row> {
    use super::entities::Changes as _;
    match held {
        Held::Staged { changes, index } => changes.row(*index).ok().flatten(),
        Held::Read(row) => Some(row.clone()),
    }
}

/// What a batch being prepared has found so far, for one chain's event.
struct FoundSoFar<'a> {
    engine: &'a Engine,
    chain_id: u64,
    found: &'a BTreeMap<Table, RowsById>,
}

impl KnownRows for FoundSoFar<'_> {
    fn row(&mut self, entity: u32, id: &str) -> Option<Row> {
        let table = self.engine.table_of(entity, self.chain_id)?;
        self.found.get(&table)?.get(id)?.1.clone()
    }
}

/// What the run keeps between batches, for one chain's event.
struct KeptRows<'a> {
    engine: &'a Engine,
    chain_id: u64,
    entities: &'a mut EntityRows<StagedChanges>,
}

impl KnownRows for KeptRows<'_> {
    fn row(&mut self, entity: u32, id: &str) -> Option<Row> {
        let table = self.engine.table_of(entity, self.chain_id)?;
        let shape = &self.engine.entities.get(entity as usize)?.1;
        let mut row = None;
        self.entities
            .find(table, shape.key_of_text(id), |found| {
                if let Found::Known(Some(held)) = found {
                    row = read_out(&held);
                }
            })
            .ok()?;
        row
    }
}

/// Only an id that is text is made of an event's text.
fn has_text_id(shape: &Shape) -> bool {
    let id = &shape.fields[shape.id];
    id.compare == Compare::Text && !id.is_list
}

/// A read of the entity's rows by id within one chain scope.
fn by_ids<'a>(
    entity: &Entity,
    shape: &Shape,
    table: Table,
    ids: impl Iterator<Item = &'a String>,
) -> Vec<Condition> {
    let by_id = Condition {
        column: shape.fields[shape.id].column.clone(),
        operator: Operator::In,
        values: ids.map(|id| vec![Some(id.clone())]).collect(),
        kind: ValueKind::Text,
        is_list: false,
        enum_name: None,
        is_chain_id: false,
    };
    let of_chain = entity
        .chain_id
        .as_ref()
        .zip(table.chain_id)
        .map(|(column, chain_id)| Condition {
            column: column.pg_column.clone(),
            operator: Operator::Eq,
            values: vec![vec![Some(chain_id.to_string())]],
            kind: ValueKind::Number,
            is_list: false,
            enum_name: None,
            is_chain_id: true,
        });
    std::iter::once(by_id).chain(of_chain).collect()
}

impl Engine {
    /// Where the rows of the entity an event of the chain reads are kept.
    fn table_of(&self, entity: u32, chain_id: u64) -> Option<Table> {
        let (of_entity, _) = self.entities.get(entity as usize)?;
        Some(Table {
            entity,
            chain_id: of_entity.chain_id.is_some().then_some(chain_id),
        })
    }

    /// Learns from the ids a batch's runs asked for, each with the item its
    /// run was for: none for an onRollback's.
    pub(super) fn learn_reads<'a>(
        &self,
        state: &mut IndexerState,
        entity: u32,
        asked: impl IntoIterator<Item = (&'a str, Option<u32>)>,
    ) {
        if !self
            .entities
            .get(entity as usize)
            .is_some_and(|(_, shape)| has_text_id(shape))
        {
            return;
        }
        let IndexerState {
            running,
            learned_reads,
            entities,
            ..
        } = state;
        for (id, item) in asked {
            let Some((item, (chain_id, event))) =
                item.and_then(|item| Some((item, running.event(item as usize)?)))
            else {
                continue;
            };
            if learned_reads.may_learn(chain_id, event.registration(), running.number) {
                let mut kept = KeptRows {
                    engine: self,
                    chain_id,
                    entities,
                };
                let asked_by = (running.number, item);
                learned_reads.learn(chain_id, event, asked_by, entity, id, &mut kept);
            }
        }
    }

    /// Judges what named the rows the batch arrived with by the ones no handler
    /// read.
    pub(super) fn judge_reads(&self, unread: Vec<UnreadRows>) -> Result<()> {
        let mut state = self.state();
        let named_by = std::mem::take(&mut state.running.named_by);
        let mut named: BTreeMap<RecipeId, Named> = BTreeMap::new();
        for recipe in named_by.values().flat_map(IndexMap::values) {
            named.entry(*recipe).or_default().rows += 1;
        }
        for UnreadRows {
            entity,
            chain_id,
            ids,
        } in unread
        {
            let table = Table {
                entity,
                chain_id: chain_id
                    .map(chain_id_from_js)
                    .transpose()
                    .map_err(|error| anyhow::anyhow!("{}", error.reason))?,
            };
            let Some(of_table) = named_by.get(&table) else {
                continue;
            };
            for recipe in ids.iter().filter_map(|id| of_table.get(id)) {
                named.entry(*recipe).or_default().unread += 1;
            }
        }
        for (recipe, of_batch) in named {
            state.learned_reads.judge(recipe, of_batch);
        }
        Ok(())
    }

    /// Looks the ids up in memory, each answered in turn.
    fn look_up(
        &self,
        table: Table,
        mut ids: Vec<(String, RecipeId)>,
        mut each: impl FnMut(String, RecipeId, Found<StagedChanges>),
    ) -> Result<()> {
        let shape = &self.entities[table.entity as usize].1;
        while !ids.is_empty() {
            let rest = ids.split_off(ids.len().min(IDS_PER_LOOK));
            let mut found = Vec::with_capacity(ids.len());
            // Every text is the key of a text id, so each is answered.
            let keys = ids.iter().filter_map(|(id, _)| shape.key_of_text(id));
            self.state()
                .entities
                .find(table, keys, |answer| found.push(answer))?;
            for ((id, named_by), answer) in ids.into_iter().zip(found) {
                each(id, named_by, answer);
            }
            ids = rest;
        }
        Ok(())
    }

    /// Reads ids from storage into memory. What storage refuses is left for
    /// the handler that asks for it, if one does.
    async fn read_ahead(
        self: &Arc<Self>,
        unknown: &[(Table, Vec<(String, RecipeId)>)],
    ) -> TaskResult<Vec<StorageRead>> {
        let reads: Vec<(Table, Vec<Condition>)> = unknown
            .iter()
            .map(|(table, ids)| {
                let (entity, shape) = &self.entities[table.entity as usize];
                let ids = ids.iter().map(|(id, _)| id);
                (*table, by_ids(entity, shape, *table, ids))
            })
            .collect();
        let started_ms = self.clock.now_ms();
        let read = self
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
                        futures_util::future::try_join_all(reads.into_iter().map(
                            async |(table, conditions)| {
                                let rows = engine.remember_ids(table, conditions).await?;
                                Ok((rows, engine.read_since(started_ms)))
                            },
                        ))
                        .await
                    }
                },
            )
            .await;
        let rows = match read {
            Ok(rows) => rows,
            Err(TaskError::Stopped) => return Err(TaskError::Stopped),
            Err(TaskError::Failed(_)) => return Ok(Vec::new()),
        };
        Ok(unknown
            .iter()
            .zip(rows)
            .map(|((table, ids), (rows, time))| StorageRead {
                entity: table.entity,
                chain_id: table.chain_id.map(u64_to_js),
                ids: count_to_js(ids.len()),
                rows: count_to_js(rows),
                time,
            })
            .collect())
    }

    /// The ids of the rows the events' handlers will read, stage by stage, with
    /// what only storage has of them read into memory.
    pub(super) async fn expected_rows(
        self: &Arc<Self>,
        chain_id: u64,
        events: &[Option<EventValues>],
    ) -> TaskResult<ExpectedRows> {
        let recipes: BTreeMap<u32, Arc<[Recipe]>> = {
            let state = self.state();
            let registrations: BTreeSet<u32> = events
                .iter()
                .flatten()
                .map(EventValues::registration)
                .collect();
            registrations
                .into_iter()
                .filter_map(|registration| {
                    let recipes = state.learned_reads.recipes(chain_id, registration)?;
                    Some((registration, recipes))
                })
                .collect()
        };
        let mut predicted: Vec<_> = events
            .iter()
            .flatten()
            .filter_map(|event| {
                let recipes = recipes.get(&event.registration())?;
                Some((event, &**recipes, Vec::new()))
            })
            .collect();
        // The entities whose rows name others.
        let taken_from: BTreeSet<u32> = recipes
            .values()
            .flat_map(|recipes| recipes.iter())
            .filter(|recipe| recipe.is_taken_from)
            .map(|recipe| recipe.entity)
            .collect();
        let row_of = |table: Table| {
            let is_taken_from = taken_from.contains(&table.entity);
            move |row: Option<Held<StagedChanges>>| {
                row.filter(|_| is_taken_from).as_ref().and_then(read_out)
            }
        };
        let mut found: BTreeMap<Table, RowsById> = BTreeMap::new();
        for stage in 0..recipes
            .values()
            .map(|recipes| stages(recipes))
            .max()
            .unwrap_or(0)
        {
            let mut new: BTreeMap<Table, IndexMap<String, RecipeId>> = BTreeMap::new();
            for (event, recipes, named) in &mut predicted {
                let mut so_far = FoundSoFar {
                    engine: self,
                    chain_id,
                    found: &found,
                };
                predict(
                    recipes,
                    stage,
                    named,
                    event,
                    chain_id,
                    &mut so_far,
                    |recipe, id| {
                        let Some(table) = self.table_of(recipes[recipe].entity, chain_id) else {
                            return;
                        };
                        let new = new.entry(table).or_default();
                        let is_found = found
                            .get(&table)
                            .is_some_and(|found| found.contains_key(id));
                        if !is_found && !new.contains_key(id) {
                            let named_by = RecipeId {
                                chain_id,
                                registration: event.registration(),
                                recipe,
                            };
                            new.insert(id.to_owned(), named_by);
                        }
                    },
                );
            }
            let mut unknown = Vec::new();
            for (table, ids) in new {
                let found = found.entry(table).or_default();
                let row_of = row_of(table);
                let mut ids_unknown = Vec::new();
                self.look_up(
                    table,
                    ids.into_iter().collect(),
                    |id, named_by, answer| match answer {
                        Found::Known(row) => {
                            found.insert(id, (named_by, row_of(row)));
                        }
                        Found::Unknown => ids_unknown.push((id, named_by)),
                    },
                )?;
                if !ids_unknown.is_empty() {
                    unknown.push((table, ids_unknown));
                }
            }
            if !unknown.is_empty() {
                let storage_reads = self.read_ahead(&unknown).await?;
                self.state().storage_reads.extend(storage_reads);
                for (table, ids) in unknown {
                    let found = found.entry(table).or_default();
                    let row_of = row_of(table);
                    self.look_up(table, ids, |id, named_by, answer| {
                        let row = match answer {
                            Found::Known(row) => row_of(row),
                            Found::Unknown => None,
                        };
                        found.insert(id, (named_by, row));
                    })?;
                }
            }
        }
        Ok(found
            .into_iter()
            .map(|(table, found)| {
                let named = found.into_iter().map(|(id, (named_by, _))| (id, named_by));
                (table, named.collect())
            })
            .collect())
    }

    /// The rows the ids have, as the batches before left them. An id memory no
    /// longer answers for is left for the handler that asks for it, if one
    /// does.
    pub(super) fn rows_of(
        &self,
        expected: Vec<ExpectedRows>,
    ) -> Result<(Vec<BroughtRows>, NamedBy)> {
        let mut ids: ExpectedRows = BTreeMap::new();
        for (table, of_chain) in expected.into_iter().flatten() {
            ids.entry(table).or_default().extend(of_chain);
        }
        let mode = self.commit.stores.schema().chain_id_mode;
        let mut named = NamedBy::new();
        let brought = ids
            .into_iter()
            .map(|(table, ids)| {
                let named = named.entry(table).or_default();
                let (entity, _) = &self.entities[table.entity as usize];
                let mut rows = Vec::with_capacity(ids.len());
                let mut absent = Vec::new();
                self.look_up(table, ids, |id, named_by, found| {
                    match found {
                        Found::Known(Some(row)) => rows.push(row),
                        Found::Known(None) => absent.push(id.clone()),
                        Found::Unknown => return,
                    }
                    named.insert(id, named_by);
                })?;
                Ok(BroughtRows {
                    table,
                    rows: held_result(entity, table.chain_id, mode, &rows)?,
                    absent,
                })
            })
            .collect::<Result<_>>()?;
        Ok((brought, named))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_parsing::indexer_config::ChainIdMode;
    use crate::engine::entity_rows::shape_of;
    use crate::storage::schema::test_support::{entity, id};
    use pretty_assertions::assert_eq;

    /// A partitioned table's chain has to be in the SQL's text, which
    /// `is_chain_id` asks for.
    #[test]
    fn a_read_of_a_per_chain_entity_names_its_chain_as_one() {
        let pool = entity("Pool", vec![id()], Some("chain_id"));
        let table = Table {
            entity: 0,
            chain_id: Some(10),
        };
        let shape = shape_of(&pool, ChainIdMode::Int32).unwrap();
        let conditions: Vec<_> = by_ids(&pool, &shape, table, ["a".to_owned()].iter())
            .into_iter()
            .map(|condition| (condition.column, condition.values, condition.is_chain_id))
            .collect();
        let value = |text: &str| vec![vec![Some(text.to_owned())]];
        assert_eq!(
            conditions,
            [
                ("id".to_owned(), value("a"), false),
                ("chain_id".to_owned(), value("10"), true),
            ]
        );
    }
}
