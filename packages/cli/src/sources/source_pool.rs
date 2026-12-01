//! Which of a chain's sources takes the next request: each source's role in
//! the current mode and whether it is working, recovering from a failure, held
//! until it catches up with its chain, or disabled for good.

use std::sync::{Arc, Mutex, MutexGuard};

use napi_derive::napi;
use serde_json::{json, Map, Value};

use super::{failure::SourceFailure, source::SourceFor};

const MAX_RETRY_BACKOFF_MILLIS: u32 = 60_000;

/// Floor for the retries driven by a condition the source reported itself
/// (behind the head, inconsistent response). Unlike a caller-supplied backoff
/// of 0, these must never busy-loop when there is no other source to move to.
const MIN_RECOVERABLE_BACKOFF_MILLIS: u32 = 50;

const FAILOVER_AFTER_RETRIES: u32 = 2;

/// A replica behind its siblings usually catches up within seconds, and
/// failing over demotes an otherwise healthy source for the whole recovery
/// timeout. So the source keeps the query for about 10s (100ms doubling,
/// capped at 1s per attempt) before a failover is tried. Past that window the
/// source is behind for real, and with nowhere to fail over to it is polled
/// less and less often, doubling from 1s up to the shared cap.
const BEHIND_HEAD_FAILOVER_RETRIES: u32 = 12;

/// A query that has failed this many times running has outlived every failover
/// the schedule can offer: it has rotated through the chain's sources several
/// times over and none of them answered. Whatever the reported cause, the
/// chain is no longer making progress and the operator has to hear about it.
const STALL_RETRIES: u32 = 13;

/// Protects against pathologically large server values.
const MAX_RATE_LIMIT_WAIT_MILLIS: u32 = 300_000;

fn exp_backoff(base: u32, exp: u32, max_millis: u32) -> u32 {
    let millis = u64::from(base) << exp.min(20);
    millis.min(u64::from(max_millis)) as u32
}

/// One schedule for every retry of the same request, whatever made it fail.
fn retry_backoff_millis(retry: u32) -> u32 {
    exp_backoff(100, retry, MAX_RETRY_BACKOFF_MILLIS)
}

fn behind_head_backoff_millis(retry: u32) -> u32 {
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

/// Which level a retry is reported at, and what it says once the retries have
/// outlasted the rotation.
fn stalled_log(
    retry: u32,
    warn_after: u32,
    message: String,
    stalled: &str,
) -> (&'static str, String) {
    if retry >= STALL_RETRIES {
        ("error", message + stalled)
    } else if retry >= warn_after {
        ("warn", message)
    } else {
        ("trace", message)
    }
}

/// The runtime shape of the ReScript `Source.failure`, for the log.
fn failure_json(failure: &SourceFailure) -> Value {
    let mut fields = Map::new();
    let mut put = |key: &str, value: Value| {
        fields.insert(key.to_string(), value);
    };
    match failure {
        SourceFailure::RateLimited { reset_ms } => {
            put("kind", json!("RateLimited"));
            put("resetMs", json!(reset_ms));
        }
        SourceFailure::BehindHead { block_number } => {
            put("kind", json!("BehindHead"));
            put("blockNumber", json!(block_number));
        }
        SourceFailure::NarrowRange {
            to_block,
            attempted_to_block,
        } => {
            put("kind", json!("NarrowRange"));
            put("toBlock", json!(to_block));
            put("attemptedToBlock", json!(attempted_to_block));
        }
        SourceFailure::Backoff {
            message,
            backoff_millis,
            cause,
        } => {
            put("kind", json!("Backoff"));
            put("message", json!(message));
            if let Some(backoff_millis) = backoff_millis {
                put("backoffMillis", json!(backoff_millis));
            }
            if let Some(cause) = cause {
                put("cause", json!(cause));
            }
        }
        SourceFailure::WrongSourceForQuery { message } => {
            put("kind", json!("WrongSourceForQuery"));
            put("message", json!(message));
        }
        SourceFailure::Unusable {
            message,
            block_number,
        } => {
            put("kind", json!("Unusable"));
            put("message", json!(message));
            if let Some(block_number) = block_number {
                put("blockNumber", json!(block_number));
            }
        }
    }
    Value::Object(fields)
}

#[derive(Debug, PartialEq)]
pub(crate) struct QueryChoice {
    pub source: u32,
    /// Set when the query before went to another source.
    pub previous: Option<u32>,
}

/// Where a query stands between attempts.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Attempt {
    pub retry: u32,
    /// The end the source suggested, once it asked for a narrower range.
    pub to_block: Option<u32>,
    /// Sources this query can't work on, for the rest of it.
    pub excluded: Vec<u32>,
}

