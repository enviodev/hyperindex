//! Runs a chain's queries: picks each attempt's source from the pool, asks it,
//! and follows what the pool decides after a failure, sleeping on the run's
//! clock. A native source is asked directly; a source written in JavaScript
//! (the simulator, a test's mock) is asked through messages a JavaScript pump
//! takes and answers. Rust never calls into JavaScript.
//!
//! The queries are tasks of the driver's own executor, which the pump drives
//! on the JavaScript thread: a task runs only when an event woke it, in the
//! order the events came, so a run on a test's virtual clock replays exactly.
//! A native source's I/O runs on the addon's runtime, and its end wakes the
//! pump through the one promise the pump awaits.

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak};
use std::task::Context;

use futures_util::task::{waker, ArcWake};
use napi::bindgen_prelude::PromiseRaw;
use napi::Env;
use napi_derive::napi;
use serde_json::{json, Map, Value};
use tokio::sync::oneshot;

use super::failure::SourceFailure;
use super::request_stats::RequestStat;
use super::source::{BlockHashesAnswer, ItemsAnswer, ScanAttempt, Source, SourceClient};
use super::source_pool::{Attempt, NextAttempt, Pool, Query, SourcePool};
use crate::chain_buffer::page::Page;
use crate::chain_buffer::ChainBuffer;
use crate::clock::{Clock, RealClock, VirtualClockHandle};
use crate::indexing_plan::FetchRequest;
use crate::logger::{BoundLogger, Level, Logger};

/// What a JavaScript pump takes from the driver. A message lives until the
/// pump drains it and is handed straight to JavaScript, so a page is kept by
/// value rather than boxed.
#[allow(clippy::large_enum_variant)]
#[napi(discriminant = "kind", object_from_js = false)]
pub enum DriverMessage {
    /// Ask a JavaScript source for a range, then `answerItems`,
    /// `answerFailure` or `answerThrew` with `id`.
    ItemsWork {
        id: u32,
        query: u32,
        source: u32,
        to_block: Option<u32>,
        retry: u32,
        reorgable_from: Option<u32>,
        known_height: u32,
    },
    /// Ask a JavaScript source for block hashes, then `answerHashes`,
    /// `answerFailure` or `answerThrew` with `id`.
    HashesWork {
        id: u32,
        query: u32,
        source: u32,
        block_numbers: Vec<u32>,
    },
    /// Requests a native source's call made, for its metrics. A JavaScript
    /// source's are recorded as it answers.
    Stats {
        source: u32,
        request_stats: Vec<RequestStat>,
    },
    /// The pool took a hold of the source: watch its height until it comes
    /// back near the head.
    Held { source: u32 },
    /// The pool disabled the source: stop following its height.
    Disabled { source: u32 },
    /// A JavaScript source may hold reads of an orphaned chain.
    Reorg { source: u32 },
    /// The last rate-limit wait ended: the chain can take queries again.
    RateLimitOver { rate_limited_ms: f64 },
    /// A query `startQuery` or `startBlockHashes` began has ended.
    Done { query: u32, outcome: QueryOutcome },
}

/// How a query ended.
#[napi(discriminant = "kind", object_from_js = false)]
pub enum QueryOutcome {
    Fetched {
        page: Page,
        latest_fetched_block_number: u32,
        known_height: u32,
        /// The height the source reported with the page: fresh for exactly
        /// this source, so during a long backfill it keeps the source's known
        /// height current.
        reported_height: Option<u32>,
        seconds: f64,
        source: u32,
    },
    Hashes {
        page: Page,
    },
    /// A rollback or a stop left nobody to take its response.
    Stale,
    NoSources {
        message: String,
    },
    /// A source threw, which is a bug: the pump kept the error.
    Threw {
        message: String,
    },
}

enum Answer {
    Items(ItemsAnswer),
    Hashes(BlockHashesAnswer),
    Threw(String),
}

type Task = Pin<Box<dyn Future<Output = ()> + Send>>;

/// What wakes the pump: tasks an event woke, and the pump's wait.
#[derive(Default)]
struct Wakeup {
    ready: VecDeque<u64>,
    pump: Option<oneshot::Sender<()>>,
}

