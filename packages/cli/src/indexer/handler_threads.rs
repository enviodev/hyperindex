//! The JavaScript threads that run one indexer's handlers: Node workers, which
//! the main thread starts when the run asks for them (the engine's
//! `handler_threads.rs`). Node can end a worker that runs out of memory, and
//! not the main thread, so that one runs handlers only in a test. All threads
//! are handles on the same indexer, so they share its engine, its storage and
//! its connections; each keeps the in-memory entities of its own chains.
//!
//! Only an indexer without a cross-chain entity runs on several: no handler
//! can then read what another chain's handler wrote, so no order between
//! chains is there to keep.

use std::cell::Cell;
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
use crate::engine::handler_threads::no_more_threads_message;
use crate::engine::host::{Host, HostRequest};
use crate::heap_guard::guard_worker;
use crate::js_thread::{JsCallback, JsThread};
use crate::logger::{Level, Logger};
use crate::storage::types::Sequence as StoredSequence;
use std::sync::Arc;

/// The memory a thread needs to be worth starting.
const MEMORY_PER_THREAD_BYTES: f64 = 1024. * 1024. * 1024.;

/// Of the memory, what the threads' heaps may take together. The rest is for
/// what Rust and Node keep outside them.
const HEAPS_PART: f64 = 0.75;

const SENDS_DELIVERIES: &str = "All chains run on one thread, as an effect has `mode: \"durableDeliveryAfterCommit\"`. An error in a handler stops all of them then, and not only its own chain.";
const LITTLE_MEMORY: &str = "All chains run on one thread, as a second one takes at least 2 GB of memory. Give the indexer more memory for faster indexing.";

/// `restart` is the command that indexes from the start again.
fn shared_entities(is_by_default: bool, restart: &str) -> String {
    let change = if is_by_default {
        "set `disable_default_cross_chain: true` in config.yaml"
    } else {
        "remove `@crossChain` from schema.graphql"
    };
    format!(
        "All chains run on one thread, as they share entities. If no chain needs what another one saves, {change} for faster indexing, and run `{restart}`, which indexes from the start again. Each chain then has entities of its own."
    )
}

/// How many threads may run the handlers of `chain_count` chains: at most one
/// per chain, and as many as the memory is for and the settings allow. One for
/// a run of `--chain`: whoever starts a process for each part of the chains
/// already splits the machine.
fn most_threads(
    chain_count: usize,
    memory_bytes: f64,
    max_handler_threads: u32,
    is_isolated: bool,
) -> usize {
    if is_isolated {
        return 1;
    }
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a positive number of gigabytes"
    )]
    let by_memory = (memory_bytes / MEMORY_PER_THREAD_BYTES) as usize;
    chain_count
        .min(by_memory)
        .min(max_handler_threads as usize)
        .max(1)
}

/// What each of `thread_count` heaps may take to begin with: it grows past it
/// while there is memory. One that replaces another is there beside it for a
/// while, even when only one at a time runs handlers.
fn heap_bytes(thread_count: usize, memory_bytes: f64) -> f64 {
    #[expect(clippy::cast_precision_loss, reason = "a handful of threads")]
    let heap_count = thread_count.max(2) as f64;
    HEAPS_PART * memory_bytes / heap_count
}

/// The largest heap the user lets a thread have, as `flags` of Node say.
fn max_heap_bytes(flags: &[String]) -> Option<f64> {
    flags
        .iter()
        .filter_map(|flag| {
            let (name, megabytes) = flag.split_once('=')?;
            let is_max_heap = name.replace('_', "-") == "--max-old-space-size";
            is_max_heap.then(|| megabytes.parse::<f64>().ok()).flatten()
        })
        .rfind(|&megabytes| megabytes > 0.)
        .map(|megabytes| megabytes * 1024. * 1024.)
}

/// Why a thread is gone.
#[napi(string_enum)]
pub enum ThreadEnd {
    /// The run goes on without it.
    GivenUp,
    OutOfMemory,
    /// Its own code ended it.
    Exited,
}

