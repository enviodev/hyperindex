//! The JavaScript threads that run one indexer's handlers: the main thread,
//! which starts the run, and a Node worker thread per further share of the
//! chains. All of them are handles on the same indexer, so they share its
//! engine, its storage and its connections; each keeps the in-memory entities
//! of its own chains.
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
use super::runtime::{ChainProgress, StartChain};
use super::{Indexer, SharedIndexer};
use crate::engine::commits::Sequence;
use crate::engine::host::HostRequest;
use crate::js_thread::{JsCallback, JsThread};
use crate::logger::Logger;
use crate::storage::types::Sequence as StoredSequence;
use std::sync::Arc;

/// More rarely pays: the threads share one engine and one database.
const MAX_THREADS: u32 = 3;

/// What a thread's heap and buffers may take before another thread is worth
/// starting.
const MEMORY_PER_THREAD_BYTES: f64 = 1024. * 1024. * 1024.;

/// The chains each thread starts with, the main thread's first. One may move
/// to another thread later (`offer_chain` of `engine/process.rs`).
type Plan = Vec<Vec<i64>>;

/// Of the memory, what the threads' heaps may take together. The rest is for
/// what Rust and Node keep outside them.
const HEAPS_PART: f64 = 0.75;

/// What the main thread starts the others by.
#[napi(object, object_from_js = false)]
pub struct HandlerThreadPlan {
    /// How many threads run handlers, the main one included.
    pub thread_count: u32,
    /// Each one's share of the memory for heaps.
    pub heap_bytes: f64,
}

/// What each of `thread_count` heaps may take. A test forces more threads
/// than the memory is for, and they still need this much to run.
fn heap_bytes(thread_count: usize, memory_bytes: f64) -> f64 {
    #[expect(clippy::cast_precision_loss, reason = "a handful of threads")]
    let share = memory_bytes / thread_count as f64;
    HEAPS_PART * share.max(MEMORY_PER_THREAD_BYTES)
}

/// Deals `chain_ids` to `thread_count` threads, turning around at each end, so
/// a config listing its busiest chains first doesn't put them all on one.
fn deal(chain_ids: &[i64], thread_count: usize) -> Plan {
    let mut plan: Plan = vec![vec![]; thread_count];
    for (dealt, &chain_id) in chain_ids.iter().enumerate() {
        let position = dealt % thread_count;
        let is_turned_around = (dealt / thread_count) % 2 == 1;
        let thread_index = if is_turned_around {
            thread_count - 1 - position
        } else {
            position
        };
        plan[thread_index].push(chain_id);
    }
    plan
}

/// How many threads backfill `chain_count` chains. Not by cores: a thread runs
/// one batch at a time, so chains whose handlers wait on calls gain from more
/// threads on a single core too, and others lose next to nothing.
fn default_thread_count(chain_count: usize, memory_bytes: f64) -> usize {
    let by_memory = (1..=MAX_THREADS)
        .take_while(|&count| f64::from(count) * MEMORY_PER_THREAD_BYTES <= memory_bytes)
        .count();
    chain_count.min(by_memory).max(1)
}

/// A thread that has loaded its handlers and waits for the run to start.
pub(super) struct AttachedThread {
    pub chain_ids: Vec<i64>,
    pub js_thread: Arc<JsThread>,
    pub dispatch: JsCallback<HostRequest>,
    pub chains: Vec<(StartChain, ChainInputs)>,
    /// What the handler files registered on this thread, for every chain.
    pub registered: Arc<BTreeMap<i64, CompiledChain>>,
}

/// The threads of one indexer, by thread index.
pub(super) struct HandlerThreads {
    plan: Plan,
    /// Emptied by the start. The main thread is never in it: it is the one
    /// that starts the run.
    attached: BTreeMap<usize, AttachedThread>,
    /// An effect saves deliveries, which the thread that ran the handler keeps
    /// sending.
    pub sends_deliveries: bool,
    /// What the process may use. 0 when nothing limits it.
    pub memory_limit_bytes: f64,
}

impl HandlerThreads {
    pub(super) fn main_only(chain_ids: Vec<i64>) -> HandlerThreads {
        HandlerThreads {
            plan: vec![chain_ids],
            attached: BTreeMap::new(),
            sends_deliveries: false,
            memory_limit_bytes: 0.,
        }
    }

    pub(super) fn count(&self) -> usize {
        self.plan.len()
    }

    /// Every thread but the main one, once all of them have attached.
    pub(super) fn take_attached(&mut self) -> napi::Result<Vec<AttachedThread>> {
        if self.attached.len() + 1 != self.plan.len() {
            return Err(napi::Error::from_reason(format!(
                "Internal error: the indexer runs on {} threads, and {} of them have loaded their \
                 handlers.",
                self.plan.len(),
                self.attached.len() + 1
            )));
        }
        Ok(std::mem::take(&mut self.attached).into_values().collect())
    }
}

#[napi]
impl Indexer {
    /// Decides how many threads run the handlers, by what the machine's memory
    /// has room for, and deals them the chains. Called before the start.
    #[napi]
    pub fn plan_handler_threads(&self, memory_bytes: f64) -> napi::Result<HandlerThreadPlan> {
        let config = &self.indexing()?.chains.config;
        let memory_bytes = config
            .settings
            .memory_limit_mb
            .map_or(memory_bytes, |by_test| f64::from(by_test) * 1024. * 1024.);
        let chain_ids: Vec<i64> = config.startup.chains.iter().map(|chain| chain.id).collect();
        let thread_count = match config.settings.handler_threads {
            _ if config.schema.sequence != StoredSequence::PerChain => 1,
            // Several would drop to one as soon as they started.
            _ if self.is_realtime() => 1,
            Some(by_test) => (by_test as usize).min(chain_ids.len()).max(1),
            // Whoever starts a process per `--chain` already splits the machine.
            None if config.startup.isolated => 1,
            None => default_thread_count(chain_ids.len(), memory_bytes),
        };
        {
            let mut threads = self.handler_threads.lock();
            threads.plan = deal(&chain_ids, thread_count);
            threads.memory_limit_bytes = memory_bytes;
        }
        Ok(HandlerThreadPlan {
            thread_count: self.handler_thread_count(),
            heap_bytes: heap_bytes(thread_count, memory_bytes),
        })
    }