struct TaskWaker {
    task: u64,
    wakeup: Arc<Mutex<Wakeup>>,
}

fn wake_pump(wakeup: &mut Wakeup) {
    if let Some(pump) = wakeup.pump.take() {
        let _ = pump.send(());
    }
}

impl ArcWake for TaskWaker {
    fn wake_by_ref(arc_self: &Arc<Self>) {
        let mut wakeup = arc_self.wakeup.lock().unwrap();
        if !wakeup.ready.contains(&arc_self.task) {
            wakeup.ready.push_back(arc_self.task);
        }
        wake_pump(&mut wakeup);
    }
}

/// The chain's time spent waiting out rate limits, overlapping waits counted
/// once.
#[derive(Default)]
struct RateLimitTime {
    committed_ms: f64,
    waiters: u32,
    started_at: Option<f64>,
    resets_at: Option<f64>,
}

struct Shared {
    pool: Arc<Mutex<Pool>>,
    /// None for a source written in JavaScript.
    native: Mutex<Vec<Option<Arc<SourceClient>>>>,
    /// Sources written in JavaScript that read block hashes.
    js_reads_hashes: Mutex<Vec<bool>>,
    clock: Arc<dyn Clock>,
    logger: Logger,
    bound_fields_json: Vec<String>,
    /// Queries started for an epoch below this are stale.
    current_epoch: AtomicU32,
    outbox: Mutex<Vec<DriverMessage>>,
    wakeup: Arc<Mutex<Wakeup>>,
    tasks: Mutex<HashMap<u64, Task>>,
    next_task: AtomicU64,
    native_in_flight: AtomicUsize,
    answers: Mutex<HashMap<u32, oneshot::Sender<Answer>>>,
    next_work: AtomicU32,
    rate_limit: Mutex<RateLimitTime>,
    disable_reason: Mutex<Option<String>>,
    /// For tasks a running one starts.
    myself: OnceLock<Weak<Shared>>,
}

#[napi]
pub struct QueryDriver {
    shared: Arc<Shared>,
}

fn level_of(name: &str) -> Level {
    match name {
        "warn" => Level::WARN,
        "error" => Level::ERROR,
        "info" => Level::INFO,
        _ => Level::TRACE,
    }
}

/// A field left out when absent, as a JavaScript logger leaves out an
/// undefined one.
fn put_optional(fields: &mut Map<String, Value>, key: &str, value: Option<u32>) {
    if let Some(value) = value {
        fields.insert(key.to_string(), json!(value));
    }
}

/// The page contradicts itself (the same block with two hashes) or lacks a
/// hash it was asked for.
fn inconsistency_of(page: &Page, method: &str, required: &[u32]) -> Option<Value> {
    let mut fields = Map::new();
    fields.insert("method".to_string(), json!(method));
    if let Some(mismatch) = page.response_conflict() {
        fields.insert("blockNumber".to_string(), json!(mismatch.block_number));
        fields.insert("storedHash".to_string(), json!(mismatch.stored_hash));
        fields.insert("receivedHash".to_string(), json!(mismatch.received_hash));
        fields.insert("missingBlockNumbers".to_string(), json!([]));
        return Some(Value::Object(fields));
    }
    let missing = page.missing_hashes(required.iter().map(|&block| i64::from(block)).collect());
    if missing.is_empty() {
        return None;
    }
    fields.insert("missingBlockNumbers".to_string(), json!(missing));
    Some(Value::Object(fields))
}

