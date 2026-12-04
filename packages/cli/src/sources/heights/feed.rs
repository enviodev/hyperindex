//! The current height of one source, however it arrives: pushed by a height
//! stream while one is connected, polled while one isn't. Callers register
//! interest and get called back; they never learn which path answered.
//!
//! One invariant carries the module: while anybody is waiting, either a stream
//! connection this has seen deliver is covering the source, or the source is
//! being polled. [`State::should_poll`] states it, and [`Feed::sync_polling`]
//! is the only thing that acts on it, so no caller has to work out which of its
//! changes needs polling started.
//!
//! Polling is a state machine rather than a loop: an answer is handled where it
//! arrives, so a source implemented in JavaScript answers on the JavaScript
//! thread, in the order its answers came, and the waiters it satisfies are
//! answered there too.
//!
//! State changes under one lock. The waiters a change answers are called once
//! the lock is released, so a callback is free to call back in.

use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex, MutexGuard, Weak},
};

use serde_json::json;
use tokio::sync::watch;

use super::stream::{DownReason, StreamSink, StreamStatus};
use crate::clock::{Clock, Sleep};
use crate::logger::{BoundLogger, Level};
use crate::sources::failure::{SourceFailure, MAX_RATE_LIMIT_RESET_MILLIS};
use crate::sources::request_stats::RequestStat;

/// A height request's answer with the requests it made, which count towards
/// the source's metrics either way.
pub struct HeightOutcome {
    pub result: Result<u64, SourceFailure>,
    pub request_stats: Vec<RequestStat>,
}

/// Where a height request's answer goes. `Err` is a source that threw, which
/// only a JavaScript source can do.
pub(crate) type HeightDone = Box<dyn FnOnce(Result<HeightOutcome, String>) + Send>;

/// What the feed asks of a source. Called with the feed's lock released, so a
/// source may answer, or report on its stream, before it returns.
pub(crate) trait HeightSource: Send + Sync + 'static {
    fn name(&self) -> &str;
    fn polling_interval_millis(&self) -> u32;
    fn request_height(&self, clock: &Arc<dyn Clock>, done: HeightDone);
    /// Whether [`HeightSource::open_stream`] opens anything.
    fn can_stream(&self) -> bool;
    /// Starts pushing heights to `sink` until the handle is dropped.
    fn open_stream(&self, clock: Arc<dyn Clock>, sink: Arc<dyn StreamSink>)
        -> Option<StreamHandle>;
}

/// Keeps a stream open until dropped.
pub(crate) type StreamHandle = Box<dyn Send + Sync>;

/// The wait a failing poll earns: the first retry waits `initial_millis`, the
/// n-th `initial_millis * n * backoff_multiplicative`, never past `max_millis`.
#[derive(Clone, Copy, Debug)]
pub(crate) struct RetrySchedule {
    pub initial_millis: u64,
    pub backoff_multiplicative: u64,
    pub max_millis: u64,
}

impl RetrySchedule {
    fn interval(self, retry: u64) -> u64 {
        let backoff = if retry == 0 {
            1
        } else {
            retry.saturating_mul(self.backoff_multiplicative)
        };
        self.initial_millis
            .saturating_mul(backoff)
            .min(self.max_millis)
    }
}

#[derive(Clone, Copy)]
pub(crate) struct FeedOptions {
    pub retry: RetrySchedule,
    /// A source that has not answered in this long is not going to. Far longer
    /// than any healthy height request, so nothing here fires in normal
    /// running.
    pub poll_timeout_millis: u64,
}

/// Called once with the height that answered the waiter. Drop the
/// [`Answered`] once the waiter's owner has had the answer.
pub(crate) type OnHeight = Box<dyn FnOnce(u64, Answered) + Send>;

/// Held until a waiter's owner has had its answer, which is when the feed
/// decides whether polling is still owed: an owner often replaces an answered
/// waiter with another, and that one should not have to restart polling.
pub(crate) struct Answered {
    feed: Weak<Feed>,
    /// Whether the answer decides anything. Not for an answer to a poll's own
    /// request, after which polling sleeps its cadence and decides at its end;
    /// nor for a wait answered as it registered, which changed nothing.
    wakes: bool,
}

impl Drop for Answered {
    fn drop(&mut self) {
        if !self.wakes {
            return;
        }
        if let Some(feed) = self.feed.upgrade() {
            feed.change(|state, _| feed.wake_cadence(state));
        }
    }
}

/// A waiter answered by a change, called once the lock is released.
struct FiredWaiter {
    on_height: OnHeight,
    height: u64,
    wakes: bool,
}

struct Waiter {
    id: u64,
    /// The height this waiter has to beat.
    known_height: u64,
    on_height: OnHeight,
    /// How fast to poll while nothing is pushing. Changed through the waiter's
    /// handle, so a wait that goes on to stall slows itself down without
    /// restarting anything.
    interval_millis: u64,
    /// The wait this belongs to sat out a whole window hearing nothing from a
    /// stream that says it is connected. Per waiter, because two waits can
    /// overlap on one source after a rollback, and one giving up on the stream
    /// is not the other doing so.
    distrusts_stream: bool,
    /// Never takes a stream's word for it. For a waiter on a source whose
    /// stream is the very thing that may have stopped.
    polls_behind_stream: bool,
}

