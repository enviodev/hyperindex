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
    /// The first write to a cache creates its table.
    pub create: bool,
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

/// When a read of storage ran.
#[derive(Clone, Copy)]
#[napi(object, object_from_js = false)]
pub struct ReadTime {
    pub started_ms: f64,
    pub seconds: f64,
}

/// Where the rows are at once an answer did what it led to.
#[napi(object, object_from_js = false)]
pub struct Answered {
    /// The last batch or rollback that changed rows. `NewestRows` name the one they are
    /// as of.
    pub last_batch: f64,
    /// About how much memory the rows take that the last batch changed.
    pub changed_bytes: f64,
}

/// Whether JavaScript runs more events ahead of the front, and why not.
#[napi(string_enum)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunsAhead {
    /// It does.
    GoOn,
    /// There are none left.
    AreOver,
    /// The next is too far ahead, and the front waits for rows or for its next batch.
    AreFarEnough,
    /// The next is too far ahead, and the front waits for something else than rows, such
    /// as an effect.
    WaitWithTheFront,
}

/// Rows of an entity within one chain scope, by id, that runs ahead of the front
/// want.
#[napi(object, object_to_js = false)]
pub struct WantedRows {
    /// What to tell once they are in memory.
    pub read: u32,
    /// The nearest event that wants one, and the last.
    pub position: i64,
    pub wanted_until: i64,
    pub entity: u32,
    /// The scope's chain, for a per-chain entity.
    pub chain_id: Option<i64>,
    /// A read by id in this scope, naming none.
    pub conditions: Vec<Condition>,
    /// Between NULs, which no id storage takes has: one string crosses faster than
    /// many.
    pub ids: String,
}

/// The rows a read by id brought into memory.
#[napi(object, object_from_js = false)]
pub struct BroughtRows {
    pub count: u32,
    pub time: ReadTime,
    pub newest: Option<NewestRows>,
}

/// Rows as they are after every batch up to `batch`: the last one, or they are not
/// to be used.
#[napi(object, object_from_js = false)]
pub struct NewestRows {
    pub batch: f64,
    pub rows: QueryResult,
    pub bytes: f64,
    /// Those of `rows` some batch changed since storage was asked, by their place.
    pub outdated: Vec<u32>,
    /// The ids storage has no row of.
    pub missing: Vec<String>,
}

/// The rows of an entity within one chain scope, as runs handed over name them from here on.
#[napi(object, object_to_js = false)]
pub struct RowTable {
    pub entity: u32,
    /// The scope's chain, for a per-chain entity.
    pub chain_id: Option<i64>,
    /// A read by id in this scope, naming none.
    pub conditions: Vec<Condition>,
}

/// Events of a chain that come after all JavaScript told of before.
#[napi(object, object_to_js = false)]
pub struct AddedEvents {
    pub chain_id: i64,
    pub block_numbers: Uint32Array,
}

#[napi(object, object_to_js = false)]
pub struct WrittenRows {
    pub entity: u32,
    /// Staged as a batch's changes, but for their checkpoints.
    pub handle: u32,
}

/// Filters of a table that differ in the values alone.
#[napi(object, object_to_js = false)]
#[derive(Clone)]
pub struct FilterKind {
    /// Without their values.
    pub conditions: Vec<Condition>,
    /// What metrics call reads by filters of its kind.
    pub operation: String,
}

/// The rows filters match as the events before a run leave them.
#[napi(object, object_from_js = false)]
pub struct FiltersToRuns {
    /// Where the filters of each run end in `numbers`. Those past the last are what the run
    /// that awaits answers asked for.
    pub run_ends: Uint32Array,
    pub numbers: Uint32Array,
    /// Two for each filter: where the rows that match end in `rows`, and then those the event
    /// or a later one may have left so that they do.
    pub row_ends: Uint32Array,
    pub rows: Uint32Array,
    /// Filters JavaScript has let go of the numbers of, with their tables and texts.
    pub introduced_numbers: Uint32Array,
    pub introduced_tables: Uint32Array,
    pub introduced_texts: Vec<String>,
}

