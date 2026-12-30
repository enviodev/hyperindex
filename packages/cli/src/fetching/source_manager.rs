//! A chain's sources: which one takes each request, how a failing one is
//! retried, benched and failed over, and how a wait for a new block is
//! answered.
//!
//! Sources are referred to by their index in `sources`. Nothing here holds the state lock across an `await` or a
//! call into a height feed, which may answer a waiter before it returns.

use parking_lot::{Mutex, MutexGuard};
use std::collections::HashSet;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use futures_util::future::join_all;
use indexmap::IndexMap;
use serde_json::{Map, Value, json};
use tokio::sync::{Notify, oneshot};

use crate::address_store::AddressSet;
use crate::chain_buffer::page::Page;
use crate::clock::Clock;
use crate::js_number::count_to_js;
use crate::logger::{BoundLogger, Level};
use crate::sources::data_source::DataSource;
use crate::sources::failure::SourceFailure;
use crate::sources::heights::feed::{Feed, FeedOptions, RetrySchedule, StreamSample, WaiterHandle};
use crate::sources::request_stats::{RequestStat, RequestTotal};
use crate::sources::source::{BlockHashesAnswer, ItemsAnswer, ItemsQuery, SourceFor};

use super::fetch_state::{HEAD_FETCHING_DISTANCE, PartitionId};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Status {
    Idle,
    WaitingForNewBlock,
    Querying,
}

/// Whether a source takes queries. A failing source is given another try once
/// the recovery timeout passes. A source that stopped following its chain
/// isn't: a timeout would hand it queries back every time it ran out, for as
/// long as the indexer runs. It is held until its own height moves back near
/// the head.
enum Health {
    Working,
    Recovering {
        failed_at: f64,
    },
    /// `failed_at` is when it last failed a query it was asked as the last
    /// resort.
    Held {
        release: WaiterHandle,
        /// The hold `release` waits for, compared with `answered_hold`.
        generation: u64,
        failed_at: Option<f64>,
    },
}

struct SourceState {
    disabled: bool,
    health: Health,
    request_stats: IndexMap<String, RequestTotal>,
    /// The hold registered last, and the last hold its height answered. A
    /// feed answers on whichever thread moved the height, so the two can race
    /// a hold's registration: the answer's health stands.
    hold_generation: u64,
    answered_hold: Option<u64>,
}

struct ManagedSource {
    source: Arc<dyn DataSource>,
    feed: Arc<Feed>,
}

/// Every field defaults to the production value. Only tests set them, to
/// reach a stall, a recovery or a retry schedule without waiting out the real
/// window.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Timing {
    pub new_block_stall_timeout: u64,
    pub new_block_stall_timeout_realtime: u64,
    pub stalled_polling_interval: u64,
    pub reduced_polling_interval: u64,
    pub recovery_timeout: f64,
    pub height_retry: RetrySchedule,
    pub height_poll_timeout: u64,
}

impl Default for Timing {
    fn default() -> Self {
        Timing {
            new_block_stall_timeout: 60_000,
            new_block_stall_timeout_realtime: 20_000,
            stalled_polling_interval: 5_000,
            reduced_polling_interval: 60_000,
            recovery_timeout: 60_000.0,
            height_retry: RetrySchedule {
                initial_millis: 1_000,
                max_millis: 60_000,
            },
            height_poll_timeout: 60_000,
        }
    }
}

struct Inner {
    states: Vec<SourceState>,
    status_start: f64,
    status: Status,
    /// Cumulative time spent in each status, rendered into the
    /// envio_indexing_idle/source_waiting/source_querying_seconds counters.
    idle_seconds: f64,
    waiting_for_new_block_seconds: f64,
    querying_seconds: f64,
    active_source: usize,
    /// The source the last items query went to. Unlike `active_source`, a
    /// wait answered by another source leaves it alone, so "Switching
    /// data-source" is said when queries actually move.
    queried_source: usize,
    waiting_for_new_block_state_id: Option<u64>,
    /// Dedupes the "waiting for new blocks" trace so it fires once per
    /// contiguous wait period instead of on every epoch that re-enters the
    /// wait before any new block is found. Reset when blocks are found.
    waiting_logged: bool,
    /// Should take into consideration partitions fetching for previous states
    /// (before rollback).
    fetching_partitions_count: u32,
    /// Why a source was last disabled for good. A disabled source is never
    /// retried, so by the time the manager runs out of sources this is the
    /// reason it did, and the only thing that tells a caller what to change.
    disable_reason: Option<String>,
    has_realtime: bool,
    committed_rate_limit_time_ms: f64,
    rate_limit_waiters: u32,
    /// When the current rate-limit window started on the clock, or None if
    /// not currently waiting.
    active_rate_limit_start_ms: Option<f64>,
    /// Timestamp on the clock by which the server expects the longest current
    /// wait to clear. Tracks the latest reset across concurrent waiters so the
    /// displayed countdown reflects when the indexer will actually retry.
    active_rate_limit_reset_at_ms: Option<f64>,
}

/// Encapsulates the fetching logic for a chain's sources.
pub(crate) struct SourceManager {
    sources: Vec<ManagedSource>,
    logger: BoundLogger,
    clock: Arc<dyn Clock>,
    timing: Timing,
    inner: Mutex<Inner>,
    /// The indexer stopped: a new-block wait still running returns.
    stopped: AtomicBool,
    on_stop: Notify,
    me: Weak<SourceManager>,
}

/// A failure nothing can retry: logged where it happened, and the indexer
/// stops on it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Fatal {
    pub message: String,
    /// What the source threw, when it did: the error the indexer stops with,
    /// `message` being what it was doing.
    pub cause: Option<String>,
}

