//! Where a run commits: the configured stores, or the test indexer's memory.
//! The engine writes through this alone, so both take the same commits.

use std::sync::Arc;

use anyhow::Result;

use super::batch::Batch;
use super::memory::MemoryStore;
use super::schema::{Entity, Schema};
use super::service::Storage;
use super::types::{Bounds, ChainMeta, Frontier, ProgressDiff};
use super::{Store, WriteError};
use crate::running_batch::RunningBatch;

#[derive(Clone)]
pub(crate) enum Stores {
    Database(Arc<Storage>),
    Memory(Arc<MemoryStore>),
}

impl Stores {
    pub(crate) fn schema(&self) -> &Arc<Schema> {
        match self {
            Stores::Database(storage) => &storage.schema,
            Stores::Memory(memory) => &memory.schema,
        }
    }

    pub(crate) async fn write_batch(
        &self,
        batch: &Batch,
    ) -> std::result::Result<Vec<(Store, f64)>, WriteError> {
        match self {
            Stores::Database(storage) => storage.write_batch(batch).await,
            Stores::Memory(memory) => {
                memory.write_batch(batch);
                Ok(Vec::new())
            }
        }
    }

    /// Nothing outlives the test indexer's process.
    pub(crate) async fn replace_running_batches(
        &self,
        ended_chain_ids: &[i64],
        running: &[RunningBatch],
    ) -> Result<()> {
        match self {
            Stores::Database(storage) => {
                storage
                    .replace_running_batches(ended_chain_ids, running)
                    .await
            }
            Stores::Memory(_) => Ok(()),
        }
    }

    pub(crate) async fn end_running_batches(
        &self,
        ended_chain_ids: &[i64],
        chain_ids_with_indexing_error: &[i64],
    ) -> Result<()> {
        match self {
            Stores::Database(storage) => {
                storage
                    .end_running_batches(ended_chain_ids, chain_ids_with_indexing_error)
                    .await
            }
            Stores::Memory(_) => Ok(()),
        }
    }

    pub(crate) async fn read_frontier(&self) -> Result<Frontier> {
        match self {
            Stores::Database(storage) => storage.read_frontier().await,
            Stores::Memory(memory) => Ok(memory.frontier()),
        }
    }

    pub(crate) async fn set_chain_meta(&self, chains: &[ChainMeta]) -> Result<()> {
        match self {
            Stores::Database(storage) => storage.set_chain_meta(chains).await,
            Stores::Memory(_) => Ok(()),
        }
    }

    pub(crate) async fn finalize_backfill(&self, chain_ids: &[i64], ready_at: f64) -> Result<()> {
        match self {
            Stores::Database(storage) => storage.finalize_backfill(chain_ids, ready_at).await,
            Stores::Memory(_) => Ok(()),
        }
    }

    pub(crate) async fn ensure_schema_indexes(&self, chain_ids: &[i64]) {
        if let Stores::Database(storage) = self {
            storage.ensure_schema_indexes(chain_ids).await;
        }
    }

    pub(crate) async fn prune_history(&self, entity: &Entity, bounds: &Bounds) -> Result<()> {
        match self {
            Stores::Database(storage) => storage.prune_history(entity, bounds).await,
            Stores::Memory(_) => Ok(()),
        }
    }

    pub(crate) async fn prune_checkpoints(&self, bounds: &Bounds) -> Result<()> {
        match self {
            Stores::Database(storage) => storage.prune_checkpoints(bounds).await,
            Stores::Memory(_) => Ok(()),
        }
    }

    /// The test indexer never rolls back: its runs force rollbacks off.
    pub(crate) async fn rollback_target_checkpoint(
        &self,
        chain_id: i64,
        block_number: i32,
    ) -> Result<Option<i64>> {
        match self {
            Stores::Database(storage) => {
                storage
                    .rollback_target_checkpoint(chain_id, block_number)
                    .await
            }
            Stores::Memory(_) => Ok(None),
        }
    }

    pub(crate) async fn rollback_progress_diff(
        &self,
        bounds: &Bounds,
    ) -> Result<Vec<ProgressDiff>> {
        match self {
            Stores::Database(storage) => storage.rollback_progress_diff(bounds).await,
            Stores::Memory(_) => Ok(Vec::new()),
        }
    }
}
