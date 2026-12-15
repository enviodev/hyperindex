//! The one way processing reaches JavaScript: a request it answers, or a
//! message it only takes note of, each through one `dispatch` function.
//! JavaScript runs handlers, keeps the in-memory store and stages its
//! changes for a write; Rust decides when, and writes them.

use parking_lot::Mutex;
use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;

use napi::bindgen_prelude::BigInt;
use napi_derive::napi;
use tokio::sync::{oneshot, watch};

use crate::address_store::AddressRegistration;
use crate::chain_buffer::deliver::BuiltItems;
use crate::clock::Clock;
use crate::indexer::metrics::{HostCounters, RuntimeSample};
use crate::indexer::storage::{ChangesInput, EffectCacheWriteInput, RegisteredAddresses};
use crate::js_thread::{JsCallback, JsThread};
use crate::storage::types::ChainMeta as StoredChainMeta;

/// What the loops are doing now, for a caller waiting on them to settle.
#[napi(object, object_from_js = false)]
pub struct RuntimeActivity {
    /// A batch is being built or run, or the phase it led to is being
    /// finalized or exited.
    pub is_processing: bool,
    pub is_registering_contracts: bool,
    /// Caught up, owing the indexes and `ready_at` the next pass commits.
    pub should_finalize_indexes: bool,
    pub processed_batches_count: f64,
    /// A write is in flight.
    pub is_writing: bool,
    /// Processed batches wait for a write.
    pub has_unwritten_batches: bool,
    /// Storage calls parked on their retry timer after losing the
    /// connection. Until the clock fires it, such a call does nothing.
    pub waiting_on_database: u32,
    /// Storage calls started and not finished, a test's hold on one included.
    pub storage_calls_in_flight: u32,
    /// Storage calls that reached the database and have not answered.
    pub database_calls_in_flight: u32,
}

/// Where a batch or a rollback leaves a chain, as storage writes it.
#[napi(object, object_from_js = false)]
pub struct ProgressedChain {
    pub chain_id: i64,
    pub batch_size: u32,
    pub progress_block_number: i64,
    pub progress_block_time: Option<i64>,
    pub source_block_number: i64,
    pub total_events_processed: f64,
}

#[napi(object, object_from_js = false)]
pub struct ChainItems {
    pub chain_id: i64,
    pub items: BuiltItems,
}

#[napi(object, object_from_js = false)]
pub struct ChainHistory {
    pub chain_id: i64,
    pub should_save_history: bool,
}

/// A batch to run: its items by chain in the order they run, and the blocks
/// they cover as columns, which become checkpoints when the batch is written.
/// The batch's write is Rust's: JavaScript stages it when asked.
#[napi(object, object_from_js = false)]
pub struct BatchToRun {
    pub total_batch_size: u32,
    pub chains: Vec<ChainItems>,
    pub progressed_chains: Vec<ProgressedChain>,
    pub checkpoint_chain_ids: Vec<i64>,
    pub checkpoint_block_numbers: Vec<i64>,
    /// Every chain is ready: what `context.chain` says.
    pub is_realtime: bool,
}

#[napi(object)]
pub struct ChainBlock {
    pub chain_id: i64,
    pub block_number: i64,
}

/// A checkpoint of a chain.
#[napi(object, object_from_js = false)]
pub struct ChainCheckpoint {
    pub chain_id: i64,
    pub checkpoint_id: BigInt,
}

/// A rollback diff's checkpoint: where the rollback left the chain.
#[napi(object, object_from_js = false)]
pub struct DiffCheckpoint {
    pub chain_id: i64,
    pub checkpoint_id: BigInt,
    pub block_number: i64,
}

/// The checkpoints a write creates for the blocks its batches cover, as
/// columns: what a staged change looks its checkpoint up in.
#[napi(object, object_from_js = false)]
pub struct WriteCheckpoints {
    pub ids: Vec<BigInt>,
    pub chain_ids: Vec<i64>,
    pub block_numbers: Vec<i64>,
    pub events_processed: Vec<u32>,
}

/// The last block of each chain whose changes storage holds, and whether
/// the pending rollback's diff is held. A chain it doesn't name has written
/// nothing.
#[napi(object, object_from_js = false)]
pub struct WrittenBlocks {
    pub chain_ids: Vec<i64>,
    pub block_numbers: Vec<i64>,
    pub is_rollback_diff_written: bool,
}