/// What this feed knows about its source's height stream. `Connected` is the
/// transport's claim; `proven` is this feed having seen that connection
/// account for the head it came up on. A connect only ever delivers the next
/// block, so until a height arrives on it, or a request made after it came up
/// answers, polling has to stay.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Stream {
    /// Never asked for: the source cannot push heights, or nothing has wanted
    /// them yet. Nothing about it is worth reporting.
    NeverEnabled,
    Disconnected,
    Connected {
        proven: bool,
    },
}

/// Why polling is sleeping, which decides whether anything may cut the sleep
/// short. A cadence is a choice about how often to ask a working endpoint; a
/// backoff is the wait a failing endpoint earned, and ending it early is how a
/// provider in trouble gets asked harder by the very events its trouble
/// causes. A rate limit's reset is the provider's own word on when to ask
/// again, so not even the source answering ends it.
#[derive(Clone, Copy, PartialEq, Eq)]
enum SleepKind {
    Cadence,
    Backoff,
    RateLimited,
}

/// A timer on the feed's clock. Dropping it cancels it, and takes it off the
/// clock there and then: on a virtual clock the timeline then shows the cancel
/// where it happened, not wherever its task next ran.
struct Timer {
    sleep: Arc<Mutex<Option<Sleep>>>,
    _cancel: watch::Sender<()>,
}

impl Drop for Timer {
    fn drop(&mut self) {
        let sleep = self
            .sleep
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        drop(sleep);
    }
}

enum Poll {
    Idle,
    /// One request at a time, bounded: a call that never settles would stop
    /// the height moving for the rest of the process rather than for one poll.
    Requesting {
        request: u64,
        /// The connection the request was made for.
        generation: u64,
        /// Armed once the request has gone out.
        timeout: Option<Timer>,
    },
    Sleeping {
        /// Can stop being a backoff while it is slept: the endpoint answering
        /// through the stream is what the wait was about.
        kind: SleepKind,
        sleep: u64,
        _timer: Timer,
    },
}

struct State {
    known_height: u64,
    waiters: Vec<Waiter>,
    next_waiter_id: u64,
    stream: Stream,
    /// Bumped for every connection this feed sees come up. A height request
    /// made for one connection can land after another replaced it.
    generation: u64,
    /// A stream has been asked for and not closed since: open, or opening.
    stream_open: bool,
    /// Set once the stream has opened.
    stream_handle: Option<StreamHandle>,
    /// Which opened stream may report. Bumped on every open, so a stream
    /// closed or replaced is not heard.
    stream_id: u64,
    poll: Poll,
    next_request: u64,
    next_sleep: u64,
    /// Outlives a single wait on purpose: restarting the ramp with each wait
    /// would keep an endpoint that fails every time pinned near the base delay.
    poll_retry: u64,
    connects: u32,
    disconnects: BTreeMap<String, u32>,
    /// Whether an operator has been told once about a stream condition that
    /// never heals on its own.
    unreadable_warned: bool,
    subscribe_rejected_warned: bool,
    /// Per method, since the last time they were taken.
    request_totals: BTreeMap<String, RequestTotal>,
    /// The indexer stopped: no waiter is kept, so nothing polls again.
    shut_down: bool,
    /// What a change asked of the source, done once the lock is released: a
    /// source may be JavaScript, which is free to call straight back in.
    outbound: Vec<Outbound>,
}

enum Outbound {
    /// The poll `request`.
    Poll { request: u64 },
    /// The request a connect makes to catch up, for the connection
    /// `generation`.
    CatchUp { generation: u64 },
    /// Open the stream `stream_id`.
    OpenStream { stream_id: u64 },
}

/// The requests of one method, summed: the shape the source's request metrics
/// take.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct RequestTotal {
    pub count: u32,
    pub seconds: f64,
    /// Absent until a request of this method reports blocks.
    pub response_blocks: Option<i64>,
    pub empty_response_count: u32,
}

impl State {
    fn count_requests(&mut self, request_stats: Vec<RequestStat>) {
        for stat in request_stats {
            let total = self.request_totals.entry(stat.method).or_default();
            total.count += 1;
            total.seconds += stat.seconds;
            if let Some(blocks) = stat.response_blocks {
                total.response_blocks = Some(total.response_blocks.unwrap_or(0) + blocks);
                if blocks == 0 {
                    total.empty_response_count += 1;
                }
            }
        }
    }
}

/// The waiters a change answered, called once the lock is released.
type Fired = Vec<FiredWaiter>;

/// The per-connection counters behind envio_source_height_stream_*.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct StreamSample {
    pub connect_count: u32,
    /// Sorted by reason.
    pub disconnects: Vec<(String, u32)>,
}

pub(crate) struct Feed {
    source: Arc<dyn HeightSource>,
    clock: Arc<dyn Clock>,
    logger: BoundLogger,
    options: FeedOptions,
    state: Mutex<State>,
    me: Weak<Feed>,
}

impl State {
    /// What this feed owes, in one place. Everything else exists to keep it.
    fn should_poll(&self) -> bool {
        !self.waiters.is_empty()
            && match self.stream {
                Stream::NeverEnabled | Stream::Disconnected => true,
                Stream::Connected { proven } => {
                    !proven
                        || self
                            .waiters
                            .iter()
                            .any(|waiter| waiter.distrusts_stream || waiter.polls_behind_stream)
                }
            }
    }

