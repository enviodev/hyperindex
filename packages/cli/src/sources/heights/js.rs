//! The height feed as JavaScript sees it: a `HeightFeed` per source, built
//! over the addon's own `Source` or over a source a test implements in
//! JavaScript, and a `HeightWaiter` per wait.
//!
//! Everything the feed asks of JavaScript goes through one `dispatch` function
//! per feed, as a [`FeedCall`]: answer a wait, ask a JavaScript source for its
//! height, open or close its stream. A call from JavaScript passes `dispatch`
//! and has what it sets off dispatched before it returns, in order, as the feed
//! did when it was JavaScript. What the feed sets off on a Rust thread (a
//! timer, a Rust source's answer or stream) reaches the same function a turn
//! later.

use std::cell::Cell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use napi::bindgen_prelude::{FromNapiValue, Function};
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{sys, JsValue, Status};
use napi_derive::napi;
use serde_json::json;

use super::feed::{
    Answered, Feed, FeedOptions, HeightDone, HeightOutcome, HeightSource, RetrySchedule,
    StreamHandle, WaiterHandle,
};
use super::stream::{DownReason, StreamSink, StreamStatus};
use crate::clock::{Clock, ClockHandle};
use crate::logger::Logger;
use crate::sources::failure::block_u32;
use crate::sources::source::{HeightAnswer, Source};

/// What the feed asks of JavaScript.
#[napi(discriminant = "kind", object_from_js = false)]
pub enum FeedCall {
    /// Call the wait's callback.
    Answer { waiter_id: u32, height: u32 },
    /// Ask the JavaScript source for its height, and answer through
    /// `resolveHeight` or `heightThrew` with the same request.
    RequestHeight { request: u32 },
    /// Open or close the JavaScript source's stream, which reports through
    /// the feed's `push*` methods.
    SetStream { enabled: bool },
}

/// `dispatch` reached from any thread. Weak, so a feed nobody asks anything of
/// doesn't keep the process alive.
type DispatchLater = ThreadsafeFunction<FeedCall, (), FeedCall, Status, false, true>;

/// `dispatch`, for the length of the call that passed it.
type Dispatch<'scope> = Function<'scope, FeedCall, ()>;

#[napi(object)]
pub struct HeightFeedOptions {
    pub poll_timeout_millis: u32,
    /// A failing poll waits `retryInitialMillis`, then
    /// `retryInitialMillis * n * retryBackoffMultiplicative` on the n-th
    /// retry, never past `retryMaxMillis`.
    pub retry_initial_millis: u32,
    pub retry_backoff_multiplicative: u32,
    pub retry_max_millis: u32,
}

/// A source implemented in JavaScript: a test's, or the simulate source.
#[napi(object)]
pub struct JsHeightSource {
    pub name: String,
    pub polling_interval: u32,
    /// Whether it has a stream to open.
    pub can_stream: bool,
}

#[napi(object)]
pub struct HeightWait {
    /// Picked by JavaScript, which keeps the wait's callback under it.
    pub waiter_id: u32,
    /// The height the wait has to beat.
    pub known_height: u32,
    pub interval_millis: u32,
    /// Polls even while a stream says it is delivering.
    pub polls_behind_stream: bool,
}

/// One method's requests, summed, as `SourceManager.requestStatAgg` keeps them.
#[napi(object)]
pub struct RequestTotals {
    pub method: String,
    pub count: u32,
    pub seconds: f64,
    pub response_blocks: Option<i64>,
    pub empty_response_count: u32,
}

#[napi(object)]
pub struct StreamDisconnects {
    pub reason: String,
    pub count: u32,
}

#[napi(object)]
pub struct HeightStreamSample {
    pub connect_count: u32,
    pub disconnects: Vec<StreamDisconnects>,
}

/// The `dispatch` of the JavaScript call being served on a thread, and the
/// feed it belongs to: another feed reached during the call, say one dropped
/// by a finalizer, dispatches on its own later.
#[derive(Clone, Copy)]
struct InCall {
    feed: *const ToJs,
    env: sys::napi_env,
    dispatch: sys::napi_value,
}