thread_local! {
    /// Whether the run has this thread run handlers.
    static IS_READY: Cell<bool> = const { Cell::new(false) };
}

/// The threads of one indexer.
pub(super) struct HandlerThreads {
    /// Those ready before the run starts, which take them.
    before_start: Vec<(usize, Arc<Host>)>,
    /// How many may run at once.
    pub most: usize,
    /// What the process may use. 0 when nothing limits it.
    pub memory_limit_bytes: f64,
    /// What no thread's heap grows past, as the user asks.
    max_heap_bytes: Option<f64>,
    /// That limit as a number of times what a heap starts with.
    max_heap_growth: f64,
    /// Those that took all memory before they were ready to run handlers.
    out_of_memory_as_they_load: Vec<usize>,
    /// Why all chains share a thread that could each have their own.
    why_one_thread: Option<String>,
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
    /// How many times what it starts with a heap may take, by the user's limit.
    pub max_heap_growth: f64,
    pub why_one_thread: Option<String>,
}

impl HandlerThreads {
    pub(super) fn main_only() -> HandlerThreads {
        HandlerThreads {
            before_start: Vec::new(),
            most: 1,
            memory_limit_bytes: 0.,
            max_heap_bytes: None,
            max_heap_growth: f64::INFINITY,
            out_of_memory_as_they_load: Vec::new(),
            why_one_thread: None,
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
            can_move_chains: self.can_replace(),
            memory_limit_bytes: self.memory_limit_bytes,
            max_heap_growth: self.max_heap_growth,
            why_one_thread: if self.sends_deliveries && self.most > 1 {
                Some(SENDS_DELIVERIES.to_string())
            } else {
                self.why_one_thread.take()
            },
        })
    }

    fn can_replace(&self) -> bool {
        self.can_start && !self.sends_deliveries
    }

    fn max_threads(&self) -> usize {
        if self.sends_deliveries { 1 } else { self.most }
    }
}