    /// The source answered, so the wait its failures earned is no longer owed,
    /// including one already being slept. A rate limit's reset still is.
    fn clear_backoff(&mut self) {
        self.poll_retry = 0;
        if let Poll::Sleeping { kind, .. } = &mut self.poll {
            if *kind == SleepKind::Backoff {
                *kind = SleepKind::Cadence;
            }
        }
    }

    /// A verdict a wait reached about a connection says nothing about the next
    /// one, nor about a stream that has just delivered.
    fn trust_stream_again(&mut self) {
        for waiter in &mut self.waiters {
            waiter.distrusts_stream = false;
        }
    }

    fn current_interval(&self, polling_interval_millis: u64) -> u64 {
        self.waiters
            .iter()
            .map(|waiter| waiter.interval_millis)
            .min()
            .unwrap_or(polling_interval_millis)
    }
}

/// Reports a stream to the feed that opened it, and only while that is the
/// stream the feed has open.
struct FeedSink {
    feed: Weak<Feed>,
    stream_id: u64,
}

impl StreamSink for FeedSink {
    fn on_height(&self, height: u64) {
        if let Some(feed) = self.feed.upgrade() {
            feed.handle_pushed_height(Some(self.stream_id), height);
        }
    }

    fn on_status(&self, status: StreamStatus) {
        if let Some(feed) = self.feed.upgrade() {
            feed.handle_status(Some(self.stream_id), status);
        }
    }
}