/// A source's answer to a block range, as the chain merges it.
pub(crate) struct BlockRangeFetchResponse {
    pub page: Page,
    pub latest_fetched_block_number: u64,
    pub known_height: u64,
    pub total_time_elapsed: f64,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum SourceRole {
    Primary,
    Secondary,
}

/// Determines whether a source is Primary or Secondary given the current
/// mode. Backfill: Sync=Primary, Fallback=Secondary (see `get_next_sources`
/// for when it serves one), Realtime=ignored (None).
/// Realtime with a realtime source: Realtime=Primary, Sync+Fallback=Secondary.
/// Realtime without one: Sync=Primary, Fallback=Secondary.
pub(crate) fn get_source_role(
    source_for: SourceFor,
    is_realtime: bool,
    has_realtime: bool,
) -> Option<SourceRole> {
    match (is_realtime, source_for) {
        (false, SourceFor::Sync) => Some(SourceRole::Primary),
        (false, SourceFor::Fallback) => Some(SourceRole::Secondary),
        (false, SourceFor::Realtime) => None,
        (true, SourceFor::Realtime) => Some(SourceRole::Primary),
        (true, SourceFor::Sync) => Some(if has_realtime {
            SourceRole::Secondary
        } else {
            SourceRole::Primary
        }),
        (true, SourceFor::Fallback) => Some(SourceRole::Secondary),
    }
}

const MAX_BACKOFF_EXPONENT: u32 = 20;

/// `Utils.expBackoff`.
fn exp_backoff(base: u64, exp: u32, max_millis: u64) -> u64 {
    (base * 2u64.pow(exp.min(MAX_BACKOFF_EXPONENT))).min(max_millis)
}

const MAX_RETRY_BACKOFF_MILLIS: u64 = 60_000;

/// One schedule for every retry of the same request, whatever made it fail:
/// 100ms doubling up to the cap. `backoff_before_retry` still applies the
/// caller's floor and the cap on top.
fn retry_backoff_millis(retry: u32) -> u64 {
    exp_backoff(100, retry, MAX_RETRY_BACKOFF_MILLIS)
}

/// Floor for the retries driven by a condition the source reported itself
/// (behind the head, inconsistent response). Unlike a caller-supplied backoff
/// of 0, these must never busy-loop when there is no other source to move to.
const MIN_RECOVERABLE_BACKOFF_MILLIS: u64 = 50;

/// A replica behind its siblings usually catches up within seconds, and
/// failing over demotes an otherwise healthy source for the whole recovery
/// timeout. So the source keeps the query for about 10s (100ms doubling,
/// capped at 1s per attempt) before a failover is tried. Past that window the
/// source is behind for real, and with nowhere to fail over to it is polled
/// less and less often, doubling from 1s up to the shared cap.
const BEHIND_HEAD_FAILOVER_RETRIES: u32 = 12;

fn behind_head_backoff_millis(retry: u32) -> u64 {
    if retry < BEHIND_HEAD_FAILOVER_RETRIES {
        exp_backoff(100, retry, 1_000)
    } else {
        exp_backoff(
            1_000,
            retry - BEHIND_HEAD_FAILOVER_RETRIES,
            MAX_RETRY_BACKOFF_MILLIS,
        )
    }
}

/// A query that has failed this many times running has outlived every
/// failover the schedule above can offer: it has rotated through the chain's
/// sources several times over and none of them answered. Whatever the
/// reported cause, the chain is no longer making progress and the operator has
/// to hear about it.
const STALL_RETRIES: u32 = 13;

/// Which level a retry is reported at, and what it says once the retries have
/// outlasted the rotation.
fn stalled_log(retry: u32, warn_after: u32, msg: String, stalled: &str) -> (Level, String) {
    if retry >= STALL_RETRIES {
        (Level::ERROR, msg + stalled)
    } else {
        (
            if retry >= warn_after {
                Level::WARN
            } else {
                Level::TRACE
            },
            msg,
        )
    }
}

/// An object's fields without the ones a ReScript record would leave
/// `undefined`, which `JSON.stringify` drops.
fn without_nulls(value: Value) -> Value {
    let Value::Object(map) = value else {
        return value;
    };
    Value::Object(
        map.into_iter()
            .filter(|(_, value)| !value.is_null())
            .collect::<Map<String, Value>>(),
    )
}

/// The provider's own words about a failure, logged as an error object so a
/// log line shows its message the same way whichever source it came from.
fn cause_error(cause: &str) -> Value {
    json!({ "type": "Error", "message": cause })
}

/// A response is trusted only after its page has proved that it is internally
/// coherent: the same block with two hashes, or a requested hash missing, is
/// a page that contradicts itself.
#[derive(Debug, Clone, PartialEq)]
struct Inconsistency {
    method: &'static str,
    block_number: Option<i64>,
    stored_hash: Option<String>,
    received_hash: Option<String>,
    missing_block_numbers: Vec<i64>,
}

impl Inconsistency {
    fn to_json(&self) -> Value {
        without_nulls(json!({
            "method": self.method,
            "blockNumber": self.block_number,
            "storedHash": self.stored_hash,
            "receivedHash": self.received_hash,
            "missingBlockNumbers": self.missing_block_numbers,
        }))
    }
}

fn validate_response_page(
    method: &'static str,
    page: &Page,
    required_block_numbers: &[i64],
) -> Option<Inconsistency> {
    match page.response_conflict() {
        Some(conflict) => Some(Inconsistency {
            method,
            block_number: Some(conflict.block_number),
            stored_hash: conflict.stored_hash,
            received_hash: conflict.received_hash,
            missing_block_numbers: Vec::new(),
        }),
        None => {
            let missing = page.missing_hashes(required_block_numbers.to_vec());
            (!missing.is_empty()).then_some(Inconsistency {
                method,
                block_number: None,
                stored_hash: None,
                received_hash: None,
                missing_block_numbers: missing,
            })
        }
    }
}

/// A failure as the ReScript variant serialized into a log line.
fn failure_json(failure: &SourceFailure) -> Value {
    without_nulls(match failure {
        SourceFailure::RateLimited { reset_ms } => {
            json!({ "kind": "RateLimited", "resetMs": reset_ms })
        }
        SourceFailure::BehindHead { block_number } => {
            json!({ "kind": "BehindHead", "blockNumber": block_number })
        }
        SourceFailure::NarrowRange {
            to_block,
            attempted_to_block,
        } => json!({
            "kind": "NarrowRange",
            "toBlock": to_block,
            "attemptedToBlock": attempted_to_block,
        }),
        SourceFailure::Backoff {
            message,
            backoff_millis,
            cause,
        } => json!({
            "kind": "Backoff",
            "message": message,
            "backoffMillis": backoff_millis,
            "cause": cause,
        }),
        SourceFailure::WrongSourceForQuery { message } => {
            json!({ "kind": "WrongSourceForQuery", "message": message })
        }
        SourceFailure::Unusable {
            message,
            block_number,
        } => json!({ "kind": "Unusable", "message": message, "blockNumber": block_number }),
    })
}

fn record_stats_into(totals: &mut IndexMap<String, RequestTotal>, request_stats: &[RequestStat]) {
    for stat in request_stats {
        totals.entry(stat.method.clone()).or_default().record(stat);
    }
}

/// Flattened (source, method) totals for the metrics render.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct RequestStatSample {
    pub source_name: String,
    pub method: String,
    pub total: RequestTotal,
}

