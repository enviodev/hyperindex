//! The one way processing reaches JavaScript: a request it answers, or a
//! message it only takes note of, each through one `dispatch` function.
//! JavaScript runs handlers and stages the rows they change; Rust keeps the
//! rows between batches and decides what is written, and when.

use parking_lot::Mutex;
use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;

use napi::bindgen_prelude::{BigInt, Uint32Array};
use napi_derive::napi;
use tokio::sync::{oneshot, watch};

use crate::address_store::AddressRegistration;
use crate::chain_buffer::deliver::BuiltItems;
use crate::clock::Clock;
use crate::entity_filter::Condition;
use crate::indexer::metrics::{HostCounters, RuntimeSample};
use crate::indexer::storage::{FrontierInput, QueryResult};
use crate::js_thread::{JsCallback, JsThread};
use crate::js_value::JsTape;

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

/// A chain's items of a batch.
#[napi(discriminant = "kind", object_from_js = false)]
#[expect(
    clippy::large_enum_variant,
    reason = "made once per batch and moved straight into JavaScript"
)]
pub enum ChainItems {
    Built {
        chain_id: i64,
        items: BuiltItems,
    },
    /// Handed over ahead of the batch, as the chunk of `HandOverAhead`.
    InChunk {
        chain_id: i64,
        chunk: u32,
    },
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
    /// The chains whose rows keep history in this batch. A row of any other is
    /// staged once, as the batch leaves it.
    pub history_chain_ids: Vec<i64>,
    /// Every chain is ready: what `context.chain` says.
    pub is_realtime: bool,
}

#[napi(object, object_to_js = false)]
pub struct StagedEffectCache {
    pub table: String,
    /// The first write to a cache creates its table.
    pub create: bool,
    pub handle: u32,
}

/// What JavaScript staged for the write of a batch: all that its handlers changed except entity
/// rows.
#[napi(object, object_to_js = false)]
pub struct StagedBatch {
    pub raw_events: Option<u32>,
    pub deliveries: Option<u32>,
    pub effect_caches: Vec<StagedEffectCache>,
    /// Counted as time spent writing.
    pub staging_seconds: f64,
}

#[napi(object)]
pub struct ChainBlock {
    pub chain_id: i64,
    pub block_number: i64,
}

/// When a read of storage ran.
#[derive(Clone, Copy)]
#[napi(object, object_from_js = false)]
pub struct ReadTime {
    pub started_ms: f64,
    pub seconds: f64,
}

/// Whether JavaScript has more events to run ahead of the front, and if not, why.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RunsAhead {
    /// It does, or no event is left.
    GoOn,
    /// The next event is too far ahead, and the front waits for rows or for its next batch.
    AreFarEnough,
    /// The next event is too far ahead, and the front waits for something other than rows, such as
    /// an effect.
    WaitWithTheFront,
}

/// The rows of an entity within one chain scope. Hand-overs name them by the number of the table.
#[napi(object, object_to_js = false)]
pub struct RowTable {
    pub entity: u32,
    /// The scope's chain, for a per-chain entity.
    pub chain_id: Option<i64>,
    /// The conditions of a read by ids in this scope, without any id.
    pub conditions: Vec<Condition>,
}

/// Events of a chain, which come after all events added before.
#[napi(object, object_to_js = false)]
pub struct AddedEvents {
    pub chain_id: i64,
    pub block_numbers: Uint32Array,
}

#[napi(object, object_to_js = false)]
pub struct WrittenRows {
    pub entity: u32,
    /// The rows are staged like the changes of a batch, but without checkpoints.
    pub handle: u32,
}

/// Filters of a table that only differ in their values.
#[napi(object, object_to_js = false)]
#[derive(Clone)]
pub struct FilterKind {
    /// The conditions without any value.
    pub conditions: Vec<Condition>,
    /// The name metrics have for reads by filters of this kind.
    pub operation: String,
}

/// Which rows match the filters runs read by, as the events before each run leave them.
#[napi(object, object_from_js = false)]
pub struct FiltersToRuns {
    /// For each run, where its filters end in `numbers`. Any filters after the last run's answer
    /// what the run that awaits answers asked for.
    pub run_ends: Uint32Array,
    pub numbers: Uint32Array,
    /// Two numbers for each filter. The first is where the rows that match end in `rows`. The
    /// second is where the rows end that the event or a later one may have left so that they match.
    pub row_ends: Uint32Array,
    pub rows: Uint32Array,
    /// The filters among `numbers` that JavaScript doesn't know by number, with their tables and
    /// texts.
    pub introduced_numbers: Uint32Array,
    pub introduced_tables: Uint32Array,
    pub introduced_texts: Vec<String>,
}