impl Feed {
    pub(crate) fn new(
        source: Arc<dyn HeightSource>,
        clock: Arc<dyn Clock>,
        logger: BoundLogger,
        options: FeedOptions,
    ) -> Arc<Feed> {
        Arc::new_cyclic(|me| Feed {
            source,
            clock,
            logger,
            options,
            me: me.clone(),
            state: Mutex::new(State {
                known_height: 0,
                waiters: Vec::new(),
                next_waiter_id: 0,
                stream: Stream::NeverEnabled,
                generation: 0,
                stream_open: false,
                stream_handle: None,
                stream_id: 0,
                poll: Poll::Idle,
                next_request: 0,
                next_sleep: 0,
                poll_retry: 0,
                connects: 0,
                disconnects: BTreeMap::new(),
                unreadable_warned: false,
                subscribe_rejected_warned: false,
                request_totals: BTreeMap::new(),
                shut_down: false,
                outbound: Vec::new(),
            }),
        })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Runs `change` under the lock, then does what it asked of the source and
    /// answers the waiters it fired, in that order, with the lock released.
    fn change<R>(&self, change: impl FnOnce(&mut State, &mut Fired) -> R) -> R {
        let mut fired = Fired::new();
        let (result, outbound) = {
            let mut state = self.state();
            let result = change(&mut state, &mut fired);
            (result, std::mem::take(&mut state.outbound))
        };
        for outbound in outbound {
            self.send(outbound);
        }
        for FiredWaiter {
            on_height,
            height,
            wakes,
        } in fired
        {
            on_height(
                height,
                Answered {
                    feed: self.me.clone(),
                    wakes,
                },
            );
        }
        result
    }

    /// Calls `on_fire` once `millis` pass, unless the timer is dropped first.
    fn arm(&self, label: &str, millis: u64, on_fire: impl FnOnce(&Feed) + Send + 'static) -> Timer {
        let (cancel, mut cancelled) = watch::channel(());
        // Armed now, so it lands on the timeline where it was asked for.
        let sleep = Arc::new(Mutex::new(Some(self.clock.sleep(label, millis))));
        let feed = self.me.clone();
        let slept = sleep.clone();
        self.clock.spawn(Box::pin(async move {
            // Ready with whether it ran out, or with false once cancelled.
            let ran_out = std::future::poll_fn(|cx| {
                let mut slot = slept
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                match slot.as_mut() {
                    Some(sleep) => sleep.as_mut().poll(cx).map(|()| true),
                    None => std::task::Poll::Ready(false),
                }
            });
            tokio::select! {
                biased;
                _ = cancelled.changed() => {}
                true = ran_out => {
                    if let Some(feed) = feed.upgrade() {
                        on_fire(&feed);
                    }
                }
            }
        }));
        Timer {
            sleep,
            _cancel: cancel,
        }
    }

    fn send(&self, outbound: Outbound) {
        match outbound {
            Outbound::Poll { request } => {
                self.request(move |feed, outcome| feed.on_poll_answer(request, outcome));
                let timer = self.arm(
                    "height poll timeout",
                    self.options.poll_timeout_millis,
                    move |feed| feed.on_poll_timeout(request),
                );
                // Answered or replaced while it went out: the timer goes.
                let mut state = self.state();
                if let Poll::Requesting {
                    request: current,
                    timeout,
                    ..
                } = &mut state.poll
                {
                    if *current == request {
                        *timeout = Some(timer);
                    }
                }
            }
            Outbound::CatchUp { generation } => {
                self.request(move |feed, outcome| feed.on_catch_up_answer(generation, outcome))
            }
            Outbound::OpenStream { stream_id } => {
                let sink = Arc::new(FeedSink {
                    feed: self.me.clone(),
                    stream_id,
                });
                let handle = self.source.open_stream(self.clock.clone(), sink);
                // Stopped, or reopened, while it was opening: it closes again.
                let mut state = self.state();
                if state.stream_open && state.stream_id == stream_id {
                    // One stream at a time: `stream_open` keeps a second open
                    // from being asked for, and `stop` takes the handle.
                    debug_assert!(state.stream_handle.is_none());
                    state.stream_handle = handle;
                } else {
                    drop(state);
                    drop(handle);
                }
            }
        }
    }

    fn request(&self, done: impl FnOnce(&Feed, Result<HeightOutcome, String>) + Send + 'static) {
        let feed = self.me.clone();
        self.source.request_height(
            &self.clock,
            Box::new(move |outcome| {
                if let Some(feed) = feed.upgrade() {
                    done(&feed, outcome);
                }
            }),
        );
    }

    /// The only thing that acts on `should_poll`.
    fn sync_polling(&self, state: &mut State) {
        if state.should_poll() && matches!(state.poll, Poll::Idle) {
            self.start_poll(state);
        } else {
            self.wake_cadence(state);
        }
    }

    /// Ends a sleep that is only a cadence, and leaves a backoff alone: polls
    /// at once when there is polling to do, stops when there is none.
    ///
    /// Waiters that only poll behind the stream want a steady, slow poll, so
    /// while they are all there is, a wake that leaves polling something to do
    /// would only send a request early: a held source whose stream pushes each
    /// height it reaches would be asked for its height on every push.
    fn wake_cadence(&self, state: &mut State) {
        if !matches!(
            state.poll,
            Poll::Sleeping {
                kind: SleepKind::Cadence,
                ..
            }
        ) {
            return;
        }
        if !state.should_poll() {
            state.poll = Poll::Idle;
        } else if !state
            .waiters
            .iter()
            .all(|waiter| waiter.polls_behind_stream)
        {
            self.start_poll(state);
        }
    }

    /// The request goes out, and its timeout is armed, once the lock is
    /// released.
    fn start_poll(&self, state: &mut State) {
        state.next_request += 1;
        let request = state.next_request;
        state.outbound.push(Outbound::Poll { request });
        state.poll = Poll::Requesting {
            request,
            generation: state.generation,
            timeout: None,
        };
    }

    /// Sleeps `millis` before the next poll, or stops if nothing is owed. With
    /// `answers_out`, it sleeps either way and decides at the end: the owners
    /// of the waiters this poll answered usually replace them first, and a
    /// replacement polls at once like any new wait.
    fn after_poll(&self, state: &mut State, millis: u64, kind: SleepKind, answers_out: bool) {
        if !answers_out && !state.should_poll() {
            state.poll = Poll::Idle;
            return;
        }
        state.next_sleep += 1;
        let sleep = state.next_sleep;
        let label = match kind {
            SleepKind::Cadence => "height poll cadence",
            SleepKind::Backoff | SleepKind::RateLimited => "height poll backoff",
        };
        state.poll = Poll::Sleeping {
            kind,
            sleep,
            _timer: self.arm(label, millis, move |feed| feed.on_sleep_done(sleep)),
        };
    }

    fn on_sleep_done(&self, sleep: u64) {
        self.change(|state, _| {
            if !matches!(state.poll, Poll::Sleeping { sleep: current, .. } if current == sleep) {
                return;
            }
            if state.should_poll() {
                self.start_poll(state);
            } else {
                state.poll = Poll::Idle;
            }
        });
    }

    /// The wait a poll that did not answer earns, and the line that says why.
    /// It is usually the endpoint whose stream just dropped, so asking again at
    /// the polling interval would lean on something already in trouble. Never
    /// shorter than `at_least`, the wait a provider asked for.
    fn back_off(&self, state: &mut State, what: &str, err: serde_json::Value, at_least: u64) {
        let retry_interval = self.options.retry.interval(state.poll_retry).max(at_least);
        state.poll_retry += 1;
        self.logger.log(
            Level::TRACE,
            &format!(
                "Height retrieval from {} source {what}. Retrying in {retry_interval}ms.",
                self.source.name()
            ),
            &json!({ "err": err }),
        );
        let kind = if at_least > 0 {
            SleepKind::RateLimited
        } else {
            SleepKind::Backoff
        };
        self.after_poll(state, retry_interval, kind, false);
    }

    fn on_poll_answer(&self, request: u64, outcome: Result<HeightOutcome, String>) {
        self.change(|state, fired| {
            let generation = match state.poll {
                Poll::Requesting {
                    request: current,
                    generation,
                    ..
                } if current == request => generation,
                // Answered after the poll stopped waiting for it. The height is
                // real and the request was paid for, but it does not clear the
                // ramp: taking longer than the whole timeout is the endpoint
                // being unwell.
                _ => {
                    if let Ok(late) = outcome {
                        state.count_requests(late.request_stats);
                        if let Ok(height) = late.result {
                            self.record_height(state, height, fired);
                        }
                    }
                    return;
                }
            };
            match outcome {
                Ok(HeightOutcome {
                    result: Ok(height),
                    request_stats,
                }) => {
                    self.record_answer(state, generation, height, request_stats, fired);
                    let interval =
                        state.current_interval(u64::from(self.source.polling_interval_millis()));
                    self.after_poll(state, interval, SleepKind::Cadence, !fired.is_empty());
                }
                Ok(HeightOutcome {
                    result: Err(failure),
                    request_stats,
                }) => {
                    // The request reached the endpoint and is billed either way.
                    state.count_requests(request_stats);
                    let at_least = match failure {
                        SourceFailure::RateLimited { reset_ms } => {
                            u64::from(reset_ms).min(MAX_RATE_LIMIT_RESET_MILLIS)
                        }
                        _ => 0,
                    };
                    self.back_off(state, "failed", json!(format!("{failure:?}")), at_least);
                }
                Err(message) => self.back_off(state, "failed", json!(message), 0),
            }
        });
    }

    fn on_poll_timeout(&self, request: u64) {
        self.change(|state, _| {
            if matches!(state.poll, Poll::Requesting { request: current, .. } if current == request)
            {
                let what = format!(
                    "did not answer within {}s",
                    self.options.poll_timeout_millis / 1000
                );
                self.back_off(state, &what, serde_json::Value::Null, 0);
            }
        });
    }

    fn fire_waiters(&self, state: &mut State, height: u64, fired: &mut Fired) {
        let (satisfied, waiting) = std::mem::take(&mut state.waiters)
            .into_iter()
            .partition::<Vec<_>, _>(|waiter| height > waiter.known_height);
        state.waiters = waiting;
        // A height landing while a poll is out (a late answer, the poll's own
        // answer) leaves the poll to decide what comes next.
        let wakes = !matches!(state.poll, Poll::Requesting { .. });
        fired.extend(satisfied.into_iter().map(|waiter| FiredWaiter {
            on_height: waiter.on_height,
            height,
            wakes,
        }));
    }

    fn record_height(&self, state: &mut State, height: u64, fired: &mut Fired) {
        if height > state.known_height {
            state.known_height = height;
            self.fire_waiters(state, height, fired);
        }
    }

    /// What an answer means, whoever asked for it: the endpoint responded, and
    /// with the head. It retires polling only for the connection it was asked
    /// after; a request older than the connection saw a head from before it.
    fn record_answer(
        &self,
        state: &mut State,
        generation: u64,
        height: u64,
        request_stats: Vec<RequestStat>,
        fired: &mut Fired,
    ) {
        state.count_requests(request_stats);
        state.clear_backoff();
        if matches!(state.stream, Stream::Connected { .. }) && generation == state.generation {
            state.stream = Stream::Connected { proven: true };
        }
        self.record_height(state, height, fired);
        // Answering may have been the last of polling's reasons to run. When it
        // answered waiters, their owners' answers decide that.
        if fired.is_empty() {
            self.wake_cadence(state);
        }
    }

    /// Everything a connection going away means. Only a connection that
    /// existed can be lost: a stream that stays down reports Down on every
    /// retry, and counting those would measure how long an outage lasted.
    fn mark_stream_down(&self, state: &mut State, reason: DownReason) {
        let had_connection = matches!(state.stream, Stream::Connected { .. });
        state.stream = Stream::Disconnected;
        if had_connection {
            *state.disconnects.entry(reason.label()).or_default() += 1;
            state.trust_stream_again();
            self.sync_polling(state);
        }
    }

    pub(crate) fn known_height(&self) -> u64 {
        self.state().known_height
    }

    /// None until this feed has asked for a stream, so a chain that only ever
    /// polls renders none of the stream families rather than a flat zero,
    /// which reads as a stream that cannot connect.
    pub(crate) fn sample(&self) -> Option<StreamSample> {
        let state = self.state();
        match state.stream {
            Stream::NeverEnabled => None,
            Stream::Disconnected | Stream::Connected { .. } => Some(StreamSample {
                connect_count: state.connects,
                disconnects: state
                    .disconnects
                    .iter()
                    .map(|(reason, count)| (reason.clone(), *count))
                    .collect(),
            }),
        }
    }

    /// The requests this feed made since the last call, for the source's
    /// request metrics.
    pub(crate) fn take_request_totals(&self) -> BTreeMap<String, RequestTotal> {
        std::mem::take(&mut self.state().request_totals)
    }

    /// A height another part of the indexer observed for this source.
    pub(crate) fn record_height_observed(&self, height: u64) {
        self.change(|state, fired| self.record_height(state, height, fired));
    }

    /// Fires `on_height` once, at the first height above `known_height`, from a
    /// push, a poll or a recorded height. Already past it, it fires now.
    pub(crate) fn on_height_above(
        &self,
        known_height: u64,
        interval_millis: u64,
        polls_behind_stream: bool,
        on_height: OnHeight,
    ) -> WaiterHandle {
        self.change(|state, fired| {
            if state.shut_down {
                return WaiterHandle {
                    feed: Weak::new(),
                    id: 0,
                };
            }
            if state.known_height > known_height {
                fired.push(FiredWaiter {
                    on_height,
                    height: state.known_height,
                    wakes: false,
                });
                return WaiterHandle {
                    feed: Weak::new(),
                    id: 0,
                };
            }
            state.next_waiter_id += 1;
            let id = state.next_waiter_id;
            state.waiters.push(Waiter {
                id,
                known_height,
                on_height,
                interval_millis,
                distrusts_stream: false,
                polls_behind_stream,
            });
            self.sync_polling(state);
            WaiterHandle {
                feed: self.me.clone(),
                id,
            }
        })
    }

    /// How often the source is polled while nothing pushes a height.
    pub(crate) fn polling_interval_millis(&self) -> u64 {
        u64::from(self.source.polling_interval_millis())
    }

    /// Explicit and lazy: the caller subscribes when it starts wanting heights
    /// in realtime. Idempotent, because after a rollback two waits run for the
    /// same source and both reach this.
    pub(crate) fn enable_stream(&self) {
        self.change(|state, _| {
            if state.shut_down || state.stream_open || !self.source.can_stream() {
                return;
            }
            // Before connecting, so a transport that fails at once reports
            // against a feed that already has a stream to report on.
            if state.stream == Stream::NeverEnabled {
                state.stream = Stream::Disconnected;
            }
            state.stream_open = true;
            state.stream_id += 1;
            state.outbound.push(Outbound::OpenStream {
                stream_id: state.stream_id,
            });
        });
    }

    /// Closes the stream of a source its manager has benched, and so never
    /// asks for a stream again. Counted as a disconnect like any other, so the
    /// source doesn't report one more connect than disconnects for the rest of
    /// the process. Whoever is still waiting keeps being polled for: the
    /// source can still answer a height poll.
    pub(crate) fn stop(&self) {
        let handle = self.change(|state, _| self.close_stream(state));
        drop(handle);
    }

    fn close_stream(&self, state: &mut State) -> Option<StreamHandle> {
        if std::mem::take(&mut state.stream_open) {
            self.mark_stream_down(state, DownReason::Unsubscribed);
        }
        state.stream_handle.take()
    }

    /// For an indexer that stopped, unlike a benched source: the stream
    /// closes, the waiters are dropped unanswered, and no new one registers,
    /// so the source is never asked again. A poll already sent may still land.
    pub(crate) fn shut_down(&self) {
        let handle = self.change(|state, _| {
            state.shut_down = true;
            // Before the stream closes, so its close has no one to poll for.
            state.waiters.clear();
            let handle = self.close_stream(state);
            self.wake_cadence(state);
            handle
        });
        drop(handle);
    }

    /// `None` for a stream a JavaScript source pushes: it reports to whatever
    /// stream is open.
    fn is_current_stream(state: &State, stream_id: Option<u64>) -> bool {
        state.stream_open && stream_id.is_none_or(|id| id == state.stream_id)
    }

    pub(crate) fn handle_pushed_height(&self, stream_id: Option<u64>, height: u64) {
        self.change(|state, fired| {
            if !Self::is_current_stream(state, stream_id) {
                return;
            }
            let advances = height > state.known_height;
            state.count_requests(vec![RequestStat::new(
                if advances {
                    "heightPush"
                } else {
                    "heightPushIgnored"
                },
                0.,
            )]);
            // Either way it is the stream delivering, which is all the silence
            // behind a distrusting wait ever claimed otherwise, and the source
            // answering at all, which any backoff was waiting to find out. Only
            // a height that advances accounts for the gap a connect leaves.
            state.clear_backoff();
            if advances && matches!(state.stream, Stream::Connected { .. }) {
                state.stream = Stream::Connected { proven: true };
            }
            state.trust_stream_again();
            self.record_height(state, height, fired);
            // Never more to do than before: a delivering stream only takes
            // work away. When it answered waiters, their owners' answers decide
            // what is left.
            if fired.is_empty() {
                self.wake_cadence(state);
            }
        });
    }

    pub(crate) fn handle_status(&self, stream_id: Option<u64>, status: StreamStatus) {
        self.change(|state, _| {
            if !Self::is_current_stream(state, stream_id) {
                return;
            }
            match status {
                StreamStatus::Live => {
                    if matches!(state.stream, Stream::Connected { .. }) {
                        // A transport re-reporting a connection this has.
                        return;
                    }
                    state.stream = Stream::Connected { proven: false };
                    state.generation += 1;
                    state.connects += 1;
                    // Live is a claim, not a delivery: polling keeps covering
                    // the source until the head this connection came up above
                    // is accounted for. Polling under way will account for it;
                    // a backoff being slept stays asleep, since the endpoint
                    // that just accepted a socket is the one whose height
                    // calls are failing.
                    self.sync_polling(state);
                    if matches!(state.poll, Poll::Idle) {
                        self.catch_up_while_idle(state);
                    }
                }
                StreamStatus::Down { reason, detail } => {
                    self.mark_stream_down(state, reason);
                    // An outage is the indexer's to absorb, so these go out at
                    // trace, except the two that never heal on their own, once
                    // each: silently polling forever against a stream that
                    // could be working is worth one line an operator can see.
                    let level = match reason {
                        DownReason::Unreadable if !state.unreadable_warned => {
                            state.unreadable_warned = true;
                            Level::WARN
                        }
                        // Refused without this feed ever having had a
                        // connection accepted: the url cannot serve heights.
                        DownReason::SubscribeRejected
                            if !state.subscribe_rejected_warned && state.connects == 0 =>
                        {
                            state.subscribe_rejected_warned = true;
                            Level::WARN
                        }
                        _ => Level::TRACE,
                    };
                    let label = reason.label();
                    self.logger.log(
                        level,
                        &format!(
                            "Height subscription for {} source went down ({label}). Polling for \
                             the height until it reconnects.",
                            self.source.name()
                        ),
                        &json!({ "reason": label, "detail": detail }),
                    );
                }
            }
        });
    }

    /// The one request made with nobody waiting, closing the gap left by
    /// heights emitted before a connection existed: a chain that reconnects
    /// while idle would otherwise sit on a stale head until the next block.
    /// Nothing is owed, so nothing is retried.
    fn catch_up_while_idle(&self, state: &mut State) {
        state.outbound.push(Outbound::CatchUp {
            generation: state.generation,
        });
    }

    fn on_catch_up_answer(&self, generation: u64, outcome: Result<HeightOutcome, String>) {
        if let Ok(outcome) = outcome {
            self.change(|state, fired| match outcome.result {
                Ok(height) => {
                    self.record_answer(state, generation, height, outcome.request_stats, fired)
                }
                Err(_) => state.count_requests(outcome.request_stats),
            });
        }
    }

    fn remove_waiter(&self, id: u64) {
        self.change(|state, _| {
            state.waiters.retain(|waiter| waiter.id != id);
            // Polling's reason to run may have just left with it.
            self.wake_cadence(state);
        });
    }

    fn distrust_stream(&self, id: u64) {
        self.change(|state, _| {
            if !matches!(state.stream, Stream::Connected { .. }) {
                return;
            }
            // A waiter that has been answered is no longer in the list.
            let Some(waiter) = state.waiters.iter_mut().find(|waiter| waiter.id == id) else {
                return;
            };
            if !waiter.distrusts_stream {
                waiter.distrusts_stream = true;
                self.sync_polling(state);
            }
        });
    }

    /// Not through `change`: a new interval is read at the next sleep and sets
    /// off nothing now.
    fn set_waiter_interval(&self, id: u64, interval_millis: u64) {
        if let Some(waiter) = self
            .state()
            .waiters
            .iter_mut()
            .find(|waiter| waiter.id == id)
        {
            waiter.interval_millis = interval_millis;
        }
    }
}

/// Acts on one waiter alone, and does nothing once it has been answered or
/// removed.
pub(crate) struct WaiterHandle {
    feed: Weak<Feed>,
    id: u64,
}

impl WaiterHandle {
    pub(crate) fn unsubscribe(&self) {
        if let Some(feed) = self.feed.upgrade() {
            feed.remove_waiter(self.id);
        }
    }

