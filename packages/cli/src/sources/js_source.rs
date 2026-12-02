//! A source implemented in JavaScript, which tests and `simulate` use: the
//! fetch loop calls it like any other source, and every call crosses to
//! JavaScript as a [`SourceCall`] through the one `dispatch` function it was
//! made with, on the JavaScript thread in the order it was made
//! ([`JsThread`]). JavaScript answers through the methods below with the
//! call's id. A production source never comes through here.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use futures_util::future::BoxFuture;
use napi::bindgen_prelude::Function;
use napi::Env;
use napi_derive::napi;
use tokio::sync::oneshot;

use super::data_source::{DataSource, SourceBug};
use super::failure::SourceFailure;
use super::heights::feed::{HeightDone, HeightOutcome, HeightSource, StreamHandle};
use super::heights::stream::{DownReason, StreamSink, StreamStatus};
use super::request_stats::RequestStat;
use super::source::{BlockHashesAnswer, ItemsAnswer, ItemsQuery, SourceFor};
use crate::address_store::AddressSet;
use crate::chain_buffer::page::Page;
use crate::clock::{Clock, ClockHandle};
use crate::js_thread::{run_woken, Delivery, JsCallback, JsThread};

/// What the fetch loop asks of a JavaScript source. Each call but the last
/// three is answered through the source's `answer*` methods with its `call`.
#[napi(discriminant = "kind", object_from_js = false)]
pub enum SourceCall {
    GetHeight {
        call: u32,
    },
    GetItems {
        call: u32,
        query: ItemsQuery,
        address_set: AddressSet,
    },
    GetBlockHashes {
        call: u32,
        block_numbers: Vec<u32>,
    },
    /// Open or close the source's height stream, which reports through
    /// `pushHeight` and `pushStatus`.
    SetStream {
        enabled: bool,
    },
    OnReorg,
}

#[napi(object)]
pub struct JsSourceInfo {
    pub name: String,
    pub source_for: SourceFor,
    pub polling_interval: u32,
    pub powered_by_hyper_sync: bool,
    pub can_read_block_hashes: bool,
    /// Whether it has a height stream to open.
    pub can_stream: bool,
}

enum Pending {
    Height(HeightDone),
    Items(oneshot::Sender<Result<ItemsAnswer, SourceBug>>),
    BlockHashes(oneshot::Sender<Result<BlockHashesAnswer, SourceBug>>),
}

struct Inner {
    info: JsSourceInfo,
    dispatch: JsCallback<SourceCall>,
    js_thread: Arc<JsThread>,
    clock: Arc<dyn Clock>,
    pending: Mutex<HashMap<u32, Pending>>,
    next_call: AtomicU32,
    /// The open stream's sink, while one is open.
    stream: Mutex<Option<Arc<dyn StreamSink>>>,
    /// Its indexer stopped: a call still on its way is dropped, so it can't
    /// reach a source the next run asks of.
    stopped: Arc<AtomicBool>,
}

impl Inner {
    /// Hands `call` to JavaScript, counted busy on the clock until it ran.
    /// The fetch loop's calls arrive right after the step that made them; the
    /// height feed's (a poll, the stream) on JavaScript's next turn, as the
    /// feed's own work.
    fn send(&self, call: SourceCall) {
        let is_feeds = matches!(
            call,
            SourceCall::GetHeight { .. } | SourceCall::SetStream { .. }
        );
        let is_closing = matches!(call, SourceCall::SetStream { enabled: false });
        let stopped = self.stopped.clone();
        let dispatch = self.dispatch.clone();
        let delivery: Delivery = Box::new(move |env| {
            if stopped.load(Ordering::SeqCst) && !is_closing {
                return Ok(());
            }
            dispatch.call(env, call)
        });
        if is_feeds {
            self.js_thread
                .deliver_next_turn(self.clock.busy(), delivery);
        } else {
            self.js_thread.deliver(self.clock.busy(), delivery);
        }
    }

    /// A call made after its indexer stopped is dropped here, and its caller
    /// hears so at once.
    fn park(&self, pending: Pending) -> u32 {
        let call = self.next_call.fetch_add(1, Ordering::Relaxed);
        // Checked under the lock `stop` clears the calls with, so a call can't
        // be parked after that clear.
        let mut calls = self.pending.lock().unwrap();
        if !self.stopped.load(Ordering::SeqCst) {
            calls.insert(call, pending);
        }
        call
    }