#[derive(Clone, Copy)]
pub(crate) enum Query {
    Items,
    BlockHashes,
}

#[derive(Debug, PartialEq)]
pub(crate) struct AttemptLog {
    /// A `Logger.level`.
    pub level: String,
    pub message: String,
    pub params: Option<Value>,
    /// Logged as the error under `err`.
    pub cause: Option<String>,
}

/// What the caller does before the next attempt, in this order: log, start
/// watching a source it took a hold of, tell the source to drop what it read
/// of a possibly orphaned chain, then wait.
#[derive(Debug, PartialEq)]
pub(crate) struct NextAttempt {
    pub attempt: Attempt,
    pub log: Option<AttemptLog>,
    /// Set when this failure disabled the source, to the reason.
    pub disabled_because: Option<String>,
    pub took_hold: bool,
    pub refetch_after_reorg: bool,
    /// A wait shared by the chain's queries: the source's window resets then.
    pub rate_limit_millis: Option<u32>,
    /// None goes again at once; a wait of zero still yields to the clock.
    pub wait_millis: Option<u32>,
}

impl NextAttempt {
    fn after(attempt: Attempt, log: Option<AttemptLog>) -> Self {
        NextAttempt {
            attempt,
            log,
            disabled_because: None,
            took_hold: false,
            refetch_after_reorg: false,
            rate_limit_millis: None,
            wait_millis: None,
        }
    }
}

