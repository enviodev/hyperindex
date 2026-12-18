//! The test indexer's store: it takes the batches the engine commits to a
//! database, so a test runs the commit path a deployment runs, and keeps
//! only where each chain's committed checkpoints stand. The entities stay in
//! JavaScript, which applies what it staged once a write says it committed.

use std::sync::Arc;

use parking_lot::Mutex;

use super::batch::Batch;
use super::schema::Schema;
use super::types::Frontier;

pub(crate) struct MemoryStore {
    pub schema: Arc<Schema>,
    frontier: Mutex<Frontier>,
}

impl MemoryStore {
    pub(crate) fn new(schema: Arc<Schema>) -> Self {
        Self {
            schema,
            frontier: Mutex::default(),
        }
    }

    pub(crate) fn write_batch(&self, batch: &Batch) {
        let mut frontier = self.frontier.lock();
        for (&chain_id, &checkpoint_id) in &batch.frontier {
            frontier.insert(chain_id, checkpoint_id);
        }
    }

    pub(crate) fn frontier(&self) -> Frontier {
        self.frontier.lock().clone()
    }
}