/// An effect within one chain scope, as its calls name it from here on.
#[napi(object, object_to_js = false)]
pub struct EffectToCall {
    pub timeout_ms: Option<u32>,
    /// None without a mode.
    pub backoff: Option<EffectBackoff>,
    pub rate_limit: Option<EffectRateLimit>,
    pub has_stored_outputs: bool,
}

#[napi(object, object_to_js = false)]
pub struct EffectBackoff {
    pub initial_ms: f64,
    pub factor: f64,
    pub max_ms: f64,
}

#[napi(object, object_to_js = false)]
pub struct EffectRateLimit {
    pub calls: u32,
    pub per_ms: u32,
}

/// An attempt that failed at the turn of its event, after which there is another.
#[napi(object, object_from_js = false)]
pub struct RetriedCall {
    pub call: u32,
    pub failures: u32,
    pub failing_for_ms: i64,
    pub wait_ms: i64,
}

/// How many calls wait for the rate limit of an effect, and how long any did so far.
#[napi(object, object_from_js = false)]
pub struct WaitingForLimit {
    pub effect: u32,
    pub calls: u32,
    pub waited_ms: i64,
}

/// What to do about calls of effects, which `HandedOver` numbers.
#[napi(object, object_from_js = false)]
pub struct EffectsToDo {
    /// To read the stored outputs of.
    pub reads: Uint32Array,
    /// To make, each with the number of its attempt.
    pub calls: Uint32Array,
    /// Those no longer waited for, the same way.
    pub timed_out: Uint32Array,
    pub retried: Vec<RetriedCall>,
    /// Three numbers each: the call, the one whose attempt awaits it, and 1 where that is over
    /// with it.
    pub failed_for_callers: Uint32Array,
    /// The handler of the event at the front is to get their errors.
    pub failed_for_front: Uint32Array,
    /// Handlers of events stored before went on without their outputs, which won't come.
    pub failed_for_stored: Uint32Array,
    /// Events that used their outputs are stored.
    pub to_store: Uint32Array,
    /// To let go of, but for those a run used since.
    pub to_let_go_of: Uint32Array,
    pub waiting_for_limits: Vec<WaitingForLimit>,
}

/// All that runs of handlers did since the last time, in one go. Events are named by their
/// position, tables and rows by numbers.
#[napi(object, object_to_js = false)]
pub struct HandedOver {
    /// Counts how often JavaScript started over.
    pub epoch: u32,
    /// Set as it does: no run counts any more, and no event from this position on is to
    /// come.
    pub starts_over_at: Option<i64>,
    /// A rollback changed rows of events stored.
    pub is_rolled_back: bool,
    pub added_events: Vec<AddedEvents>,
    /// Set as a batch starts: the position after its last event.
    pub batch_end: Option<i64>,
    /// Numbered on from those before.
    pub added_tables: Vec<RowTable>,
    /// Rows JavaScript knows no number of, by their table and id. `RunHandlers` answers with
    /// their numbers.
    pub named_tables: Uint32Array,
    /// Between NULs, which no id storage takes has: one string crosses faster than many.
    pub named_ids: String,
    /// Of the filters among them, two numbers each: its place, and its kind. Its id is a text no
    /// other filter of the table has.
    pub named_filters: Uint32Array,
    /// JSON: for each of those, the values of its conditions.
    pub filter_values: String,
    /// Numbered on from those before.
    pub added_kinds: Vec<FilterKind>,
    /// What positions in `log` count from.
    pub first_position: i64,
    /// What the runs did, in order: pairs of a `LogEntry` and what it is of.
    pub log: Uint32Array,
    pub written: Vec<WrittenRows>,
    /// Numbered on from those before.
    pub added_effects: Vec<EffectToCall>,
    /// Which effect each new call is of. They are numbered from the first on, and no two calls
    /// ever have the same number.
    pub first_added_call: u32,
    pub added_calls: Uint32Array,
    /// Two numbers each: a call whose attempt goes on, and the one whose output it awaits.
    pub awaited_outputs: Uint32Array,
    /// Of each attempt or read of an output that is over: the call, the attempt, how it ended (see
    /// `EndOfCall`), and how many calls it made whose numbers follow.
    pub calls_over: Uint32Array,
    pub outputs_let_go_of: Uint32Array,
}