impl SourceManager {
    /// Starts on the backfill's primary source; `start_in_realtime` moves a
    /// run resumed in realtime to the realtime one.
    pub(crate) fn new(
        sources: Vec<Arc<dyn DataSource>>,
        logger: BoundLogger,
        timing: Timing,
        clock: Arc<dyn Clock>,
    ) -> Result<Arc<SourceManager>, String> {
        let has_realtime = sources
            .iter()
            .any(|source| source.source_for() == SourceFor::Realtime);
        let initial_active_source = sources
            .iter()
            .position(|source| {
                get_source_role(source.source_for(), false, has_realtime)
                    == Some(SourceRole::Primary)
            })
            .ok_or_else(|| {
                "Invalid configuration, no data-source for historical sync provided".to_string()
            })?;
        let feed_options = FeedOptions {
            retry: timing.height_retry,
            poll_timeout_millis: timing.height_poll_timeout,
        };
        let managed: Vec<ManagedSource> = sources
            .into_iter()
            .map(|source| ManagedSource {
                feed: Feed::new(
                    source.height_source(),
                    clock.clone(),
                    logger.clone(),
                    feed_options,
                ),
                source,
            })
            .collect();
        let states = managed
            .iter()
            .map(|_| SourceState {
                disabled: false,
                health: Health::Working,
                request_stats: IndexMap::new(),
                hold_generation: 0,
                answered_hold: None,
            })
            .collect();
        let now = clock.now_ms();
        Ok(Arc::new_cyclic(|me| SourceManager {
            sources: managed,
            logger,
            timing,
            stopped: AtomicBool::new(false),
            on_stop: Notify::new(),
            inner: Mutex::new(Inner {
                states,
                status_start: now,
                status: Status::Idle,
                idle_seconds: 0.,
                waiting_for_new_block_seconds: 0.,
                querying_seconds: 0.,
                active_source: initial_active_source,
                queried_source: initial_active_source,
                waiting_for_new_block_state_id: None,
                waiting_logged: false,
                fetching_partitions_count: 0,
                disable_reason: None,
                has_realtime,
                committed_rate_limit_time_ms: 0.,
                rate_limit_waiters: 0,
                active_rate_limit_start_ms: None,
                active_rate_limit_reset_at_ms: None,
            }),
            clock,
            me: me.clone(),
        }))
    }

    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock()
    }

    fn name(&self, index: usize) -> &str {
        self.sources[index].source.name()
    }

    pub(crate) fn active_source(&self) -> Arc<dyn DataSource> {
        self.sources[self.inner().active_source].source.clone()
    }

    /// For a run resumed in realtime, before its first query: starts on the
    /// realtime primary instead of the backfill one.
    pub(crate) fn start_in_realtime(&self) {
        let mut inner = self.inner();
        let realtime_primary = self.sources.iter().position(|managed| {
            get_source_role(managed.source.source_for(), true, inner.has_realtime)
                == Some(SourceRole::Primary)
        });
        if let Some(index) = realtime_primary {
            inner.active_source = index;
            inner.queried_source = index;
        }
    }

    pub(crate) fn request_stat_samples(&self) -> Vec<RequestStatSample> {
        let mut samples = Vec::new();
        for (index, managed) in self.sources.iter().enumerate() {
            // The height feed keeps the requests it made until asked.
            let feed_totals = managed.feed.take_request_totals();
            let mut inner = self.inner();
            let totals = &mut inner.states[index].request_stats;
            for (method, feed_total) in feed_totals {
                totals.entry(method).or_default().add(&feed_total);
            }
            for (method, total) in totals.iter() {
                samples.push(RequestStatSample {
                    source_name: managed.source.name().to_string(),
                    method: method.clone(),
                    total: total.clone(),
                });
            }
        }
        samples
    }

    /// Per-source known heights for envio_source_known_height. Sources with no
    /// observed height yet are skipped.
    pub(crate) fn source_height_samples(&self) -> Vec<(String, u64)> {
        self.sources
            .iter()
            .filter_map(|managed| {
                let known_height = managed.feed.known_height();
                (known_height > 0).then(|| (managed.source.name().to_string(), known_height))
            })
            .collect()
    }

    /// Per-source height subscription health for envio_source_height_stream_*.
    /// Every source a wait has asked for a stream is reported, including one
    /// whose stream has never come up. A source never asked is skipped, so a
    /// chain that only ever polls renders none of it.
    pub(crate) fn height_stream_samples(&self) -> Vec<(String, StreamSample)> {
        self.sources
            .iter()
            .filter_map(|managed| {
                managed
                    .feed
                    .sample()
                    .map(|sample| (managed.source.name().to_string(), sample))
            })
            .collect()
    }

    fn seconds_since(&self, since: f64) -> f64 {
        (self.clock.now_ms() - since) / 1000.
    }

    /// Each accessor adds the in-progress interval of the current status, so a
    /// scrape during a long idle/wait/query isn't stale until the next
    /// transition.
    pub(crate) fn idle_seconds(&self) -> f64 {
        let inner = self.inner();
        inner.idle_seconds
            + match inner.status {
                Status::Idle => self.seconds_since(inner.status_start),
                Status::WaitingForNewBlock | Status::Querying => 0.,
            }
    }

    pub(crate) fn waiting_for_new_block_seconds(&self) -> f64 {
        let inner = self.inner();
        inner.waiting_for_new_block_seconds
            + match inner.status {
                Status::WaitingForNewBlock => self.seconds_since(inner.status_start),
                Status::Idle | Status::Querying => 0.,
            }
    }

    pub(crate) fn querying_seconds(&self) -> f64 {
        let inner = self.inner();
        inner.querying_seconds
            + match inner.status {
                Status::Querying => self.seconds_since(inner.status_start),
                Status::Idle | Status::WaitingForNewBlock => 0.,
            }
    }

    /// Partition queries currently in flight on this chain's sources.
    pub(crate) fn in_flight_count(&self) -> u32 {
        self.inner().fetching_partitions_count
    }

    pub(crate) fn rate_limit_time_ms(&self) -> f64 {
        let inner = self.inner();
        inner.committed_rate_limit_time_ms
            + match inner.active_rate_limit_start_ms {
                Some(start_ms) => self.clock.now_ms() - start_ms,
                None => 0.,
            }
    }

    /// Milliseconds remaining until the longest active rate-limit window
    /// resets, or None if not currently waiting (or the window has already
    /// elapsed).
    pub(crate) fn rate_limit_reset_in_ms(&self) -> Option<f64> {
        let reset_at = self.inner().active_rate_limit_reset_at_ms?;
        let remaining = reset_at - self.clock.now_ms();
        (remaining > 0.).then_some(remaining)
    }

    fn start_rate_limit_timeout(&self, reset_ms: u64) {
        let now = self.clock.now_ms();
        let mut inner = self.inner();
        if inner.rate_limit_waiters == 0 {
            inner.active_rate_limit_start_ms = Some(now);
        }
        let reset_at = now + reset_ms as f64;
        inner.active_rate_limit_reset_at_ms = Some(match inner.active_rate_limit_reset_at_ms {
            Some(existing) => existing.max(reset_at),
            None => reset_at,
        });
        inner.rate_limit_waiters += 1;
    }

    fn stop_rate_limit_timeout(&self) {
        let now = self.clock.now_ms();
        let mut inner = self.inner();
        inner.rate_limit_waiters -= 1;
        if inner.rate_limit_waiters == 0 {
            if let Some(start_ms) = inner.active_rate_limit_start_ms.take() {
                inner.committed_rate_limit_time_ms += now - start_ms;
            }
            inner.active_rate_limit_reset_at_ms = None;
        }
    }

    /// Shared between execute_query and get_block_hashes: wait out the
    /// server's suggested reset window. Capped at 5 minutes against
    /// pathologically large server values. Escalates the log from trace to
    /// warn after the second consecutive retry so the indexer doesn't go
    /// silent under chronic throttling.
    async fn wait_for_rate_limit_reset(&self, reset_ms: u64, retry: u32, logger: &BoundLogger) {
        let wait_ms = reset_ms.min(300_000);
        let level = if retry >= 2 {
            Level::WARN
        } else {
            Level::TRACE
        };
        logger.log(
            level,
            &format!(
                "HyperSync source is rate-limited - not critical, the indexer will retry in {}s. \
                 For higher limits upgrade your plan at https://envio.dev/app/api-tokens.",
                wait_ms / 1000
            ),
            &json!({ "retry": retry, "waitMs": wait_ms }),
        );
        self.start_rate_limit_timeout(wait_ms);
        self.clock.sleep("rate-limit reset", wait_ms).await;
        self.stop_rate_limit_timeout();
    }

    /// Closes every source's height stream and asks nothing more of them: a
    /// new-block wait still running returns, recruiting no fallback.
    pub(crate) fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.on_stop.notify_waiters();
        for managed in &self.sources {
            managed.feed.shut_down();
            managed.source.stop();
        }
    }

    /// Resolves once the indexer stopped, at once if it already has.
    async fn stopped(&self) {
        let notified = self.on_stop.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if self.stopped.load(Ordering::SeqCst) {
            return;
        }
        notified.await;
    }

    pub(crate) fn on_reorg(&self) {
        for managed in &self.sources {
            managed.source.on_reorg();
        }
    }

    fn track_new_status(&self, inner: &mut Inner, new_status: Status) {
        let elapsed = self.seconds_since(inner.status_start);
        match inner.status {
            Status::Idle => inner.idle_seconds += elapsed,
            Status::WaitingForNewBlock => inner.waiting_for_new_block_seconds += elapsed,
            Status::Querying => inner.querying_seconds += elapsed,
        }
        inner.status_start = self.clock.now_ms();
        inner.status = new_status;
    }

    /// Waits for a block above `known_height` on behalf of fetch state
    /// `state_id`, polling less often while backfilling. `None` when a wait for
    /// this state or a later one is already out, or a later state took the wait
    /// over before it was answered.
    pub(crate) async fn wait_for_new_block_of_state(
        &self,
        known_height: u64,
        state_id: u64,
        is_realtime: bool,
    ) -> Option<u64> {
        let reduced_polling = !is_realtime && known_height > 0;
        {
            let mut inner = self.inner();
            if matches!(inner.waiting_for_new_block_state_id, Some(waiting) if waiting >= state_id)
            {
                return None;
            }
            // Also the case of the prev state before a rollback.
            self.track_new_status(&mut inner, Status::WaitingForNewBlock);
            inner.waiting_for_new_block_state_id = Some(state_id);
        }
        let known_height = self
            .wait_for_new_block(known_height, is_realtime, reduced_polling)
            .await;
        let mut inner = self.inner();
        if inner.waiting_for_new_block_state_id == Some(state_id) {
            self.track_new_status(&mut inner, Status::Idle);
            inner.waiting_for_new_block_state_id = None;
            Some(known_height)
        } else {
            // Don't reset it if we are waiting for another state.
            None
        }
    }

    /// Runs queries already marked in flight when they were admitted, counting
    /// the time as querying.
    pub(crate) async fn run_queries(&self, queries: Vec<impl Future<Output = ()>>) {
        {
            let mut inner = self.inner();
            inner.fetching_partitions_count += count_to_js(queries.len());
            self.track_new_status(&mut inner, Status::Querying);
        }
        join_all(queries.into_iter().map(|executed| async move {
            executed.await;
            let mut inner = self.inner();
            inner.fetching_partitions_count -= 1;
            if inner.fetching_partitions_count == 0 {
                self.track_new_status(&mut inner, Status::Idle);
            }
        }))
        .await;
    }

    /// Answering clears a recovery but not a hold: a held source can still
    /// answer a range below where it stopped, or one sent before it was held,
    /// and neither says it is back near the head. Only its height releases it.
    fn mark_answered(&self, index: usize) {
        let mut inner = self.inner();
        if let Health::Recovering { .. } = inner.states[index].health {
            inner.states[index].health = Health::Working;
        }
    }

    /// A held source stays held: failing a query it was only asked as the
    /// last resort says nothing new about where it is. The time still counts,
    /// so the last resort moves on to another source.
    fn mark_failed(inner: &mut Inner, index: usize, now: f64) {
        let state = &mut inner.states[index];
        match &mut state.health {
            Health::Held { failed_at, .. } => *failed_at = Some(now),
            Health::Working | Health::Recovering { .. } => {
                state.health = Health::Recovering { failed_at: now }
            }
        }
    }

    fn is_working(&self, state: &SourceState, now: f64) -> bool {
        match state.health {
            Health::Working => true,
            Health::Recovering { failed_at } => now - failed_at >= self.timing.recovery_timeout,
            Health::Held { .. } => false,
        }
    }

    /// The head as far as this chain's sources have said.
    fn highest_known_height(&self) -> u64 {
        self.sources
            .iter()
            .map(|managed| managed.feed.known_height())
            .max()
            .unwrap_or(0)
    }

    /// Released once its own height moves and lands within the distance the
    /// chain counts as near the head. Moving at all shows a source that
    /// stopped is following its chain again, but one resyncing from far
    /// behind would only fail the queries at the head it is handed. Polls at
    /// the reduced interval: nothing waits on the source while it is held, and
    /// a source that stopped following its chain can stay stopped for weeks.
    /// Polls behind its height stream too, through every drop and reconnect:
    /// a source that stopped following its chain is exactly the one whose
    /// stream can keep its keep-alives flowing while its heights stop, and
    /// while the fallback answers every wait, nothing else would ever ask it
    /// again.
    fn hold_until_caught_up(&self, index: usize) {
        // A query can fail on a source after another one benched it, and
        // nothing would ever stop the poll of a hold taken then.
        let holds = {
            let inner = self.inner();
            let state = &inner.states[index];
            matches!(state.health, Health::Working | Health::Recovering { .. }) && !state.disabled
        };
        if holds {
            let known_height = self.sources[index].feed.known_height();
            self.hold(index, None, known_height);
        }
    }

    /// Holds the source until its height moves above `above`.
    fn hold(&self, index: usize, failed_at: Option<f64>, above: u64) {
        let generation = {
            let mut inner = self.inner();
            inner.states[index].hold_generation += 1;
            inner.states[index].hold_generation
        };
        let feed = &self.sources[index].feed;
        let me = self.me.clone();
        let waiter = feed.on_height_above(
            above,
            self.timing.reduced_polling_interval,
            true,
            Box::new(move |height, answered| {
                if let Some(manager) = me.upgrade() {
                    manager.on_hold_answered(index, generation, failed_at, height);
                }
                drop(answered);
            }),
        );
        // The feed's height moves on other threads, so it can pass the height
        // read here before the wait registers, and then the wait is answered
        // inside the registration, which may already have started a newer
        // hold. The answer's health stands: holding a spent waiter would bench
        // the source with nothing left to release it. A source disabled
        // meanwhile is not held again, and a waiter not installed stops
        // polling. Two holds can pass `hold_until_caught_up`'s check before
        // either installs, so the newer one replaces the older and stops it,
        // unless it was answered: its waiter is already spent.
        let mut inner = self.inner();
        let state = &mut inner.states[index];
        let stopped = if !state.disabled
            && state.hold_generation == generation
            && state.answered_hold != Some(generation)
        {
            let replaced = std::mem::replace(
                &mut state.health,
                Health::Held {
                    release: waiter,
                    generation,
                    failed_at,
                },
            );
            match replaced {
                Health::Held {
                    release,
                    generation: replaced_generation,
                    ..
                } if state.answered_hold != Some(replaced_generation) => Some(release),
                Health::Held { .. } | Health::Working | Health::Recovering { .. } => None,
            }
        } else {
            Some(waiter)
        };
        drop(inner);
        if let Some(stopped) = stopped {
            stopped.unsubscribe();
        }
    }

    fn on_hold_answered(&self, index: usize, generation: u64, failed_at: Option<f64>, height: u64) {
        let near_head = self.highest_known_height().saturating_sub(height)
            <= HEAD_FETCHING_DISTANCE.unsigned_abs();
        let failed_at = {
            let mut inner = self.inner();
            let state = &mut inner.states[index];
            // A disabled source's hold was taken with it.
            if state.disabled || state.hold_generation != generation {
                return;
            }
            state.answered_hold = Some(generation);
            if near_head {
                // An older hold installed while this one registered is still
                // waiting: stop it, or it polls on with nothing to release.
                let replaced = std::mem::replace(&mut state.health, Health::Working);
                drop(inner);
                if let Health::Held {
                    release,
                    generation: replaced_generation,
                    ..
                } = replaced
                    && replaced_generation != generation
                {
                    release.unsubscribe();
                }
                return;
            }
            // Still held, and still the failure it had: losing it would rank
            // the source first in the last resort as if it had never failed.
            match state.health {
                Health::Held { failed_at, .. } => failed_at,
                Health::Working | Health::Recovering { .. } => failed_at,
            }
        };
        // Above the height just judged, not the feed's current one: a height
        // that arrived since is judged at once instead of waiting for the next.
        self.hold(index, failed_at, height);
    }

    /// Stops the held source's height poll.
    fn take_hold(state: &mut SourceState) -> Option<WaiterHandle> {
        match std::mem::replace(&mut state.health, Health::Working) {
            Health::Held { release, .. } => Some(release),
            other @ (Health::Working | Health::Recovering { .. }) => {
                state.health = other;
                None
            }
        }
    }

    fn disable_source(&self, index: usize) -> bool {
        let release = {
            let mut inner = self.inner();
            if inner.states[index].disabled {
                return false;
            }
            inner.states[index].disabled = true;
            let release = Self::take_hold(&mut inner.states[index]);
            if self.sources[index].source.source_for() == SourceFor::Realtime {
                // Only clear has_realtime if no other non-disabled Realtime
                // sources remain.
                let has_other_realtime = self.sources.iter().enumerate().any(|(other, managed)| {
                    other != index
                        && !inner.states[other].disabled
                        && managed.source.source_for() == SourceFor::Realtime
                });
                inner.has_realtime = has_other_realtime;
            }
            release
        };
        if let Some(release) = release {
            release.unsubscribe();
        }
        self.sources[index].feed.stop();
        true
    }

    /// The source that failed longest ago first, one that never failed before
    /// any.
    fn last_failed_at(state: &SourceState) -> f64 {
        match state.health {
            Health::Working
            | Health::Held {
                failed_at: None, ..
            } => f64::NEG_INFINITY,
            Health::Recovering { failed_at }
            | Health::Held {
                failed_at: Some(failed_at),
                ..
            } => failed_at,
        }
    }

    /// Priority: working primaries > working secondaries > all primaries > all
    /// secondaries. Backfill waits for a primary that isn't working instead:
    /// an outage only delays it, while an RPC takes a request per block and
    /// per transaction to read the same history. A secondary serves it only
    /// where waiting can't help, with no primary left that can.
    fn get_next_sources(
        &self,
        inner: &Inner,
        is_realtime: bool,
        excluded: Option<&HashSet<usize>>,
    ) -> Vec<usize> {
        let now = self.clock.now_ms();
        let mut working_primary = Vec::new();
        let mut all_primary = Vec::new();
        let mut working_secondary = Vec::new();
        let mut all_secondary = Vec::new();
        for (index, state) in inner.states.iter().enumerate() {
            if state.disabled || excluded.is_some_and(|excluded| excluded.contains(&index)) {
                continue;
            }
            let is_working = self.is_working(state, now);
            match get_source_role(
                self.sources[index].source.source_for(),
                is_realtime,
                inner.has_realtime,
            ) {
                Some(SourceRole::Primary) => {
                    all_primary.push(index);
                    if is_working {
                        working_primary.push(index);
                    }
                }
                Some(SourceRole::Secondary) => {
                    all_secondary.push(index);
                    if is_working {
                        working_secondary.push(index);
                    }
                }
                None => {}
            }
        }
        if !working_primary.is_empty() {
            working_primary
        } else if !working_secondary.is_empty() && (is_realtime || all_primary.is_empty()) {
            working_secondary
        } else {
            // Nothing is working: the last resort, the source that failed
            // longest ago first. A failing or held secondary is still better
            // than no source at all once every primary is benched.
            let mut last_resort = if all_primary.is_empty() {
                all_secondary
            } else {
                all_primary
            };
            // Stable, as `Array.sort` is.
            last_resort.sort_by(|a, b| {
                Self::last_failed_at(&inner.states[*a])
                    .total_cmp(&Self::last_failed_at(&inner.states[*b]))
            });
            last_resort
        }
    }

    /// Single source selection from get_next_sources. Stays on the active
    /// source while it is working. In the last resort nothing is, and staying
    /// would retry the same source for as long as it keeps failing while
    /// another one might answer.
    fn get_next_source(
        &self,
        inner: &Inner,
        is_realtime: bool,
        excluded: Option<&HashSet<usize>>,
    ) -> Option<usize> {
        let sources = self.get_next_sources(inner, is_realtime, excluded);
        let now = self.clock.now_ms();
        sources
            .iter()
            .copied()
            .find(|index| {
                *index == inner.active_source && self.is_working(&inner.states[*index], now)
            })
            .or_else(|| sources.first().copied())
    }

    async fn sleep_backoff(&self, millis: u64) {
        self.clock.sleep("retry backoff", millis).await;
    }

    /// Back off before retrying the same request, failing the source over
    /// first when another one can actually take over. Marking it failed only
    /// demotes this source in the selection order: with no working
    /// alternative the next attempt lands right back here, so
    /// `min_backoff_millis` is what keeps a retry loop that never changes
    /// source from spinning at full speed.
    async fn backoff_before_retry(
        &self,
        index: usize,
        retry: u32,
        is_realtime: bool,
        backoff_millis: u64,
        min_backoff_millis: u64,
        failover_after_retries: u32,
        excluded: Option<&HashSet<usize>>,
    ) {
        // Give the source a few attempts before demoting it, then re-try a
        // failover every second attempt.
        let switched_to_working_source = if retry >= failover_after_retries
            && (retry - failover_after_retries).is_multiple_of(2)
        {
            let now = self.clock.now_ms();
            let mut inner = self.inner();
            Self::mark_failed(&mut inner, index, now);
            match self.get_next_source(&inner, is_realtime, excluded) {
                Some(next) => self.is_working(&inner.states[next], now),
                None => false,
            }
        } else {
            false
        };
        if switched_to_working_source {
            // The next attempt goes to a different source, which is progress
            // on its own: only pace it when the caller asked for a floor.
            if min_backoff_millis > 0 {
                self.sleep_backoff(min_backoff_millis).await;
            }
        } else {
            self.sleep_backoff(
                backoff_millis
                    .max(min_backoff_millis)
                    .min(MAX_RETRY_BACKOFF_MILLIS),
            )
            .await;
        }
    }

    /// The queried block hasn't reached the backend instance that served the
    /// request. Expected around the head of a load-balanced backend, so early
    /// attempts stay quiet and short; a source that stays behind fails over
    /// like any other. Shared by getItems and getBlockHashes.
    async fn retry_behind_head(
        &self,
        index: usize,
        retry: u32,
        is_realtime: bool,
        logger: &BoundLogger,
        block_number: u32,
        excluded: Option<&HashSet<usize>>,
    ) {
        let backoff_millis = behind_head_backoff_millis(retry);
        let source = self.name(index);
        // The condition is routine and resolves without the user doing
        // anything, so the wording says so; the error object would only add
        // internals.
        let (level, msg) = if retry < BEHIND_HEAD_FAILOVER_RETRIES {
            (
                Level::TRACE,
                format!(
                    "{source} hasn't reached block {block_number} on all of its servers yet. \
                     This is normal near the latest block and resolves by itself - retrying shortly."
                ),
            )
        } else {
            (
                Level::WARN,
                format!(
                    "{source} is still catching up to block {block_number}. This is a delay on \
                     the provider's side; indexing will continue automatically."
                ),
            )
        };
        logger.log(
            level,
            &msg,
            &json!({ "retry": retry, "backOffMilliseconds": backoff_millis }),
        );
        if retry >= BEHIND_HEAD_FAILOVER_RETRIES {
            self.hold_until_caught_up(index);
        }
        self.backoff_before_retry(
            index,
            retry,
            is_realtime,
            backoff_millis,
            MIN_RECOVERABLE_BACKOFF_MILLIS,
            BEHIND_HEAD_FAILOVER_RETRIES,
            excluded,
        )
        .await;
    }

    /// The response contradicted itself (the same block twice with different
    /// hashes, or a requested hash missing). It may be a reorg mid-request, so
    /// refetch before concluding anything about the chain.
    async fn retry_inconsistent_response(
        &self,
        index: usize,
        retry: u32,
        is_realtime: bool,
        logger: &BoundLogger,
        inconsistency: &Inconsistency,
        excluded: Option<&HashSet<usize>>,
    ) {
        let backoff_millis = retry_backoff_millis(retry);
        let msg = format!(
            "Received a partial indicator of a possible reorg from the {} source while fetching {}. \
             Retrying the request to better identify whether a reorg happened.",
            self.name(index),
            inconsistency.method
        );
        let (level, msg) = stalled_log(
            retry,
            2,
            msg,
            " It has disagreed with itself on every attempt for several minutes now, so this \
             chain has stopped making progress - the endpoint is likely serving blocks and logs \
             from nodes on different chains.",
        );
        logger.log(
            level,
            &msg,
            &json!({
                "method": inconsistency.method,
                "retry": retry,
                "backOffMilliseconds": backoff_millis,
                "err": inconsistency.to_json(),
            }),
        );
        // Before the backoff, not after: local state may point at an orphaned
        // chain, and a sibling query on this source would keep reading it for
        // as long as the wait lasts.
        self.sources[index].source.on_reorg();
        self.backoff_before_retry(
            index,
            retry,
            is_realtime,
            backoff_millis,
            MIN_RECOVERABLE_BACKOFF_MILLIS,
            2,
            excluded,
        )
        .await;
    }

    /// The source could not serve the page and reported nothing that changes
    /// the query, so the only move left is to wait and let the schedule try
    /// another source. Escalates once the retries have outlasted every
    /// failover.
    async fn retry_failed_page(
        &self,
        index: usize,
        retry: u32,
        is_realtime: bool,
        logger: &BoundLogger,
        msg: String,
        backoff_millis: u64,
        min_backoff_millis: u64,
        cause: Option<&str>,
        excluded: Option<&HashSet<usize>>,
    ) {
        const WARN_AFTER_RETRIES: u32 = 4;
        let (level, mut msg) = stalled_log(
            retry,
            WARN_AFTER_RETRIES,
            msg,
            " No source available to this chain has served this query on any attempt since, so \
             indexing has stopped making progress.",
        );
        // Not for a fallback that took a query no main source can serve.
        if retry >= WARN_AFTER_RETRIES
            && self.sources[index].source.source_for() == SourceFor::Sync
            && self.is_fallback_unused(&self.inner(), is_realtime)
        {
            msg += &format!(
                " Historical sync waits for {} and continues once it answers. The RPC fallback is \
                 only used after every chain has caught up; to read an EVM chain's history from \
                 the RPC now, set its `for` to `sync` in config.yaml.",
                self.name(index)
            );
        }
        logger.log(
            level,
            &msg,
            &without_nulls(json!({
                "backOffMilliseconds": backoff_millis,
                "retry": retry,
                "err": cause.map(cause_error),
            })),
        );
        self.backoff_before_retry(
            index,
            retry,
            is_realtime,
            backoff_millis,
            min_backoff_millis,
            2,
            excluded,
        )
        .await;
    }

    /// Resolves at the first height above `known_height` that any eligible
    /// source reports. A waiter is registered per source and the first one to
    /// fire wins, cancelling the rest.
    pub(crate) async fn wait_for_new_block(
        &self,
        known_height: u64,
        is_realtime: bool,
        reduced_polling: bool,
    ) -> u64 {
        let logger = self
            .logger
            .with_fields(&json!({ "knownHeight": known_height }));
        let main_sources = {
            let mut inner = self.inner();
            if !inner.waiting_logged {
                logger.log(
                    Level::TRACE,
                    &if reduced_polling {
                        format!(
                            "Waiting for new blocks with reduced polling ({}s) until the indexer \
                             enters realtime mode.",
                            self.timing.reduced_polling_interval / 1000
                        )
                    } else {
                        "Initiating check for new blocks.".to_string()
                    },
                    &json!({}),
                );
                inner.waiting_logged = true;
            }
            self.get_next_sources(&inner, is_realtime, None)
        };

        // Use a much longer stall timeout when reduced polling is active, so
        // a chain deliberately asking rarely doesn't report itself stalled
        // between polls.
        let stall_timeout = if reduced_polling {
            self.timing.reduced_polling_interval * 2
        } else if is_realtime {
            self.timing.new_block_stall_timeout_realtime
        } else {
            self.timing.new_block_stall_timeout
        };

        let (answer, mut answered) = oneshot::channel();
        let wait = Arc::new(Wait {
            manager: self.me.clone(),
            known_height,
            is_realtime,
            logger,
            main_sources: main_sources.clone(),
            settled: AtomicBool::new(false),
            stalled: AtomicBool::new(false),
            warned: AtomicBool::new(false),
            started: self.clock.now_ms(),
            watched: Mutex::new(Vec::new()),
            answer: Mutex::new(Some(answer)),
        });

        for index in &main_sources {
            wait.watch(self, *index, is_realtime, reduced_polling);
        }

        if !wait.settled.load(Ordering::SeqCst) {
            // Neither spread nor re-armed while a check is out. A check is one
            // height request per source, lighter than the query every indexer
            // on the chain sends the moment a block arrives, so checking all
            // at once costs a provider nothing. And on a chain whose slots are
            // shorter than the window, a fixed time after the last block falls
            // between blocks, where a random time can land in the moment a
            // fallback has seen a block that the main stream is about to push.
            // On its own timer, so a check that hangs until its timeout
            // doesn't hold it back.
            let warning = self.warn_without_fallback(&wait, stall_timeout);
            tokio::pin!(warning);
            loop {
                let check = self.clock.sleep("stall check", stall_timeout);
                tokio::select! {
                    biased;
                    height = &mut answered => return height.unwrap_or(known_height),
                    () = self.stopped() => return known_height,
                    () = &mut warning => {}
                    () = check => {}
                }
                if wait.settled.load(Ordering::SeqCst) {
                    break;
                }
                let checked = self.on_stall(&wait, reduced_polling);
                tokio::select! {
                    biased;
                    height = &mut answered => return height.unwrap_or(known_height),
                    () = self.stopped() => return known_height,
                    () = &mut warning => {}
                    _ = checked => {}
                }
            }
        }
        answered.await.unwrap_or(known_height)
    }

    /// Whether the chain has a fallback that backfill leaves alone, waiting
    /// for a main source instead.
    fn is_fallback_unused(&self, inner: &Inner, is_realtime: bool) -> bool {
        let has_role = |wanted: SourceRole| {
            self.sources
                .iter()
                .zip(&inner.states)
                .any(|(managed, state)| {
                    !state.disabled
                        && get_source_role(
                            managed.source.source_for(),
                            is_realtime,
                            inner.has_realtime,
                        ) == Some(wanted)
                })
        };
        !is_realtime && has_role(SourceRole::Primary) && has_role(SourceRole::Secondary)
    }

    /// Non-disabled sources not in the main ones with a valid role, even ones
    /// failing or held. None for a backfill that has a height: realtime starts
    /// once every chain is at its head, so a head only the fallback has seen
    /// would hold the run in the backfill that doesn't query the fallback.
    fn fallback_sources(&self, wait: &Wait) -> Vec<usize> {
        let inner = self.inner();
        if wait.known_height > 0 && self.is_fallback_unused(&inner, wait.is_realtime) {
            return Vec::new();
        }
        (0..self.sources.len())
            .filter(|index| {
                !inner.states[*index].disabled
                    && !wait.main_sources.contains(index)
                    && get_source_role(
                        self.sources[*index].source.source_for(),
                        wait.is_realtime,
                        inner.has_realtime,
                    )
                    .is_some()
            })
            .collect()
    }

    /// Warns once the wait has been quiet for the longer window, if there is
    /// no fallback, then never finishes. With nothing to compare against, a
    /// quiet chain and a stalled source look the same, and there is nothing to
    /// switch to: the window only decides when an operator hears about it, so
    /// it is the longer one. A chain with a fallback in use arms no timer.
    async fn warn_without_fallback(&self, wait: &Wait, stall_timeout: u64) {
        if self.fallback_sources(wait).is_empty() {
            let warn_after = stall_timeout.max(self.timing.new_block_stall_timeout);
            self.clock.sleep("no fallback warning", warn_after).await;
            if self.fallback_sources(wait).is_empty() && !wait.settled.load(Ordering::SeqCst) {
                wait.warned.store(true, Ordering::SeqCst);
                let advice = if self.is_fallback_unused(&self.inner(), wait.is_realtime) {
                    "The RPC fallback is only used after every chain has caught up."
                } else {
                    "To also check a second data source, add a fallback RPC: \
                     https://docs.envio.dev/docs/HyperIndex/rpc-sync"
                };
                wait.logger.log(
                    Level::WARN,
                    &format!(
                        "No new block for a while. This can be normal on a quiet chain, and \
                         indexing continues with the next block. {advice}"
                    ),
                    &json!({ "waitedSeconds": wait.waited_seconds(&*self.clock) }),
                );
            }
        }
        std::future::pending::<()>().await;
    }

    /// Asks each fallback, and each main source that relies on its stream, for
    /// its height once, and answers when they all have. The window is a guess
    /// at how long a chain can stay quiet, and a 12s chain skipping a slot
    /// outlasts any window short enough to catch a real stall: only a source
    /// that has seen a newer block tells the two apart. Nothing polls between
    /// checks: a fallback recruited to poll would see the next block before the
    /// main stream pushes it, and read as the main source falling behind.
    fn on_stall(&self, wait: &Arc<Wait>, reduced_polling: bool) -> oneshot::Receiver<()> {
        // The sources already watching slow down from their next poll.
        if !wait.stalled.swap(true, Ordering::SeqCst) && !reduced_polling {
            for waiter in wait.watched() {
                waiter.set_interval(self.timing.stalled_polling_interval);
            }
        }

        let fallback_sources = self.fallback_sources(wait);

        // A main source being polled is asked anyway; only one that relies on
        // its stream needs asking.
        let main_checked: Vec<usize> = wait
            .main_sources
            .iter()
            .copied()
            .filter(|index| self.sources[*index].feed.relies_on_stream())
            .collect();
        let (done, checked) = oneshot::channel();
        let round = Arc::new(StallCheck {
            wait: wait.clone(),
            reduced_polling,
            remaining: AtomicUsize::new(main_checked.len() + fallback_sources.len()),
            done: Mutex::new(Some(done)),
        });
        if main_checked.is_empty() && fallback_sources.is_empty() {
            round.finish();
        }
        for (index, is_fallback) in main_checked
            .iter()
            .map(|index| (*index, false))
            .chain(fallback_sources.iter().map(|index| (*index, true)))
        {
            let round = round.clone();
            self.sources[index].feed.check_height(
                self.timing.height_poll_timeout,
                Box::new(move |height| round.answer(index, is_fallback, height)),
            );
        }
        checked
    }

    /// A page for the query, from the best source that answers it. `None`
    /// when the query went stale while it waited out a backoff. `items_query`
    /// builds the request for an end block, which a narrowed range changes.
    /// `known_height` is the chain's, for a response that reports none.
    pub(crate) async fn execute_query(
        &self,
        from_block: u64,
        to_block: Option<u64>,
        partition_id: PartitionId,
        addresses: &AddressSet,
        items_query: impl Fn(Option<u64>, u32) -> ItemsQuery,
        known_height: u64,
        is_realtime: bool,
        is_stale: impl Fn() -> bool,
    ) -> Result<Option<BlockRangeFetchResponse>, Fatal> {
        // Sources where the query is impossible, excluded for the duration of
        // this query.
        let mut excluded: Option<HashSet<usize>> = None;
        let mut to_block = to_block;
        let mut retry: u32 = 0;
        let address_count = addresses.size();

        // A rollback or a stop while the query waited out a backoff leaves
        // nobody to take its response, so further attempts would only load
        // the source.
        while !is_stale() {
            // Select the best source at the start of every iteration.
            let index = {
                let mut inner = self.inner();
                let Some(index) = self.get_next_source(&inner, is_realtime, excluded.as_ref())
                else {
                    // Read when the manager actually runs out of sources, not
                    // on the way in: the reason is recorded by the failure that
                    // disabled the last one.
                    let message = match &inner.disable_reason {
                        Some(reason) => format!(
                            "The indexer doesn't have data-sources which can continue fetching. \
                             The last one was disabled because {reason}"
                        ),
                        None => "The indexer doesn't have data-sources which can continue \
                                 fetching. Please, check the error logs or reach out to the Envio \
                                 team."
                            .to_string(),
                    };
                    drop(inner);
                    return Err(self.fatal(&self.logger, message, None));
                };
                if index != inner.queried_source {
                    self.logger.log(
                        Level::INFO,
                        "Switching data-source",
                        &json!({
                            "source": self.name(index),
                            "previousSource": self.name(inner.queried_source),
                            "fromBlock": from_block,
                        }),
                    );
                }
                inner.active_source = index;
                inner.queried_source = index;
                index
            };
            let source = self.sources[index].source.clone();

            let logger = self.logger.with_fields(&without_nulls(json!({
                "logType": "Block Range Query",
                "partitionId": partition_id,
                "source": source.name(),
                "fromBlock": from_block,
                "toBlock": to_block,
                "addresses": address_count,
                "retry": retry,
            })));

            let started_at = Instant::now();
            let answer = match source
                .get_items(items_query(to_block, retry), addresses.clone())
                .await
            {
                Ok(answer) => answer,
                Err(bug) => {
                    return Err(self.fatal(
                        &logger,
                        "Failed to fetch block Range".to_string(),
                        Some(bug),
                    ));
                }
            };
            let (result, request_stats) = match answer {
                ItemsAnswer::Fetched {
                    page,
                    latest_fetched_block_number,
                    known_height,
                    request_stats,
                } => (
                    Ok((page, latest_fetched_block_number, known_height)),
                    request_stats,
                ),
                ItemsAnswer::Failed {
                    failure,
                    request_stats,
                } => (Err(failure), request_stats),
            };
            record_stats_into(
                &mut self.inner().states[index].request_stats,
                &request_stats,
            );
            match result {
                Ok((page, latest_fetched_block_number, reported_height)) => {
                    match validate_response_page("getItems", &page, &[]) {
                        Some(inconsistency) => {
                            self.retry_inconsistent_response(
                                index,
                                retry,
                                is_realtime,
                                &logger,
                                &inconsistency,
                                excluded.as_ref(),
                            )
                            .await;
                            retry += 1;
                        }
                        None => {
                            self.mark_answered(index);
                            // A height reported with the page is fresh for
                            // exactly this source, so during a long backfill
                            // (when nothing is waiting on the feed) it keeps
                            // the per-source envio_source_known_height
                            // current, and if a wait is in flight, a height
                            // learned this way can settle it.
                            if let Some(height) = reported_height {
                                self.sources[index]
                                    .feed
                                    .record_height_observed(u64::from(height));
                            }
                            return Ok(Some(BlockRangeFetchResponse {
                                page,
                                latest_fetched_block_number: u64::from(latest_fetched_block_number),
                                known_height: reported_height.map_or(known_height, u64::from),
                                total_time_elapsed: started_at.elapsed().as_secs_f64(),
                            }));
                        }
                    }
                }
                Err(SourceFailure::RateLimited { reset_ms }) => {
                    self.wait_for_rate_limit_reset(u64::from(reset_ms), retry, &logger)
                        .await;
                    retry += 1;
                }
                Err(SourceFailure::BehindHead { block_number }) => {
                    self.retry_behind_head(
                        index,
                        retry,
                        is_realtime,
                        &logger,
                        block_number,
                        excluded.as_ref(),
                    )
                    .await;
                    retry += 1;
                }
                Err(SourceFailure::Unusable {
                    message,
                    block_number,
                }) => {
                    // Several partitions can fail on the same source at once;
                    // only the one that disables it reports why.
                    if self.disable_source(index) {
                        self.inner().disable_reason = Some(message.clone());
                        logger.log(
                            Level::ERROR,
                            &message,
                            &without_nulls(json!({ "blockNumber": block_number })),
                        );
                    }
                    retry = 0;
                }
                // A suggestion that doesn't narrow the range asks for the
                // query that just failed. Retrying it unchanged and without a
                // wait makes no progress and never counts against the source,
                // so pace it like any other failure and let the schedule move
                // on to one that can answer.
                Err(SourceFailure::NarrowRange {
                    to_block: suggested,
                    attempted_to_block,
                }) if suggested >= attempted_to_block => {
                    self.retry_failed_page(
                        index,
                        retry,
                        is_realtime,
                        &logger,
                        format!(
                            "The {} source rejected the block range and suggested #{suggested}, \
                             which is no narrower than the #{attempted_to_block} it just refused.",
                            source.name()
                        ),
                        retry_backoff_millis(retry),
                        MIN_RECOVERABLE_BACKOFF_MILLIS,
                        None,
                        excluded.as_ref(),
                    )
                    .await;
                    retry += 1;
                }
                Err(SourceFailure::NarrowRange {
                    to_block: suggested,
                    attempted_to_block,
                }) => {
                    logger.log(
                        Level::TRACE,
                        "Failed getting data for the block range. Immediately retrying with the \
                         suggested block range from response.",
                        &json!({ "toBlock": attempted_to_block, "suggestedToBlock": suggested }),
                    );
                    to_block = Some(u64::from(suggested));
                    // The next attempt asks a strictly smaller question, so it
                    // starts a fresh schedule rather than continuing this one.
                    retry = 0;
                }
                Err(SourceFailure::WrongSourceForQuery { message }) => {
                    // Not marked failed: the source isn't broken, the query
                    // just can't work on it.
                    excluded.get_or_insert_with(HashSet::new).insert(index);
                    logger.log(
                        Level::WARN,
                        &format!("{message} - Attempting another source"),
                        &json!({}),
                    );
                    retry = 0;
                }
                Err(SourceFailure::Backoff {
                    message,
                    backoff_millis,
                    cause,
                }) => {
                    self.retry_failed_page(
                        index,
                        retry,
                        is_realtime,
                        &logger,
                        message,
                        backoff_millis.map_or_else(|| retry_backoff_millis(retry), u64::from),
                        0,
                        cause.as_deref(),
                        excluded.as_ref(),
                    )
                    .await;
                    retry += 1;
                }
            }
        }
        Ok(None)
    }

    pub(crate) async fn get_block_hashes(
        &self,
        block_numbers: &[u32],
        is_realtime: bool,
    ) -> Result<Page, Fatal> {
        let mut retry: u32 = 0;
        let cannot_read_hashes: HashSet<usize> = self
            .sources
            .iter()
            .enumerate()
            .filter(|(_, managed)| !managed.source.can_read_block_hashes())
            .map(|(index, _)| index)
            .collect();
        let required: Vec<i64> = block_numbers.iter().copied().map(i64::from).collect();

        loop {
            // A stop leaves no rollback to take the hashes, so a retry would
            // only load the source.
            if self.stopped.load(Ordering::SeqCst) {
                return Err(self.fatal(&self.logger, "The indexer stopped".to_string(), None));
            }
            let index = {
                let mut inner = self.inner();
                let Some(index) =
                    self.get_next_source(&inner, is_realtime, Some(&cannot_read_hashes))
                else {
                    drop(inner);
                    return Err(self.fatal(
                        &self.logger,
                        "No data-sources available for fetching block hashes.".to_string(),
                        None,
                    ));
                };
                inner.active_source = index;
                index
            };
            let source = self.sources[index].source.clone();
            let logger = self.logger.with_fields(&json!({
                "logType": "Block Hash Query",
                "source": source.name(),
                "retry": retry,
            }));

            let answer = match source.get_block_hashes(block_numbers.to_vec()).await {
                Ok(answer) => answer,
                Err(bug) => {
                    return Err(self.fatal(
                        &logger,
                        "Failed to fetch block hashes".to_string(),
                        Some(bug),
                    ));
                }
            };
            let (result, request_stats) = match answer {
                BlockHashesAnswer::Hashes {
                    page,
                    request_stats,
                } => (Ok(page), request_stats),
                BlockHashesAnswer::Failed {
                    failure,
                    request_stats,
                } => (Err(failure), request_stats),
            };
            record_stats_into(
                &mut self.inner().states[index].request_stats,
                &request_stats,
            );
            match result {
                Ok(page) => match validate_response_page("getBlockHashes", &page, &required) {
                    Some(inconsistency) => {
                        self.retry_inconsistent_response(
                            index,
                            retry,
                            is_realtime,
                            &logger,
                            &inconsistency,
                            None,
                        )
                        .await;
                        retry += 1;
                    }
                    None => {
                        self.mark_answered(index);
                        return Ok(page);
                    }
                },
                Err(SourceFailure::RateLimited { reset_ms }) => {
                    self.wait_for_rate_limit_reset(u64::from(reset_ms), retry, &logger)
                        .await;
                    retry += 1;
                }
                Err(SourceFailure::BehindHead { block_number }) => {
                    self.retry_behind_head(index, retry, is_realtime, &logger, block_number, None)
                        .await;
                    retry += 1;
                }
                Err(failure) => {
                    let backoff_millis = retry_backoff_millis(retry);
                    let level = if retry >= 4 {
                        Level::WARN
                    } else {
                        Level::TRACE
                    };
                    logger.log(
                        level,
                        "Failed to fetch block hashes. Retrying.",
                        &json!({
                            "retry": retry,
                            "backOffMilliseconds": backoff_millis,
                            "failure": failure_json(&failure),
                        }),
                    );
                    self.backoff_before_retry(
                        index,
                        retry,
                        is_realtime,
                        backoff_millis,
                        MIN_RECOVERABLE_BACKOFF_MILLIS,
                        2,
                        None,
                    )
                    .await;
                    retry += 1;
                }
            }
        }
    }

    /// Logs a failure nothing can retry at error level, as
    /// `ErrorHandling.mkLogAndRaise` did, and hands it to the caller to stop
    /// the indexer on.
    fn fatal(&self, logger: &BoundLogger, message: String, cause: Option<String>) -> Fatal {
        // A stop ends a JavaScript source's calls unanswered, which fails the
        // calls in flight. The run is over and drops the failure unreported.
        if !self.stopped.load(Ordering::SeqCst) {
            let err = cause.as_deref().map_or(Value::Null, cause_error);
            logger.log(Level::ERROR, &message, &json!({ "err": err }));
        }
        Fatal { message, cause }
    }
}

