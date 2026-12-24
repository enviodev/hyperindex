//! The JavaScript threads that run one indexer's handlers: the main thread,
//! which starts the run, and the Node worker threads the run asks for (the
//! engine's `handler_threads.rs`). All of them are handles on the same indexer,
//! so they share its engine, its storage and its connections; each keeps the
//! in-memory entities of its own chains.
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

use super::config::RunConfigHandle;
use super::registration::{ChainInputs, CompiledChain, CompiledRegistrations};
use super::runtime::StartChain;
use super::{Indexer, SharedIndexer};
use crate::clock::ClockHandle;
use crate::engine::commits::Sequence;
use crate::engine::host::{Host, HostRequest};
use crate::js_thread::{JsCallback, JsThread};
use crate::logger::Logger;
use crate::storage::types::Sequence as StoredSequence;
use std::sync::Arc;

/// The memory a thread needs to be worth starting.
const MEMORY_PER_THREAD_BYTES: f64 = 1024. * 1024. * 1024.;

/// Of the memory, what the threads' heaps may take together. The rest is for
/// what Rust and Node keep outside them.
const HEAPS_PART: f64 = 0.75;

/// What the main thread starts others by.
#[napi(object, object_from_js = false)]
pub struct HandlerThreadPlan {
    /// How many to have from the start, the main one included. The run asks
    /// for more itself.
    pub count_at_start: u32,
    /// What the heap of each further one may take.
    pub heap_bytes: f64,
}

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

/// What each of `thread_count` heaps may take. A test forces more threads
/// than the memory is for, and they still need this much to run.
fn heap_bytes(thread_count: usize, memory_bytes: f64) -> f64 {
    #[expect(clippy::cast_precision_loss, reason = "a handful of threads")]
    let share = memory_bytes / thread_count as f64;
    HEAPS_PART * share.max(MEMORY_PER_THREAD_BYTES)
}

/// What the handler files registered on a thread, for every chain.
type Registered = Arc<BTreeMap<i64, CompiledChain>>;

/// The threads of one indexer.
pub(super) struct HandlerThreads {
    /// Those ready before the run starts, which take them.
    before_start: Vec<(usize, Host)>,
    /// How many may run at once, the main one included.
    pub most: usize,
    /// What the process may use. 0 when nothing limits it.
    pub memory_limit_bytes: f64,
    /// An effect saves deliveries, which the thread that ran the handler keeps
    /// sending: the chains stay on the main thread.
    pub sends_deliveries: bool,
    /// On the main thread, once the run has started.
    pub registered: Option<Registered>,
}

impl HandlerThreads {
    pub(super) fn main_only() -> HandlerThreads {
        HandlerThreads {
            before_start: Vec::new(),
            most: 1,
            memory_limit_bytes: 0.,
            sends_deliveries: false,
            registered: None,
        }
    }

    pub(super) fn take_before_start(&mut self) -> Vec<Host> {
        let mut threads = std::mem::take(&mut self.before_start);
        threads.sort_by_key(|(thread_index, _)| *thread_index);
        threads.into_iter().map(|(_, host)| host).collect()
    }
}

#[napi]
impl Indexer {
    /// Lets the run use more threads than the main one, within the memory the
    /// process may use. Called before the start.
    #[napi]
    pub fn allow_handler_threads(&self, memory_bytes: f64) -> napi::Result<HandlerThreadPlan> {
        let config = &self.indexing()?.chains.config;
        let memory_bytes = config
            .settings
            .memory_limit_mb
            .map_or(memory_bytes, |by_test| f64::from(by_test) * 1024. * 1024.);
        let chain_count = config.startup.chains.len();
        let mut threads = self.handler_threads.lock();
        let can_split =
            config.schema.sequence == StoredSequence::PerChain && !threads.sends_deliveries;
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
        threads.memory_limit_bytes = memory_bytes;
        // Several would drop to one as soon as they started.
        let count_at_start = match by_test {
            Some(_) if !self.is_realtime() => threads.most,
            _ => 1,
        };
        Ok(HandlerThreadPlan {
            count_at_start: u32::try_from(count_at_start).unwrap_or(1),
            heap_bytes: heap_bytes(threads.most, memory_bytes),
        })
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
        let host = Host::new(
            JsThread::of(env)?,
            clock.clock(),
            JsCallback::new(dispatch.create_ref()?),
        );
        let mut threads = self.handler_threads.lock();
        let Some(registered) = &threads.registered else {
            threads.before_start.push((self.thread_index, host));
            return Ok(());
        };
        // An item names its handler by where the main thread registered it.
        if *registered != registrations.by_chain {
            return Err(napi::Error::from_reason(
                "the handler files registered other handlers than on the first thread. Register the same ones each time they load.",
            ));
        }
        drop(threads);
        self.engine()?.add_handler_thread(host);
        Ok(())
    }

    /// Another thread the run asked for can't run handlers.
    #[napi]
    pub fn refuse_handler_thread(&self) {
        match self.engine_if_started() {
            Some(engine) => engine.refuse_handler_thread(),
            None => {
                let mut threads = self.handler_threads.lock();
                threads.most = 1;
                threads.before_start.clear();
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
                heap_bytes(2, 0.1 * GB),
            ],
            [3. * GB, GB, 6. * GB, 0.75 * GB]
        );
    }
}