/// The options of an effect within one chain scope. Calls name it by its number.
#[napi(object, object_to_js = false)]
#[derive(Clone, Copy, Debug, Default)]
pub struct EffectToCall {
    /// How long one attempt may take.
    pub timeout_ms: Option<u32>,
    /// None for an effect without a mode. It isn't retried, and the handler gets the error.
    pub backoff: Option<EffectBackoff>,
    pub rate_limit: Option<EffectRateLimit>,
    /// Storage has outputs of it from before the indexer started.
    pub has_stored_outputs: bool,
}

#[napi(object, object_to_js = false)]
#[derive(Clone, Copy, Debug)]
pub struct EffectBackoff {
    pub initial_ms: f64,
    pub factor: f64,
    pub max_ms: f64,
}

#[napi(object, object_to_js = false)]
#[derive(Clone, Copy, Debug)]
pub struct EffectRateLimit {
    pub calls: u32,
    pub per_ms: u32,
}

/// A failed attempt at a call that an event waits for at its turn. Another attempt follows.
#[napi(object, object_from_js = false)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RetriedCall {
    pub call: u32,
    pub failures: u32,
    pub failing_for_ms: i64,
    pub wait_ms: i64,
}

/// How many calls wait for the rate limit of an effect, and for how long there were any in total.
#[napi(object, object_from_js = false)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WaitingForLimit {
    pub effect: u32,
    pub calls: u32,
    pub waited_ms: i64,
}

/// What JavaScript is to do about calls of effects, named by their numbers.
#[napi(object, object_from_js = false)]
pub struct EffectsToDo {
    /// The calls whose outputs to read from storage.
    pub reads: Uint32Array,
    /// The calls to make. Two numbers each: the call and the attempt.
    pub calls: Uint32Array,
    /// The attempts that took too long, as in `calls`.
    pub timed_out: Uint32Array,
    pub retried: Vec<RetriedCall>,
    /// Calls that failed for an effect that made them. Three numbers each: the call, the call of
    /// the effect that awaits it, and 1 if the attempt of that one is over, so that nothing it does
    /// counts any more.
    pub failed_for_callers: Uint32Array,
    /// Calls whose errors the handler of the event at the front gets.
    pub failed_for_front: Uint32Array,
    /// Calls that failed for good, made by handlers of stored events that went on without the
    /// output.
    pub failed_for_stored: Uint32Array,
    /// Calls whose outputs to store, because an event that used them is stored.
    pub to_store: Uint32Array,
    /// Calls whose outputs to let go of, unless a run used them since.
    pub to_let_go_of: Uint32Array,
    pub waiting_for_limits: Vec<WaitingForLimit>,
}

/// All that runs of handlers did since the last hand-over. Events are named by their position.
/// Tables, rows, filters, effects and calls are named by numbers. JavaScript gives out those of
/// tables, effects and calls, in the order it adds them.
#[napi(object, object_to_js = false)]
pub struct HandedOver {
    /// How often JavaScript started over.
    pub epoch: u32,
    /// Set if JavaScript starts over. No run done so far counts, and the events from this position
    /// on are dropped.
    pub starts_over_at: Option<i64>,
    /// It starts over because of a rollback, which changed rows of stored events.
    pub is_rolled_back: bool,
    pub added_events: Vec<AddedEvents>,
    /// Set if a batch starts: the position after its last event.
    pub batch_end: Option<i64>,
    /// Numbered on from those before.
    pub added_tables: Vec<RowTable>,
    /// The rows and filters among those in `log` that JavaScript knows no number of. This has the
    /// table of each, and `named_ids` its id. `RunHandlers` answers with their numbers.
    pub named_tables: Uint32Array,
    /// The ids, joined by NUL characters because one string crosses faster than many. In an id,
    /// `\0` stands for a NUL and `\\` for a backslash.
    pub named_ids: String,
    /// Which of the names are filters. Two numbers each: its place among the names, and its kind.
    /// The id of a filter is a text that no other filter of the table has.
    pub named_filters: Uint32Array,
    /// The values of the conditions of each filter, as JSON.
    pub filter_values: String,
    /// Numbered on from those before.
    pub added_kinds: Vec<FilterKind>,
    /// Positions in `log` count from this one.
    pub first_position: i64,
    /// What the runs did, in order. Two numbers each: a `LogEntry`, and what it is about.
    pub log: Uint32Array,
    pub written: Vec<WrittenRows>,
    /// Numbered on from those before.
    pub added_effects: Vec<EffectToCall>,
    /// The effect of each new call, and the number of the first of them. A number is never used for
    /// another call.
    pub first_added_call: u32,
    pub added_calls: Uint32Array,
    /// Effects that await others. Two numbers each: the call of the effect, and the call it awaits.
    pub awaited_outputs: Uint32Array,
    /// The attempts and the reads of stored outputs that ended. Four numbers each: the call, the
    /// attempt, an `EndOfCall`, and how many calls the attempt made. The numbers of those follow.
    pub calls_over: Uint32Array,
    pub outputs_let_go_of: Uint32Array,
}

/// A row or filter that runs wait for and storage refused to read.
#[derive(Clone)]
#[napi(object, object_from_js = false)]
pub struct RefusedLookup {
    pub number: u32,
    pub refusal: Refusal,
}