thread_local! {
    static DISPATCH_IN_CALL: Cell<Option<InCall>> = const { Cell::new(None) };
}

/// How the feed reaches JavaScript.
struct ToJs {
    later: DispatchLater,
    clock: Arc<dyn Clock>,
}

impl ToJs {
    fn new(later: DispatchLater, clock: &ClockHandle) -> ToJs {
        ToJs {
            later,
            clock: clock.clock(),
        }
    }

    /// Serves a call from JavaScript, dispatching what it sets off for this
    /// feed before it returns.
    fn in_call<R>(&self, dispatch: &Dispatch, call: impl FnOnce() -> R) -> R {
        /// Puts back what was in progress before, however the call ends, so a
        /// handle never outlives the call that passed it.
        struct Restore(Option<InCall>);
        impl Drop for Restore {
            fn drop(&mut self) {
                DISPATCH_IN_CALL.set(self.0);
            }
        }
        let value = dispatch.value();
        let _restore = Restore(DISPATCH_IN_CALL.replace(Some(InCall {
            feed: self,
            env: value.env,
            dispatch: value.value,
        })));
        call()
    }

    /// Answers a wait, holding the feed's decision about polling until
    /// JavaScript has had the answer.
    fn answer(&self, waiter_id: u32, height: u64, answered: Answered) {
        self.dispatch(
            FeedCall::Answer {
                waiter_id,
                height: block_u32(height),
            },
            move || drop(answered),
        );
    }

    /// Dispatches `call` within this feed's JavaScript call in progress on this
    /// thread, or else on the JavaScript thread's next turn, counted busy on
    /// the clock until it ran. `after` runs once it has.
    fn dispatch(&self, call: FeedCall, after: impl FnOnce() + 'static) {
        if let Some(in_call) = DISPATCH_IN_CALL
            .get()
            .filter(|in_call| std::ptr::eq(in_call.feed, self))
        {
            // Safety: set by `in_call` from the call's own arguments, and
            // cleared before the call returns, so the handle is live here.
            let dispatch = unsafe { Dispatch::from_napi_value(in_call.env, in_call.dispatch) };
            // What `dispatch` runs catches its own errors; anything that still
            // escapes is pending on the call and thrown when it returns.
            let _ = dispatch.and_then(|dispatch| dispatch.call(call));
            after();
            return;
        }
        self.dispatch_later(call, after);
    }

    /// Dispatches `call` on the JavaScript thread from wherever this runs.
    fn dispatch_later(&self, call: FeedCall, after: impl FnOnce() + 'static) {
        let busy = self.clock.busy();
        self.later.call_with_return_value(
            call,
            ThreadsafeFunctionCallMode::NonBlocking,
            move |_, _| {
                after();
                drop(busy);
                Ok(())
            },
        );
    }
}

struct JsSource {
    name: String,
    polling_interval: u32,
    can_stream: bool,
    to_js: Arc<ToJs>,
    pending: Mutex<HashMap<u32, HeightDone>>,
    next_request: AtomicU32,
}

impl JsSource {
    fn answer(&self, request: u32, outcome: Result<HeightOutcome, String>) {
        let done = self
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&request);
        if let Some(done) = done {
            done(outcome);
        }
    }
}

/// Closes a JavaScript source's stream when dropped.
struct JsStream {
    to_js: Arc<ToJs>,
}

impl Drop for JsStream {
    fn drop(&mut self) {
        self.to_js
            .dispatch(FeedCall::SetStream { enabled: false }, || {});
    }
}

impl HeightSource for JsSource {
    fn name(&self) -> &str {
        &self.name
    }

    fn polling_interval_millis(&self) -> u32 {
        self.polling_interval
    }