/// A row or a filter storage refused to read, which runs that go on wait for.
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
    /// The read it refused.
    pub message: String,
    pub reason: String,
}

/// Every run JavaScript handed over counts, and the rows it has are those they left but for
/// `wrong_rows`. So the runs after them count as well, as long as each is of the next event
/// and finds its rows.
#[napi(object, object_from_js = false)]
pub struct Settled {
    /// The first event those runs don't cover.
    pub position: i64,
    /// Those not written since are to be let go of, and only the runs after that count.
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

/// Rows a batch's handlers read that the batch doesn't hold: an entity's
/// rows within one chain scope, by id or by a getWhere filter.
#[napi(object, object_to_js = false)]
pub struct RowsToRead {
    pub entity: u32,
    /// The scope's chain, for a per-chain entity.
    pub chain_id: Option<i64>,
    pub conditions: Vec<Condition>,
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
    /// The rows `readRows` asked for as `read`, one result per read, in its
    /// order, with the time each took: what earlier batches wrote, committed
    /// or not. Or `refusal`, why storage refused one of them. Not answered.
    RowsAnswer {
        read: u32,
        rows: Vec<QueryResult>,
        times: Vec<ReadTime>,
        refusal: Option<Refusal>,
    },
    /// Rows `wantRows` asked for are in memory, `ids` of an entity, by a query of
    /// their own or, with `queries` 0, one of another read. Every row of each of
    /// `reads` is there now. Storage refused them when `brought` is absent. Not
    /// answered.
    RowsBrought {
        reads: Vec<u32>,
        entity: u32,
        chain_id: Option<i64>,
        ids: u32,
        queries: u32,
        brought: Option<BroughtRows>,
    },
    /// Run the handlers of these events again, in this order, each once JavaScript has its rows.
    /// Not answered, but handed over.
    RunHandlers {
        epoch: u32,
        /// Answers so many hand-overs, oldest first, with the numbers of the rows they named.
        answers: u32,
        numbers: Uint32Array,
        /// Rows to come JavaScript knows no number of, their tables and ids.
        introduced_numbers: Uint32Array,
        introduced_tables: Uint32Array,
        introduced_ids: JsTape,
        positions: Uint32Array,
        /// Where the rows of each end in `row_numbers`. Those past the last are what the run
        /// that awaits answers asked for.
        row_ends: Uint32Array,
        row_numbers: Uint32Array,
        /// The values of each in field order, or null where there is none.
        rows: JsTape,
        filters: FiltersToRuns,
        effects: Option<EffectsToDo>,
        /// How often JavaScript had handed over by then.
        hand_overs: u32,
        /// What `positions` count from.
        first_position: i64,
        /// The event among them whose run sees no rows but those told with it.
        on_own_rows: Option<i64>,
        /// That run gets an answer to all else it asks for.
        awaits_answers: bool,
        /// Once these ran: JavaScript lets go of every row and number.
        forgets_rows: bool,
        /// JavaScript starts the events it never ran by itself, in order, up to this one.
        may_start_until: i64,
        /// Of those one in so many. The others are told once it is worth it. In a stretch run in
        /// order it starts them all.
        events_per_probe: i64,
        settled: Option<Settled>,
        /// The position of the first event not stored.
        front: i64,
        /// That event waits for rows, outputs or something of its handler's own.
        is_front_waiting: bool,
        /// The handler of the event at the front fails, for good.
        has_failed: bool,
        /// Storage refused what it asks for.
        refusal: Option<Refusal>,
        refused_lookups: Vec<RefusedLookup>,
    },
    /// Storage was read by filters runs asked for, `values` of them by `size` values. Not
    /// answered.
    FiltersRead {
        entity: u32,
        operation: String,
        time: ReadTime,
        queries: u32,
        values: u32,
        rows: u32,
    },
    /// How many events past the front to run ahead, when that changed: none while memory
    /// has no room for the rows of more. Not answered.
    LookAhead { events: i64 },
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
        /// Where the front is.
        front: i64,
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
