//! The one way processing reaches JavaScript: a request it answers, or a
//! message it only takes note of, each through one `dispatch` function.
//! JavaScript runs handlers, writes and reads storage, and keeps the
//! in-memory store; Rust decides when.

use parking_lot::Mutex;
use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;

use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use tokio::sync::{oneshot, watch};

use crate::address_store::AddressRegistration;
use crate::chain_buffer::deliver::BuiltItems;
use crate::clock::Clock;
use crate::indexer::metrics::{HostCounters, RuntimeSample};
use crate::indexer::storage::RegisteredAddresses;
use crate::js_thread::{JsCallback, JsThread};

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
#[napi(object, object_from_js = false)]
pub struct BatchToRun {
    pub total_batch_size: u32,
    pub chains: Vec<ChainItems>,
    pub progressed_chains: Vec<ProgressedChain>,
    pub checkpoint_chain_ids: Vec<i64>,
    pub checkpoint_block_numbers: Vec<i64>,
    pub checkpoint_block_hashes: Vec<Option<String>>,
    pub checkpoint_events_processed: Vec<u32>,
    /// None when the batch registered no address, as most don't.
    pub registered_addresses: Option<RegisteredAddresses>,
    /// Whether each chain's writes keep history, which the history policy is
    /// decided from.
    pub history: Vec<ChainHistory>,
    /// Every chain is ready: what `context.chain` says.
    pub is_realtime: bool,
}

#[napi(object, object_from_js = false)]
pub struct RolledBackAddressKey {
    pub chain_id: i64,
    pub address: Buffer,
    pub contract_id: u32,
}

#[napi(object)]
pub struct ChainBlock {
    pub chain_id: i64,
    pub block_number: i64,
}

#[napi(object, object_from_js = false)]
pub struct ChainMeta {
    pub chain_id: i64,
    pub first_event_block_number: Option<i64>,
    pub is_hyper_sync: bool,
    pub latest_fetched_block_number: i64,
    /// Milliseconds since the epoch.
    pub ready_at: Option<f64>,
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
    /// Flush writes, then read where a rollback to `target_block_number` on
    /// the reorg chain takes each chain. Answered `RollbackPrepared`.
    RollbackPrepare {
        request: u32,
        reorg_chain_id: i64,
        target_block_number: i64,
    },
    /// Reset the in-memory store to where the rollback left the chains, run
    /// `indexer.onRollback`, and start writing the rollback. Answered
    /// `RollbackCommitted`.
    RollbackCommit {
        request: u32,
        progressed_chains: Vec<ProgressedChain>,
        rolled_back_addresses: Vec<RolledBackAddressKey>,
        /// Every chain's committed progress block after the rollback.
        committed_progress: Vec<ChainBlock>,
        /// Each chain the rollback moved, at the progress block it had
        /// before: what `indexer.onRollback` reports as `progressBlockBefore`.
        progress_before_rollback: Vec<ChainBlock>,
    },
    /// Wait until every write queued so far is committed. Answered `Done`.
    Flush { request: u32 },
    /// Build and verify every index the schema promises these chains.
    /// Answered `Done`.
    BuildSchemaIndexes { request: u32, chain_ids: Vec<i64> },
    /// Commit these chains' `ready_at`. Answered `ReadyAt`.
    SetReadyAt { request: u32, chain_ids: Vec<i64> },
    /// Exit: every chain is processed to its end block and written.
    Exit,
    /// Stage each chain's metadata for the next write.
    StageChainMeta { chains: Vec<ChainMeta> },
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
    },
}

#[napi(object)]
pub struct ProgressDiff {
    pub chain_id: i64,
    pub block_number: i64,
    pub events_processed: f64,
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
    RollbackPrepared {
        progress_diffs: Vec<ProgressDiff>,
        /// The block each chain the rollback forks is cut back to.
        fork_blocks: Vec<ChainBlock>,
    },
    RollbackCommitted,
    ReadyAt {
        /// Milliseconds since the epoch of the committed `ready_at`.
        ready_at: f64,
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