    fn request_height(&self, _clock: &Arc<dyn Clock>, done: HeightDone) {
        let request = self.next_request.fetch_add(1, Ordering::Relaxed);
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(request, done);
        self.to_js
            .dispatch(FeedCall::RequestHeight { request }, || {});
    }

    fn can_stream(&self) -> bool {
        self.can_stream
    }

    fn open_stream(
        &self,
        _clock: Arc<dyn Clock>,
        _sink: Arc<dyn StreamSink>,
    ) -> Option<StreamHandle> {
        if !self.can_stream {
            return None;
        }
        self.to_js
            .dispatch(FeedCall::SetStream { enabled: true }, || {});
        Some(Box::new(JsStream {
            to_js: self.to_js.clone(),
        }))
    }
}

#[napi]
pub struct HeightFeed {
    feed: Arc<Feed>,
    to_js: Arc<ToJs>,
    js_source: Option<Arc<JsSource>>,
}

fn feed_options(options: HeightFeedOptions) -> FeedOptions {
    FeedOptions {
        poll_timeout_millis: u64::from(options.poll_timeout_millis),
        retry: RetrySchedule {
            initial_millis: u64::from(options.retry_initial_millis),
            backoff_multiplicative: u64::from(options.retry_backoff_multiplicative),
            max_millis: u64::from(options.retry_max_millis),
        },
    }
}

fn make_feed(
    source: Arc<dyn HeightSource>,
    to_js: &ToJs,
    options: HeightFeedOptions,
    logger: &Logger,
    mut bound_fields_json: Vec<String>,
) -> Arc<Feed> {
    bound_fields_json.push(json!({ "source": source.name() }).to_string());
    Feed::new(
        source,
        to_js.clock.clone(),
        logger.bind(bound_fields_json),
        feed_options(options),
    )
}

#[napi]
impl HeightFeed {
    #[napi(factory)]
    pub fn for_source(
        source: &Source,
        options: HeightFeedOptions,
        clock: &ClockHandle,
        dispatch: DispatchLater,
        logger: &Logger,
        bound_fields_json: Vec<String>,
    ) -> HeightFeed {
        let to_js = Arc::new(ToJs::new(dispatch, clock));
        HeightFeed {
            feed: make_feed(
                Arc::new(source.height_source()),
                &to_js,
                options,
                logger,
                bound_fields_json,
            ),
            to_js,
            js_source: None,
        }
    }

    #[napi(factory)]
    pub fn for_js_source(
        source: JsHeightSource,
        options: HeightFeedOptions,
        clock: &ClockHandle,
        dispatch: DispatchLater,
        logger: &Logger,
        bound_fields_json: Vec<String>,
    ) -> HeightFeed {
        let to_js = Arc::new(ToJs::new(dispatch, clock));
        let js_source = Arc::new(JsSource {
            name: source.name,
            polling_interval: source.polling_interval,
            can_stream: source.can_stream,
            to_js: to_js.clone(),
            pending: Mutex::new(HashMap::new()),
            next_request: AtomicU32::new(0),
        });
        HeightFeed {
            feed: make_feed(
                js_source.clone(),
                &to_js,
                options,
                logger,
                bound_fields_json,
            ),
            to_js,
            js_source: Some(js_source),
        }
    }

    #[napi(getter)]
    pub fn known_height(&self) -> u32 {
        block_u32(self.feed.known_height())
    }

    /// Absent until the feed has asked for a stream.
    #[napi]
    pub fn sample(&self) -> Option<HeightStreamSample> {
        self.feed.sample().map(|sample| HeightStreamSample {
            connect_count: sample.connect_count,
            disconnects: sample
                .disconnects
                .into_iter()
                .map(|(reason, count)| StreamDisconnects { reason, count })
                .collect(),
        })
    }

    /// The requests the feed made since the last call, summed per method.
    #[napi]
    pub fn take_request_totals(&self) -> Vec<RequestTotals> {
        self.feed
            .take_request_totals()
            .into_iter()
            .map(|(method, total)| RequestTotals {
                method,
                count: total.count,
                seconds: total.seconds,
                response_blocks: total.response_blocks,
                empty_response_count: total.empty_response_count,
            })
            .collect()
    }

