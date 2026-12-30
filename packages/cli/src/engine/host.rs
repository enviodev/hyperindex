//! The one way processing reaches a JavaScript thread that runs handlers: a
//! request it answers, or a message it only takes note of, each through that
//! thread's one `dispatch` function.
//! JavaScript runs handlers, stages the rows they change, reads storage and
//! keeps the in-memory store; Rust decides what is written, and when.

use parking_lot::Mutex;
use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;

use napi::bindgen_prelude::BigInt;
use napi_derive::napi;
use tokio::sync::{oneshot, watch};

use super::process::{CutOffBy, ThrownAt};
use super::{TaskError, TaskResult};
use crate::address_store::AddressRegistration;
use crate::chain_buffer::deliver::BuiltItems;
use crate::clock::Clock;
use crate::indexer::metrics::{HostCounters, RuntimeSample};
use crate::indexer::storage::FrontierInput;
use crate::js_number::chain_id_from_js;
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
    /// A write is queued or on its way to storage.
    pub is_committing: bool,
}

/// Where a batch or a rollback leaves a chain.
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

/// The checkpoint a rollback's restored rows are stamped with, for a chain
/// the rollback moved.
#[napi(object, object_from_js = false)]
pub struct DiffCheckpointToRun {
    pub chain_id: i64,
    pub checkpoint_id: BigInt,
}

/// A batch to run: its items by chain in the order they run, and the blocks
/// they cover as columns, each with the checkpoint its rows are staged at.
#[napi(object, object_from_js = false)]
pub struct BatchToRun {
    pub chains: Vec<ChainItems>,
    pub progressed_chains: Vec<ProgressedChain>,
    pub checkpoint_ids: Vec<BigInt>,
    pub checkpoint_chain_ids: Vec<i64>,
    pub checkpoint_block_numbers: Vec<i64>,
    pub checkpoint_events_processed: Vec<u32>,
    /// Set when the batch carries a rollback: the checkpoints its restored
    /// rows are staged at, the diff's ids, ahead of the batch's own.
    pub diff_checkpoints: Vec<DiffCheckpointToRun>,
    /// Every chain is ready: what `context.chain` says.
    pub is_realtime: bool,
}

/// One entity's changes within one chain scope, staged.
#[napi(object, object_to_js = false)]
pub struct StagedChanges {
    pub entity: u32,
    /// The scope's chain, for a per-chain entity.
    pub chain_id: Option<i64>,
    pub handle: u32,
}

#[napi(object, object_to_js = false)]
pub struct StagedEffectCache {
    pub table: String,
    pub handle: u32,
}

/// What a batch's handlers left to write, staged by JavaScript.
#[napi(object, object_to_js = false)]
pub struct StagedBatch {
    pub raw_events: Option<u32>,
    pub deliveries: Option<u32>,
    pub changes: Vec<StagedChanges>,
    pub effect_caches: Vec<StagedEffectCache>,
    /// How long staging took for each store, charged to its write.
    pub postgres_staging_seconds: f64,
    pub clickhouse_staging_seconds: f64,
}

#[napi(object)]
pub struct ChainBlock {
    pub chain_id: i64,
    pub block_number: i64,
}

