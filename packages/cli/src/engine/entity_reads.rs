//! The entity rows between batches, as the engine keeps and serves them: each
//! batch's staged changes become a layer, a commit moves its layers into the
//! loaded rows, and a handler's read is answered from the layers, the loaded
//! rows and storage, merged.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::{Context as _, Result};

use serde_json::json;

use super::commits::{DiffCheckpoint, StagedPart, StagedTable};
use super::entities::filter::{Filter, Shape};
use super::entities::value::{Key, Row};
use super::entities::{Changes, Found, Frontier, Table};
use super::entity_rows::{
    ids_result, result_of, result_rows, rollback_changes, shape_of, staged_changes, staged_rollback,
};
use super::host::RolledBackRows;
use super::{Engine, Step};
use crate::entity_filter::{Condition, Operator};
use crate::js_number::u64_to_js;
use crate::storage::columnar::Arena;
use crate::storage::rows::ResultSet;
use crate::storage::schema::Entity;
use crate::storage::stores::Stores;
use crate::storage::types::Bounds;

impl Engine {
    fn entity_of(&self, index: u32) -> Result<(Arc<Entity>, Shape)> {
        let schema = self.commit.stores.schema();
        let entity = schema.entity(index)?.clone();
        let shape = shape_of(&entity, schema.chain_id_mode)?;
        Ok((entity, shape))
    }

    /// Keeps what a batch changed as the newest layer, and stages the rows a
    /// rollback restored ahead of the batch's own changes: the batch carrying
    /// the rollback writes them. Frees loaded rows past the target.
    pub(super) fn layer_batch(
        &self,
        staged: &mut Vec<StagedPart<Arena>>,
        frontier: Frontier,
        diff_checkpoints: &[DiffCheckpoint],
    ) -> Result<()> {
        let schema = self.commit.stores.schema().clone();
        let mut changes = Changes::new();
        for part in staged.iter() {
            if let StagedTable::Changes { entity, chain_id } = part.table {
                let rows =
                    staged_changes(schema.entity(entity)?, &part.rows, schema.chain_id_mode)?;
                changes.insert(Table { entity, chain_id }, rows);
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
            state.entities.push_batch(frontier, changes);
        }
        state.entities.evict();
        Ok(())
    }

    /// The rows of `entity` within a chain scope that `conditions` name, as
    /// the run's handlers see them: what earlier batches wrote, committed or
    /// not.
    pub(crate) async fn read_entities(
        &self,
        entity_index: u32,
        chain_id: Option<u64>,
        conditions: Vec<Condition>,
    ) -> Result<ResultSet> {
        let (entity, shape) = self.entity_of(entity_index)?;
        let mode = self.commit.stores.schema().chain_id_mode;
        let filter = Filter::compile(&shape, &conditions)?;
        let table = Table {
            entity: entity_index,
            chain_id,
        };
        let rows = match filter.ids(&shape) {
            Some(keys) => {
                self.read_by_ids(&entity, &shape, table, keys, conditions)
                    .await?
            }
            None => {
                self.read_where(&entity, &shape, &filter, table, conditions)
                    .await?
            }
        };
        result_of(&entity, chain_id, mode, &rows)
    }

    async fn read_by_ids(
        &self,
        entity: &Entity,
        shape: &Shape,
        table: Table,
        keys: Vec<Key>,
        conditions: Vec<Condition>,
    ) -> Result<Vec<Row>> {
        let mut rows = Vec::with_capacity(keys.len());
        let mut missing = Vec::new();
        {
            let state = self.state();
            for key in keys {
                match state.entities.find(table, &key) {
                    Found::Known(Some(row)) => rows.push(row),
                    Found::Known(None) => {}
                    Found::Unknown => missing.push(key),
                }
            }
        }
        if missing.is_empty() {
            return Ok(rows);
        }
        // Only the ids nothing in memory answered.
        let conditions = conditions
            .into_iter()
            .map(|mut condition| {
                if !condition.is_chain_id && condition.operator == Operator::In {
                    condition.values.retain(|elements| {
                        shape
                            .key_of(elements)
                            .is_some_and(|key| missing.contains(&key))
                    });
                }
                condition
            })
            .collect();
        let stored = self.load_stored(entity, conditions).await?;
        let mut answered: BTreeMap<Key, Option<Row>> =
            missing.into_iter().map(|key| (key, None)).collect();
        for (key, row) in stored {
            if let Some(answer) = answered.get_mut(&key) {
                rows.push(row.clone());
                *answer = Some(row);
            }
        }
        self.state().entities.remember(table, answered);
        Ok(rows)
    }

    async fn read_where(
        &self,
        entity: &Entity,
        shape: &Shape,
        filter: &Filter,
        table: Table,
        conditions: Vec<Condition>,
    ) -> Result<Vec<Row>> {
        let (snapshot, complete) = {
            let state = self.state();
            let complete = match &self.commit.stores {
                Stores::Memory(_) => Some(state.entities.loaded_matching(table, shape, filter)),
                Stores::Database(_) => None,
            };
            (state.entities.snapshot(table), complete)
        };
        let stored = match complete {
            Some(rows) => rows,
            None => {
                let stored = self.load_stored(entity, conditions).await?;
                self.state().entities.remember(
                    table,
                    stored
                        .iter()
                        .map(|(key, row)| (key.clone(), Some(row.clone()))),
                );
                stored
            }
        };
        Ok(snapshot.merge(shape, filter, stored))
    }

    async fn load_stored(
        &self,
        entity: &Entity,
        conditions: Vec<Condition>,
    ) -> Result<Vec<(Key, Row)>> {
        let Stores::Database(storage) = &self.commit.stores else {
            return Ok(Vec::new());
        };
        let result = storage.load_where(entity, conditions).await?;
        result_rows(entity, &result)
    }

    /// Reads what a rollback to `bounds` changes from storage and makes it the
    /// one layer over storage, for the batch that carries the rollback to
    /// write. Every entity row it changed, by table.
    pub(super) async fn load_rollback(&self, bounds: &Bounds) -> Step<Vec<RolledBackRows>> {
        let schema = self.commit.stores.schema().clone();
        let mut restored = Changes::new();
        for entity in &schema.entities {
            let stores = self.commit.stores.clone();
            let read = (entity.clone(), bounds.clone());
            let Some((removed, rows)) = self
                .storage_call(
                    "getRollbackData",
                    || json!({ "entity": entity.name }),
                    async move { stores.rollback_data(&read.0, &read.1).await },
                )
                .await?
            else {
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
        let rows = staged_changes(schema.entity(entity_index)?, staged, schema.chain_id_mode)?;
        self.state().entities.seed(
            Table {
                entity: entity_index,
                chain_id,
            },
            rows.into_iter().filter_map(|(key, row)| Some((key, row?))),
        );
        Ok(())
    }
}