fn log(level: &str, message: String, params: Option<Value>) -> Option<AttemptLog> {
    Some(AttemptLog {
        level: level.to_string(),
        message,
        params,
        cause: None,
    })
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Health {
    Working,
    /// Failed a request at `failed_at`; given another try once the recovery
    /// timeout passes.
    Recovering {
        failed_at: f64,
    },
    /// Stopped following its chain; taken back only once its own height comes
    /// back near the head. `failed_at` is when it last failed a request it was
    /// asked as the last resort.
    Held {
        failed_at: Option<f64>,
    },
}

struct Entry {
    name: String,
    source_for: SourceFor,
    disabled: bool,
    health: Health,
    /// Rate-limited until then: it takes no query while another source can.
    busy_until: f64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Primary,
    Secondary,
}

/// In backfill a sync source is primary and a fallback secondary, and a
/// realtime source takes nothing. Once realtime, a realtime source is primary
/// and a sync one demoted to secondary, unless the chain has no realtime
/// source.
fn role(source_for: SourceFor, is_realtime: bool, has_realtime: bool) -> Option<Role> {
    match (is_realtime, source_for) {
        (false, SourceFor::Sync) => Some(Role::Primary),
        (false, SourceFor::Fallback) => Some(Role::Secondary),
        (false, SourceFor::Realtime) => None,
        (true, SourceFor::Realtime) => Some(Role::Primary),
        (true, SourceFor::Sync) if has_realtime => Some(Role::Secondary),
        (true, SourceFor::Sync) => Some(Role::Primary),
        (true, SourceFor::Fallback) => Some(Role::Secondary),
    }
}

pub(crate) struct Pool {
    entries: Vec<Entry>,
    /// The source the chain's next request goes to while it is working.
    active: u32,
    /// The source the last items query went to. Unlike `active`, a wait for a
    /// new block doesn't move it.
    queried: u32,
    recovery_timeout_ms: f64,
    has_realtime: bool,
}

impl Pool {
    pub(crate) fn new(
        sources: Vec<SourceFor>,
        names: Vec<String>,
        recovery_timeout_ms: f64,
        is_realtime: bool,
    ) -> napi::Result<Self> {
        let has_realtime = sources.contains(&SourceFor::Realtime);
        let active = sources
            .iter()
            .position(|&source_for| {
                role(source_for, is_realtime, has_realtime) == Some(Role::Primary)
            })
            .ok_or_else(|| {
                napi::Error::from_reason(
                    "Invalid configuration, no data-source for historical sync provided",
                )
            })? as u32;
        Ok(Pool {
            entries: sources
                .into_iter()
                .zip(names)
                .map(|(source_for, name)| Entry {
                    name,
                    source_for,
                    disabled: false,
                    health: Health::Working,
                    busy_until: f64::NEG_INFINITY,
                })
                .collect(),
            active,
            queried: active,
            recovery_timeout_ms,
            has_realtime,
        })
    }

    pub(crate) fn active(&self) -> u32 {
        self.active
    }

    /// Every source with a role in the mode is waiting out a rate limit, so a
    /// query started now could only wait too.
    pub(crate) fn is_rate_limited(&self, is_realtime: bool, now: f64) -> bool {
        let mut eligible = self.entries.iter().filter(|entry| {
            !entry.disabled && role(entry.source_for, is_realtime, self.has_realtime).is_some()
        });
        eligible.clone().next().is_some() && eligible.all(|entry| now < entry.busy_until)
    }

    /// The source said it takes no query until `until`.
    pub(crate) fn set_busy_until(&mut self, source: u32, until: f64) {
        let entry = &mut self.entries[source as usize];
        entry.busy_until = entry.busy_until.max(until);
    }

    pub(crate) fn name(&self, source: u32) -> &str {
        &self.entries[source as usize].name
    }

    /// A source answered a wait for a new block.
    pub(crate) fn set_active(&mut self, source: u32) {
        self.active = source;
    }

    /// The source an items query asks next, made the active one, and the
    /// source the query before it went to when that was another.
    pub(crate) fn choose_for_query(
        &mut self,
        is_realtime: bool,
        now: f64,
        excluded: Vec<u32>,
    ) -> Option<QueryChoice> {
        let source = self.next_source(is_realtime, now, excluded)?;
        let previous = (source != self.queried).then_some(self.queried);
        self.active = source;
        self.queried = source;
        Some(QueryChoice { source, previous })
    }

    /// The source a block hash lookup asks next, made the active one.
    pub(crate) fn choose_for_block_hashes(
        &mut self,
        is_realtime: bool,
        now: f64,
        excluded: Vec<u32>,
    ) -> Option<u32> {
        let source = self.next_source(is_realtime, now, excluded)?;
        self.active = source;
        Some(source)
    }

    /// A non-disabled realtime source is left.
    pub(crate) fn has_realtime(&self) -> bool {
        self.has_realtime
    }

    pub(crate) fn is_disabled(&self, source: u32) -> bool {
        self.entries[source as usize].disabled
    }

    pub(crate) fn is_held(&self, source: u32) -> bool {
        matches!(self.entries[source as usize].health, Health::Held { .. })
    }

    /// Whether the source has a role in the mode.
    pub(crate) fn takes_part(&self, source: u32, is_realtime: bool) -> bool {
        role(
            self.entries[source as usize].source_for,
            is_realtime,
            self.has_realtime,
        )
        .is_some()
    }

    pub(crate) fn is_working(&self, source: u32, now: f64) -> bool {
        let entry = &self.entries[source as usize];
        if now < entry.busy_until {
            return false;
        }
        match entry.health {
            Health::Working => true,
            Health::Recovering { failed_at } => now - failed_at >= self.recovery_timeout_ms,
            Health::Held { .. } => false,
        }
    }

    /// Working primaries, else working secondaries, else the last resort:
    /// every primary, or every secondary when there is none, the one that
    /// failed longest ago first.
    pub(crate) fn next_sources(&self, is_realtime: bool, now: f64, excluded: Vec<u32>) -> Vec<u32> {
        let mut working_primaries = Vec::new();
        let mut primaries = Vec::new();
        let mut working_secondaries = Vec::new();
        let mut secondaries = Vec::new();
        for (index, entry) in self.entries.iter().enumerate() {
            let index = index as u32;
            if entry.disabled || excluded.contains(&index) {
                continue;
            }
            let working = self.is_working(index, now);
            match role(entry.source_for, is_realtime, self.has_realtime) {
                Some(Role::Primary) => {
                    primaries.push(index);
                    if working {
                        working_primaries.push(index);
                    }
                }
                Some(Role::Secondary) => {
                    secondaries.push(index);
                    if working {
                        working_secondaries.push(index);
                    }
                }
                None => {}
            }
        }
        if !working_primaries.is_empty() {
            return working_primaries;
        }
        if !working_secondaries.is_empty() {
            return working_secondaries;
        }
        let mut last_resort = if primaries.is_empty() {
            secondaries
        } else {
            primaries
        };
        last_resort.sort_by(|&a, &b| self.last_failed_at(a).total_cmp(&self.last_failed_at(b)));
        last_resort
    }

    /// The active source while it is working, else the first of
    /// `next_sources`. In the last resort nothing is working, and staying would
    /// retry the same source while another might answer.
    fn next_source(&self, is_realtime: bool, now: f64, excluded: Vec<u32>) -> Option<u32> {
        let sources = self.next_sources(is_realtime, now, excluded);
        if sources.contains(&self.active) && self.is_working(self.active, now) {
            return Some(self.active);
        }
        sources.first().copied()
    }

    /// Answering clears a recovery but not a hold: a held source can still
    /// answer a range below where it stopped, which says nothing about its
    /// head.
    pub(crate) fn mark_answered(&mut self, source: u32) {
        let entry = &mut self.entries[source as usize];
        if let Health::Recovering { .. } = entry.health {
            entry.health = Health::Working;
        }
    }

    /// A held source stays held, but the failure still counts, so the last
    /// resort moves on to another source.
    pub(crate) fn mark_failed(&mut self, source: u32, now: f64) {
        let entry = &mut self.entries[source as usize];
        entry.health = match entry.health {
            Health::Held { .. } => Health::Held {
                failed_at: Some(now),
            },
            Health::Working | Health::Recovering { .. } => Health::Recovering { failed_at: now },
        };
    }

    /// Holds a source that is neither held nor disabled. Whether it took the
    /// hold, so the caller starts watching its height only once.
    pub(crate) fn hold(&mut self, source: u32) -> bool {
        let entry = &mut self.entries[source as usize];
        if entry.disabled || matches!(entry.health, Health::Held { .. }) {
            return false;
        }
        entry.health = Health::Held { failed_at: None };
        true
    }

    /// Its height came back near the head.
    pub(crate) fn release(&mut self, source: u32) {
        let entry = &mut self.entries[source as usize];
        if let Health::Held { .. } = entry.health {
            entry.health = Health::Working;
        }
    }

    /// Whether this call disabled it.
    pub(crate) fn disable(&mut self, source: u32) -> bool {
        let entry = &mut self.entries[source as usize];
        if entry.disabled {
            return false;
        }
        entry.disabled = true;
        if entry.source_for == SourceFor::Realtime {
            self.has_realtime = self
                .entries
                .iter()
                .any(|other| !other.disabled && other.source_for == SourceFor::Realtime);
        }
        true
    }

    /// How the query goes on after `source` failed it.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn after_failure(
        &mut self,
        source: u32,
        query: Query,
        attempt: Attempt,
        failure: SourceFailure,
        is_realtime: bool,
        now: f64,
    ) -> NextAttempt {
        let retry = attempt.retry;
        let name = self.entries[source as usize].name.clone();
        let next_retry = Attempt {
            retry: retry + 1,
            ..attempt.clone()
        };
        match (query, failure) {
            (_, SourceFailure::RateLimited { reset_ms }) => {
                let wait_ms = reset_ms.min(MAX_RATE_LIMIT_WAIT_MILLIS);
                self.entries[source as usize].busy_until = now + f64::from(wait_ms);
                let another_takes_it = self
                    .next_source(is_realtime, now, attempt.excluded.clone())
                    .is_some_and(|next| next != source && self.is_working(next, now));
                if another_takes_it {
                    return NextAttempt::after(
                        next_retry,
                        log(
                            "trace",
                            format!(
                                "{name} is rate-limited for {}s. Its queries go to another source until then.",
                                wait_ms / 1000
                            ),
                            Some(json!({"retry": retry, "waitMs": wait_ms})),
                        ),
                    );
                }
                // Another source whose own window resets sooner takes the
                // query then.
                let wait_ms = self
                    .entries
                    .iter()
                    .enumerate()
                    .filter(|&(other, entry)| {
                        other != source as usize
                            && !entry.disabled
                            && entry.busy_until > now
                            && role(entry.source_for, is_realtime, self.has_realtime).is_some()
                    })
                    .map(|(_, entry)| (entry.busy_until - now).ceil() as u32)
                    .fold(wait_ms, u32::min);
                NextAttempt {
                    rate_limit_millis: Some(wait_ms),
                    ..NextAttempt::after(
                        next_retry,
                        log(
                            if retry >= 2 { "warn" } else { "trace" },
                            format!(
                                "HyperSync source is rate-limited - not critical, the indexer will retry in {}s. For higher limits upgrade your plan at https://envio.dev/app/api-tokens.",
                                wait_ms / 1000
                            ),
                            Some(json!({"retry": retry, "waitMs": wait_ms})),
                        ),
                    )
                }
            }
            // The queried block hasn't reached the backend instance that
            // served the request. Expected around the head of a load-balanced
            // backend, so early attempts stay quiet and short; a source that
            // stays behind fails over like any other.
            (_, SourceFailure::BehindHead { block_number }) => {
                let backoff_millis = behind_head_backoff_millis(retry);
                let (level, message) = if retry < BEHIND_HEAD_FAILOVER_RETRIES {
                    (
                        "trace",
                        format!("{name} hasn't reached block {block_number} on all of its servers yet. This is normal near the latest block and resolves by itself - retrying shortly."),
                    )
                } else {
                    (
                        "warn",
                        format!("{name} is still catching up to block {block_number}. This is a delay on the provider's side; indexing will continue automatically, using another data source if one is configured."),
                    )
                };
                let took_hold = retry >= BEHIND_HEAD_FAILOVER_RETRIES && self.hold(source);
                let wait_millis = self.wait_before_retry(
                    source,
                    &attempt,
                    backoff_millis,
                    MIN_RECOVERABLE_BACKOFF_MILLIS,
                    BEHIND_HEAD_FAILOVER_RETRIES,
                    is_realtime,
                    now,
                );
                NextAttempt {
                    took_hold,
                    wait_millis,
                    ..NextAttempt::after(
                        next_retry,
                        log(
                            level,
                            message,
                            Some(json!({"retry": retry, "backOffMilliseconds": backoff_millis})),
                        ),
                    )
                }
            }
            (Query::BlockHashes, failure) => {
                let backoff_millis = retry_backoff_millis(retry);
                let wait_millis = self.wait_before_retry(
                    source,
                    &attempt,
                    backoff_millis,
                    MIN_RECOVERABLE_BACKOFF_MILLIS,
                    FAILOVER_AFTER_RETRIES,
                    is_realtime,
                    now,
                );
                NextAttempt {
                    wait_millis,
                    ..NextAttempt::after(
                        next_retry,
                        log(
                            if retry >= 4 { "warn" } else { "trace" },
                            "Failed to fetch block hashes. Retrying.".to_string(),
                            Some(json!({
                                "retry": retry,
                                "backOffMilliseconds": backoff_millis,
                                "failure": failure_json(&failure),
                            })),
                        ),
                    )
                }
            }
            (
                Query::Items,
                SourceFailure::Unusable {
                    message,
                    block_number,
                },
            ) => {
                let reset = Attempt { retry: 0, ..attempt };
                // Several requests can fail on the same source at once; only
                // the one that disables it reports why.
                if self.disable(source) {
                    let params = match block_number {
                        Some(block_number) => json!({"blockNumber": block_number}),
                        None => json!({}),
                    };
                    NextAttempt {
                        disabled_because: Some(message.clone()),
                        ..NextAttempt::after(reset, log("error", message, Some(params)))
                    }
                } else {
                    NextAttempt::after(reset, None)
                }
            }
            // A suggestion that doesn't narrow the range asks for the query
            // that just failed. Retrying it unchanged and without a wait makes
            // no progress and never counts against the source, so pace it like
            // any other failure and let the schedule move on to one that can
            // answer.
            (
                Query::Items,
                SourceFailure::NarrowRange {
                    to_block,
                    attempted_to_block,
                },
            ) if to_block >= attempted_to_block => self.retry_failed_page(
                source,
                attempt,
                format!("The {name} source rejected the block range and suggested #{to_block}, which is no narrower than the #{attempted_to_block} it just refused."),
                retry_backoff_millis(retry),
                MIN_RECOVERABLE_BACKOFF_MILLIS,
                None,
                is_realtime,
                now,
            ),
            (
                Query::Items,
                SourceFailure::NarrowRange {
                    to_block,
                    attempted_to_block,
                },
            ) => NextAttempt::after(
                // The next attempt asks a strictly smaller question, so it
                // starts a fresh schedule rather than continuing this one.
                Attempt {
                    retry: 0,
                    to_block: Some(to_block),
                    ..attempt
                },
                log(
                    "trace",
                    "Failed getting data for the block range. Immediately retrying with the suggested block range from response.".to_string(),
                    Some(json!({"toBlock": attempted_to_block, "suggestedToBlock": to_block})),
                ),
            ),
            // Not marked failed: the source isn't broken, the query just can't
            // work on it.
            (Query::Items, SourceFailure::WrongSourceForQuery { message }) => {
                let mut excluded = attempt.excluded;
                if !excluded.contains(&source) {
                    excluded.push(source);
                }
                NextAttempt::after(
                    Attempt {
                        retry: 0,
                        to_block: attempt.to_block,
                        excluded,
                    },
                    log("warn", message + " - Attempting another source", None),
                )
            }
            (
                Query::Items,
                SourceFailure::Backoff {
                    message,
                    backoff_millis,
                    cause,
                },
            ) => self.retry_failed_page(
                source,
                attempt,
                message,
                backoff_millis.unwrap_or_else(|| retry_backoff_millis(retry)),
                0,
                cause,
                is_realtime,
                now,
            ),
        }
    }

    /// The response contradicted itself (the same block twice with different
    /// hashes, or a requested hash missing). It may be a reorg mid-request, so
    /// refetch before concluding anything about the chain.
    pub(crate) fn after_inconsistent_response(
        &mut self,
        source: u32,
        attempt: Attempt,
        inconsistency: Value,
        is_realtime: bool,
        now: f64,
    ) -> NextAttempt {
        let retry = attempt.retry;
        let backoff_millis = retry_backoff_millis(retry);
        let method = inconsistency
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let (level, message) = stalled_log(
            retry,
            2,
            format!(
                "Received a partial indicator of a possible reorg from the {} source while fetching {method}. Retrying the request to better identify whether a reorg happened.",
                self.entries[source as usize].name
            ),
            " It has disagreed with itself on every attempt for several minutes now, so this chain has stopped making progress - the endpoint is likely serving blocks and logs from nodes on different chains.",
        );
        let wait_millis = self.wait_before_retry(
            source,
            &attempt,
            backoff_millis,
            MIN_RECOVERABLE_BACKOFF_MILLIS,
            FAILOVER_AFTER_RETRIES,
            is_realtime,
            now,
        );
        NextAttempt {
            refetch_after_reorg: true,
            wait_millis,
            ..NextAttempt::after(
                Attempt {
                    retry: retry + 1,
                    ..attempt
                },
                log(
                    level,
                    message,
                    Some(json!({
                        "method": method,
                        "retry": retry,
                        "backOffMilliseconds": backoff_millis,
                        "err": inconsistency,
                    })),
                ),
            )
        }
    }

    /// The source could not serve the page and reported nothing that changes
    /// the query, so the only move left is to wait and let the schedule try
    /// another source. Escalates once the retries have outlasted every
    /// failover.
    #[allow(clippy::too_many_arguments)]
    fn retry_failed_page(
        &mut self,
        source: u32,
        attempt: Attempt,
        message: String,
        backoff_millis: u32,
        min_backoff_millis: u32,
        cause: Option<String>,
        is_realtime: bool,
        now: f64,
    ) -> NextAttempt {
        let retry = attempt.retry;
        let (level, message) = stalled_log(
            retry,
            4,
            message,
            " No source available to this chain has served this query on any attempt since, so indexing has stopped making progress.",
        );
        let wait_millis = self.wait_before_retry(
            source,
            &attempt,
            backoff_millis,
            min_backoff_millis,
            FAILOVER_AFTER_RETRIES,
            is_realtime,
            now,
        );
        NextAttempt {
            wait_millis,
            ..NextAttempt::after(
                Attempt {
                    retry: retry + 1,
                    ..attempt
                },
                Some(AttemptLog {
                    level: level.to_string(),
                    message,
                    params: Some(json!({"backOffMilliseconds": backoff_millis, "retry": retry})),
                    cause,
                }),
            )
        }
    }

    /// Gives the source a few attempts before demoting it, then re-tries a
    /// failover every second attempt. Marking it failed only demotes it in
    /// the selection order: with no working alternative the next attempt
    /// lands right back on it, so `min_backoff_millis` is what keeps a retry
    /// loop that never changes source from spinning at full speed.
    #[allow(clippy::too_many_arguments)]
    fn wait_before_retry(
        &mut self,
        source: u32,
        attempt: &Attempt,
        backoff_millis: u32,
        min_backoff_millis: u32,
        failover_after_retries: u32,
        is_realtime: bool,
        now: f64,
    ) -> Option<u32> {
        let retry = attempt.retry;
        let switched_to_working_source = retry >= failover_after_retries
            && (retry - failover_after_retries).is_multiple_of(2)
            && {
                self.mark_failed(source, now);
                self.next_source(is_realtime, now, attempt.excluded.clone())
                    .is_some_and(|next| self.is_working(next, now))
            };
        if switched_to_working_source {
            // The next attempt goes to a different source, which is progress
            // on its own: only pace it when the caller asked for a floor.
            (min_backoff_millis > 0).then_some(min_backoff_millis)
        } else {
            Some(
                backoff_millis
                    .max(min_backoff_millis)
                    .min(MAX_RETRY_BACKOFF_MILLIS),
            )
        }
    }

    fn last_failed_at(&self, source: u32) -> f64 {
        match self.entries[source as usize].health {
            Health::Working | Health::Held { failed_at: None } => f64::NEG_INFINITY,
            Health::Recovering { failed_at }
            | Health::Held {
                failed_at: Some(failed_at),
            } => failed_at,
        }
    }
}