/// One round of a stalled wait asking every source for its height. The first
/// fallback above the wait answers it: a single one proves the chain moved on,
/// and waiting for the rest would let one that hangs hold the wait for the
/// whole request timeout. Only a quiet chain takes every answer to tell. The
/// next round waits for all of them too, so a hanging source is never asked
/// again while it still owes an answer.
struct StallCheck {
    wait: Arc<Wait>,
    reduced_polling: bool,
    remaining: AtomicUsize,
    done: Mutex<Option<oneshot::Sender<()>>>,
}

impl StallCheck {
    fn answer(&self, index: usize, is_fallback: bool, height: Option<u64>) {
        let manager = self.wait.manager.upgrade();
        if let Some(manager) = &manager
            && is_fallback
            && height.is_some_and(|height| height > self.wait.known_height)
        {
            // Recruited to poll, not to stream: see `Wait::watch`. Its feed
            // has the height already, so this answers the wait.
            self.wait.watch(manager, index, false, self.reduced_polling);
        }
        if self.remaining.fetch_sub(1, Ordering::SeqCst) == 1 {
            // Only in realtime has every chain caught up.
            if let Some(manager) = &manager
                && self.wait.is_realtime
                && !self.wait.settled.load(Ordering::SeqCst)
            {
                self.wait.logger.log(
                    Level::DEBUG,
                    "No new blocks for a while, which can be normal on a quiet chain. The indexer \
                     is synced and continues as soon as one arrives.",
                    &json!({ "waitedSeconds": self.wait.waited_seconds(&*manager.clock) }),
                );
            }
            self.finish();
        }
    }