    /// Gives every chain back to the main thread, when another couldn't start.
    #[napi]
    pub fn use_main_thread_only(&self) -> napi::Result<()> {
        let chain_ids = self.chain_ids()?;
        let mut threads = self.handler_threads.lock();
        threads.plan = vec![chain_ids];
        threads.attached.clear();
        Ok(())
    }

    /// The number of threads the handlers start on.
    pub(super) fn handler_thread_count(&self) -> u32 {
        u32::try_from(self.handler_threads.lock().count()).unwrap_or(u32::MAX)
    }

    /// The chains whose handlers run on this thread at the start, from where
    /// each starts.
    #[napi]
    pub fn handler_thread_chains(&self) -> napi::Result<Vec<ChainProgress>> {
        let own = self.own_chain_ids();
        Ok(self
            .indexing()?
            .chains
            .progress
            .iter()
            .filter(|chain| own.contains(&chain.id))
            .cloned()
            .collect())
    }

    /// Hands this thread over to the run the main thread starts: its chains
    /// with their handlers, and `dispatch` for what the loops ask of it.
    #[napi]
    pub fn attach_handler_thread(
        &self,
        env: Env,
        registrations: &CompiledRegistrations,
        chains: Vec<StartChain>,
        dispatch: Function<HostRequest, ()>,
    ) -> napi::Result<()> {
        let attached = AttachedThread {
            chain_ids: self.own_chain_ids(),
            js_thread: JsThread::of(env)?,
            dispatch: JsCallback::new(dispatch.create_ref()?),
            chains: chains_with_handlers(chains, registrations)?,
            registered: registrations.by_chain.clone(),
        };
        self.handler_threads
            .lock()
            .attached
            .insert(self.thread_index, attached);
        Ok(())
    }

    /// Lets another thread of the process open the indexer, by the id this
    /// returns (`openSharedRun`), until the main thread stops sharing it.
    #[napi]
    pub fn share(&self, config: &RunConfigHandle, logger: &Logger) -> u32 {
        static NEXT_ID: AtomicU32 = AtomicU32::new(0);
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        SHARED_RUNS.lock().insert(
            id,
            SharedRun {
                indexer: self.shared.clone(),
                config: config.clone(),
                logger: logger.clone(),
            },
        );
        id
    }

    #[napi]
    pub fn stop_sharing(&self) {
        SHARED_RUNS
            .lock()
            .retain(|_, run| !Arc::ptr_eq(&run.indexer, &self.shared));
    }
}

impl Indexer {
    fn chain_ids(&self) -> napi::Result<Vec<i64>> {
        let chains = &self.indexing()?.chains;
        Ok(chains.progress.iter().map(|chain| chain.id).collect())
    }

    pub(super) fn own_chain_ids(&self) -> Vec<i64> {
        self.handler_threads
            .lock()
            .plan
            .get(self.thread_index)
            .cloned()
            .unwrap_or_default()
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
#[derive(Clone)]
struct SharedRun {
    indexer: Arc<SharedIndexer>,
    config: RunConfigHandle,
    logger: Logger,
}

static SHARED_RUNS: Mutex<BTreeMap<u32, SharedRun>> = Mutex::new(BTreeMap::new());

/// A run another thread shares, as this thread's own JavaScript objects.
#[napi(js_name = "SharedRun")]
pub struct SharedRunHandle {
    run: SharedRun,
    thread_index: usize,
}

/// The run shared as `id`, for its handler thread `threadIndex`.
#[napi]
pub(crate) fn open_shared_run(id: u32, thread_index: u32) -> napi::Result<SharedRunHandle> {
    let run = SHARED_RUNS.lock().get(&id).cloned().ok_or_else(|| {
        napi::Error::from_reason("Internal error: the indexer is no longer shared.")
    })?;
    Ok(SharedRunHandle {
        run,
        thread_index: thread_index as usize,
    })
}

#[napi]
impl SharedRunHandle {
    #[napi]
    pub fn indexer(&self) -> Indexer {
        Indexer {
            shared: self.run.indexer.clone(),
            thread_index: self.thread_index,
        }
    }

    #[napi]
    pub fn config(&self) -> RunConfigHandle {
        self.run.config.clone()
    }

    #[napi]
    pub fn logger(&self) -> Logger {
        self.run.logger.clone()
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
                default_thread_count(1, 64. * GB),
                default_thread_count(2, 64. * GB),
                default_thread_count(8, 64. * GB),
                default_thread_count(8, 2.9 * GB),
                default_thread_count(8, 0.5 * GB),
            ],
            [1, 2, 3, 2, 1]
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

    #[test]
    fn deals_every_chain_once_turning_around_at_each_end() {
        assert_eq!(
            [
                deal(&[1, 2, 3, 4, 5], 1),
                deal(&[1, 2, 3, 4, 5], 2),
                deal(&[1, 2, 3], 3)
            ],
            [
                vec![vec![1, 2, 3, 4, 5]],
                vec![vec![1, 4, 5], vec![2, 3]],
                vec![vec![1], vec![2], vec![3]],
            ]
        );
    }
}