    fn take(&self, call: u32) -> Option<Pending> {
        self.pending.lock().unwrap().remove(&call)
    }
}

/// A JavaScript source, as the fetch loop holds it.
#[napi]
#[derive(Clone)]
pub struct JsSource {
    inner: Arc<Inner>,
}

fn sink(inner: &Inner) -> Option<Arc<dyn StreamSink>> {
    inner.stream.lock().unwrap().clone()
}

#[napi]
impl JsSource {
    #[napi(factory)]
    pub fn make(
        env: Env,
        info: JsSourceInfo,
        clock: &ClockHandle,
        dispatch: Function<SourceCall, ()>,
    ) -> napi::Result<JsSource> {
        Ok(JsSource {
            inner: Arc::new(Inner {
                info,
                dispatch: JsCallback::new(dispatch.create_ref()?),
                js_thread: JsThread::of(&env)?,
                clock: clock.clock(),
                pending: Mutex::new(HashMap::new()),
                next_call: AtomicU32::new(0),
                stream: Mutex::new(None),
                stopped: Arc::default(),
            }),
        })
    }

    #[napi]
    pub fn answer_height(
        &self,
        env: Env,
        call: u32,
        height: Option<u32>,
        failure: Option<SourceFailure>,
        request_stats: Vec<RequestStat>,
    ) {
        if let Some(Pending::Height(done)) = self.inner.take(call) {
            done(Ok(HeightOutcome {
                result: match failure {
                    Some(failure) => Err(failure),
                    None => Ok(u64::from(height.unwrap_or(0))),
                },
                request_stats,
            }));
        }
        run_woken(&env);
    }

    #[napi]
    pub fn answer_items(
        &self,
        env: Env,
        call: u32,
        page: Option<&Page>,
        latest_fetched_block_number: Option<u32>,
        known_height: Option<u32>,
        failure: Option<SourceFailure>,
        request_stats: Vec<RequestStat>,
    ) {
        if let Some(Pending::Items(answer)) = self.inner.take(call) {
            let _ = answer.send(Ok(match (failure, page) {
                (failure, None) | (failure @ Some(_), _) => ItemsAnswer::Failed {
                    failure: failure.unwrap_or(SourceFailure::Backoff {
                        message: "A JavaScript source answered without a page".to_string(),
                        backoff_millis: None,
                        cause: None,
                    }),
                    request_stats,
                },
                (None, Some(page)) => ItemsAnswer::Fetched {
                    page: Page::from_data(page.take()),
                    latest_fetched_block_number: latest_fetched_block_number.unwrap_or(0),
                    known_height,
                    request_stats,
                },
            }));
        }
        run_woken(&env);
    }

    #[napi]
    pub fn answer_block_hashes(
        &self,
        env: Env,
        call: u32,
        page: Option<&Page>,
        failure: Option<SourceFailure>,
        request_stats: Vec<RequestStat>,
    ) {
        if let Some(Pending::BlockHashes(answer)) = self.inner.take(call) {
            let _ = answer.send(Ok(match (failure, page) {
                (None, Some(page)) => BlockHashesAnswer::Hashes {
                    page: Page::from_data(page.take()),
                    request_stats,
                },
                (failure, _) => BlockHashesAnswer::Failed {
                    failure: failure.unwrap_or(SourceFailure::Backoff {
                        message: "A JavaScript source answered without a page".to_string(),
                        backoff_millis: None,
                        cause: None,
                    }),
                    request_stats,
                },
            }));
        }
        run_woken(&env);
    }

    /// The call threw instead of answering: a bug in the source, which stops
    /// the indexer.
    #[napi]
    pub fn threw(&self, env: Env, call: u32, message: String) {
        match self.inner.take(call) {
            Some(Pending::Height(done)) => done(Err(message)),
            Some(Pending::Items(answer)) => {
                let _ = answer.send(Err(message));
            }
            Some(Pending::BlockHashes(answer)) => {
                let _ = answer.send(Err(message));
            }
            None => {}
        }
        run_woken(&env);
    }

    #[napi]
    pub fn push_height(&self, env: Env, height: u32) {
        if let Some(sink) = sink(&self.inner) {
            sink.on_height(u64::from(height));
        }
        run_woken(&env);
    }