/// A chain's pool, shared by the query driver and the height code in ReScript.
#[napi]
pub struct SourcePool {
    pool: Arc<Mutex<Pool>>,
}

impl SourcePool {
    pub(crate) fn shared(&self) -> Arc<Mutex<Pool>> {
        self.pool.clone()
    }

    fn lock(&self) -> MutexGuard<'_, Pool> {
        self.pool.lock().unwrap()
    }
}

#[napi]
impl SourcePool {
    #[napi(factory)]
    pub fn make(
        sources: Vec<SourceFor>,
        names: Vec<String>,
        recovery_timeout_ms: f64,
        is_realtime: bool,
    ) -> napi::Result<Self> {
        Ok(SourcePool {
            pool: Arc::new(Mutex::new(Pool::new(
                sources,
                names,
                recovery_timeout_ms,
                is_realtime,
            )?)),
        })
    }

    #[napi(getter)]
    pub fn active(&self) -> u32 {
        self.lock().active()
    }

    /// A source answered a wait for a new block.
    #[napi]
    pub fn set_active(&self, source: u32) {
        self.lock().set_active(source);
    }

    #[napi(getter)]
    pub fn has_realtime(&self) -> bool {
        self.lock().has_realtime()
    }

    #[napi]
    pub fn is_disabled(&self, source: u32) -> bool {
        self.lock().is_disabled(source)
    }