impl Shared {
    fn pool(&self) -> MutexGuard<'_, Pool> {
        self.pool.lock().unwrap()
    }

    fn is_stale(&self, epoch: u32) -> bool {
        epoch < self.current_epoch.load(Ordering::SeqCst)
    }

    fn post(&self, message: DriverMessage) {
        self.outbox.lock().unwrap().push(message);
        wake_pump(&mut self.wakeup.lock().unwrap());
    }

    fn spawn(&self, task: impl Future<Output = ()> + Send + 'static) {
        let id = self.next_task.fetch_add(1, Ordering::SeqCst);
        self.tasks.lock().unwrap().insert(id, Box::pin(task));
        let mut wakeup = self.wakeup.lock().unwrap();
        wakeup.ready.push_back(id);
        wake_pump(&mut wakeup);
    }

    /// Runs a native source's I/O on the addon's runtime. While it runs, the
    /// driver isn't idle: real time ends it, not the test.
    async fn on_runtime<T: Send + 'static>(
        &self,
        work: impl Future<Output = T> + Send + 'static,
    ) -> T {
        self.native_in_flight.fetch_add(1, Ordering::SeqCst);
        let (sender, receiver) = oneshot::channel();
        napi::bindgen_prelude::spawn(async move {
            let _ = sender.send(work.await);
        });
        let output = receiver.await;
        self.native_in_flight.fetch_sub(1, Ordering::SeqCst);
        output.expect("a native source's call panicked")
    }

    /// Polls every task an event woke, in the order the events came.
    fn drive(&self, shared: &Arc<Shared>) {
        loop {
            let Some(id) = self.wakeup.lock().unwrap().ready.pop_front() else {
                return;
            };
            let Some(mut task) = self.tasks.lock().unwrap().remove(&id) else {
                continue;
            };
            let task_waker = waker(Arc::new(TaskWaker {
                task: id,
                wakeup: shared.wakeup.clone(),
            }));
            if task
                .as_mut()
                .poll(&mut Context::from_waker(&task_waker))
                .is_pending()
            {
                self.tasks.lock().unwrap().insert(id, task);
            }
        }
    }

    fn query_logger(&self, fields: Value) -> BoundLogger {
        let mut bound = self.bound_fields_json.clone();
        bound.push(fields.to_string());
        self.logger.bind(bound)
    }

    fn no_sources_message(&self) -> String {
        match &*self.disable_reason.lock().unwrap() {
            Some(reason) => format!(
                "The indexer doesn't have data-sources which can continue fetching. The last one was disabled because {reason}"
            ),
            None => "The indexer doesn't have data-sources which can continue fetching. Please, check the error logs or reach out to the Envio team.".to_string(),
        }
    }

    /// Hands JavaScript the work and waits for its answer.
    async fn ask_javascript(&self, work: impl FnOnce(u32) -> DriverMessage) -> Answer {
        let id = self.next_work.fetch_add(1, Ordering::SeqCst);
        let (sender, receiver) = oneshot::channel();
        self.answers.lock().unwrap().insert(id, sender);
        self.post(work(id));
        receiver
            .await
            .unwrap_or_else(|_| Answer::Threw("The source's answer was dropped".to_string()))
    }

    fn answer(&self, id: u32, answer: Answer) {
        if let Some(sender) = self.answers.lock().unwrap().remove(&id) {
            let _ = sender.send(answer);
        }
    }

    fn post_stats(&self, source: u32, request_stats: Vec<RequestStat>) {
        if !request_stats.is_empty() {
            self.post(DriverMessage::Stats {
                source,
                request_stats,
            });
        }
    }

    /// Does what the pool decided, in the order it expects, and gives the
    /// attempt to make next.
    async fn carry_out(&self, source: u32, next: NextAttempt, logger: &BoundLogger) -> Attempt {
        if let Some(log) = next.log {
            let mut params = match log.params {
                Some(Value::Object(params)) => params,
                _ => Map::new(),
            };
            if let Some(cause) = log.cause {
                params.insert(
                    "err".to_string(),
                    json!({"type": "Error", "message": cause}),
                );
            }
            logger.log(level_of(&log.level), &log.message, &Value::Object(params));
        }
        if let Some(reason) = next.disabled_because {
            *self.disable_reason.lock().unwrap() = Some(reason);
            self.post(DriverMessage::Disabled { source });
        }
        if next.took_hold {
            self.post(DriverMessage::Held { source });
        }
        // Before the backoff, not after: local state may point at an orphaned
        // chain, and a sibling query on this source would keep reading it for
        // as long as the wait lasts.
        if next.refetch_after_reorg {
            match self.native.lock().unwrap()[source as usize].clone() {
                Some(client) => client.on_reorg(),
                None => self.post(DriverMessage::Reorg { source }),
            }
        }
        if let Some(millis) = next.rate_limit_millis {
            self.start_rate_limit(millis);
            self.clock
                .sleep("rate-limit reset", u64::from(millis))
                .await;
            self.stop_rate_limit();
        }
        if let Some(millis) = next.wait_millis {
            self.clock.sleep("retry backoff", u64::from(millis)).await;
        }
        next.attempt
    }

    /// The source takes no query until its quota resets, and the chain is told
    /// when it does: with every source waiting, nothing else would start one.
    fn quota_used_up(&self, source: u32, millis: u32, logger: &BoundLogger) {
        let now = self.clock.now_ms();
        self.pool().set_busy_until(source, now + f64::from(millis));
        logger.log(
            Level::TRACE,
            "The source used up its quota. It takes no query until the quota resets.",
            &json!({"resetsInMilliseconds": millis}),
        );
        let Some(shared) = self.myself.get().and_then(Weak::upgrade) else {
            return;
        };
        self.spawn(async move {
            shared.clock.sleep("quota reset", u64::from(millis)).await;
            let rate_limited_ms = shared.rate_limit.lock().unwrap().committed_ms;
            shared.post(DriverMessage::RateLimitOver { rate_limited_ms });
        });
    }

    fn start_rate_limit(&self, millis: u32) {
        let now = self.clock.now_ms();
        let mut time = self.rate_limit.lock().unwrap();
        if time.waiters == 0 {
            time.started_at = Some(now);
        }
        let resets_at = now + f64::from(millis);
        time.resets_at = Some(time.resets_at.map_or(resets_at, |at| at.max(resets_at)));
        time.waiters += 1;
    }

    fn stop_rate_limit(&self) {
        let now = self.clock.now_ms();
        let mut time = self.rate_limit.lock().unwrap();
        time.waiters -= 1;
        if time.waiters == 0 {
            if let Some(started_at) = time.started_at.take() {
                time.committed_ms += now - started_at;
            }
            time.resets_at = None;
            let rate_limited_ms = time.committed_ms;
            drop(time);
            self.post(DriverMessage::RateLimitOver { rate_limited_ms });
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_items(
        &self,
        request: FetchRequest,
        buffer: ChainBuffer,
        query: u32,
        to_block: Option<u32>,
        known_height: u32,
        is_realtime: bool,
        reorgable_from: Option<u32>,
        epoch: u32,
    ) -> napi::Result<QueryOutcome> {
        let from_block = request.requested_from_block();
        let mut attempt = Attempt {
            retry: 0,
            to_block,
            excluded: Vec::new(),
        };
        loop {
            // A rollback or a stop while the query waited out a backoff leaves
            // nobody to take its response, so further attempts would only load
            // the source.
            if self.is_stale(epoch) {
                return Ok(QueryOutcome::Stale);
            }
            let now = self.clock.now_ms();
            let Some(choice) =
                self.pool()
                    .choose_for_query(is_realtime, now, attempt.excluded.clone())
            else {
                return Ok(QueryOutcome::NoSources {
                    message: self.no_sources_message(),
                });
            };
            let source = choice.source;
            let name = self.pool().name(source).to_string();
            if let Some(previous) = choice.previous {
                self.logger.bind(self.bound_fields_json.clone()).log(
                    Level::INFO,
                    "Switching data-source",
                    &json!({
                        "source": name,
                        "previousSource": self.pool().name(previous),
                        "fromBlock": from_block,
                    }),
                );
            }
            let mut fields = Map::new();
            fields.insert("logType".to_string(), json!("Block Range Query"));
            fields.insert("source".to_string(), json!(name));
            fields.insert("fromBlock".to_string(), json!(from_block));
            put_optional(&mut fields, "toBlock", attempt.to_block);
            fields.insert("addresses".to_string(), json!(request.address_count()));
            fields.insert("retry".to_string(), json!(attempt.retry));
            let logger = self.query_logger(Value::Object(fields));

            let started_at = self.clock.now_ms();
            let native = self.native.lock().unwrap()[source as usize].clone();
            let answer = match native {
                Some(client) => {
                    let scan = ScanAttempt {
                        to_block: attempt.to_block,
                        retry: attempt.retry,
                        reorgable_from,
                        known_height,
                    };
                    let (request, buffer) = (request.clone(), buffer.clone());
                    Answer::Items(
                        self.on_runtime(async move { client.scan(&request, &scan, &buffer).await })
                            .await?,
                    )
                }
                None => {
                    let (to_block, retry) = (attempt.to_block, attempt.retry);
                    self.ask_javascript(|id| DriverMessage::ItemsWork {
                        id,
                        query,
                        source,
                        to_block,
                        retry,
                        reorgable_from,
                        known_height,
                    })
                    .await
                }
            };
            let answer = match answer {
                Answer::Items(answer) => answer,
                Answer::Hashes(_) => unreachable!("an items query is answered with items"),
                Answer::Threw(message) => return Ok(QueryOutcome::Threw { message }),
            };
            let next = match answer {
                ItemsAnswer::Fetched {
                    page,
                    latest_fetched_block_number,
                    known_height: reported_height,
                    quota_resets_in_ms,
                    request_stats,
                } => {
                    self.post_stats(source, request_stats);
                    if let Some(millis) = quota_resets_in_ms {
                        self.quota_used_up(source, millis, &logger);
                    }
                    match inconsistency_of(&page, "getItems", &[]) {
                        Some(inconsistency) => self.pool().after_inconsistent_response(
                            source,
                            attempt.clone(),
                            inconsistency,
                            is_realtime,
                            self.clock.now_ms(),
                        ),
                        None => {
                            self.pool().mark_answered(source);
                            return Ok(QueryOutcome::Fetched {
                                page,
                                latest_fetched_block_number,
                                known_height: reported_height.unwrap_or(known_height),
                                reported_height,
                                seconds: (self.clock.now_ms() - started_at) / 1000.,
                                source,
                            });
                        }
                    }
                }
                ItemsAnswer::Failed {
                    failure,
                    request_stats,
                } => {
                    self.post_stats(source, request_stats);
                    self.pool().after_failure(
                        source,
                        Query::Items,
                        attempt.clone(),
                        failure,
                        is_realtime,
                        self.clock.now_ms(),
                    )
                }
            };
            attempt = self.carry_out(source, next, &logger).await;
        }
    }

    async fn run_block_hashes(
        &self,
        block_numbers: Vec<u32>,
        is_realtime: bool,
        query: u32,
    ) -> napi::Result<QueryOutcome> {
        let excluded: Vec<u32> = {
            let native = self.native.lock().unwrap();
            let js_reads_hashes = self.js_reads_hashes.lock().unwrap();
            (0..native.len() as u32)
                .filter(|&source| match &native[source as usize] {
                    Some(client) => !client.can_read_block_hashes(),
                    None => !js_reads_hashes[source as usize],
                })
                .collect()
        };
        let mut attempt = Attempt {
            retry: 0,
            to_block: None,
            excluded,
        };
        loop {
            let now = self.clock.now_ms();
            let Some(source) =
                self.pool()
                    .choose_for_block_hashes(is_realtime, now, attempt.excluded.clone())
            else {
                return Ok(QueryOutcome::NoSources {
                    message: "No data-sources available for fetching block hashes.".to_string(),
                });
            };
            let logger = self.query_logger(json!({
                "logType": "Block Hash Query",
                "source": self.pool().name(source),
                "retry": attempt.retry,
            }));
            let native = self.native.lock().unwrap()[source as usize].clone();
            let answer = match native {
                Some(client) => {
                    let block_numbers = block_numbers.clone();
                    Answer::Hashes(
                        self.on_runtime(async move { client.block_hashes(&block_numbers).await })
                            .await,
                    )
                }
                None => {
                    let block_numbers = block_numbers.clone();
                    self.ask_javascript(|id| DriverMessage::HashesWork {
                        id,
                        query,
                        source,
                        block_numbers,
                    })
                    .await
                }
            };
            let answer = match answer {
                Answer::Hashes(answer) => answer,
                Answer::Items(_) => unreachable!("a hash lookup is answered with hashes"),
                Answer::Threw(message) => return Ok(QueryOutcome::Threw { message }),
            };
            let next = match answer {
                BlockHashesAnswer::Hashes {
                    page,
                    request_stats,
                } => {
                    self.post_stats(source, request_stats);
                    match inconsistency_of(&page, "getBlockHashes", &block_numbers) {
                        Some(inconsistency) => self.pool().after_inconsistent_response(
                            source,
                            attempt.clone(),
                            inconsistency,
                            is_realtime,
                            self.clock.now_ms(),
                        ),
                        None => {
                            self.pool().mark_answered(source);
                            return Ok(QueryOutcome::Hashes { page });
                        }
                    }
                }
                BlockHashesAnswer::Failed {
                    failure,
                    request_stats,
                } => {
                    self.post_stats(source, request_stats);
                    self.pool().after_failure(
                        source,
                        Query::BlockHashes,
                        attempt.clone(),
                        failure,
                        is_realtime,
                        self.clock.now_ms(),
                    )
                }
            };
            attempt = self.carry_out(source, next, &logger).await;
        }
    }
}

#[napi]
impl QueryDriver {
    /// Every source starts as one written in JavaScript; `useNativeSource`
    /// names the ones the driver asks directly.
    #[napi(factory)]
    pub fn make(
        pool: &SourcePool,
        logger: &Logger,
        bound_fields_json: Vec<String>,
        source_count: u32,
        virtual_clock: Option<&VirtualClockHandle>,
    ) -> Self {
        let clock: Arc<dyn Clock> = match virtual_clock {
            Some(handle) => Arc::new(handle.clock()),
            None => Arc::new(RealClock::new()),
        };
        let driver = QueryDriver {
            shared: Arc::new(Shared {
                pool: pool.shared(),
                native: Mutex::new(vec![None; source_count as usize]),
                js_reads_hashes: Mutex::new(vec![false; source_count as usize]),
                clock,
                logger: logger.clone(),
                bound_fields_json,
                current_epoch: AtomicU32::new(0),
                outbox: Mutex::new(Vec::new()),
                wakeup: Arc::new(Mutex::new(Wakeup::default())),
                tasks: Mutex::new(HashMap::new()),
                next_task: AtomicU64::new(0),
                native_in_flight: AtomicUsize::new(0),
                answers: Mutex::new(HashMap::new()),
                next_work: AtomicU32::new(0),
                rate_limit: Mutex::new(RateLimitTime::default()),
                disable_reason: Mutex::new(None),
                myself: OnceLock::new(),
            }),
        };
        let _ = driver.shared.myself.set(Arc::downgrade(&driver.shared));
        driver
    }

    #[napi]
    pub fn use_native_source(&self, index: u32, source: &Source) {
        self.shared.native.lock().unwrap()[index as usize] = Some(source.client());
    }

    #[napi]
    pub fn javascript_source_reads_hashes(&self, index: u32) {
        self.shared.js_reads_hashes.lock().unwrap()[index as usize] = true;
    }

    /// Queries started for an earlier epoch stop at their next attempt.
    #[napi]
    pub fn abandon_queries_before(&self, epoch: u32) {
        self.shared.current_epoch.fetch_max(epoch, Ordering::SeqCst);
    }

    /// Starts a query, which ends with a `Done` message for `query`. `query`
    /// also names the request to the pump answering a JavaScript source.
    #[napi]
    #[allow(clippy::too_many_arguments)]
    pub fn start_query(
        &self,
        request: &FetchRequest,
        buffer: &ChainBuffer,
        query: u32,
        to_block: Option<u32>,
        known_height: u32,
        is_realtime: bool,
        reorgable_from: Option<u32>,
        epoch: u32,
    ) {
        let shared = self.shared.clone();
        let (request, buffer) = (request.clone(), buffer.clone());
        self.shared.spawn(async move {
            let outcome = shared
                .run_items(
                    request,
                    buffer,
                    query,
                    to_block,
                    known_height,
                    is_realtime,
                    reorgable_from,
                    epoch,
                )
                .await
                .unwrap_or_else(|error| QueryOutcome::Threw {
                    message: error.reason.clone(),
                });
            shared.post(DriverMessage::Done { query, outcome });
        });
    }

    /// Starts a block hash lookup, which ends with a `Done` message for
    /// `query`.
    #[napi]
    pub fn start_block_hashes(&self, block_numbers: Vec<u32>, is_realtime: bool, query: u32) {
        let shared = self.shared.clone();
        self.shared.spawn(async move {
            let outcome = shared
                .run_block_hashes(block_numbers, is_realtime, query)
                .await
                .unwrap_or_else(|error| QueryOutcome::Threw {
                    message: error.reason.clone(),
                });
            shared.post(DriverMessage::Done { query, outcome });
        });
    }

    /// Resolves once there is work for the pump: a task an event woke, or a
    /// message. Then the pump calls `drive` and `drainMessages`.
    #[napi]
    pub fn wait_for_work<'env>(&self, env: &'env Env) -> napi::Result<PromiseRaw<'env, ()>> {
        let shared = &self.shared;
        let receiver = {
            let mut wakeup = shared.wakeup.lock().unwrap();
            if wakeup.ready.is_empty() && shared.outbox.lock().unwrap().is_empty() {
                let (sender, receiver) = oneshot::channel();
                wakeup.pump = Some(sender);
                Some(receiver)
            } else {
                None
            }
        };
        env.spawn_future(async move {
            if let Some(receiver) = receiver {
                let _ = receiver.await;
            }
            Ok(())
        })
    }

    /// Runs every task an event woke, in the order the events came.
    #[napi]
    pub fn drive(&self) {
        self.shared.drive(&self.shared);
    }

    /// No task is ready, no message waits and no native I/O runs: the
    /// driver only moves again when an event wakes it.
    #[napi]
    pub fn is_idle(&self) -> bool {
        let shared = &self.shared;
        shared.wakeup.lock().unwrap().ready.is_empty()
            && shared.outbox.lock().unwrap().is_empty()
            && shared.native_in_flight.load(Ordering::SeqCst) == 0
    }

    #[napi]
    pub fn drain_messages(&self) -> Vec<DriverMessage> {
        std::mem::take(&mut *self.shared.outbox.lock().unwrap())
    }

    /// Ends the pump's wait.
    #[napi]
    pub fn close(&self) {
        wake_pump(&mut self.shared.wakeup.lock().unwrap());
    }

    #[napi]
    pub fn answer_items(
        &self,
        id: u32,
        page: &Page,
        latest_fetched_block_number: u32,
        known_height: Option<u32>,
        quota_resets_in_ms: Option<u32>,
        request_stats: Vec<RequestStat>,
    ) {
        self.shared.answer(
            id,
            Answer::Items(ItemsAnswer::Fetched {
                page: Page::from_data(page.take()),
                latest_fetched_block_number,
                known_height,
                quota_resets_in_ms,
                request_stats,
            }),
        );
    }

    #[napi]
    pub fn answer_hashes(&self, id: u32, page: &Page, request_stats: Vec<RequestStat>) {
        self.shared.answer(
            id,
            Answer::Hashes(BlockHashesAnswer::Hashes {
                page: Page::from_data(page.take()),
                request_stats,
            }),
        );
    }

    /// `hashes` says which kind of work failed.
    #[napi]
    pub fn answer_failure(
        &self,
        id: u32,
        hashes: bool,
        failure: SourceFailure,
        request_stats: Vec<RequestStat>,
    ) {
        let answer = if hashes {
            Answer::Hashes(BlockHashesAnswer::Failed {
                failure,
                request_stats,
            })
        } else {
            Answer::Items(ItemsAnswer::Failed {
                failure,
                request_stats,
            })
        };
        self.shared.answer(id, answer);
    }

    #[napi]
    pub fn answer_threw(&self, id: u32, message: String) {
        self.shared.answer(id, Answer::Threw(message));
    }

    /// Milliseconds the chain spent waiting out rate limits, the one in
    /// progress included.
    #[napi(getter)]
    pub fn rate_limited_ms(&self) -> f64 {
        let now = self.shared.clock.now_ms();
        let time = self.shared.rate_limit.lock().unwrap();
        time.committed_ms + time.started_at.map_or(0., |started_at| now - started_at)
    }

    /// Milliseconds until the latest rate-limit window resets, while one is
    /// being waited out.
    #[napi(getter)]
    pub fn rate_limit_resets_in_ms(&self) -> Option<f64> {
        let now = self.shared.clock.now_ms();
        let time = self.shared.rate_limit.lock().unwrap();
        time.resets_at
            .map(|resets_at| resets_at - now)
            .filter(|&remaining| remaining > 0.)
    }
}
