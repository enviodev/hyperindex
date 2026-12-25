//! The JavaScript threads that run one indexer's handlers: Node workers, which
//! the main thread starts when the run asks for them (the engine's
//! `handler_threads.rs`). Node can end a worker that runs out of memory, and
//! not the main thread, so that one runs handlers only when they load on no
//! worker, and in a test. All threads are handles on the same indexer, so they
//! share its engine, its storage and its connections; each keeps the in-memory
//! entities of its own chains.
//!
//! Only an indexer without a cross-chain entity runs on several: no handler
//! can then read what another chain's handler wrote, so no order between
//! chains is there to keep.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU32, Ordering};

use napi::Env;
use napi::bindgen_prelude::Function;
use napi_derive::napi;
use parking_lot::Mutex;
use serde_json::json;

use super::config::RunConfigHandle;
use super::registration::{ChainInputs, CompiledRegistrations};
use super::runtime::StartChain;
use super::{Indexer, SharedIndexer};
use crate::clock::ClockHandle;
use crate::engine::commits::Sequence;
use crate::engine::host::{Host, HostRequest};
use crate::heap_guard::{guard_main_thread, guard_worker};
use crate::js_thread::{JsCallback, JsThread};
use crate::logger::{Level, Logger};
use crate::storage::types::Sequence as StoredSequence;
use std::sync::Arc;

/// The memory a thread needs to be worth starting.
const MEMORY_PER_THREAD_BYTES: f64 = 1024. * 1024. * 1024.;

/// Of the memory, what the threads' heaps may take together. The rest is for
/// what Rust and Node keep outside them.
const HEAPS_PART: f64 = 0.75;

const MAIN_THREAD_OUT_OF_MEMORY_MESSAGE: &str = "The handlers ran out of memory. Start the indexer again: it goes on after the last blocks it saved, with fewer of them at a time. If this repeats, keep less in entities, effect results and variables of the handler files, or give the indexer more memory.";

/// How many threads may run the handlers of `chain_count` chains: at most one
/// per chain, and as many as the memory is for.
fn most_threads(chain_count: usize, memory_bytes: f64) -> usize {
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a positive number of gigabytes"
    )]
    let by_memory = (memory_bytes / MEMORY_PER_THREAD_BYTES) as usize;
    chain_count.min(by_memory).max(1)
}

/// What each of `thread_count` heaps may take to begin with: it grows past it
/// while there is memory. One that replaces another is there beside it for a
/// while, even when only one at a time runs handlers.
fn heap_bytes(thread_count: usize, memory_bytes: f64) -> f64 {
    #[expect(clippy::cast_precision_loss, reason = "a handful of threads")]
    let heap_count = thread_count.max(2) as f64;
    HEAPS_PART * memory_bytes / heap_count
}

/// The threads of one indexer.
pub(super) struct HandlerThreads {
    /// Those ready before the run starts, which take them.
    before_start: Vec<(usize, Arc<Host>)>,
    /// How many may run at once.
    pub most: usize,
    /// What the process may use. 0 when nothing limits it.
    pub memory_limit_bytes: f64,
    /// An effect saves deliveries, which the thread that ran the handler keeps
    /// sending: the chains stay on the first thread.
    pub sends_deliveries: bool,
    /// Whether another thread can be started.
    can_start: bool,
    /// What the handler files registered on the first thread.
    registered: Option<CompiledRegistrations>,
}

/// What the run starts with.
pub(super) struct StartingThreads {
    /// Of the threads other than the main one.
    pub hosts: Vec<Arc<Host>>,
    pub registrations: CompiledRegistrations,
    pub max_handler_threads: usize,
    /// Whether chains can go on on another thread than the one they are on.
    pub can_move_chains: bool,
    pub memory_limit_bytes: f64,
}

impl HandlerThreads {
    pub(super) fn main_only() -> HandlerThreads {
        HandlerThreads {
            before_start: Vec::new(),
            most: 1,
            memory_limit_bytes: 0.,
            sends_deliveries: false,
            can_start: false,
            registered: None,
        }
    }

    /// The threads ready before the run, which runs the handlers as the main
    /// thread's `own` registrations number them, or else as the first one's.
    pub(super) fn take_starting(
        &mut self,
        own: Option<&CompiledRegistrations>,
    ) -> napi::Result<StartingThreads> {
        let registrations = own
            .cloned()
            .or_else(|| self.registered.take())
            .ok_or_else(|| napi::Error::from_reason("No thread has loaded the handlers."))?;
        self.registered = Some(registrations.clone());
        let mut threads = std::mem::take(&mut self.before_start);
        threads.sort_by_key(|(thread_index, _)| *thread_index);
        Ok(StartingThreads {
            hosts: threads.into_iter().map(|(_, host)| host).collect(),
            registrations,
            max_handler_threads: self.max_threads(),
            can_move_chains: self.can_start && !self.sends_deliveries,
            memory_limit_bytes: self.memory_limit_bytes,
        })
    }