#[napi]
impl Indexer {
    /// Lets the run use several threads, within the memory the process may
    /// use, and returns how many bytes of heap each may take. `node_flags` are
    /// those the process started with. Called before the first one starts.
    #[napi]
    pub fn allow_handler_threads(
        &self,
        memory_bytes: f64,
        node_flags: Vec<String>,
    ) -> napi::Result<f64> {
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
            None => most_threads(
                chain_count,
                memory_bytes,
                config.settings.max_handler_threads,
                config.startup.isolated,
            ),
        };
        threads.why_one_thread = if chain_count < 2 {
            None
        } else if !can_split {
            let run = config.startup.run_command.name();
            let restart = config.startup.command(&format!("{run} --restart"));
            Some(shared_entities(config.host.default_cross_chain, &restart))
        } else {
            let has_little_memory = memory_bytes < 2. * MEMORY_PER_THREAD_BYTES;
            (threads.most == 1 && has_little_memory && !config.startup.isolated)
                .then(|| LITTLE_MEMORY.to_string())
        };
        threads.can_start = true;
        threads.memory_limit_bytes = memory_bytes;
        threads.max_heap_bytes = max_heap_bytes(&node_flags);
        let heap_bytes = heap_bytes(threads.most, memory_bytes);
        let heap_bytes = match by_test {
            // A test forces more threads than the memory is for.
            Some(_) => heap_bytes.max(HEAPS_PART * MEMORY_PER_THREAD_BYTES),
            None => heap_bytes,
        };
        let max_bytes = threads.max_heap_bytes.unwrap_or(f64::INFINITY);
        let heap_bytes = heap_bytes.min(max_bytes);
        threads.max_heap_growth = max_bytes / heap_bytes;
        Ok(heap_bytes)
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
        IS_READY.set(true);
        match self.engine_if_started() {
            Some(engine) => engine.add_handler_thread(self.thread_index, host),
            None => {
                let mut threads = self.handler_threads.lock();
                threads.before_start.push((self.thread_index, host));
            }
        }
        Ok(())
    }

    /// Says that a thread is gone, and returns why.
    #[napi]
    pub fn handler_thread_exited(&self, thread_index: u32, was_ready: bool) -> ThreadEnd {
        let thread_index = thread_index as usize;
        if let Ok(storage) = self.storage() {
            storage.release_held_by(thread_index);
        }
        let is_out_of_memory = {
            let loading = &mut self.handler_threads.lock().out_of_memory_as_they_load;
            let place = loading.iter().position(|&index| index == thread_index);
            place.map(|place| loading.swap_remove(place)).is_some()
        };
        let is_given_up = was_ready
            && self
                .engine_if_started()
                .is_some_and(|engine| engine.handler_thread_exited(thread_index));
        match (is_given_up, is_out_of_memory) {
            (true, _) => ThreadEnd::GivenUp,
            (false, true) => ThreadEnd::OutOfMemory,
            (false, false) => ThreadEnd::Exited,
        }
    }

    /// Whether the run goes on on another thread when a handler throws on this
    /// one. Otherwise it stops.
    #[napi]
    pub fn can_replace_handler_thread(&self) -> bool {
        self.handler_threads.lock().can_replace()
    }

    /// Another thread can't run handlers.
    #[napi]
    pub fn refuse_handler_thread(&self, reason: String, logger: &Logger) {
        match self.engine_if_started() {
            Some(engine) => engine.refuse_handler_thread(reason),
            None => {
                logger.bind(Vec::new()).log(
                    Level::WARN,
                    &no_more_threads_message(&reason),
                    &json!({}),
                );
                let mut threads = self.handler_threads.lock();
                threads.most = 1;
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
    fn guard_worker_heap(&self, env: Env) -> napi::Result<()> {
        let (memory_bytes, max_heap_bytes) = {
            let threads = self.handler_threads.lock();
            (threads.memory_limit_bytes, threads.max_heap_bytes)
        };
        // A test's run has no limit to keep to.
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
            match indexer.engine_if_started() {
                Some(engine) if IS_READY.get() => engine.run_out_of_memory(thread_index),
                _ => indexer
                    .handler_threads
                    .lock()
                    .out_of_memory_as_they_load
                    .push(thread_index),
            }
        });
        guard_worker(env, memory_bytes, max_heap_bytes, before_end)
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

/// The run shared as `id`. Guards this thread's heap from here on: handler files
/// can take all memory as they load.
#[napi]
pub(crate) fn open_shared_run(env: Env, id: u32) -> napi::Result<SharedRunHandle> {
    let run = SHARED_RUNS.lock().remove(&id).ok_or_else(|| {
        napi::Error::from_reason("Internal error: the indexer is no longer shared.")
    })?;
    let handle = SharedRunHandle(run);
    handle.indexer().guard_worker_heap(env)?;
    Ok(handle)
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
                most_threads(1, 64. * GB, 4, false),
                most_threads(8, 64. * GB, 4, false),
                most_threads(8, 64. * GB, 6, false),
                most_threads(8, 2.9 * GB, 4, false),
                most_threads(8, 0.5 * GB, 4, false),
                most_threads(8, 64. * GB, 4, true),
            ],
            [1, 4, 6, 2, 1, 1]
        );
    }

    #[test]
    fn reads_the_largest_heap_the_user_allows() {
        let read = |flags: &[&str]| {
            let flags: Vec<String> = flags.iter().map(|&flag| flag.to_string()).collect();
            max_heap_bytes(&flags)
        };
        assert_eq!(
            [
                read(&["--enable-source-maps"]),
                read(&["--max-old-space-size=4096", "--no-warnings"]),
                // Node takes the last one, however it is spelled.
                read(&["--max-old-space-size=4096", "--max_old_space_size=512"]),
                read(&["--max-old-space-size="]),
            ],
            [None, Some(4. * GB), Some(0.5 * GB), None]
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
