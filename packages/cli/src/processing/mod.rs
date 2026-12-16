//! Processing: the loop that builds batches from the chains' buffers, asks
//! JavaScript to run their handlers and write them, and moves each chain on.
//! Rust leads: JavaScript answers what `host` asks of it. Must not be
//! imported by fetching.

pub(crate) mod batch;
pub(crate) mod chain;
pub(crate) mod checkpoints;
pub(crate) mod host;
pub(crate) mod indexer;
#[cfg(test)]
mod invariant_tests;
#[cfg(test)]
mod rollback_invariant_tests;
