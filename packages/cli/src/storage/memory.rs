//! The test indexer's store: it takes the batches the engine commits to a
//! database, so a test runs the commit path a deployment runs, and keeps
//! where each chain's committed checkpoints stand and the addresses the
//! committed batches registered. The engine keeps every row the run reads
//! (`engine::entities`), seeded with the test indexer's own, which keeps its
//! copy in JavaScript and applies what it staged once a write says it
//! committed.

use std::sync::Arc;

use parking_lot::Mutex;

use super::batch::Batch;
use super::schema::Schema;
use super::types::{Addresses, Frontier};

pub(crate) struct MemoryStore {
    pub(crate) schema: Arc<Schema>,
    frontier: Mutex<Frontier>,
    /// Registered by committed batches and not yet taken.
    addresses: Mutex<Addresses>,
}

impl MemoryStore {
    pub(crate) fn new(schema: Arc<Schema>) -> Self {
        Self {
            schema,
            frontier: Mutex::default(),
            addresses: Mutex::default(),
        }
    }

    pub(crate) fn write_batch(&self, batch: &Batch) {
        let mut frontier = self.frontier.lock();
        for (&chain_id, &checkpoint_id) in &batch.frontier {
            frontier.insert(chain_id, checkpoint_id);
        }
        self.addresses.lock().extend_from(&batch.addresses);
    }

    pub(crate) fn take_addresses(&self) -> Addresses {
        std::mem::take(&mut *self.addresses.lock())
    }

    pub(crate) fn frontier(&self) -> Frontier {
        self.frontier.lock().clone()
    }
}