    #[napi]
    pub fn is_held(&self, source: u32) -> bool {
        self.lock().is_held(source)
    }

    #[napi]
    pub fn takes_part(&self, source: u32, is_realtime: bool) -> bool {
        self.lock().takes_part(source, is_realtime)
    }

    #[napi]
    pub fn next_sources(&self, is_realtime: bool, now: f64, excluded: Vec<u32>) -> Vec<u32> {
        self.lock().next_sources(is_realtime, now, excluded)
    }

    /// Whether it took the hold, so the caller starts watching its height
    /// only once.
    #[napi]
    pub fn hold(&self, source: u32) -> bool {
        self.lock().hold(source)
    }

    /// Its height came back near the head.
    #[napi]
    pub fn release(&self, source: u32) {
        self.lock().release(source);
    }

    #[napi]
    pub fn is_rate_limited(&self, is_realtime: bool, now: f64) -> bool {
        self.lock().is_rate_limited(is_realtime, now)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pool() -> Pool {
        Pool::new(
            vec![SourceFor::Sync, SourceFor::Fallback],
            vec!["HyperSync".to_string(), "RPC".to_string()],
            60_000.0,
            false,
        )
        .unwrap()
    }

    fn attempt(retry: u32) -> Attempt {
        Attempt {
            retry,
            to_block: None,
            excluded: vec![],
        }
    }

    fn backoff() -> SourceFailure {
        SourceFailure::Backoff {
            message: "Failed".to_string(),
            backoff_millis: None,
            cause: Some("timeout".to_string()),
        }
    }

    #[test]
    fn a_failing_source_keeps_its_first_two_retries_then_fails_over_without_a_wait() {
        let mut pool = pool();
        let next = |pool: &mut Pool, retry| {
            pool.after_failure(0, Query::Items, attempt(retry), backoff(), false, 0.0)
                .wait_millis
        };
        assert_eq!(
            (
                [next(&mut pool, 0), next(&mut pool, 1), next(&mut pool, 2)],
                pool.choose_for_query(false, 0.0, vec![])
            ),
            (
                [Some(100), Some(200), None],
                Some(QueryChoice {
                    source: 1,
                    previous: Some(0)
                })
            )
        );
    }

    #[test]
    fn a_source_behind_the_head_past_its_window_is_held_and_warned_about() {
        let mut pool = pool();
        let next = pool.after_failure(
            0,
            Query::Items,
            attempt(12),
            SourceFailure::BehindHead { block_number: 7 },
            false,
            0.0,
        );
        assert_eq!(
            next,
            NextAttempt {
                attempt: attempt(13),
                log: log(
                    "warn",
                    "HyperSync is still catching up to block 7. This is a delay on the provider's side; indexing will continue automatically, using another data source if one is configured.".to_string(),
                    Some(json!({"retry": 12, "backOffMilliseconds": 1000})),
                ),
                disabled_because: None,
                took_hold: true,
                refetch_after_reorg: false,
                rate_limit_millis: None,
                wait_millis: Some(50),
            }
        );
    }

    #[test]
    fn a_source_wrong_for_the_query_is_left_out_of_it_with_a_fresh_schedule() {
        let mut pool = pool();
        let next = pool.after_failure(
            0,
            Query::Items,
            Attempt {
                retry: 3,
                to_block: Some(90),
                excluded: vec![],
            },
            SourceFailure::WrongSourceForQuery {
                message: "No traces".to_string(),
            },
            false,
            0.0,
        );
        assert_eq!(
            next,
            NextAttempt::after(
                Attempt {
                    retry: 0,
                    to_block: Some(90),
                    excluded: vec![0],
                },
                log(
                    "warn",
                    "No traces - Attempting another source".to_string(),
                    None
                ),
            )
        );
    }

    #[test]
    fn only_the_failure_that_disables_a_source_reports_why() {
        let mut pool = pool();
        let unusable = || SourceFailure::Unusable {
            message: "Wrong chain".to_string(),
            block_number: None,
        };
        let first = pool.after_failure(0, Query::Items, attempt(1), unusable(), false, 0.0);
        let second = pool.after_failure(0, Query::Items, attempt(1), unusable(), false, 0.0);
        assert_eq!(
            (first.disabled_because, second.log),
            (Some("Wrong chain".to_string()), None)
        );
    }
}