    /// Stop taking a connected stream's word for it and poll alongside it
    /// until it delivers something. A transport that keeps its keep-alives
    /// flowing while its heights stop is the one failure its own staleness
    /// detector cannot see.
    pub(crate) fn distrust_stream(&self) {
        if let Some(feed) = self.feed.upgrade() {
            feed.distrust_stream(self.id);
        }
    }

    /// Takes effect from the next poll's sleep.
    pub(crate) fn set_interval(&self, interval_millis: u64) {
        if let Some(feed) = self.feed.upgrade() {
            feed.set_waiter_interval(self.id, interval_millis);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;
    use crate::clock::VirtualClock;
    use crate::logger::Logger;

    /// A source that answers every height request before `request_height`
    /// returns, the way a JavaScript source may call straight back in.
    struct AnswersAtOnce {
        height: AtomicU64,
    }

    impl HeightSource for AnswersAtOnce {
        fn name(&self) -> &str {
            "at once"
        }

        fn polling_interval_millis(&self) -> u32 {
            1_000
        }

        fn request_height(&self, _clock: &Arc<dyn Clock>, done: HeightDone) {
            done(Ok(HeightOutcome {
                result: Ok(self.height.load(Ordering::SeqCst)),
                request_stats: vec![RequestStat::new("getHeight", 0.5)],
            }));
        }

        fn can_stream(&self) -> bool {
            false
        }

        fn open_stream(
            &self,
            _clock: Arc<dyn Clock>,
            _sink: Arc<dyn StreamSink>,
        ) -> Option<StreamHandle> {
            None
        }
    }

    fn feed(height: u64) -> (Arc<Feed>, VirtualClock) {
        let clock = VirtualClock::new(1);
        let feed = Feed::new(
            Arc::new(AnswersAtOnce {
                height: AtomicU64::new(height),
            }),
            Arc::new(clock.clone()),
            Logger::make_in_memory().bind(Vec::new()),
            FeedOptions {
                retry: RetrySchedule {
                    initial_millis: 1_000,
                    backoff_multiplicative: 2,
                    max_millis: 60_000,
                },
                poll_timeout_millis: 60_000,
            },
        );
        (feed, clock)
    }

    #[test]
    fn a_source_answering_inside_its_request_answers_the_wait_and_its_requests_are_summed() {
        let (feed, _clock) = feed(7);
        let answered = Arc::new(Mutex::new(Vec::new()));
        let _first = feed.on_height_above(0, 1_000, false, {
            let answered = answered.clone();
            Box::new(move |height, _| answered.lock().unwrap().push(height))
        });
        // Asked again from inside the first wait's answer would be the same
        // lock taken twice, were the source still called under it.
        let _second = feed.on_height_above(7, 1_000, false, Box::new(|_, _| {}));
        assert_eq!(
            (
                answered.lock().unwrap().clone(),
                feed.known_height(),
                feed.take_request_totals().remove("getHeight"),
                feed.take_request_totals().is_empty(),
            ),
            (
                vec![7],
                7,
                Some(RequestTotal {
                    count: 2,
                    seconds: 1.,
                    response_blocks: None,
                    empty_response_count: 0,
                }),
                true
            )
        );
    }

    /// A streaming source that counts what it is asked for, and answers a
    /// height request only with `failure`, when there is one.
    #[derive(Default)]
    struct Counts {
        height_requests: AtomicU64,
        stream_opens: AtomicU64,
        failure: Option<SourceFailure>,
    }

    impl HeightSource for Counts {
        fn name(&self) -> &str {
            "counts"
        }

        fn polling_interval_millis(&self) -> u32 {
            1_000
        }

        fn request_height(&self, _clock: &Arc<dyn Clock>, done: HeightDone) {
            self.height_requests.fetch_add(1, Ordering::SeqCst);
            if let Some(failure) = &self.failure {
                done(Ok(HeightOutcome {
                    result: Err(failure.clone()),
                    request_stats: Vec::new(),
                }));
            }
        }

        fn can_stream(&self) -> bool {
            true
        }

        fn open_stream(
            &self,
            _clock: Arc<dyn Clock>,
            _sink: Arc<dyn StreamSink>,
        ) -> Option<StreamHandle> {
            self.stream_opens.fetch_add(1, Ordering::SeqCst);
            None
        }
    }

    #[test]
    fn a_rate_limited_height_poll_waits_out_the_reset_the_provider_asked_for() {
        let clock = VirtualClock::new(1);
        let feed = Feed::new(
            Arc::new(Counts {
                failure: Some(SourceFailure::RateLimited { reset_ms: 30_000 }),
                ..Counts::default()
            }),
            Arc::new(clock.clone()),
            Logger::make_in_memory().bind(Vec::new()),
            FeedOptions {
                retry: RetrySchedule {
                    initial_millis: 1_000,
                    backoff_multiplicative: 2,
                    max_millis: 60_000,
                },
                poll_timeout_millis: 60_000,
            },
        );
        let _waiter = feed.on_height_above(0, 1_000, false, Box::new(|_, _| {}));
        assert!(
            clock
                .describe()
                .contains("height poll backoff due t=30000ms"),
            "{}",
            clock.describe()
        );
    }

    #[test]
    fn a_rate_limit_reset_past_five_minutes_waits_five_minutes() {
        let clock = VirtualClock::new(1);
        let feed = Feed::new(
            Arc::new(Counts {
                failure: Some(SourceFailure::RateLimited {
                    reset_ms: 4_000_000_000,
                }),
                ..Counts::default()
            }),
            Arc::new(clock.clone()),
            Logger::make_in_memory().bind(Vec::new()),
            FeedOptions {
                retry: RetrySchedule {
                    initial_millis: 1_000,
                    backoff_multiplicative: 2,
                    max_millis: 60_000,
                },
                poll_timeout_millis: 60_000,
            },
        );
        let _waiter = feed.on_height_above(0, 1_000, false, Box::new(|_, _| {}));
        assert!(
            clock
                .describe()
                .contains("height poll backoff due t=300000ms"),
            "{}",
            clock.describe()
        );
    }

    #[test]
    fn a_stream_push_does_not_cut_short_the_reset_a_rate_limit_asked_for() {
        let source = Arc::new(Counts {
            failure: Some(SourceFailure::RateLimited { reset_ms: 30_000 }),
            ..Counts::default()
        });
        let feed = Feed::new(
            source.clone(),
            Arc::new(VirtualClock::new(1)),
            Logger::make_in_memory().bind(Vec::new()),
            FeedOptions {
                retry: RetrySchedule {
                    initial_millis: 1_000,
                    backoff_multiplicative: 2,
                    max_millis: 60_000,
                },
                poll_timeout_millis: 60_000,
            },
        );
        feed.enable_stream();
        feed.handle_status(None, StreamStatus::Live);
        // The stream is not proven yet, so the wait polls, and is rate limited.
        let _waiter = feed.on_height_above(0, 1_000, false, Box::new(|_, _| {}));
        let before = source.height_requests.load(Ordering::SeqCst);
        feed.handle_pushed_height(None, 0);
        assert_eq!(source.height_requests.load(Ordering::SeqCst), before);
    }

    /// A feed whose stream proved itself by pushing height 5, with a waiter
    /// above it that the stream alone carries.
    fn feed_on_a_proven_stream() -> (Arc<Feed>, Arc<Counts>, WaiterHandle) {
        let source = Arc::new(Counts::default());
        let feed = Feed::new(
            source.clone(),
            Arc::new(VirtualClock::new(1)),
            Logger::make_in_memory().bind(Vec::new()),
            FeedOptions {
                retry: RetrySchedule {
                    initial_millis: 1_000,
                    backoff_multiplicative: 2,
                    max_millis: 60_000,
                },
                poll_timeout_millis: 60_000,
            },
        );
        feed.enable_stream();
        feed.handle_status(None, StreamStatus::Live);
        feed.handle_pushed_height(None, 5);
        let waiter = feed.on_height_above(5, 1_000, false, Box::new(|_, _| {}));
        (feed, source, waiter)
    }

    #[test]
    fn shutting_down_a_feed_its_stream_carries_sends_no_height_request() {
        let (feed, source, _waiter) = feed_on_a_proven_stream();
        let before = source.height_requests.load(Ordering::SeqCst);
        feed.shut_down();
        assert_eq!(source.height_requests.load(Ordering::SeqCst), before);
    }

    #[test]
    fn a_shut_down_feed_opens_no_stream() {
        let (feed, source, _waiter) = feed_on_a_proven_stream();
        feed.shut_down();
        feed.enable_stream();
        assert_eq!(source.stream_opens.load(Ordering::SeqCst), 1);
    }
}