    fn finish(&self) {
        let done = self.done.lock().take();
        if let Some(done) = done {
            let _ = done.send(());
        }
    }
}

/// One wait for a new block: the waiters it holds on its sources, and the
/// answer it owes.
struct Wait {
    manager: Weak<SourceManager>,
    known_height: u64,
    is_realtime: bool,
    logger: BoundLogger,
    main_sources: Vec<usize>,
    settled: AtomicBool,
    /// Whether this wait has already run out its stall window. It changes the
    /// cadence the sources poll at, and makes a fallback that answers it a
    /// verdict on the main sources.
    stalled: AtomicBool,
    /// Whether this wait warned an operator, so the line that closes it is
    /// one they see too.
    warned: AtomicBool,
    started: f64,
    /// Every waiter this wait holds, on primaries and on any fallback
    /// recruited later, so a stall reaches all of them.
    watched: Mutex<Vec<WaiterHandle>>,
    answer: Mutex<Option<oneshot::Sender<u64>>>,
}

impl Wait {
    fn waited_seconds(&self, clock: &dyn Clock) -> u64 {
        Duration::from_secs_f64((clock.now_ms() - self.started).max(0.) / 1000.).as_secs()
    }

    /// A copy of the waiters, to act on with the lock released: acting on one
    /// can answer the wait, and settling takes the lock.
    fn watched(&self) -> Vec<WaiterHandle> {
        self.watched.lock().clone()
    }