/// A storage call a test intercepts.
#[napi(string_enum)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StorageOperation {
    WriteBatch,
    SetChainMeta,
    FinalizeBackfill,
    RollbackProgressDiff,
}

#[napi(string_enum)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StorageCallPhase {
    Before,
    After,
}

/// What a test makes of a storage call it intercepts, in place of the call.
#[napi(string_enum)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StorageFault {
    /// Fails as a store refusing it would.
    Fail,
    /// The connection goes before anything of it is sent.
    ConnectionLost,
    /// A write is sent, and the connection goes while its COMMIT is on its
    /// way.
    CommitUncertain,
}

/// One storage call, as a test that intercepts storage sees it.
#[napi(object, object_from_js = false)]
pub struct StorageCall {
    pub operation: StorageOperation,
    pub phase: StorageCallPhase,
    /// A write's history decision, by chain.
    pub history: Vec<ChainHistory>,
    /// The entity of each change set a write stages, with whether it keeps
    /// history.
    pub change_set_entities: Vec<u32>,
    pub change_set_keeps_history: Vec<bool>,
    /// The batches a write takes in that registered an address.
    pub registering_batches: u32,
    pub diff_checkpoints: Vec<DiffCheckpoint>,
    /// What a write or a metadata write stores of each chain.
    pub chain_meta: Vec<StoredChainMeta>,
    /// After a call that failed, what it failed with.
    pub error: Option<String>,
}

/// What processing asks of JavaScript. One with a `request` waits for
/// `Runtime.answer` with it.
#[napi(discriminant = "kind", object_from_js = false)]
#[expect(
    clippy::large_enum_variant,
    reason = "made once per request and moved straight into JavaScript"
)]
pub enum HostRequest {
    /// Run the batch's handlers and queue its write. Answered `Done`.
    RunBatch { request: u32, batch: BatchToRun },
    /// Run the contractRegister handlers of these items. Answered
    /// `Registrations`.
    RunContractRegister {
        request: u32,
        chain_id: i64,
        items: BuiltItems,
    },
    /// Reset the in-memory store and compute the rollback diff from the rows
    /// above `bounds`, for the next write. Answered `RollbackCommitted`.
    RollbackCommit {
        request: u32,
        progressed_chains: Vec<ProgressedChain>,
        /// The checkpoint each rolled back chain keeps rows up to.
        bounds: Vec<ChainCheckpoint>,
        /// Where the rollback left each chain its diff moves, as written
        /// blocks: changes of later blocks are unwritten.
        diff_blocks: Vec<ChainBlock>,
        /// Each chain the rollback moved, at the progress block it had
        /// before: what `indexer.onRollback` reports as `progressBlockBefore`.
        progress_before_rollback: Vec<ChainBlock>,
    },
    /// Stage the in-memory store's changes of blocks up to `up_to_blocks`
    /// past `written_blocks`, the next write's `batches` oldest unwritten
    /// batches' raw events, and the effect cache outputs to persist.
    /// Answered `Staged`. An indexer with no storage writes them to the
    /// test indexer's store instead, and answers `Staged` with nothing.
    StageWrite {
        request: u32,
        batches: u32,
        checkpoints: WriteCheckpoints,
        diff_checkpoints: Vec<DiffCheckpoint>,
        written_blocks: WrittenBlocks,
        up_to_blocks: WrittenBlocks,
        /// The write's history decision, by chain.
        history: Vec<ChainHistory>,
        /// None when no batch of the write registered an address.
        registered_addresses: Option<RegisteredAddresses>,
    },
    /// A write committed, leaving storage holding `written_blocks`;
    /// `rolled_back_chains` is where the rollback diff it carried left each
    /// chain. Answered `Done`.
    WriteCommitted {
        request: u32,
        written_blocks: WrittenBlocks,
        rolled_back_chains: Vec<ChainBlock>,
    },
    /// A test intercepting storage sees a call. Answered `StorageCallAnswered`.
    StorageCall { request: u32, call: StorageCall },
    /// Exit: every chain is processed to its end block and written.
    Exit,
    /// A run holding its realtime transitions has got as far as it can.
    ArrivedAtHead,
    /// Report what only JavaScript counts, for a scrape. Answered
    /// `Metrics`, with a runtime sample when `runtime`: taking one resets the
    /// event loop histogram, so only a runtime scrape asks for it.
    ReportMetrics { request: u32, runtime: bool },
    /// A failure processing or fetching can't recover from, already logged.
    Failed {
        message: String,
        cause: Option<String>,
        /// What a store was doing when it refused, with `cause` its own
        /// error: JavaScript reports the two as a storage error.
        context: Option<String>,
    },
}

