use std::collections::BTreeMap;

/// The names both stores give the indexer's own tables and the columns an
/// entity's history adds to its fields. Tests and tools on the JavaScript side
/// read them by these names too.
pub(crate) const CHECKPOINT_ID_COLUMN: &str = "envio_checkpoint_id";
pub(crate) const CHANGE_COLUMN: &str = "envio_change";
pub(crate) const SET: &str = "SET";
pub(crate) const DELETE: &str = "DELETE";
pub(crate) const CHAINS_TABLE: &str = "envio_chains";
pub(crate) const INFO_TABLE: &str = "envio_info";
pub(crate) const CHECKPOINTS_TABLE: &str = "envio_checkpoints";

/// How checkpoint ids are handed out. Under one shared counter a row's id is
/// comparable with any other chain's, so a bound is a single id; with a counter
/// per chain ids are only comparable within a chain, and every bound names one.
#[napi_derive::napi(string_enum)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Sequence {
    SharedAcrossChains,
    PerChain,
}

/// A checkpoint id per chain.
pub(crate) type Frontier = BTreeMap<i64, i64>;

/// Which rows a bounded operation reaches: the chains and the checkpoint each
/// is held to.
#[derive(Clone, Debug)]
pub(crate) struct Bounds {
    pub sequence: Sequence,
    pub frontier: Frontier,
}

impl Bounds {
    /// Under one shared sequence every chain is held to the lowest of the ids:
    /// a higher one would leave another chain's rows above its own bound.
    pub(crate) fn shared_id(&self) -> i64 {
        self.frontier.values().min().copied().unwrap_or(0)
    }
}

/// What a chain starts out as.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ChainConfig {
    pub id: i64,
    pub ecosystem: String,
    pub start_block: i32,
    pub end_block: Option<i32>,
    pub max_reorg_depth: i32,
}

#[derive(Clone, Debug)]
pub(crate) struct Progress {
    pub chain_id: i64,
    pub progress_block: i32,
    /// Unix seconds, as a block header carries them.
    pub progress_block_time: Option<f64>,
    pub events_processed: f64,
    pub source_block: i32,
}

#[derive(Clone, Debug)]
pub(crate) struct ChainMeta {
    pub chain_id: i64,
    pub first_event_block: Option<i32>,
    pub buffer_block: i32,
    /// Unix milliseconds.
    pub ready_at: Option<f64>,
    pub is_hyper_sync: bool,
}

/// The highest block number storage keeps: its block columns are 32-bit.
pub(crate) const MAX_STORED_BLOCK: i64 = i32::MAX as i64;

/// Address rows, column by column. A key leaves the registration blocks out.
#[derive(Clone, Debug, Default)]
pub(crate) struct Addresses {
    pub chain_ids: Vec<i64>,
    pub addresses: Vec<Vec<u8>>,
    pub contract_ids: Vec<u32>,
    pub registration_blocks: Vec<i32>,
}