    #[napi]
    pub fn record_height(&self, height: u32, dispatch: Dispatch) {
        self.to_js.in_call(&dispatch, || {
            self.feed.record_height_observed(u64::from(height))
        });
    }

    #[napi]
    pub fn enable_stream(&self, dispatch: Dispatch) {
        self.to_js.in_call(&dispatch, || self.feed.enable_stream());
    }

    #[napi]
    pub fn stop(&self, dispatch: Dispatch) {
        self.to_js.in_call(&dispatch, || self.feed.stop());
    }

    /// Answers the wait once, with the first height above `wait.knownHeight`:
    /// before returning when the feed is already past it.
    #[napi]
    pub fn on_height_above(&self, wait: HeightWait, dispatch: Dispatch) -> HeightWaiter {
        let waiter_id = wait.waiter_id;
        let to_js = self.to_js.clone();
        let on_height =
            Box::new(move |height, answered: Answered| to_js.answer(waiter_id, height, answered));
        let handle = self.to_js.in_call(&dispatch, || {
            self.feed.on_height_above(
                u64::from(wait.known_height),
                u64::from(wait.interval_millis),
                wait.polls_behind_stream,
                on_height,
            )
        });
        HeightWaiter {
            handle,
            to_js: self.to_js.clone(),
        }
    }

    /// A JavaScript source's answer to a `RequestHeight`.
    #[napi]
    pub fn resolve_height(&self, request: u32, outcome: HeightAnswer, dispatch: Dispatch) {
        self.to_js.in_call(&dispatch, || {
            if let Some(source) = &self.js_source {
                source.answer(request, Ok(outcome.into()));
            }
        });
    }

    /// A JavaScript source threw instead of answering a `RequestHeight`.
    #[napi]
    pub fn height_threw(&self, request: u32, message: String, dispatch: Dispatch) {
        self.to_js.in_call(&dispatch, || {
            if let Some(source) = &self.js_source {
                source.answer(request, Err(message));
            }
        });
    }

    /// A height the open stream of a JavaScript source pushed.
    #[napi]
    pub fn push_height(&self, height: u32, dispatch: Dispatch) {
        self.to_js.in_call(&dispatch, || {
            self.feed.handle_pushed_height(None, u64::from(height))
        });
    }

    #[napi]
    pub fn push_live(&self, dispatch: Dispatch) {
        self.to_js.in_call(&dispatch, || {
            self.feed.handle_status(None, StreamStatus::Live)
        });
    }

    /// `reason` is a down reason's metric label, such as `closed` or
    /// `http-401`.
    #[napi]
    pub fn push_down(
        &self,
        reason: String,
        detail: Option<String>,
        dispatch: Dispatch,
    ) -> napi::Result<()> {
        let reason = DownReason::from_label(&reason).ok_or_else(|| {
            napi::Error::from_reason(format!(
                "No height stream down reason is labelled {reason}."
            ))
        })?;
        self.to_js.in_call(&dispatch, || {
            self.feed
                .handle_status(None, StreamStatus::Down { reason, detail })
        });
        Ok(())
    }
}

#[napi]
pub struct HeightWaiter {
    handle: WaiterHandle,
    to_js: Arc<ToJs>,
}

#[napi]
impl HeightWaiter {
    #[napi]
    pub fn unsubscribe(&self, dispatch: Dispatch) {
        self.to_js.in_call(&dispatch, || self.handle.unsubscribe());
    }

    #[napi]
    pub fn distrust_stream(&self, dispatch: Dispatch) {
        self.to_js
            .in_call(&dispatch, || self.handle.distrust_stream());
    }

    /// Takes effect from the next poll's sleep.
    #[napi]
    pub fn set_interval(&self, interval_millis: u32) {
        self.handle.set_interval(u64::from(interval_millis));
    }
}