    /// Registering can answer the wait on the spot, from a height the source
    /// already knew, so a source is only watched while the wait is still
    /// open. A waiter that answered as it registered is spent, and the
    /// cleanup that ran inside it leaves nothing for it to hold.
    fn watch(
        self: &Arc<Self>,
        manager: &SourceManager,
        index: usize,
        with_stream: bool,
        reduced_polling: bool,
    ) {
        if self.settled.load(Ordering::SeqCst) {
            return;
        }
        let feed = &manager.sources[index].feed;
        if with_stream {
            // Lazy and explicit: a source that can push heights subscribes
            // when a realtime wait starts wanting them, and not before. A
            // stream outlives the wait that asked for it and nothing takes it
            // back off, so only the sources this wait was built on ask for
            // one: a source recruited because another stalled is here to poll,
            // and would otherwise hold a connection open for the life of the
            // process on the strength of one stall.
            feed.enable_stream();
        }
        let interval_millis = if reduced_polling {
            manager.timing.reduced_polling_interval
        } else if self.stalled.load(Ordering::SeqCst) {
            manager.timing.stalled_polling_interval
        } else {
            feed.polling_interval_millis()
        };
        let wait = self.clone();
        let waiter = feed.on_height_above(
            self.known_height,
            interval_millis,
            false,
            Box::new(move |height, answered| {
                wait.settle(index, height);
                drop(answered);
            }),
        );
        // Checked under the lock settling drains: a waiter pushed after the
        // drain would poll on for a wait that already returned.
        let mut watched = self.watched.lock();
        if self.settled.load(Ordering::SeqCst) {
            drop(watched);
            waiter.unsubscribe();
        } else {
            watched.push(waiter);
        }
    }