impl Addresses {
    pub(crate) fn extend_from(&mut self, other: &Addresses) {
        self.chain_ids.extend_from_slice(&other.chain_ids);
        self.addresses.extend_from_slice(&other.addresses);
        self.contract_ids.extend_from_slice(&other.contract_ids);
        self.registration_blocks
            .extend_from_slice(&other.registration_blocks);
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Checkpoints {
    pub ids: Vec<i64>,
    pub chain_ids: Vec<i64>,
    pub block_numbers: Vec<i32>,
    pub block_hashes: Vec<Option<String>>,
    pub events_processed: Vec<i64>,
    /// Whether each checkpoint anchors history its chain keeps. Postgres only
    /// keeps the checkpoints a rollback can reach; ClickHouse keeps every one,
    /// which is what maps its history rows back to their blocks.
    pub keeps_history: Vec<bool>,
}

impl Checkpoints {
    pub(crate) fn len(&self) -> usize {
        self.ids.len()
    }

    /// The ones anchoring history, in the same order.
    pub(crate) fn keeping_history(&self) -> Checkpoints {
        let keeps = &self.keeps_history;
        Checkpoints {
            ids: kept(&self.ids, keeps),
            chain_ids: kept(&self.chain_ids, keeps),
            block_numbers: kept(&self.block_numbers, keeps),
            block_hashes: kept(&self.block_hashes, keeps),
            events_processed: kept(&self.events_processed, keeps),
            keeps_history: kept(keeps, keeps),
        }
    }
}

fn kept<T: Clone>(values: &[T], keeps: &[bool]) -> Vec<T> {
    values
        .iter()
        .zip(keeps)
        .filter(|(_, keep)| **keep)
        .map(|(value, _)| value.clone())
        .collect()
}

/// The checkpoint a rollback's diff rows are stamped with, one per chain the
/// rollback moved.
#[derive(Clone, Debug)]
pub(crate) struct DiffCheckpoint {
    pub chain_id: i64,
    pub checkpoint_id: i64,
    /// Where the rollback left the chain.
    pub block_number: i32,
}

pub(crate) struct StoredConfig {
    /// None for a schema an older envio wrote, without the record.
    pub envio_info: Option<String>,
    pub contract_names: Option<Vec<String>>,
    pub chains: Vec<ChainConfig>,
}

#[derive(Clone, Debug)]
pub(crate) struct ResumedChain {
    pub id: i64,
    pub start_block: i32,
    pub end_block: Option<i32>,
    pub max_reorg_depth: i32,
    pub first_event_block: Option<i32>,
    /// Unix milliseconds.
    pub ready_at: Option<f64>,
    pub events_processed: f64,
    pub progress_block: i32,
    /// Unix seconds.
    pub progress_block_time: Option<i64>,
    pub source_block: i32,
    pub checkpoint_id: i64,
}

pub(crate) struct ReorgCheckpoint {
    pub id: i64,
    pub chain_id: i64,
    pub block_number: i32,
    pub block_hash: String,
}

/// What a rollback removes of a chain's checkpoints, and where it stops.
pub(crate) struct ProgressDiff {
    pub chain_id: i64,
    pub events_processed: i64,
    pub first_removed_block: i32,
    pub last_kept_block: Option<i32>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checkpoints_keeping_history_keep_their_order() {
        let checkpoints = Checkpoints {
            ids: vec![1, 2, 3],
            chain_ids: vec![1, 137, 1],
            block_numbers: vec![10, 20, 30],
            block_hashes: vec![None, Some("0xb".to_string()), Some("0xc".to_string())],
            events_processed: vec![1, 2, 3],
            keeps_history: vec![false, true, true],
        };
        assert_eq!(
            checkpoints.keeping_history(),
            Checkpoints {
                ids: vec![2, 3],
                chain_ids: vec![137, 1],
                block_numbers: vec![20, 30],
                block_hashes: vec![Some("0xb".to_string()), Some("0xc".to_string())],
                events_processed: vec![2, 3],
                keeps_history: vec![true, true],
            }
        );
    }
}

/// How an effect runs, by the name `envio_effects` stores it under.
#[napi_derive::napi(string_enum)]
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum EffectMode {
    #[napi(value = "readWithSpeculativeInput")]
    ReadWithSpeculativeInput,
    #[napi(value = "durableDeliveryAfterCommit")]
    DurableDeliveryAfterCommit,
}

impl EffectMode {
    pub(crate) const ALL: [EffectMode; 2] = [
        EffectMode::ReadWithSpeculativeInput,
        EffectMode::DurableDeliveryAfterCommit,
    ];

    /// The `envio_effect_mode` value.
    pub(crate) const fn stored_name(self) -> &'static str {
        match self {
            EffectMode::ReadWithSpeculativeInput => "readWithSpeculativeInput",
            EffectMode::DurableDeliveryAfterCommit => "durableDeliveryAfterCommit",
        }
    }

    pub(crate) fn from_stored_name(name: &str) -> anyhow::Result<EffectMode> {
        EffectMode::ALL
            .into_iter()
            .find(|mode| mode.stored_name() == name)
            .ok_or_else(|| anyhow::anyhow!("Unknown effect mode \"{name}\" in envio_effects"))
    }
}

/// An effect as the schema registered it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct StoredEffect {
    pub name: String,
    pub id: i32,
    pub mode: EffectMode,
}

/// How many deliveries of an effect wait to be sent on a chain.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PendingDeliveries {
    pub effect_id: i32,
    pub chain_id: i64,
    pub count: i64,
}

/// Where a delivery sits in its chain's order: the checkpoint that saved it,
/// then its call order within that checkpoint.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct DeliveryKey {
    pub checkpoint_id: i64,
    pub index: i32,
}

impl DeliveryKey {
    /// Before every delivery: checkpoint ids start at 1.
    pub(crate) const BEFORE_ALL: Self = Self {
        checkpoint_id: 0,
        index: -1,
    };
}

/// A saved delivery waiting to be sent.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct StoredDelivery {
    pub chain_id: i64,
    pub checkpoint_id: i64,
    pub index: i32,
    pub effect_id: i32,
    pub is_rollback_boundary: bool,
    /// JSON text.
    pub input: String,
    pub attempt_count: i32,
    /// Unix milliseconds.
    pub first_attempted_at: Option<f64>,
    /// Unix milliseconds.
    pub last_attempted_at: Option<f64>,
}

/// What a start sends its deliveries from, read with the rest of the resume.
#[derive(Clone, Debug, PartialEq, Default)]
pub(crate) struct ResumedEffects {
    /// Every effect the schema ever registered, those this run no longer
    /// creates included.
    pub effects: Vec<StoredEffect>,
    /// The pending deliveries read a window at a time: all but those called
    /// from onRollback.
    pub pending: Vec<PendingDeliveries>,
    /// The pending deliveries called from onRollback, in key order.
    pub rollback_boundaries: Vec<StoredDelivery>,
}

/// Where one delivery's attempts got to.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DeliveryOutcome {
    pub chain_id: i64,
    pub checkpoint_id: i64,
    pub index: i32,
    pub attempt_count: i32,
    /// Unix milliseconds.
    pub first_attempted_at: f64,
    /// When the attempt this outcome ends started. Unix milliseconds.
    pub last_attempted_at: f64,
    /// When that attempt ended: what a succeeded or given-up one records as
    /// finished. Unix milliseconds.
    pub attempt_ended_at: f64,
    /// The last failure, for one that failed or was given up.
    pub error: Option<String>,
}

/// Outcomes recorded together, in one transaction.
#[derive(Clone, Debug, PartialEq, Default)]
pub(crate) struct DeliveryOutcomes {
    pub succeeded: Vec<DeliveryOutcome>,
    pub failed: Vec<DeliveryOutcome>,
    pub given_up: Vec<DeliveryOutcome>,
}

/// The longest error a delivery keeps, in characters.
pub(crate) const DELIVERY_ERROR_CHARS: usize = 1000;