/// What processing asks of JavaScript. One with a `request` waits for
/// `Runtime.answer` with it.
#[napi(discriminant = "kind", object_from_js = false)]
#[expect(
    clippy::large_enum_variant,
    reason = "made once per request and moved straight into JavaScript"
)]
pub enum HostRequest {
    /// Run the batch's handlers and stage what they changed. Answered
    /// `BatchDone`.
    RunBatch { request: u32, batch: BatchToRun },
    /// Run the contractRegister handlers of these items. Answered
    /// `Registrations`.
    RunContractRegister {
        request: u32,
        chain_id: i64,
        items: BuiltItems,
    },
    /// A reorg on `reorg_chain_id` is being rolled back: nothing more of the
    /// chains it may take back is sent until its write commits.
    RollbackStarted { reorg_chain_id: i64 },
    /// Reset the in-memory store and load what the rollback restores, from
    /// above `bounds`. Answered `Done`.
    LoadRollback {
        request: u32,
        bounds: FrontierInput,
        progressed_chains: Vec<ProgressedChain>,
        /// Every chain's committed progress block after the rollback.
        committed_progress: Vec<ChainBlock>,
        /// Each chain the rollback moved, at the progress block it had
        /// before: what `indexer.onRollback` reports as `progressBlockBefore`.
        progress_before_rollback: Vec<ChainBlock>,
    },
    /// A write committed: where it left each chain's checkpoints and blocks,
    /// and the bounds of the rollback it carried.
    Committed {
        frontier: FrontierInput,
        written_blocks: Vec<ChainBlock>,
        rollback_bounds: Option<FrontierInput>,
    },
    /// Another handler thread runs the chain from now on, and everything it
    /// changed is written: forget its entities.
    ForgetChain { chain_id: i64 },
    /// Load the handlers on another thread and hand it over
    /// (`attachHandlerThread`), or say it can't be (`refuseHandlerThread`).
    /// Only the main thread is asked.
    StartHandlerThread { thread_index: u32 },
    /// The main thread's: the run is over, so end the process. A handler
    /// thread's: other threads run its chains from now on, so end it.
    Exit,
    /// Every chain is processed to its end block and written: send the
    /// deliveries still waiting, and write the lines logged so far, as the
    /// process ends after. Answered `Done`.
    FinishBeforeExit { request: u32 },
    /// Report what only JavaScript counts, for a scrape. Answered
    /// `Metrics`, with a runtime sample when `runtime`: taking one resets the
    /// event loop histogram, so only a runtime scrape asks for it.
    ReportMetrics { request: u32, runtime: bool },
    /// A failure processing or fetching can't recover from, already logged.
    Failed {
        message: String,
        cause: Option<String>,
        /// For a write storage refused: what it was doing, with `cause` the
        /// store's own error.
        refused_while: Option<String>,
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
    /// A handler threw, which JavaScript has logged. The thread runs no more
    /// handlers, and answers no other request for them: what the failed run
    /// changed in memory is not to be read.
    HandlerThrew {
        chain_id: i64,
        block_number: i64,
    },
    /// As `HandlerThrew`, for `onRollback`.
    RollbackHandlerThrew {
        chain_id: i64,
    },
    BatchDone {
        staged: StagedBatch,
        /// The part of the thread's heap limit its last full garbage
        /// collection left in use.
        heap_use: f64,
    },
    Registrations {
        registrations: Vec<AddressRegistration>,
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
    /// What JavaScript had counted when it was last asked. A thread that ends
    /// before the run is asked as it does.
    last_counters: HostCounters,
}

pub(crate) struct Host {
    js_thread: Arc<JsThread>,
    clock: Arc<dyn Clock>,
    dispatch: JsCallback<HostRequest>,
    pending: Mutex<Pending>,
    /// Whether `stop` has run, for whatever waits on it.
    stopped: watch::Sender<bool>,
    /// How many requests wait for an answer.
    waiting_count: watch::Sender<usize>,
    /// Why it runs no more handlers.
    cut_off_by: watch::Sender<Option<CutOffBy>>,
}

/// Until it is answered, or nothing waits for its answer any more: the thread
/// isn't to stay for one that was cut off.
struct WaitingRequest<'a> {
    host: &'a Host,
    id: u32,
}

impl Drop for WaitingRequest<'_> {
    fn drop(&mut self) {
        self.host.take_waiting(self.id);
    }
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
            waiting_count: watch::channel(0).0,
            cut_off_by: watch::channel(None).0,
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
        let (waiting, request) = {
            let mut pending = self.pending.lock();
            if pending.stopped {
                return Err(Stopped);
            }
            let id = pending.next_request;
            pending.next_request = pending.next_request.wrapping_add(1);
            pending.waiting.insert(id, sender);
            self.waiting_count.send_replace(pending.waiting.len());
            (WaitingRequest { host: self, id }, request(id))
        };
        self.tell(request);
        let answer = receiver.await.map_err(|_| Stopped);
        drop(waiting);
        answer
    }

    /// Asks for what only runs with the thread's handlers and the entities it
    /// keeps. A thread that ran out of memory, or whose handler threw, runs none
    /// from then on.
    pub(crate) async fn ask_handlers(
        &self,
        request: impl FnOnce(u32) -> HostRequest,
    ) -> TaskResult<HostAnswer> {
        unless_cut_off(&self.cut_off_by, self.ask(request)).await
    }

    /// An answer to a request nothing waits for any more is dropped.
    pub(crate) fn answer(&self, request: u32, answer: HostAnswer) -> napi::Result<()> {
        // Before the answer, so whatever waits for the handlers ends for the one
        // reason.
        let thrown = match answer {
            HostAnswer::HandlerThrew {
                chain_id,
                block_number,
            } => Some(CutOffBy::HandlerThatThrew(ThrownAt {
                chain_id: chain_id_from_js(chain_id)?,
                block_number,
            })),
            HostAnswer::RollbackHandlerThrew { chain_id } => {
                Some(CutOffBy::RollbackHandlerThatThrew {
                    chain_id: chain_id_from_js(chain_id)?,
                })
            }
            HostAnswer::Done
            | HostAnswer::BatchDone { .. }
            | HostAnswer::Registrations { .. }
            | HostAnswer::Metrics { .. } => None,
        };
        if thrown.is_some() {
            self.cut_off_by.send_replace(thrown);
        }
        if let Some(sender) = self.take_waiting(request) {
            let _ = sender.send(answer);
        }
        Ok(())
    }

    fn take_waiting(&self, request: u32) -> Option<oneshot::Sender<HostAnswer>> {
        let mut pending = self.pending.lock();
        let sender = pending.waiting.remove(&request);
        self.waiting_count.send_replace(pending.waiting.len());
        sender
    }

    /// Ends its thread before the run ends, once it has answered everything
    /// asked of it. What it counted stays readable.
    pub(crate) async fn end(&self) {
        // Err is the host dropped, which ends the thread as well.
        let _ = self
            .waiting_count
            .subscribe()
            .wait_for(|count| *count == 0)
            .await;
        let Ok(HostAnswer::Metrics { counters, .. }) = self
            .ask(|request| HostRequest::ReportMetrics {
                request,
                runtime: false,
            })
            .await
        else {
            return;
        };
        self.keep_counters(&counters);
        self.tell(HostRequest::Exit);
        self.stop();
    }

    pub(crate) fn keep_counters(&self, counters: &HostCounters) {
        self.pending.lock().last_counters.clone_from(counters);
    }

    /// What a thread that ended counted. Nothing it was doing goes on.
    pub(crate) fn last_counters(&self) -> HostCounters {
        let mut counters = self.pending.lock().last_counters.clone();
        for effect in &mut counters.effects {
            effect.active_calls_count = 0.;
            effect.queue_count = 0.;
        }
        counters
    }

    /// Its handlers answer nothing from here on.
    pub(crate) fn run_out_of_memory(&self) {
        self.cut_off_by.send_replace(Some(CutOffBy::OutOfMemory));
    }

    pub(crate) fn has_been_cut_off(&self) -> bool {
        self.cut_off_by.borrow().is_some()
    }

    /// Whether it is asked nothing more.
    pub(crate) fn has_stopped(&self) -> bool {
        self.pending.lock().stopped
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

/// What the handlers answer, unless they are cut off before it is read. A thread
/// that is says so first and answers right after, so both can come between a look
/// at the one and a look at the other.
async fn unless_cut_off<T>(
    cut_off_by: &watch::Sender<Option<CutOffBy>>,
    answer: impl Future<Output = Result<T, Stopped>>,
) -> TaskResult<T> {
    let mut is_cut_off = cut_off_by.subscribe();
    let answer = tokio::select! {
        // Asks nothing of a thread already cut off.
        biased;
        _ = is_cut_off.wait_for(Option::is_some) => Err(Stopped),
        answer = answer => answer,
    };
    let by = *cut_off_by.borrow();
    match by {
        Some(by) => Err(TaskError::HandlersCutOff(by)),
        None => answer.map_err(TaskError::from),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_answer_that_comes_with_the_cut_off_is_dropped() {
        let cut_off_by = watch::channel(None).0;
        let answer = async {
            cut_off_by.send_replace(Some(CutOffBy::OutOfMemory));
            Ok(())
        };
        let result = unless_cut_off(&cut_off_by, answer).await;
        assert!(matches!(
            result,
            Err(TaskError::HandlersCutOff(CutOffBy::OutOfMemory))
        ));
    }
}
