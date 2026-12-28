//! The indexer's storage, in three layers:
//!
//! - the domain: the [`schema`] of what is stored, the [`changes`] a batch
//!   makes to it and the [`batch`] that carries them, and where an
//!   [`effect_cache`] is kept between runs, none of it knowing a database;
//! - the [`service`], which keeps every configured store in step: Postgres as
//!   the store of record, ClickHouse beside it;
//! - the stores themselves, [`postgres`] and [`clickhouse`], each
//!   reading what it keeps off the same domain values, and the test
//!   indexer's [`memory`] in their place;
//! - the [`stores`] a run commits to: the service, or that memory.
//!
//! JavaScript reaches all of it through the indexer (`indexer::storage`),
//! which only converts.

pub(crate) mod batch;
pub(crate) mod changes;
pub(crate) mod clickhouse;
pub(crate) mod columnar;
pub(crate) mod effect_cache;
pub(crate) mod handoff;
pub(crate) mod memory;
pub(crate) mod postgres;
pub(crate) mod rows;
pub(crate) mod schema;
pub(crate) mod service;
pub(crate) mod stores;
pub(crate) mod types;

#[cfg(test)]
mod live_tests;

pub(crate) use batch::{Batch, RollbackWrite};
pub(crate) use handoff::{Failure, Handoff, WriteError};
pub(crate) use service::Storage;

use types::{Addresses, ChainConfig, ResumedChain};

#[napi_derive::napi(string_enum)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Store {
    Postgres,
    ClickHouse,
}

/// What the stores hold before anything is initialized or resumed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Holding {
    Nothing,
    Initialized,
    /// ClickHouse holds indexed data Postgres has none of.
    Stranded,
    /// Postgres holds indexed data the ClickHouse beside it doesn't.
    Diverged,
    /// Postgres was built by an older envio, which kept no instance to pair
    /// it with the ClickHouse beside it.
    Outdated,
}

/// What a new storage starts out with besides the schema's tables.
pub(crate) struct Initialize {
    pub chains: Vec<ChainConfig>,
    pub envio_info: String,
    pub contract_names: Vec<String>,
    pub addresses: Addresses,
}

pub(crate) struct AddChain {
    pub chain: ChainConfig,
    pub addresses: Addresses,
}

/// What ClickHouse resumes to: what Postgres committed for the chains this run
/// drives. Only their rows are trimmed: a sibling process driving another
/// chain may be mid-write above its frontier.
pub(crate) struct Resume {
    pub committed: types::Frontier,
}

pub(crate) struct Resumed {
    pub chains: Vec<ResumedChain>,
    pub addresses: Addresses,
    pub reorg_checkpoints: Vec<types::ReorgCheckpoint>,
    pub caches: Vec<effect_cache::StoredCache>,
    /// The effects every run registered, and what their deliveries start
    /// from on these chains.
    pub effects: types::ResumedEffects,
    pub left_running: Vec<crate::running_batch::RunningBatch>,
    /// To a schema an envio of before created, which Hasura is to read again.
    pub has_added_what_older_versions_lack: bool,
}