    fn max_threads(&self) -> usize {
        if self.sends_deliveries { 1 } else { self.most }
    }
}

#[napi]
impl Indexer {
    /// Lets the run use several threads, within the memory the process may
    /// use, and returns how many bytes of heap each may take. Called before the
    /// first one starts.
    #[napi]
    pub fn allow_handler_threads(&self, memory_bytes: f64) -> napi::Result<f64> {
        let config = &self.indexing()?.chains.config;
        let memory_bytes = config
            .settings
            .memory_limit_mb
            .map_or(memory_bytes, |by_test| f64::from(by_test) * 1024. * 1024.);
        let chain_count = config.startup.chains.len();
        let mut threads = self.handler_threads.lock();
        let can_split = config.schema.sequence == StoredSequence::PerChain;
        let by_test = config
            .settings
            .handler_threads
            .map(|count| (count as usize).min(chain_count).max(1));
        threads.most = match by_test {
            _ if !can_split => 1,
            Some(count) => count,
            // Whoever starts a process per `--chain` already splits the machine.
            None if config.startup.isolated => 1,
            None => most_threads(chain_count, memory_bytes),
        };
        threads.can_start = true;
        threads.memory_limit_bytes = memory_bytes;
        let heap_bytes = heap_bytes(threads.most, memory_bytes);
        Ok(match by_test {
            // A test forces more threads than the memory is for.
            Some(_) => heap_bytes.max(HEAPS_PART * MEMORY_PER_THREAD_BYTES),
            None => heap_bytes,
        })
    }

    /// How many threads to have before the run starts, which asks for more
    /// itself. Read once the first one has loaded the handlers.
    #[napi]
    pub fn handler_threads_at_start(&self) -> napi::Result<u32> {
        let is_set_by_test = self
            .indexing()?
            .chains
            .config
            .settings
            .handler_threads
            .is_some();
        // Several would drop to one as soon as a caught-up run started.
        let count = if is_set_by_test && !self.is_realtime() {
            self.handler_threads.lock().max_threads()
        } else {
            1
        };
        Ok(u32::try_from(count).unwrap_or(1))
    }

    /// Hands this thread, ready to run handlers, over to the run: `dispatch`
    /// takes what the loops ask of it.
    #[napi]
    pub fn attach_handler_thread(
        &self,
        env: Env,
        registrations: &CompiledRegistrations,
        dispatch: Function<HostRequest, ()>,
        clock: &ClockHandle,
    ) -> napi::Result<()> {
        let host = Arc::new(Host::new(
            JsThread::of(env)?,
            clock.clock(),
            JsCallback::new(env, &dispatch)?,
        ));
        {
            let mut threads = self.handler_threads.lock();
            // An item names its handler by where the first thread registered it.
            let registered = threads
                .registered
                .get_or_insert_with(|| registrations.clone());
            if registered.by_chain != registrations.by_chain {
                return Err(napi::Error::from_reason(
                    "the handler files registered other handlers than on the first thread. Register the same ones each time they load.",
                ));
            }
        }
        self.guard_worker_heap(env)?;
        match self.engine_if_started() {
            Some(engine) => engine.add_handler_thread(host),
            None => {
                let mut threads = self.handler_threads.lock();
                threads.before_start.push((self.thread_index, host));
            }
        }
        Ok(())
    }

    /// Whether the thread ended because its memory ran out, and the run goes on
    /// without it.
    #[napi]
    pub fn has_run_out_of_memory(&self, thread_index: u32) -> bool {
        self.engine_if_started()
            .is_some_and(|engine| engine.host(thread_index as usize).is_out_of_memory())
    }

    /// Another thread can't run handlers.
    #[napi]
    pub fn refuse_handler_thread(&self) {
        match self.engine_if_started() {
            Some(engine) => engine.refuse_handler_thread(),
            None => {
                let mut threads = self.handler_threads.lock();
                threads.most = 1;
                threads.can_start = false;
            }
        }
    }

    /// Lets handler thread `threadIndex` open the indexer, once, by the id this
    /// returns (`openSharedRun`).
    #[napi]
    pub fn share(&self, config: &RunConfigHandle, logger: &Logger, thread_index: u32) -> u32 {
        static NEXT_ID: AtomicU32 = AtomicU32::new(0);
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        SHARED_RUNS.lock().insert(
            id,
            SharedRun {
                thread_index: thread_index as usize,
                indexer: self.shared.clone(),
                config: config.clone(),
                logger: logger.clone(),
            },
        );
        id
    }
}