    fn settle(&self, answered_index: usize, height: u64) {
        if self.settled.swap(true, Ordering::SeqCst) {
            return;
        }
        // Before anything else: the sources still watching have no reason to
        // keep polling for a height this wait already has. Safe to repeat:
        // unsubscribing twice removes a waiter that is already gone.
        let watched = std::mem::take(&mut *self.watched.lock());
        for waiter in watched {
            waiter.unsubscribe();
        }
        let Some(manager) = self.manager.upgrade() else {
            return;
        };
        let stalled = self.stalled.load(Ordering::SeqCst);

        // A source recruited because the wait stalled answered it, so the
        // sources the wait was built on heard nothing for a whole window while
        // the chain moved on. One that ends more than a block behind has
        // stopped following its chain: a single block is too little to tell
        // that from a block it hasn't polled yet, and a source with no height
        // has told us nothing either way. A main source still answering its own
        // check is judged by the height its feed has; if the check then finds
        // it ahead, the hold taken here is released by the hold's own first
        // poll.
        if stalled && !self.main_sources.contains(&answered_index) {
            let furthest = self
                .main_sources
                .iter()
                .map(|index| (*index, manager.sources[*index].feed.known_height()))
                .max_by_key(|(_, height)| *height);
            if let Some((source, source_height)) = furthest
                && height.saturating_sub(source_height) > 1
            {
                let msg = if manager.is_fallback_unused(&manager.inner(), self.is_realtime) {
                    "The primary data source hasn't reported the latest block for a while, so it \
                     was read from the RPC fallback. Historical sync starts once the primary \
                     source answers."
                } else {
                    "The primary data source has had no new blocks for a while, but the fallback \
                     has newer ones. Indexing continues with the help of the fallback until the \
                     primary source catches up."
                };
                self.logger.log(
                    Level::INFO,
                    msg,
                    &without_nulls(json!({
                        "source": manager.name(source),
                        "sourceHeight": (source_height > 0).then_some(source_height),
                        "fallback": manager.name(answered_index),
                        "fallbackHeight": height,
                        "waitedSeconds": self.waited_seconds(&*manager.clock),
                    })),
                );
            }
            for index in &self.main_sources {
                let own_height = manager.sources[*index].feed.known_height();
                if own_height > 0 && height.saturating_sub(own_height) > 1 {
                    manager.hold_until_caught_up(*index);
                }
            }
        }
        {
            let mut inner = manager.inner();
            inner.active_source = answered_index;
            inner.waiting_logged = false;
        }
        self.logger.log(
            if self.warned.load(Ordering::SeqCst) {
                Level::INFO
            } else {
                Level::TRACE
            },
            "New blocks successfully found.",
            &json!({ "source": manager.name(answered_index), "newBlockHeight": height }),
        );
        let answer = self.answer.lock().take();
        if let Some(answer) = answer {
            let _ = answer.send(height);
        }
    }
}