/// JavaScript's answer to a request.
#[napi(discriminant = "kind", object_to_js = false)]
#[expect(
    clippy::large_enum_variant,
    reason = "made once per answer and consumed straight away"
)]
pub enum HostAnswer {
    Done,
    Registrations {
        registrations: Vec<AddressRegistration>,
    },
    RollbackCommitted,
    Staged {
        changes: Vec<ChangesInput>,
        raw_events: Option<u32>,
        effect_caches: Vec<EffectCacheWriteInput>,
        /// What staging took for each store, charged to its write time: an
        /// entity both keep is staged once for the two.
        postgres_staging_seconds: f64,
        clickhouse_staging_seconds: f64,
    },
    StorageCallAnswered {
        fault: Option<StorageFault>,
        /// The error a faulted call fails with.
        message: Option<String>,
    },
    Metrics {
        counters: HostCounters,
        runtime: Option<RuntimeSample>,
    },
}

/// The indexer stopped while a request waited for its answer.
#[derive(Debug)]
pub(crate) struct Stopped;

#[derive(Default)]
struct Pending {
    next_request: u32,
    waiting: HashMap<u32, oneshot::Sender<HostAnswer>>,
    stopped: bool,
}

pub(crate) struct Host {
    js_thread: Arc<JsThread>,
    clock: Arc<dyn Clock>,
    dispatch: JsCallback<HostRequest>,
    pending: Mutex<Pending>,
    /// Whether `stop` has run, for whatever waits on it.
    stopped: watch::Sender<bool>,
}

impl Host {
    pub(crate) fn new(
        js_thread: Arc<JsThread>,
        clock: Arc<dyn Clock>,
        dispatch: JsCallback<HostRequest>,
    ) -> Host {
        Host {
            js_thread,
            clock,
            dispatch,
            pending: Mutex::default(),
            stopped: watch::channel(false).0,
        }
    }

    /// Resolves once `stop` has run.
    pub(crate) fn stopped(&self) -> impl Future<Output = ()> + Send + 'static {
        let mut stopped = self.stopped.subscribe();
        async move {
            // Err is the host dropped, which stops it as well.
            let _ = stopped.wait_for(|stopped| *stopped).await;
        }
    }

    /// After what is already queued for JavaScript, so it sees a step's
    /// effects in the order they happened.
    pub(crate) fn tell(&self, request: HostRequest) {
        let dispatch = self.dispatch.clone();
        self.js_thread.deliver(
            self.clock.busy(),
            Box::new(move |env| dispatch.call(env, request)),
        );
    }

    pub(crate) async fn ask(
        &self,
        request: impl FnOnce(u32) -> HostRequest,
    ) -> Result<HostAnswer, Stopped> {
        let (sender, receiver) = oneshot::channel();
        let request = {
            let mut pending = self.pending.lock();
            if pending.stopped {
                return Err(Stopped);
            }
            let id = pending.next_request;
            pending.next_request = pending.next_request.wrapping_add(1);
            pending.waiting.insert(id, sender);
            request(id)
        };
        self.tell(request);
        receiver.await.map_err(|_| Stopped)
    }

    /// An answer to a request nothing waits for any more is dropped.
    pub(crate) fn answer(&self, request: u32, answer: HostAnswer) {
        let sender = self.pending.lock().waiting.remove(&request);
        if let Some(sender) = sender {
            let _ = sender.send(answer);
        }
    }

    /// Drops every waiting request, and releases `dispatch` once what was
    /// already told, a failure included, has been delivered.
    pub(crate) fn stop(&self) {
        let waiting = {
            let mut pending = self.pending.lock();
            pending.stopped = true;
            std::mem::take(&mut pending.waiting)
        };
        drop(waiting);
        self.stopped.send_replace(true);
        self.dispatch
            .release(&self.js_thread, self.clock.busy(), false);
    }
}