    #[napi]
    pub fn push_live(&self) {
        if let Some(sink) = sink(&self.inner) {
            sink.on_status(StreamStatus::Live);
        }
    }

    /// `label` is the reason's metric label (`closed`, `http-401`).
    #[napi]
    pub fn push_down(&self, label: String, detail: Option<String>) -> napi::Result<()> {
        let reason = DownReason::from_label(&label).ok_or_else(|| {
            napi::Error::from_reason(format!("No height stream down reason is labelled {label}."))
        })?;
        if let Some(sink) = sink(&self.inner) {
            sink.on_status(StreamStatus::Down { reason, detail });
        }
        Ok(())
    }
}

impl JsSource {
    pub(crate) fn data_source(&self) -> Arc<dyn DataSource> {
        Arc::new(self.clone())
    }
}

/// Closes the stream when dropped.
struct JsStream {
    inner: Arc<Inner>,
}

impl Drop for JsStream {
    fn drop(&mut self) {
        *self.inner.stream.lock().unwrap() = None;
        self.inner.send(SourceCall::SetStream { enabled: false });
    }
}

impl DataSource for JsSource {
    fn name(&self) -> &str {
        &self.inner.info.name
    }

    fn source_for(&self) -> SourceFor {
        self.inner.info.source_for
    }

    fn polling_interval(&self) -> u32 {
        self.inner.info.polling_interval
    }

    fn powered_by_hyper_sync(&self) -> bool {
        self.inner.info.powered_by_hyper_sync
    }

    fn can_read_block_hashes(&self) -> bool {
        self.inner.info.can_read_block_hashes
    }

    fn on_reorg(&self) {
        self.inner.send(SourceCall::OnReorg);
    }

    /// Calls still waiting for JavaScript end unanswered, and the dispatch
    /// function is released after the stream's closing call, on the turn that
    /// carries it.
    fn stop(&self) {
        self.inner.stopped.store(true, Ordering::SeqCst);
        let pending = std::mem::take(&mut *self.inner.pending.lock().unwrap());
        drop(pending);
        self.inner
            .dispatch
            .release(&self.inner.js_thread, self.inner.clock.busy(), true);
    }

    fn get_items(
        &self,
        query: ItemsQuery,
        address_set: AddressSet,
    ) -> BoxFuture<'static, Result<ItemsAnswer, SourceBug>> {
        let (answer, answered) = oneshot::channel();
        let call = self.inner.park(Pending::Items(answer));
        self.inner.send(SourceCall::GetItems {
            call,
            query,
            address_set,
        });
        Box::pin(async move {
            answered
                .await
                .unwrap_or_else(|_| Err("The source dropped a call unanswered".to_string()))
        })
    }

    fn get_block_hashes(
        &self,
        block_numbers: Vec<u32>,
    ) -> BoxFuture<'static, Result<BlockHashesAnswer, SourceBug>> {
        let (answer, answered) = oneshot::channel();
        let call = self.inner.park(Pending::BlockHashes(answer));
        self.inner.send(SourceCall::GetBlockHashes {
            call,
            block_numbers,
        });
        Box::pin(async move {
            answered
                .await
                .unwrap_or_else(|_| Err("The source dropped a call unanswered".to_string()))
        })
    }

    fn height_source(&self) -> Arc<dyn HeightSource> {
        Arc::new(self.clone())
    }
}

impl HeightSource for JsSource {
    fn name(&self) -> &str {
        &self.inner.info.name
    }

    fn polling_interval_millis(&self) -> u32 {
        self.inner.info.polling_interval
    }

    fn request_height(&self, _clock: &Arc<dyn Clock>, done: HeightDone) {
        let call = self.inner.park(Pending::Height(done));
        self.inner.send(SourceCall::GetHeight { call });
    }

    fn can_stream(&self) -> bool {
        self.inner.info.can_stream
    }

    fn open_stream(
        &self,
        _clock: Arc<dyn Clock>,
        sink: Arc<dyn StreamSink>,
    ) -> Option<StreamHandle> {
        if !self.inner.info.can_stream {
            return None;
        }
        *self.inner.stream.lock().unwrap() = Some(sink);
        self.inner.send(SourceCall::SetStream { enabled: true });
        Some(Box::new(JsStream {
            inner: self.inner.clone(),
        }))
    }
}
