//! The engine: the owner of the run. It builds batches from the chains'
//! buffers, asks JavaScript to run their handlers and write them, rolls back
//! on a reorg, runs contractRegister handlers, and kicks fetching. Rust leads:
//! JavaScript answers what `host` asks of it. Must not be imported by
//! fetching.

pub(crate) mod batch;
pub(crate) mod chain;
pub(crate) mod checkpoints;
pub(crate) mod host;
mod indexer;

pub(crate) use indexer::{Engine, EngineParts, RunConfig};