/// How the run survives a thread's heap filling up (`heap_guard`).
impl Indexer {
    pub(super) fn guard_main_heap(&self, logger: &Logger) {
        let logger = logger.clone();
        let end_process = Box::new(move || {
            let bound = logger.bind(Vec::new());
            bound.log(Level::ERROR, MAIN_THREAD_OUT_OF_MEMORY_MESSAGE, &json!({}));
            logger.flush();
            // SAFETY: ends the process without running any more of this thread,
            // whose JavaScript has no memory to run in.
            unsafe { libc::_exit(1) }
        });
        let memory_bytes = self.handler_threads.lock().memory_limit_bytes;
        // A test's run has no limit to keep to.
        if memory_bytes > 0. {
            guard_main_thread(memory_bytes, end_process);
        }
    }

    fn guard_worker_heap(&self, env: Env) -> napi::Result<()> {
        let memory_bytes = self.handler_threads.lock().memory_limit_bytes;
        if memory_bytes == 0. {
            return Ok(());
        }
        // The indexer outlives its threads, and isn't to be kept by them.
        let shared = Arc::downgrade(&self.shared);
        let thread_index = self.thread_index;
        let before_end = Box::new(move || {
            let Some(shared) = shared.upgrade() else {
                return;
            };
            let indexer = Indexer {
                shared,
                thread_index,
            };
            if let Some(engine) = indexer.engine_if_started() {
                engine.run_out_of_memory(thread_index);
            }
        });
        guard_worker(env, memory_bytes, before_end)
    }
}

pub(super) fn chains_with_handlers(
    chains: Vec<StartChain>,
    registrations: &CompiledRegistrations,
) -> napi::Result<Vec<(StartChain, ChainInputs)>> {
    chains
        .into_iter()
        .map(|chain| {
            let handlers = registrations.chain_handlers(chain.chain_id)?;
            Ok((chain, handlers))
        })
        .collect()
}

/// What a thread needs to run handlers of an indexer the main thread made. A
/// JavaScript object belongs to the thread it was made on, so what crosses is
/// what Rust keeps behind each.
struct SharedRun {
    thread_index: usize,
    indexer: Arc<SharedIndexer>,
    config: RunConfigHandle,
    logger: Logger,
}

static SHARED_RUNS: Mutex<BTreeMap<u32, SharedRun>> = Mutex::new(BTreeMap::new());

/// A run another thread shares, as this thread's own JavaScript objects.
#[napi(js_name = "SharedRun")]
pub struct SharedRunHandle(SharedRun);

/// The run shared as `id`.
#[napi]
pub(crate) fn open_shared_run(id: u32) -> napi::Result<SharedRunHandle> {
    let run = SHARED_RUNS.lock().remove(&id).ok_or_else(|| {
        napi::Error::from_reason("Internal error: the indexer is no longer shared.")
    })?;
    Ok(SharedRunHandle(run))
}

#[napi]
impl SharedRunHandle {
    #[napi]
    pub fn indexer(&self) -> Indexer {
        Indexer {
            shared: self.0.indexer.clone(),
            thread_index: self.0.thread_index,
        }
    }

    #[napi]
    pub fn config(&self) -> RunConfigHandle {
        self.0.config.clone()
    }

    #[napi]
    pub fn logger(&self) -> Logger {
        self.0.logger.clone()
    }
}

impl From<StoredSequence> for Sequence {
    fn from(sequence: StoredSequence) -> Self {
        match sequence {
            StoredSequence::PerChain => Sequence::PerChain,
            StoredSequence::SharedAcrossChains => Sequence::SharedAcrossChains,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    const GB: f64 = MEMORY_PER_THREAD_BYTES;

    #[test]
    fn takes_as_many_threads_as_the_chains_and_the_memory_allow() {
        assert_eq!(
            [
                most_threads(1, 64. * GB),
                most_threads(8, 64. * GB),
                most_threads(8, 2.9 * GB),
                most_threads(8, 0.5 * GB),
            ],
            [1, 8, 2, 1]
        );
    }

    #[test]
    fn threads_share_the_memory_for_heaps() {
        assert_eq!(
            [
                heap_bytes(1, 4. * GB),
                heap_bytes(3, 4. * GB),
                heap_bytes(3, 24. * GB),
                heap_bytes(1, 0.5 * GB),
            ],
            [1.5 * GB, GB, 6. * GB, 0.1875 * GB]
        );
    }
}