/// Why storage refused a read.
#[derive(Clone)]
#[napi(object, object_from_js = false)]
pub struct Refusal {
    /// Which read it refused.
    pub message: String,
    pub reason: String,
}

/// Every run that JavaScript handed over of the events before `position` counts, and it has the rows
/// at hand that those left, except for `wrong_rows`. So the events from there on count as well if it
/// runs them in order, for as long as each of them finds its rows.
#[napi(object, object_from_js = false)]
pub struct EveryRunCounts {
    /// Some events after it may have run already. They run again.
    pub position: i64,
    /// Whether some event from there on ran.
    pub goes_back: bool,
    /// Rows to let go of first.
    pub wrong_rows: Uint32Array,
}

/// The rows of an entity within one chain scope a rollback changed.
#[napi(object, object_from_js = false)]
pub struct RolledBackRows {
    pub entity: u32,
    /// The scope's chain, for a per-chain entity.
    pub chain_id: Option<i64>,
    /// Their ids, with the chain column of a per-chain entity.
    pub ids: QueryResult,
}

/// What processing asks of JavaScript. One with a `request` waits for
/// `Runtime.answer` with it.
#[napi(discriminant = "kind", object_from_js = false)]
#[expect(
    clippy::large_enum_variant,
    reason = "a few a turn, each moved once, and napi takes no box"
)]
pub enum HostRequest {
    /// Run the batch's handlers and stage what they changed. Answered
    /// `BatchDone`.
    RunBatch { request: u32, batch: BatchToRun },
    /// The items of a batch of the chain to come, once those of the chunk
    /// `follows` ran, or next: a batch that runs them names them by `chunk`.
    /// What was handed over after `follows` before is not to run. Not answered.
    HandOverAhead {
        chunk: u32,
        follows: Option<u32>,
        chain_id: i64,
        items: BuiltItems,
    },
    /// Run the handlers of these events in this order, each on the rows that come with it.
    /// JavaScript hands over what the runs did.
    RunHandlers {
        epoch: u32,
        /// How many hand-overs `numbers` answers, the oldest first. It has the number of each row
        /// and filter they named.
        answers: u32,
        numbers: Uint32Array,
        /// The rows among those told here that JavaScript doesn't know by number, with their tables
        /// and ids.
        introduced_numbers: Uint32Array,
        introduced_tables: Uint32Array,
        introduced_ids: JsTape,
        positions: Uint32Array,
        /// For each event, where its rows end in `row_numbers`. Any rows after the last event's
        /// answer what the run that awaits answers asked for.
        row_ends: Uint32Array,
        row_numbers: Uint32Array,
        /// The values of each row in field order, or null for a row that isn't there.
        rows: JsTape,
        filters: FiltersToRuns,
        effects: Option<EffectsToDo>,
        /// How many hand-overs were taken in before this was told.
        hand_overs: u32,
        /// What `positions` count from.
        first_position: i64,
        /// The event whose run only sees the rows that come with it. See `RowsSeen`.
        on_own_rows: Option<i64>,
        /// That run waits for whatever else it asks for.
        awaits_answers: bool,
        /// After these runs, JavaScript has to let go of all rows and numbers.
        forgets_rows: bool,
        /// JavaScript runs the events up to this one that it never ran, in order and without being
        /// told.
        may_start_until: i64,
        /// Of those events only one in so many is run early. JavaScript is told of the others later. In
        /// order it runs them all.
        events_per_probe: i64,
        every_run_counts: Option<EveryRunCounts>,
        /// The position of the first event not stored.
        front: i64,
        /// The run of that event waits for rows, outputs, or something other than `context`.
        is_front_waiting: bool,
        /// The handler of the event at the front failed for good.
        has_failed: bool,
        /// Storage refused what the event at the front asks for.
        refusal: Option<Refusal>,
        refused_lookups: Vec<RefusedLookup>,
    },
    /// Storage was read for runs of handlers, by so many ids or values of filters. Not answered.
    StorageRead {
        entity: u32,
        operation: String,
        time: ReadTime,
        queries: u32,
        values: u32,
        rows: u32,
    },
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
    /// A rollback to `bounds` is loaded: what its batch's handlers held of
    /// the rolled-back state goes, and `changed` names every entity row it
    /// changed. Answered `Done`.
    LoadRollback {
        request: u32,
        bounds: FrontierInput,
        changed: Vec<RolledBackRows>,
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
        /// For a write storage refused: what it was doing, with `cause` the
        /// store's own error.
        refused_while: Option<String>,
    },
}

/// JavaScript's answer to a request.
#[napi(discriminant = "kind", object_to_js = false)]
#[expect(
    clippy::large_enum_variant,
    reason = "made once per request and moved straight out of JavaScript"
)]
pub enum HostAnswer {
    Done,
    BatchDone {
        staged: StagedBatch,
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
