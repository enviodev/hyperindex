//! Drives the engine's decisions with seeded random interleavings, with no
//! executor. The chains, storage and JavaScript are small models: each task
//! is answered by them, in any order and after any delay, while blocks
//! arrive, chains fork, storage loses its connection and the run fails.
//!
//! Each model checks what it is asked as it is asked, eg JavaScript that it
//! runs every block once and in order. Once the world stands still the
//! engine has to settle with storage holding what the chains hold.
//!
//! Each block a handler runs on has one item, a block handler's run, so nothing
//! here loads entities, and what registers contracts registers no address.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use futures_util::future::BoxFuture;
use proptest::prelude::*;

use super::ProcessingSettings;
use super::TaskError;
use super::batch::{self, ChainBeforeBatch};
use super::commit_executor::PreparedWrite;
use super::commits::{BatchCommit, ChainMeta, CheckpointIds, Commit, Frontier, Sequence};
use super::contract_register::{ContractRegisterRan, ContractRegisterRun, Registered};
use super::handler_threads::ChainMove;
use super::history::HistoryPolicy;
use super::indexing_error::IndexingError;
use super::process::{
    BatchRun, CutOffBy, HandlerThread, HandlersRan, Lifetime, RanBatch, RunStep, ThrownAt,
};
use super::prune::PrunableEntity;
use super::rollback::{
    LoadRollback, ProgressDiff, RollbackLoadedFor, RollbackRead, RollbackReadDone,
};
use super::state::{ChainStart, ChainState, IndexerState, QueuedCommit, Reorg};
use super::tasks::BLOCK_RETRY;
use super::tasks::{Lent, Outcome, Task};
use super::write::{PruneRun, WriteAttempt, WriteFailure, WritePayload, Writer, Written};
use crate::address_store::AddressSet;
use crate::address_store::test_support::svm_store;
use crate::chain_buffer::page::{ObservedBlock, Page, PageData};
use crate::chain_buffer::schedule::BlockHandlerInput;
use crate::chain_buffer::tables::svm::SvmBlockField;
use crate::chain_buffer::{ChainBuffer, ChainBufferConfig, Ecosystem, RegistrationsInput};
use crate::clock::{Clock, SystemClock};
use crate::ecosystems::svm::base58;
use crate::engine::checkpoints::SafeCheckpointTracking;
use crate::fetching::chain::Chain;
use crate::fetching::chain_parts::{ChainFetchParams, make_chain_parts};
use crate::fetching::fetch_state::{BlockRegistration, Query, SeedRows};
use crate::fetching::source_manager::{BlockRangeFetchResponse, SourceManager, Timing};
use crate::fetching::tick::Action;
use crate::logger::Logger;
use crate::process_resources::ResourceUse;
use crate::running_batch::RunningBatch;
use crate::sources::data_source::{DataSource, SourceBug};
use crate::sources::heights::feed::{HeightDone, HeightSource, HeightStream};
use crate::sources::source::{BlockHashesAnswer, ItemsAnswer, ItemsQuery, SourceFor};

/// What a run is made with.
#[derive(Clone, Debug)]
struct Setup {
    /// Each chain's height at the start.
    heights: Vec<u16>,
    shared_sequence: bool,
    /// How many handler threads the chains are dealt to, when no order
    /// between the chains is there to keep: never more than one otherwise.
    handler_threads: u8,
    max_reorg_depth: u8,
    batch_size: u8,
    in_memory_objects_target: u8,
    /// Every chain ends at this block, and the run with them.
    end_block: Option<u16>,
    /// Whether these events happen. Each keeps further threads from starting
    /// for long, so with all in every run hardly any has two threads.
    runs_out_of_memory: bool,
    is_short_on_memory: bool,
    /// Every third block registers contracts.
    registers_contracts: bool,
    /// As with the memory limit known.
    saves_running_batches: bool,
    /// The handler runs on each block this many after the last, from the first
    /// on.
    blocks_per_item: u8,
    /// A source returns this many blocks at most.
    blocks_per_page: u8,
    /// Most of the time something else is answered before a batch.
    handlers_are_slow: bool,
}

fn setup() -> impl Strategy<Value = Setup> {
    prop_oneof![3 => any_setup(), 1 => setup_with_chains_moving_over_empty_blocks()]
}

/// A chain moves to another thread most of the time, and pages that end before
/// its next item leave batches that only move it over empty blocks. With
/// handlers slower than its source, such a batch still runs when the chain has
/// enough waiting to be moved.
fn setup_with_chains_moving_over_empty_blocks() -> impl Strategy<Value = Setup> {
    (
        any_setup(),
        prop::collection::vec(100u16..250, 2..=4),
        2u8..=4,
        3u8..10,
        1u8..4,
    )
        .prop_map(
            |(setup, heights, batch_size, blocks_per_item, blocks_per_page)| Setup {
                heights,
                shared_sequence: false,
                handler_threads: 3,
                batch_size,
                in_memory_objects_target: 100,
                end_block: None,
                runs_out_of_memory: false,
                is_short_on_memory: false,
                registers_contracts: false,
                saves_running_batches: false,
                blocks_per_item,
                blocks_per_page,
                handlers_are_slow: true,
                ..setup
            },
        )
}

fn any_setup() -> impl Strategy<Value = Setup> {
    (
        // Long enough for some that a backfill has batches waiting while
        // threads start, fail and take chains over.
        prop::collection::vec(prop_oneof![1u16..60, 60u16..250], 1..=4),
        prop::bool::weighted(0.2),
        prop_oneof![1 => 1u8..=2, 3 => Just(3u8)],
        1u8..8,
        1u8..8,
        // A second thread starts only with room for more rows.
        prop_oneof![1u8..20, Just(100u8)],
        prop::option::weighted(0.4, prop_oneof![5u16..60, 60u16..250]),
        (
            prop::bool::ANY,
            prop::bool::weighted(0.3),
            prop::bool::weighted(0.3),
            prop_oneof![Just(1u8), 2u8..30],
            prop_oneof![Just(255u8), 3u8..60],
        ),
    )
        .prop_map(
            |(
                heights,
                shared_sequence,
                handler_threads,
                max_reorg_depth,
                batch_size,
                in_memory_objects_target,
                end_block,
                (
                    runs_out_of_memory,
                    is_short_on_memory,
                    registers_contracts,
                    blocks_per_item,
                    blocks_per_page,
                ),
            )| Setup {
                heights,
                shared_sequence,
                handler_threads,
                max_reorg_depth,
                batch_size,
                in_memory_objects_target,
                end_block,
                runs_out_of_memory,
                is_short_on_memory,
                registers_contracts,
                saves_running_batches: is_short_on_memory,
                blocks_per_item,
                blocks_per_page,
                handlers_are_slow: false,
            },
        )
}

#[derive(Clone, Debug)]
enum Event {
    /// Blocks arrive on a chain.
    Grow { chain: usize, blocks: u8 },
    /// A chain's last blocks are replaced, and one more arrives.
    Fork { chain: usize, depth: u8 },
    /// The task at this index, among those not answered, is answered.
    Answer { task: usize, how: How },
    /// The process uses this percentage of its memory from now on.
    UseMemory { percent: u8 },
    /// Every batch from now on leaves its thread's heap this full.
    FillHeap { percent: u8 },
    /// A thread runs out of memory with whatever it was handed.
    RunOutOfMemory { thread: usize },
    /// Time passes; a wake-up due by then fires.
    Advance { ms: u32 },
}

/// How a task that can go more than one way is answered.
#[derive(Clone, Copy, Debug, PartialEq)]
enum How {
    /// All of what was asked.
    Fully,
    /// A page shorter than the range asked for.
    Partly,
    /// The connection to storage is lost before the write reached it.
    Lost,
    /// Lost with the write landed and its answer not.
    LostLanded,
}

fn event() -> impl Strategy<Value = Event> {
    let how = prop_oneof![
        6 => Just(How::Fully),
        2 => Just(How::Partly),
        1 => Just(How::Lost),
        1 => Just(How::LostLanded),
    ];
    prop_oneof![
        3 => (any::<usize>(), 1u8..6).prop_map(|(chain, blocks)| Event::Grow { chain, blocks }),
        2 => (any::<usize>(), 1u8..8).prop_map(|(chain, depth)| Event::Fork { chain, depth }),
        24 => (any::<usize>(), how).prop_map(|(task, how)| Event::Answer { task, how }),
        1 => (0u8..100).prop_map(|percent| Event::UseMemory { percent }),
        1 => (0u8..100).prop_map(|percent| Event::FillHeap { percent }),
        1 => any::<usize>().prop_map(|thread| Event::RunOutOfMemory { thread }),
        3 => (0u32..2_000).prop_map(|ms| Event::Advance { ms }),
        // Past the time no thread starts after memory ran out.
        1 => (10_000u32..400_000).prop_map(|ms| Event::Advance { ms }),
    ]
}

/// The hash of each block, by number.
#[derive(Clone)]
struct Blockchain {
    hashes: Vec<String>,
    forks: u32,
    /// A page reached the end block. Nothing is fetched past it, so nothing
    /// would show a fork of the blocks below from then on.
    fetched_to_end: bool,
    /// The lowest block replaced that the indexer may still hold the old
    /// hash of.
    forked_from: Option<i64>,
}

impl Blockchain {
    fn new(height: u16) -> Blockchain {
        let mut blockchain = Blockchain {
            hashes: Vec::new(),
            forks: 0,
            fetched_to_end: false,
            forked_from: None,
        };
        blockchain.grow_to(i64::from(height));
        blockchain
    }

    fn height(&self) -> i64 {
        i64::try_from(self.hashes.len()).unwrap() - 1
    }

    fn grow_to(&mut self, height: i64) {
        while self.height() < height {
            let block = self.hashes.len();
            let mut hash = [0; 32];
            hash[..8].copy_from_slice(&(block as u64).to_le_bytes());
            hash[8..16].copy_from_slice(&u64::from(self.forks).to_le_bytes());
            self.hashes.push(base58::encode_32(&hash));
        }
    }

    fn hash(&self, block: i64) -> &str {
        &self.hashes[usize::try_from(block).unwrap()]
    }

    fn observed(&self, block: i64) -> ObservedBlock {
        ObservedBlock {
            block_number: block,
            block_hash: Some(self.hash(block).to_string()),
            block_timestamp: Some(block),
        }
    }
}

fn page_of(blocks: &[ObservedBlock]) -> Page {
    Page::from_data(PageData::of_observed_blocks(Ecosystem::Svm, blocks).unwrap())
}

/// What the entity table keeps of a block its handler ran on.
#[derive(Clone, Debug, PartialEq)]
struct Row {
    checkpoint_id: i64,
    block: i64,
    /// Only a block inside the reorg window has one.
    hash: Option<String>,
    keeps_history: bool,
}

/// What storage holds of a chain.
#[derive(Clone, Debug, Default)]
struct StoredChain {
    rows: Vec<Row>,
    /// The rows' checkpoints not pruned: the id, the block and its events.
    checkpoints: Vec<(i64, i64, u32)>,
    progress_block: i64,
    events_processed: f64,
    /// No rollback may go below it.
    pruned_to: i64,
    meta: Option<ChainMeta>,
}

#[derive(Default)]
struct Storage {
    /// `Setup.blocks_per_item`.
    blocks_per_item: usize,
    chains: BTreeMap<u64, StoredChain>,
    frontier: Frontier,
}

impl Storage {
    fn write_batch<S>(&mut self, batch: &BatchCommit<S>) {
        if let Some(rollback) = &batch.rollback {
            for (chain_id, &floor) in &rollback.floors.checkpoints {
                let chain = self.chains.get_mut(chain_id).unwrap();
                assert!(
                    floor >= chain.pruned_to,
                    "rolled chain {chain_id} back to {floor}, below its pruned {}",
                    chain.pruned_to
                );
                for row in chain.rows.iter().filter(|row| row.checkpoint_id > floor) {
                    assert!(row.keeps_history, "rolled back {row:?} with no history");
                }
                chain.rows.retain(|row| row.checkpoint_id <= floor);
                chain.checkpoints.retain(|&(id, ..)| id <= floor);
            }
            for progress in &rollback.progress {
                let chain = self.chains.get_mut(&progress.chain_id).unwrap();
                chain.progress_block = progress.progress_block;
                chain.events_processed = progress.events_processed;
            }
        }
        for diff in &batch.diff_checkpoints {
            self.advance_frontier(diff.chain_id, diff.checkpoint_id);
        }
        for checkpoint in &batch.checkpoints {
            self.advance_frontier(checkpoint.chain_id, checkpoint.id);
            let keeps_history = batch.history[&checkpoint.chain_id];
            let chain = self.chains.get_mut(&checkpoint.chain_id).unwrap();
            if keeps_history {
                chain.checkpoints.push((
                    checkpoint.id,
                    checkpoint.block_number,
                    checkpoint.events_processed,
                ));
            }
            if checkpoint.events_processed > 0 {
                chain.rows.push(Row {
                    checkpoint_id: checkpoint.id,
                    block: checkpoint.block_number,
                    hash: checkpoint.block_hash.clone(),
                    keeps_history,
                });
            }
        }
        for progress in &batch.progress {
            let chain = self.chains.get_mut(&progress.chain_id).unwrap();
            chain.progress_block = progress.progress_block;
            chain.events_processed = progress.events_processed;
        }
        self.write_chain_meta(&batch.chain_meta);
        for (chain_id, chain) in &self.chains {
            let blocks: Vec<i64> = chain.rows.iter().map(|row| row.block).collect();
            let with_items: Vec<i64> = (0..=chain.progress_block)
                .step_by(self.blocks_per_item)
                .collect();
            assert_eq!(blocks, with_items, "the blocks storage holds of {chain_id}");
        }
    }

    fn advance_frontier(&mut self, chain_id: u64, checkpoint_id: i64) {
        let stored = self.frontier.insert(chain_id, checkpoint_id);
        assert!(
            stored < Some(checkpoint_id),
            "checkpoint {checkpoint_id} of chain {chain_id} written after {stored:?}"
        );
    }

    fn write_chain_meta(&mut self, rows: &[ChainMeta]) {
        for meta in rows {
            self.chains.get_mut(&meta.chain_id).unwrap().meta = Some(meta.clone());
        }
    }

    /// Lands just before the reorged chain's first checkpoint above its fork.
    fn read_rollback(&self, read: &RollbackRead) -> RollbackReadDone {
        let target = self.chains[&read.reorg_chain_id]
            .checkpoints
            .iter()
            .filter(|&&(_, block, _)| block > read.target_block_number)
            .map(|&(id, ..)| id - 1)
            .min();
        let floors = read.floors(target);
        let progress_diffs = floors
            .checkpoints
            .iter()
            .filter_map(|(&chain_id, &floor)| {
                let above: Vec<_> = self.chains[&chain_id]
                    .checkpoints
                    .iter()
                    .filter(|&&(id, ..)| id > floor)
                    .collect();
                Some(ProgressDiff {
                    chain_id,
                    progress_block: above.iter().map(|(_, block, _)| *block).min()? - 1,
                    events_processed: above.iter().map(|(.., events)| f64::from(*events)).sum(),
                })
            })
            .collect();
        RollbackReadDone {
            floors,
            progress_diffs,
        }
    }

    fn prune(&mut self, run: &PruneRun, sequence: Sequence) {
        for (chain_id, &own) in &run.safe_checkpoints {
            // One shared counter has one bound: the lowest.
            let safe = match sequence {
                Sequence::SharedAcrossChains => *run.safe_checkpoints.values().min().unwrap(),
                Sequence::PerChain => own,
            };
            let chain = self.chains.get_mut(chain_id).unwrap();
            if run.checkpoints {
                chain.checkpoints.retain(|&(id, ..)| id >= safe);
            }
            chain.pruned_to = chain.pruned_to.max(safe);
        }
    }
}

/// A task started and not answered.
enum Outstanding {
    WaitForBlock {
        chain_index: usize,
        known_height: i64,
        fetch_epoch: u64,
    },
    Query {
        chain_index: usize,
        query: Query,
        fetch_epoch: u64,
    },
    FindReorgDepth {
        chain_index: usize,
        scanned: Vec<i64>,
    },
    ReadRollback(RollbackRead),
    LoadRollback(LoadRollback),
    /// The commit, and what a retry looks for to tell whether it landed.
    Write {
        moved: Frontier,
        may_have_landed: bool,
    },
    Prune(PruneRun),
    BuildBatch {
        thread_index: usize,
        chains: Vec<ChainBeforeBatch>,
        batch_size: u32,
        is_realtime: bool,
    },
    RunBatch(Box<BatchRun>),
    RunContractRegister(ContractRegisterRun),
    StartHandlerThread {
        thread_index: usize,
    },
    /// JavaScript ends the thread, after whatever it still had to do.
    HandlerThreadExit {
        thread_index: usize,
    },
    /// The engine is yet to hear of it.
    RanOutOfMemory {
        thread_index: usize,
    },
}

impl Outstanding {
    fn name(&self) -> &'static str {
        match self {
            Outstanding::WaitForBlock { .. } => "a wait for a block",
            Outstanding::Query { .. } => "a query",
            Outstanding::FindReorgDepth { .. } => "a reorg depth search",
            Outstanding::ReadRollback(_) => "a storage read for a rollback",
            Outstanding::LoadRollback(_) => "the load of a rollback",
            Outstanding::Write { .. } => "a write",
            Outstanding::Prune(_) => "a prune",
            Outstanding::BuildBatch { .. } => "the build of a batch",
            Outstanding::RunBatch(_) => "a batch",
            Outstanding::RunContractRegister(_) => "a contractRegister run",
            Outstanding::StartHandlerThread { .. } => "the start of a handler thread",
            Outstanding::HandlerThreadExit { .. } => "the exit of a handler thread",
            Outstanding::RanOutOfMemory { .. } => "a thread out of memory",
        }
    }
}

struct Simulation {
    /// By chain id, a block that needs more memory than any thread has.
    never_fits: Option<(u64, i64)>,
    /// Whether its handler throws instead.
    throws: bool,
    /// The chain whose `onRollback` throws.
    rollback_throws_for: Option<u64>,
    /// Whether settling waits for the pauses before a block is tried again,
    /// which one that never fits has without end.
    waits_for_block_retries: bool,
    failure_message: String,
    setup: Setup,
    settings: ProcessingSettings,
    chains: Vec<Chain>,
    blockchains: Vec<Blockchain>,
    state: IndexerState,
    storage: Storage,
    /// The commit being written, kept across the attempts at it.
    writing: Option<QueuedCommit>,
    /// The last block of each chain JavaScript ran, or a rollback left it at.
    ran_to: BTreeMap<u64, i64>,
    /// Threads that answer nothing more.
    cut_off: BTreeMap<usize, CutOffBy>,
    /// The chains each thread loaded a rollback of, for its next batch.
    loaded_rollbacks: BTreeMap<usize, BTreeSet<u64>>,
    /// By chain id, as storage has them.
    saved_as_running: BTreeMap<i64, RunningBatch>,
    outstanding: Vec<Outstanding>,
    now_ms: f64,
    resources: ResourceUse,
    heap_use: f64,
    wake_at_ms: Option<f64>,
    exits: u32,
    /// How often a chain moved to another handler thread.
    moved_chains: u32,
    failures: u32,
    expects_failure: bool,
    /// The next write is refused, which fails the run.
    refuses_writes: bool,
    has_refused_a_write: bool,
    /// Runs the batch building, the one thing here that is really built.
    runtime: tokio::runtime::Runtime,
}

fn refused() -> Outcome {
    Outcome::HandlerThreadRefused {
        reason: "they throw".to_string(),
    }
}

fn is_fetch_of(task: &Outstanding, of_chain_index: usize) -> bool {
    matches!(task, Outstanding::WaitForBlock { chain_index, .. } | Outstanding::Query { chain_index, .. }
        if *chain_index == of_chain_index)
}

fn is_batch_of(task: &Outstanding, thread_index: usize) -> bool {
    matches!(task, Outstanding::RunBatch(run) if run.thread_index == thread_index)
}

/// The thread the task runs handlers on, if it does.
fn thread_running(task: &Outstanding) -> Option<usize> {
    if let Outstanding::RunBatch(run) = task {
        Some(run.thread_index)
    } else if let Outstanding::RunContractRegister(run) = task {
        Some(run.thread_index)
    } else if let Outstanding::LoadRollback(load) = task {
        Some(load.thread_index)
    } else {
        None
    }
}

fn runs_block(task: &Outstanding, chain_id: u64, block: i64) -> bool {
    if let Outstanding::RunBatch(run) = task {
        run.batch
            .chains
            .iter()
            .filter(|items| items.chain_id == chain_id)
            .flat_map(|items| &items.items.meta)
            .any(|meta| i64::try_from(meta.block_number).unwrap() == block)
    } else if let Outstanding::RunContractRegister(run) = task {
        chain_id_at(run.chain_index) == chain_id
            && blocks_registered(run, How::Fully).contains(&block)
    } else {
        false
    }
}

fn is_register_of(task: &Outstanding, thread_index: usize) -> bool {
    matches!(task, Outstanding::RunContractRegister(run) if run.thread_index == thread_index)
}

/// The blocks a run gets to: with one item in each, as many as it has to build
/// at most.
fn blocks_registered(run: &ContractRegisterRun, how: How) -> &[i64] {
    let count = usize::try_from(run.target_items)
        .unwrap()
        .min(run.block_numbers.len());
    &run.block_numbers[..if how == How::Partly {
        count.div_ceil(2)
    } else {
        count
    }]
}

struct NoSource;

impl DataSource for NoSource {
    fn name(&self) -> &str {
        "NoSource"
    }

    fn source_for(&self) -> SourceFor {
        SourceFor::Sync
    }

    fn powered_by_hyper_sync(&self) -> bool {
        false
    }

    fn can_read_block_hashes(&self) -> bool {
        true
    }

    fn on_reorg(&self) {}

    fn get_items(
        &self,
        _query: ItemsQuery,
        _address_set: AddressSet,
    ) -> BoxFuture<'static, Result<ItemsAnswer, SourceBug>> {
        unreachable!("the simulation answers queries itself")
    }

    fn get_block_hashes(
        &self,
        _block_numbers: Vec<u32>,
    ) -> BoxFuture<'static, Result<BlockHashesAnswer, SourceBug>> {
        unreachable!("the simulation answers hash lookups itself")
    }

    fn height_source(&self) -> Arc<dyn HeightSource> {
        Arc::new(NoSource)
    }
}

impl HeightSource for NoSource {
    fn name(&self) -> &str {
        "NoSource"
    }

    fn polling_interval_millis(&self) -> u32 {
        1_000
    }

    fn request_height(&self, _clock: &Arc<dyn Clock>, _done: HeightDone) {
        unreachable!("the simulation answers waits itself")
    }

    fn height_stream(&self) -> Option<Arc<dyn HeightStream>> {
        None
    }
}

fn chain_id_at(chain_index: usize) -> u64 {
    u64::try_from(chain_index).unwrap() + 1
}

fn make_chain(setup: &Setup, chain_index: usize) -> (Chain, ChainState) {
    let chain_id = chain_id_at(chain_index);
    let max_reorg_depth = i64::from(setup.max_reorg_depth);
    let address_store = svm_store(&[]);
    // Reads the block's time, so a source has to return the block.
    let time_mask = 1u64 << SvmBlockField::Time as u32;
    #[expect(clippy::cast_precision_loss, reason = "one low bit")]
    let block_field_mask = Some(time_mask as f64);
    let chain_buffer = ChainBuffer::make(
        ChainBufferConfig {
            registrations: RegistrationsInput::Svm { programs: vec![] },
            should_checksum: false,
            contract_register_indexes: vec![],
            block_handlers: vec![BlockHandlerInput {
                index: 0,
                start_block: None,
                end_block: None,
                interval: setup.blocks_per_item.into(),
                block_field_mask,
            }],
            chain_start_block: 0,
            transaction_masks: vec![],
            event_block_masks: vec![],
            transaction_registrations: vec![],
            dispatch: crate::chain_buffer::Dispatch {
                block_slots: vec![0],
                ..Default::default()
            },
        },
        &address_store,
    )
    .unwrap();
    let (config, facts, fetch_state) = make_chain_parts(
        ChainFetchParams {
            chain_id: i64::try_from(chain_id).unwrap(),
            start_block: 0,
            end_block: setup.end_block.map(i64::from),
            on_event_registrations: vec![],
            max_addr_in_partition: 100,
            known_height: 0,
            stored_progress_block_number: -1,
            on_block_registrations: vec![BlockRegistration {
                index: 0,
                start_block: None,
                is_fetched: true,
            }],
            on_transaction_registrations: vec![],
            block_lag: 0,
            block_throttle: 0,
            first_event_block: None,
            client_filter_address_threshold: 1_000,
            should_rollback_on_reorg: true,
            max_reorg_depth,
            has_contract_register: false,
            contract_start_blocks: vec![],
            // A run always has some: with none, a chain whose reorg window
            // leaves only block 0 to fetch waits for one more block.
            reorg_threshold_ready_tolerance: 1,
        },
        false,
        0.,
        &address_store,
        SeedRows {
            addresses: &[],
            lengths: &[],
            contract_ids: &[],
            registration_blocks: &[],
        },
        &mut |_| {},
    )
    .unwrap();
    let logger = Logger::make_in_memory().bind(Vec::new());
    let source_manager = SourceManager::new(
        vec![Arc::new(NoSource)],
        logger.clone(),
        Timing::default(),
        Arc::new(SystemClock::new()),
    )
    .unwrap();
    let chain = Chain {
        config,
        logger,
        chain_buffer,
        address_store,
        source_manager,
        simulate_delivery: None,
    };
    let state = ChainState::new(
        fetch_state,
        facts,
        ChainStart {
            committed_progress_block_time: None,
            num_events_processed: 0.,
            ready_at: None,
            safe_checkpoint_tracking: SafeCheckpointTracking::new(
                max_reorg_depth,
                true,
                vec![],
                vec![],
            ),
        },
    );
    (chain, state)
}

impl Simulation {
    fn new(setup: Setup) -> Simulation {
        let sequence = if setup.shared_sequence {
            Sequence::SharedAcrossChains
        } else {
            Sequence::PerChain
        };
        let (chains, chain_states): (Vec<_>, Vec<_>) = (0..setup.heights.len())
            .map(|chain_index| make_chain(&setup, chain_index))
            .unzip();
        let max_handler_threads = match sequence {
            Sequence::SharedAcrossChains => 1,
            Sequence::PerChain => usize::from(setup.handler_threads).min(chains.len()),
        };
        let handler_threads = vec![HandlerThread::new((0..chains.len()).collect(), 0.)];
        let mut storage = Storage {
            blocks_per_item: setup.blocks_per_item.into(),
            ..Default::default()
        };
        for chain in &chains {
            storage.chains.insert(
                chain.config.chain_id,
                StoredChain {
                    progress_block: -1,
                    ..Default::default()
                },
            );
        }
        let mut simulation = Simulation {
            never_fits: None,
            throws: false,
            rollback_throws_for: None,
            waits_for_block_retries: false,
            failure_message: String::new(),
            settings: ProcessingSettings {
                batch_size: setup.batch_size.into(),
                should_rollback_on_reorg: true,
                keep_process_alive: false,
                exit_after_first_event_block: false,
                target_buffer_size: 100.,
                max_handler_threads,
                can_move_chains: true,
                max_heap_growth: f64::INFINITY,
                saves_running_batches: setup.saves_running_batches,
            },
            blockchains: setup.heights.iter().copied().map(Blockchain::new).collect(),
            state: IndexerState::new(
                chain_states,
                handler_threads,
                CheckpointIds::new(sequence, Frontier::new()),
            ),
            storage,
            writing: None,
            ran_to: chains
                .iter()
                .map(|chain| (chain.config.chain_id, -1))
                .collect(),
            chains,
            setup,
            outstanding: Vec::new(),
            cut_off: BTreeMap::new(),
            loaded_rollbacks: BTreeMap::new(),
            now_ms: 0.,
            resources: ResourceUse::default(),
            heap_use: 0.,
            wake_at_ms: None,
            saved_as_running: BTreeMap::new(),
            exits: 0,
            moved_chains: 0,
            failures: 0,
            expects_failure: false,
            refuses_writes: false,
            has_refused_a_write: false,
            runtime: tokio::runtime::Builder::new_current_thread()
                .build()
                .unwrap(),
        };
        simulation.tell(Outcome::Started);
        simulation
    }

    /// Hands the engine an outcome, then starts every task it queued.
    fn tell(&mut self, outcome: Outcome) {
        self.decide(|state, lent| state.handle(lent, outcome));
    }

    fn history_policy(&self) -> HistoryPolicy {
        HistoryPolicy {
            save_full_history: false,
            sequence: self.state.commits.ids.sequence,
        }
    }

    fn decide(&mut self, decide: impl FnOnce(&mut IndexerState, &Lent)) {
        let logger = Logger::make_in_memory().bind(Vec::new());
        let history_policy = self.history_policy();
        decide(
            &mut self.state,
            &Lent {
                chains: &self.chains,
                settings: &self.settings,
                history_policy,
                prunable_entities: &[PrunableEntity {
                    index: 0,
                    postgres: true,
                }],
                prune_interval_ms: 300.,
                in_memory_objects_target: self.setup.in_memory_objects_target.into(),
                resources: self.resources,
                chain_meta_interval_ms: 500.,
                logger: &logger,
                now_ms: self.now_ms,
                // Every prune starts overdue, as on a real date.
                wall_ms: 1e12 + self.now_ms,
                jitter: &|delay_ms| delay_ms,
            },
        );
        while let Some(task) = self.state.poll_task() {
            self.start(task);
        }
        // JavaScript asks for it after every batch: there is always a thread to
        // share the memory.
        self.state
            .in_memory_objects_per_thread(self.setup.in_memory_objects_target.into());
    }

    /// What a stopped run's executors answer without starting the task.
    fn answer_stopped(&mut self, task: &Task) {
        match task {
            Task::Write(_) => self.tell(Outcome::Wrote(Err(None))),
            Task::Prune(_) => self.tell(Outcome::Pruned(Vec::new())),
            &Task::BuildBatch { thread_index, .. } => self.tell(Outcome::BatchBuilt {
                thread_index,
                built: Err(None),
            }),
            Task::RunBatch(run) => {
                let thread_index = run.thread_index;
                self.tell(Outcome::BatchRan {
                    thread_index,
                    ran: RanBatch::Stopped,
                });
            }
            Task::TellFailed(failure) => {
                assert!(
                    self.refuses_writes || self.expects_failure,
                    "the run failed: {failure:?}"
                );
                self.failures += 1;
                self.failure_message.clone_from(&failure.message);
            }
            Task::TellExit => panic!("told to exit after the run failed"),
            Task::Fetch { .. }
            | Task::FindReorgDepth { .. }
            | Task::TellRollbackStarted { .. }
            | Task::ReadRollback(_)
            | Task::LoadRollback(_)
            | Task::TellCommitted(_)
            | Task::TellChainMoved { .. }
            | Task::StartHandlerThread { .. }
            | Task::EndHandlerThread { .. }
            | Task::WakeAt { .. }
            | Task::RunContractRegister(_) => {}
        }
    }

    fn start(&mut self, task: Task) {
        if self.state.stopped {
            self.answer_stopped(&task);
            return;
        }
        let started = match task {
            Task::Fetch {
                chain_index,
                action,
                fetch_epoch,
            } => {
                match action {
                    Action::WaitingForNewBlock { .. } => {
                        // A later wait takes an earlier one over.
                        self.outstanding.retain(|task| {
                            !matches!(task, Outstanding::WaitForBlock { chain_index: waiting, .. }
                                if *waiting == chain_index)
                        });
                        self.outstanding.push(Outstanding::WaitForBlock {
                            chain_index,
                            known_height: self.state.chains[chain_index].fetch.known_height,
                            fetch_epoch,
                        });
                    }
                    Action::Ready(queries) => {
                        self.outstanding.extend(queries.into_iter().map(|query| {
                            Outstanding::Query {
                                chain_index,
                                query,
                                fetch_epoch,
                            }
                        }));
                    }
                }
                return;
            }
            Task::FindReorgDepth {
                chain_index,
                scanned,
                is_realtime: _,
            } => Outstanding::FindReorgDepth {
                chain_index,
                scanned,
            },
            Task::TellRollbackStarted { .. } | Task::TellCommitted(_) => return,
            Task::TellChainMoved {
                from_thread_index,
                chain_id,
            } => {
                let from = &self.state.handler_threads[from_thread_index];
                let chain_index = self.chain_index(chain_id);
                self.moved_chains += 1;
                if self.cut_off.contains_key(&from_thread_index) {
                    assert!(
                        !self.state.commits.ids.has_unwritten(chain_id),
                        "chain {chain_id} moved with a batch not written"
                    );
                    return;
                }
                assert!(
                    !self.state.is_rolling_back(chain_index)
                        && from.pending_rollback.as_ref().is_none_or(|pending| {
                            !pending.floors.checkpoints.contains_key(&chain_id)
                        }),
                    "chain {chain_id} moved with a rollback of it not written"
                );
                assert!(
                    !self.outstanding.iter().any(|task| {
                        matches!(task, Outstanding::RunBatch(run)
                            if run.thread_index == from_thread_index
                                && run.batch.progressed(chain_id).is_some())
                    }),
                    "chain {chain_id} moved while a batch moves it on"
                );
                assert_eq!(
                    self.last_item_of(self.ran_to[&chain_id]),
                    self.last_item_of(
                        self.unwritten_progress(chain_index)
                            .unwrap_or_else(|| self.storage.chains[&chain_id].progress_block)
                    ),
                    "chain {chain_id} moved with a block it ran not written"
                );
                return;
            }
            Task::StartHandlerThread { thread_index } => {
                assert!(
                    self.state
                        .handler_threads
                        .get(thread_index)
                        .map_or(thread_index == self.state.handler_threads.len(), |ended| {
                            ended.lifetime == Lifetime::Ended && ended.has_exited
                        }),
                    "started in place of thread {thread_index}, which goes on"
                );
                Outstanding::StartHandlerThread { thread_index }
            }
            Task::EndHandlerThread { thread_index } => {
                assert!(
                    !self
                        .outstanding
                        .iter()
                        .any(|task| is_batch_of(task, thread_index)
                            || is_register_of(task, thread_index)),
                    "thread {thread_index} ended while it ran handlers"
                );
                if self.cut_off.get(&thread_index) == Some(&CutOffBy::OutOfMemory) {
                    return;
                }
                Outstanding::HandlerThreadExit { thread_index }
            }
            Task::ReadRollback(read) => {
                let own_thread = self.state.handler_thread_of(read.chain_index);
                self.assert_none_out("storage read for a rollback", |task| match task {
                    Outstanding::Write { moved, .. } => self.is_any_taken_back_by(&read, moved),
                    Outstanding::BuildBatch { thread_index, .. } => *thread_index == own_thread,
                    Outstanding::RunBatch(run) => run.thread_index == own_thread,
                    Outstanding::WaitForBlock { .. }
                    | Outstanding::Query { .. }
                    | Outstanding::RunContractRegister(_)
                    | Outstanding::StartHandlerThread { .. }
                    | Outstanding::RanOutOfMemory { .. }
                    | Outstanding::HandlerThreadExit { .. }
                    | Outstanding::FindReorgDepth { .. } => false,
                    Outstanding::ReadRollback(other) => other
                        .chain_ids
                        .iter()
                        .any(|chain_id| read.chain_ids.contains(chain_id)),
                    Outstanding::LoadRollback(load) => load
                        .committed_blocks
                        .iter()
                        .any(|(chain_id, _)| read.chain_ids.contains(chain_id)),
                    Outstanding::Prune(_) => true,
                });
                Outstanding::ReadRollback(read)
            }
            Task::LoadRollback(load) => {
                self.assert_none_out("the load of a rollback", |task| {
                    matches!(task, Outstanding::Prune(_))
                        || is_batch_of(task, load.thread_index)
                        || matches!(task, Outstanding::BuildBatch { thread_index, .. }
                            if *thread_index == load.thread_index)
                });
                Outstanding::LoadRollback(load)
            }
            Task::Write(attempt) => self.start_write(attempt),
            Task::Prune(run) => {
                let is_rollback_out =
                    matches!(&self.writing, Some(Commit::Batch(batch)) if batch.rollback.is_some());
                assert!(!is_rollback_out, "pruned beside a rollback's write");
                self.assert_none_out("a prune", |task| {
                    matches!(
                        task,
                        Outstanding::ReadRollback(_) | Outstanding::LoadRollback(_)
                    )
                });
                Outstanding::Prune(run)
            }
            Task::BuildBatch {
                thread_index,
                chains,
                batch_size,
                is_realtime,
            } => {
                for chain in &chains {
                    assert!(
                        !self.state.is_rolling_back(self.chain_index(chain.chain_id)),
                        "built a batch of chain {}, which a reorg takes back",
                        chain.chain_id
                    );
                }
                Outstanding::BuildBatch {
                    thread_index,
                    chains,
                    batch_size,
                    is_realtime,
                }
            }
            Task::RunBatch(run) => {
                // It would overtake one that waits for its save.
                self.assert_none_out("a batch", |task| {
                    matches!(task, Outstanding::RunBatch(other)
                        if other.thread_index == run.thread_index
                            && other.saved_as_running.is_some())
                });
                if let Some(saved) = &run.saved_as_running {
                    for chain_id in &saved.ended_chain_ids {
                        self.saved_as_running.remove(chain_id);
                    }
                    for running in &saved.running {
                        self.saved_as_running
                            .insert(running.chain_id, running.clone());
                    }
                }
                self.start_run(&run);
                Outstanding::RunBatch(run)
            }
            Task::TellExit => {
                assert!(
                    self.state.commits_idle(),
                    "told to exit with a write still owed"
                );
                self.exits += 1;
                return;
            }
            Task::WakeAt { at_ms, .. } => {
                self.wake_at_ms = Some(self.wake_at_ms.map_or(at_ms, |out| out.min(at_ms)));
                return;
            }
            Task::TellFailed(_) => unreachable!("only a stopped run tells it failed"),
            Task::RunContractRegister(run) => {
                self.assert_none_out("a contractRegister run", |task| {
                    matches!(task, Outstanding::LoadRollback(load)
                        if load.loaded_for == RollbackLoadedFor::ThreadThatTakesItOver && load.thread_index == run.thread_index)
                });
                Outstanding::RunContractRegister(run)
            }
        };
        self.outstanding.push(started);
    }

    fn chain_index(&self, chain_id: u64) -> usize {
        self.chains
            .iter()
            .position(|chain| chain.config.chain_id == chain_id)
            .unwrap()
    }

    /// Where a rollback that `onRollback` threw on left the chain, which the
    /// engine keeps for the retry, and the thread of the retry until its write.
    fn unwritten_progress(&self, chain_index: usize) -> Option<i64> {
        let thread = &self.state.handler_threads[self.state.handler_thread_of(chain_index)];
        self.state.chains[chain_index]
            .rollback_to_retry
            .as_ref()
            .or(thread.pending_rollback.as_ref())
            .and_then(|rollback| rollback.progress_of(chain_id_at(chain_index)))
    }

    fn is_any_taken_back_by(&self, read: &RollbackRead, moved: &Frontier) -> bool {
        self.state
            .chains_rolled_back_with(read.chain_index)
            .any(|chain_index| moved.contains_key(&chain_id_at(chain_index)))
    }

    fn assert_none_out(&self, doing: &str, is_conflict: impl Fn(&Outstanding) -> bool) {
        if let Some(conflicting) = self.outstanding.iter().find(|task| is_conflict(task)) {
            panic!("{doing} beside {}", conflicting.name());
        }
    }

    fn start_write(&mut self, attempt: WriteAttempt) -> Outstanding {
        // A retry goes on beside the prune its first attempt started with.
        let is_first_attempt = matches!(attempt.commit, WritePayload::Queued(_));
        self.assert_none_out("a write", |task| {
            matches!(task, Outstanding::Write { .. })
                || (is_first_attempt && matches!(task, Outstanding::Prune(_)))
                || matches!(task, Outstanding::ReadRollback(read)
                    if self.is_any_taken_back_by(read, &attempt.moved))
        });
        match attempt.commit {
            WritePayload::Queued(commit) => {
                assert!(
                    self.writing.is_none(),
                    "a commit started before the last ended"
                );
                self.writing = Some(commit);
            }
            WritePayload::Prepared(_) => assert!(self.writing.is_some(), "retried nothing"),
        }
        Outstanding::Write {
            moved: attempt.moved,
            may_have_landed: attempt.may_have_landed,
        }
    }

    /// The last block with an item, up to this one.
    fn last_item_of(&self, block: i64) -> i64 {
        let blocks_per_item = i64::from(self.setup.blocks_per_item);
        block.div_euclid(blocks_per_item) * blocks_per_item
    }

    /// A handler thread runs its chains' every item once and in order, and
    /// holds at most one batch besides the one it runs.
    fn start_run(&mut self, run: &BatchRun) {
        self.assert_none_out("a batch", |task| match task {
            Outstanding::BuildBatch { thread_index, .. } => *thread_index == run.thread_index,
            Outstanding::ReadRollback(read) => {
                self.state.handler_thread_of(read.chain_index) == run.thread_index
            }
            Outstanding::LoadRollback(load) => load.thread_index == run.thread_index,
            Outstanding::WaitForBlock { .. }
            | Outstanding::Query { .. }
            | Outstanding::FindReorgDepth { .. }
            | Outstanding::Write { .. }
            | Outstanding::Prune(_)
            | Outstanding::StartHandlerThread { .. }
            | Outstanding::RanOutOfMemory { .. }
            | Outstanding::HandlerThreadExit { .. }
            | Outstanding::RunContractRegister(_)
            | Outstanding::RunBatch(_) => false,
        });
        let held: Vec<&BatchRun> = self
            .outstanding
            .iter()
            .filter_map(|task| {
                if let Outstanding::RunBatch(held) = task
                    && held.thread_index == run.thread_index
                {
                    Some(&**held)
                } else {
                    None
                }
            })
            .collect();
        assert!(held.len() < 2, "handed a third batch to a thread");
        let is_last_try = |run: &BatchRun| {
            run.batch.chains.iter().any(|items| {
                let chain_index = self.chain_index(items.chain_id);
                self.state.chains[chain_index].item_limit == Some(1)
            })
        };
        assert!(
            held.is_empty() || !(is_last_try(run) || is_last_try(held[0])),
            "handed a batch to a thread beside a chain's last try"
        );
        assert!(
            matches!(
                self.state.handler_threads[run.thread_index].lifetime,
                Lifetime::Running | Lifetime::GivingUpChains
            ),
            "handed a batch to a thread that ended"
        );
        if let Some(rollback) = &run.rollback {
            let decided: BTreeSet<u64> = run.batch.history.iter().map(|&(id, _)| id).collect();
            assert!(
                rollback
                    .floors
                    .checkpoints
                    .keys()
                    .all(|id| decided.contains(id)),
                "a batch writes rows a rollback restored of a chain it decided no history for"
            );
        }
        if let Some(rollback) = &run.rollback
            && !self.cut_off.contains_key(&run.thread_index)
        {
            let loaded = self.loaded_rollbacks.remove(&run.thread_index);
            assert_eq!(
                loaded.unwrap_or_default(),
                rollback.floors.checkpoints.keys().copied().collect(),
                "the rollbacks loaded on the thread whose batch writes them"
            );
        }
        for chain_items in &run.batch.chains {
            let chain_index = self.chain_index(chain_items.chain_id);
            assert!(
                self.state
                    .chains_rolled_back_with(chain_index)
                    .all(|taken_back| self.state.chains[taken_back].rollback_to_retry.is_none()),
                "chain {} ran without its rollback",
                chain_items.chain_id
            );
            let ran_to = self.ran_to.get_mut(&chain_items.chain_id).unwrap();
            for meta in &chain_items.items.meta {
                let block = i64::try_from(meta.block_number).unwrap();
                let blocks_per_item = i64::from(self.setup.blocks_per_item);
                let next = (ran_to.div_euclid(blocks_per_item) + 1) * blocks_per_item;
                assert_eq!(block, next, "chain {} ran", chain_items.chain_id);
                assert!(
                    !self.state.chains[chain_index]
                        .fetch
                        .contract_register_backlog
                        .contains(&block),
                    "ran block {block} before the contracts it registers"
                );
                *ran_to = block;
            }
        }
    }

    /// Not twice in a row for one chain or rollback, which would give it up.
    fn can_run_out_of_memory(&self, thread_index: usize) -> bool {
        let thread = &self.state.handler_threads[thread_index];
        !self.state.stopped
            && !self.cut_off.contains_key(&thread_index)
            && thread.lifetime != Lifetime::Ended
            && thread
                .pending_rollback
                .as_ref()
                .is_none_or(|rollback| rollback.repeats_out_of_memory == 0)
            && !thread
                .chain_indexes
                .iter()
                .any(|&chain_index| self.state.chains[chain_index].item_limit == Some(1))
    }

    fn run_out_of_memory(&mut self, thread_index: usize) {
        self.cut_off.insert(thread_index, CutOffBy::OutOfMemory);
        self.outstanding
            .push(Outstanding::RanOutOfMemory { thread_index });
    }

    fn run(&mut self, event: Event) {
        match event {
            Event::RunOutOfMemory { .. } if !self.setup.runs_out_of_memory => {}
            Event::UseMemory { .. } | Event::FillHeap { .. } if !self.setup.is_short_on_memory => {}
            Event::RunOutOfMemory { thread } => {
                let thread_index = thread % self.state.handler_threads.len();
                if self.can_run_out_of_memory(thread_index) {
                    self.run_out_of_memory(thread_index);
                }
            }
            Event::Grow { chain, blocks } => {
                let chain_index = chain % self.chains.len();
                let height = self.blockchains[chain_index].height() + i64::from(blocks);
                self.grow(chain_index, height);
            }
            Event::Fork { chain, depth } => {
                let chain_index = chain % self.chains.len();
                if self.blockchains[chain_index].fetched_to_end {
                    return;
                }
                self.forget_found_fork(chain_index);
                let max_reorg_depth = i64::from(self.setup.max_reorg_depth);
                let blockchain = &mut self.blockchains[chain_index];
                let height = blockchain.height();
                let from = height + 1 - i64::from(depth).min(max_reorg_depth).min(height);
                let lowest = blockchain
                    .forked_from
                    .map_or(from, |lowest| lowest.min(from));
                // A fork is only seen once a block comes on top of it, which
                // has to leave the lowest within reach.
                if height + 1 > lowest + max_reorg_depth {
                    return;
                }
                blockchain.forked_from = Some(lowest);
                blockchain.forks += 1;
                blockchain.hashes.truncate(usize::try_from(from).unwrap());
                blockchain.grow_to(height + 1);
            }
            Event::Answer { task, how } => {
                if !self.outstanding.is_empty() {
                    let turn = task / self.outstanding.len();
                    let mut task = task % self.outstanding.len();
                    let is_batch = |task: &Outstanding| matches!(task, Outstanding::RunBatch(_));
                    if self.setup.handlers_are_slow
                        && !turn.is_multiple_of(4)
                        && is_batch(&self.outstanding[task])
                        && let Some(other) =
                            self.outstanding.iter().position(|task| !is_batch(task))
                    {
                        task = other;
                    }
                    self.answer(task, how);
                }
            }
            Event::UseMemory { percent } => self.resources.memory = f64::from(percent) / 100.,
            Event::FillHeap { percent } => self.heap_use = f64::from(percent) / 100.,
            Event::Advance { ms } => {
                // Storage is given up on after a minute without a write.
                let longest = if self.state.commits_idle() { ms } else { 400 };
                self.now_ms += f64::from(ms.min(longest));
                if let Some(at_ms) = self.wake_at_ms.filter(|&at_ms| at_ms <= self.now_ms) {
                    self.wake_at_ms = None;
                    self.tell(Outcome::Woke { at_ms });
                }
            }
        }
    }

    /// Blocks arrive, unless they would bury a fork the indexer has not
    /// found yet deeper than it looks: the limit `max_reorg_depth` sets.
    fn grow(&mut self, chain_index: usize, height: i64) {
        self.forget_found_fork(chain_index);
        let blockchain = &mut self.blockchains[chain_index];
        let height = match blockchain.forked_from {
            Some(from) => height.min(from + i64::from(self.setup.max_reorg_depth)),
            None => height,
        };
        blockchain.grow_to(height);
    }

    fn forget_found_fork(&mut self, chain_index: usize) {
        let held = self.chains[chain_index]
            .chain_buffer
            .get_block_hashes(0, i64::from(u32::MAX));
        let blockchain = &mut self.blockchains[chain_index];
        let holds_orphaned = held
            .block_numbers
            .iter()
            .zip(&held.hashes)
            .any(|(&block, hash)| blockchain.hash(block) != hash);
        if !holds_orphaned {
            blockchain.forked_from = None;
        }
    }

    /// The engine hears of it before any of the thread's requests ends.
    fn tell_out_of_memory_first(&mut self, task: usize) {
        let Some(thread_index) = thread_running(&self.outstanding[task]) else {
            return;
        };
        let is_untold = matches!(
            self.state.handler_threads[thread_index].lifetime,
            Lifetime::Running | Lifetime::GivingUpChains
        );
        if self.cut_off.get(&thread_index) == Some(&CutOffBy::OutOfMemory) && is_untold {
            self.tell(Outcome::HandlerThreadCutOff {
                thread_index,
                by: CutOffBy::OutOfMemory,
            });
        }
    }

    fn answer(&mut self, task: usize, how: How) {
        // A thread runs its batches in the order it got them.
        let task = if let Outstanding::RunBatch(run) = &self.outstanding[task]
            && !self.cut_off.contains_key(&run.thread_index)
        {
            self.outstanding
                .iter()
                .position(|task| is_batch_of(task, run.thread_index))
                .unwrap()
        } else {
            task
        };
        // Before the handlers of the batch's own blocks.
        if let Some(chain_id) = self.rollback_throws_for
            && let Outstanding::RunBatch(run) = &self.outstanding[task]
            && !self.cut_off.contains_key(&run.thread_index)
            && run
                .rollback
                .as_ref()
                .is_some_and(|rollback| rollback.progress_of(chain_id).is_some())
        {
            let thrown = CutOffBy::RollbackHandlerThatThrew { chain_id };
            self.cut_off.insert(run.thread_index, thrown);
        }
        if let Some((chain_id, block)) = self.never_fits
            && runs_block(&self.outstanding[task], chain_id, block)
            && let Some(thread_index) = thread_running(&self.outstanding[task])
            && !self.cut_off.contains_key(&thread_index)
        {
            if self.throws {
                // What else the thread was asked ends with it.
                let thrown_at = ThrownAt {
                    chain_id,
                    block_number: block,
                };
                self.cut_off
                    .insert(thread_index, CutOffBy::HandlerThatThrew(thrown_at));
            } else {
                self.run_out_of_memory(thread_index);
            }
        }
        self.tell_out_of_memory_first(task);
        let outcome = match self.outstanding.remove(task) {
            Outstanding::WaitForBlock {
                chain_index,
                known_height,
                fetch_epoch,
            } => {
                let height = self.blockchains[chain_index].height();
                if height <= known_height {
                    self.outstanding.push(Outstanding::WaitForBlock {
                        chain_index,
                        known_height,
                        fetch_epoch,
                    });
                    return;
                }
                Outcome::NewHeight {
                    chain_index,
                    known_height: height,
                    fetch_epoch,
                }
            }
            Outstanding::Query {
                chain_index,
                query,
                fetch_epoch,
            } => {
                let response = self.answer_query(chain_index, &query, how);
                Outcome::Fetched {
                    chain_index,
                    query,
                    response: Box::new(response),
                    fetch_epoch,
                }
            }
            Outstanding::FindReorgDepth {
                chain_index,
                scanned,
            } => {
                let blockchain = &self.blockchains[chain_index];
                let blocks: Vec<_> = scanned
                    .iter()
                    .map(|&block| blockchain.observed(block))
                    .collect();
                Outcome::ReorgDepthFound {
                    chain_index,
                    target_block_number: self.chains[chain_index]
                        .chain_buffer
                        .find_latest_block_with_matching_hash(&page_of(&blocks), scanned),
                }
            }
            Outstanding::ReadRollback(read) => Outcome::RollbackRead {
                chain_index: read.chain_index,
                done: Box::new(self.storage.read_rollback(&read)),
            },
            Outstanding::LoadRollback(load) => {
                self.ran_to.extend(load.committed_blocks);
                if !self.cut_off.contains_key(&load.thread_index) {
                    self.loaded_rollbacks
                        .entry(load.thread_index)
                        .or_default()
                        .extend(load.bounds.keys());
                }
                match load.loaded_for {
                    RollbackLoadedFor::ReorgOf { chain_index } => {
                        Outcome::RollbackLoaded { chain_index }
                    }
                    RollbackLoadedFor::ThreadThatTakesItOver => Outcome::RollbackRepeated {
                        thread_index: load.thread_index,
                    },
                }
            }
            Outstanding::RanOutOfMemory { thread_index } => {
                self.outstanding
                    .push(Outstanding::HandlerThreadExit { thread_index });
                Outcome::HandlerThreadCutOff {
                    thread_index,
                    by: CutOffBy::OutOfMemory,
                }
            }
            Outstanding::HandlerThreadExit { thread_index } => {
                Outcome::HandlerThreadExited { thread_index }
            }
            Outstanding::Write {
                moved,
                may_have_landed,
            } => Outcome::Wrote(
                self.answer_write(&moved, may_have_landed, how)
                    .map_err(Some),
            ),
            Outstanding::StartHandlerThread { thread_index } => match how {
                How::Lost | How::LostLanded => refused(),
                How::Fully | How::Partly => {
                    self.cut_off.remove(&thread_index);
                    self.loaded_rollbacks.remove(&thread_index);
                    Outcome::HandlerThreadStarted { thread_index }
                }
            },
            Outstanding::Prune(run) => {
                self.storage.prune(&run, self.state.commits.ids.sequence);
                Outcome::Pruned(Vec::new())
            }
            Outstanding::BuildBatch {
                thread_index,
                chains,
                batch_size,
                is_realtime,
            } => Outcome::BatchBuilt {
                thread_index,
                built: self
                    .runtime
                    .block_on(batch::make(chains, batch_size, is_realtime))
                    .map_err(|error| Some(format!("{error:#}"))),
            },
            Outstanding::RunBatch(run) if let Some(&by) = self.cut_off.get(&run.thread_index) => {
                for chain_items in &run.batch.chains {
                    if let Some(first) = chain_items.items.meta.first() {
                        let before = i64::try_from(first.block_number).unwrap() - 1;
                        let ran_to = self.ran_to.get_mut(&chain_items.chain_id).unwrap();
                        *ran_to = before.min(*ran_to);
                    }
                }
                Outcome::BatchRan {
                    thread_index: run.thread_index,
                    ran: RanBatch::CutOff(run, by),
                }
            }
            Outstanding::RunContractRegister(run) => {
                let result = if let Some(&by) = self.cut_off.get(&run.thread_index) {
                    Err(TaskError::HandlersCutOff(by))
                } else {
                    let blocks = blocks_registered(&run, how);
                    Ok(Registered {
                        last_block: blocks.last().copied(),
                        items: blocks.len(),
                        registrations: Vec::new(),
                    })
                };
                Outcome::ContractRegisterRan(Box::new(ContractRegisterRan { run, result }))
            }
            Outstanding::RunBatch(mut run) => {
                drop(run.take_items());
                let history_policy = self.history_policy();
                Outcome::BatchRan {
                    thread_index: run.thread_index,
                    ran: RanBatch::Finished(Box::new(run.ran(
                        HandlersRan {
                            staged: Vec::new(),
                            staging_seconds: Vec::new(),
                            heap_use: self.heap_use,
                        },
                        history_policy,
                    ))),
                }
            }
        };
        self.tell(outcome);
    }

    /// A page of the chain as it is now, with the block below the range, which
    /// is where a source shows a fork of what was fetched before.
    fn answer_query(
        &mut self,
        chain_index: usize,
        query: &Query,
        how: How,
    ) -> BlockRangeFetchResponse {
        let blockchain = &mut self.blockchains[chain_index];
        let height = blockchain.height();
        let to_block = query
            .to_block
            .map_or(height, |to_block| to_block.min(height))
            .min(query.from_block - 1 + i64::from(self.setup.blocks_per_page));
        let to_block = if how == How::Partly {
            query.from_block.midpoint(to_block)
        } else {
            to_block
        };
        blockchain.fetched_to_end |= self.setup.end_block.map(i64::from) == Some(to_block);
        let blocks: Vec<_> = (0.max(query.from_block - 1)..=to_block)
            .map(|block| blockchain.observed(block))
            .collect();
        let page = page_of(&blocks);
        if self.setup.registers_contracts {
            page.data.lock().add_registering_blocks(
                (query.from_block..=to_block)
                    .filter(|block| block % 3 == 0)
                    .map(|block| u64::try_from(block).unwrap()),
            );
        }
        BlockRangeFetchResponse {
            page,
            latest_fetched_block_number: u64::try_from(to_block).unwrap(),
            known_height: u64::try_from(blockchain.height()).unwrap(),
            total_time_elapsed: 0.,
        }
    }

    fn answer_write(
        &mut self,
        moved: &Frontier,
        may_have_landed: bool,
        how: How,
    ) -> Result<Written, WriteFailure> {
        if self.refuses_writes {
            self.has_refused_a_write = true;
            self.writing = None;
            return Err(WriteFailure::failed("disk full".to_string()));
        }
        let is_batch = matches!(self.writing, Some(Commit::Batch(_)));
        // A lost finalize fails the run, and only a batch looks for what
        // landed: the metadata is written over.
        let is_finalize = matches!(self.writing, Some(Commit::Finalize { .. }));
        let lost = |may_have_landed| {
            Err(WriteFailure::ConnectionLost {
                message: "connection reset".to_string(),
                may_have_landed,
                prepared: PreparedWrite::Finalize(Arc::from([])),
            })
        };
        if how == How::Lost && !is_finalize {
            return lost(false);
        }
        let has_landed = may_have_landed
            && moved
                .iter()
                .all(|(chain_id, id)| self.storage.frontier.get(chain_id) == Some(id));
        let mut ready_at = None;
        match self.writing.as_ref().expect("a commit is being written") {
            Commit::Batch(_) if has_landed => {}
            Commit::Batch(batch) => self.storage.write_batch(batch),
            Commit::ChainMeta(rows) => self.storage.write_chain_meta(rows),
            Commit::Finalize { .. } => ready_at = Some(1e12 + self.now_ms),
        }
        if how == How::LostLanded && is_batch && !moved.is_empty() {
            return lost(true);
        }
        self.writing = None;
        Ok(Written {
            timings: Vec::new(),
            ready_at,
        })
    }

    /// Answers the chain's fetches until one shows its reorg.
    fn answer_until_depth_search(&mut self, chain_index: usize) {
        for _ in 0..100 {
            let fetch = self
                .outstanding
                .iter()
                .position(|task| is_fetch_of(task, chain_index));
            self.answer(fetch.unwrap(), How::Fully);
            if self
                .outstanding
                .iter()
                .any(|task| matches!(task, Outstanding::FindReorgDepth { .. }))
            {
                return;
            }
        }
        panic!("chain {chain_index} found no reorg");
    }

    /// The chains stand still and everything is answered, until nothing is
    /// left to do but wait for the next block.
    fn settle(&mut self) {
        self.settle_but(|_| false);
    }

    /// To the nearest 5, as the failure was some steps ago.
    fn seconds_until(&self, due_ms: f64) -> f64 {
        ((due_ms - self.now_ms) / 5_000.).round() * 5.
    }

    /// The same, with the tasks held left unanswered.
    fn settle_but(&mut self, is_held: impl Fn(&Outstanding) -> bool) {
        for _ in 0..20_000 {
            if !self.step(&is_held) {
                return;
            }
        }
        panic!("the engine never settled");
    }

    /// Answers one task, or waits for the engine's next wake-up. False once
    /// there is nothing to do.
    fn step(&mut self, is_held: impl Fn(&Outstanding) -> bool) -> bool {
        let answerable = self.outstanding.iter().position(|task| {
            let is_waiting = matches!(task, Outstanding::WaitForBlock { chain_index, known_height, .. }
                if self.blockchains[*chain_index].height() <= *known_height);
            // A batch runs after those its thread got before.
            let is_behind_held = matches!(task, Outstanding::RunBatch(run)
                if self.outstanding.iter().any(|other| is_batch_of(other, run.thread_index) && is_held(other)));
            !is_waiting && !is_held(task) && !is_behind_held
        });
        if let Some(task) = answerable {
            // Threads start and end by how long others have been busy or idle.
            self.now_ms += 200.;
            self.answer(task, How::Fully);
        } else if !self.waits_for_block_retries
            && matches!(self.state.next_deadline(), Some((_, BLOCK_RETRY)))
            // Due later, and a thread's chains wait for it to move.
            && self.state.write_retry_due_ms().is_none()
            && self.state.next_replacement_ms().is_none()
        {
            return false;
        } else if let Some(at_ms) = self.wake_at_ms {
            self.now_ms = self.now_ms.max(at_ms);
            self.run(Event::Advance { ms: 0 });
        } else {
            return false;
        }
        true
    }

    /// The last block each chain is indexed to once settled.
    fn last_block(&self, chain_index: usize) -> i64 {
        let height = self.blockchains[chain_index].height();
        self.setup
            .end_block
            .map_or(height, |end_block| height.min(end_block.into()))
    }
}

/// What storage holds of a chain, as a test compares it: the block it got to,
/// the events it counted, the blocks whose hash the chain no longer has, and
/// the block its metadata says is fetched.
type Held = (i64, f64, Vec<Row>, Option<i64>);

/// What the engine still has going.
fn is_busy(state: &IndexerState) -> bool {
    let activity = state.activity();
    activity.is_processing || activity.is_committing
}

impl Simulation {
    fn held(&self, chain_index: usize) -> Held {
        let stored = &self.storage.chains[&chain_id_at(chain_index)];
        let blockchain = &self.blockchains[chain_index];
        let orphaned = stored
            .rows
            .iter()
            .filter(|row| {
                row.hash
                    .as_deref()
                    .is_some_and(|hash| hash != blockchain.hash(row.block))
            })
            .cloned()
            .collect();
        (
            stored.progress_block,
            stored.events_processed,
            orphaned,
            stored.meta.as_ref().map(|meta| meta.buffer_block),
        )
    }
}

// Too narrow for the random runs below to hit often: the write in flight has
// to fail while the handlers of the run's last block are still going.
#[test]
fn a_run_whose_write_fails_beside_its_last_batch_never_says_it_is_done() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![5],
        shared_sequence: false,
        handler_threads: 1,
        max_reorg_depth: 1,
        batch_size: 1,
        in_memory_objects_target: 100,
        end_block: Some(5),
        runs_out_of_memory: true,
        is_short_on_memory: true,
        registers_contracts: false,
        saves_running_batches: false,
        blocks_per_item: 1,
        blocks_per_page: 255,
        handlers_are_slow: false,
    });
    let is_write = |task: &Outstanding| matches!(task, Outstanding::Write { .. });
    while simulation.ran_to[&1] < 5 {
        let task = simulation
            .outstanding
            .iter()
            .position(|task| !is_write(task))
            .expect("the run goes on beside its writes");
        simulation.answer(task, How::Fully);
    }
    simulation.refuses_writes = true;
    let write = simulation.outstanding.iter().position(is_write).unwrap();
    simulation.answer(write, How::Fully);
    simulation.settle();
    assert_eq!(
        (
            simulation.failures,
            simulation.exits,
            is_busy(&simulation.state),
        ),
        (1, 0, false)
    );
}

/// Three chains with blocks to index, on up to three threads.
fn three_chains() -> Simulation {
    Simulation::new(Setup {
        heights: vec![40, 40, 40],
        shared_sequence: false,
        handler_threads: 3,
        max_reorg_depth: 1,
        batch_size: 2,
        in_memory_objects_target: 100,
        end_block: None,
        runs_out_of_memory: true,
        is_short_on_memory: true,
        registers_contracts: false,
        saves_running_batches: false,
        blocks_per_item: 1,
        blocks_per_page: 255,
        handlers_are_slow: false,
    })
}

impl Simulation {
    fn step_until(&mut self, what: &str, is_reached: impl Fn(&Simulation) -> bool) {
        while !is_reached(self) {
            assert!(self.step(|_| false), "settled without {what}");
        }
    }

    fn lifetimes(&self) -> Vec<Lifetime> {
        let threads = &self.state.handler_threads;
        threads.iter().map(|thread| thread.lifetime).collect()
    }
}

#[test]
fn a_backfill_takes_threads_while_chains_wait_and_goes_on_with_one_in_realtime() {
    let mut simulation = three_chains();
    let at_start = chains_by_thread(&simulation);
    simulation.step_until("two threads with chains", |simulation| {
        let threads = chains_by_thread(simulation);
        threads.iter().filter(|chains| !chains.is_empty()).count() == 2
    });
    simulation.settle();
    assert_eq!(
        (
            at_start,
            chains_by_thread(&simulation),
            simulation.lifetimes(),
            (0..3).map(|index| simulation.held(index).0).collect(),
        ),
        (
            vec![vec![0, 1, 2]],
            vec![vec![0, 1, 2], vec![]],
            vec![Lifetime::Running, Lifetime::Ended],
            vec![40, 40, 40],
        )
    );
}

#[test]
fn a_chain_left_alone_goes_on_with_one_thread() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![40, 1000, 40],
        ..three_chains().setup
    });
    simulation.step_until("two threads", |simulation| {
        simulation.lifetimes().len() == 2
    });
    simulation.step_until("the end of one", |simulation| {
        simulation.lifetimes().contains(&Lifetime::Ended)
    });
    let is_realtime = simulation.state.is_realtime();
    simulation.settle();
    assert_eq!((is_realtime, simulation.held(1).0), (false, 1000));
}

#[test]
fn starts_no_thread_without_memory_or_processors_to_spare() {
    let threads_with = |resources: ResourceUse| {
        let mut simulation = three_chains();
        simulation.resources = resources;
        simulation.settle();
        simulation.state.handler_threads.len()
    };
    assert_eq!(
        [
            threads_with(ResourceUse {
                memory: 0.6,
                ..ResourceUse::default()
            }),
            threads_with(ResourceUse {
                processors: 0.95,
                ..ResourceUse::default()
            }),
        ],
        [1, 1]
    );
}

#[test]
fn a_backfill_short_on_memory_gives_threads_up_one_at_a_time() {
    let mut simulation = three_chains();
    simulation.step_until("two threads", |simulation| {
        simulation.state.handler_threads.len() == 2
    });
    simulation.tell(Outcome::HandlerThreadStarted { thread_index: 2 });
    simulation.resources.memory = 0.9;
    let ended = |simulation: &Simulation| {
        let lifetimes = simulation.lifetimes();
        lifetimes
            .iter()
            .filter(|&&lifetime| lifetime == Lifetime::Ended)
            .count()
    };
    simulation.step_until("a thread given up", |simulation| ended(simulation) == 1);
    simulation.resources.memory = 0.4;
    simulation.step_until("block 20 of every chain", |simulation| {
        simulation.ran_to.values().all(|&block| block >= 20)
    });
    let in_backfill = (
        simulation.state.is_realtime(),
        ended(&simulation),
        simulation.state.handler_threads.len(),
    );
    simulation.settle();
    assert_eq!(
        (
            in_backfill,
            (0..3).map(|index| simulation.held(index).0).collect(),
        ),
        ((false, 1, 3), vec![40, 40, 40])
    );
}

#[test]
fn a_thread_that_filled_its_heap_makes_room_for_a_new_one() {
    let mut simulation = three_chains();
    simulation.step_until("two threads", |simulation| {
        simulation.state.handler_threads.len() == 2
    });
    // Long enough ago that the next one is worth its start.
    simulation.state.handler_threads[1].started_ms = -60_000.;
    simulation.state.handler_threads[1].heap_use = 0.8;
    simulation.resources.memory = 0.75;
    simulation.step_until("the full thread ended", |simulation| {
        simulation.lifetimes()[1] == Lifetime::Ended
    });
    simulation.resources.memory = 0.4;
    simulation.step_until("a new thread with a chain", |simulation| {
        chains_by_thread(simulation)
            .get(2)
            .is_some_and(|chains| !chains.is_empty())
    });
    simulation.settle();
    assert_eq!(
        (0..3)
            .map(|index| simulation.held(index).0)
            .collect::<Vec<_>>(),
        [40, 40, 40]
    );
}

#[test]
fn a_heap_fills_up_by_what_the_user_lets_it_grow_to_while_there_is_memory() {
    let gives_up = |max_heap_growth: f64, memory: f64| {
        let mut simulation = three_chains();
        simulation.settings.max_heap_growth = max_heap_growth;
        simulation.step_until("two threads", |simulation| {
            simulation.state.handler_threads.len() == 2
        });
        simulation.state.handler_threads[1].started_ms = -60_000.;
        simulation.state.handler_threads[1].heap_use = 0.8;
        simulation.resources.memory = memory;
        simulation.decide(IndexerState::review_handler_threads);
        simulation.lifetimes()[1] != Lifetime::Running
    };
    assert_eq!(
        [
            gives_up(1., 0.4),
            gives_up(4., 0.4),
            gives_up(4., 0.75),
            gives_up(f64::INFINITY, 0.4),
        ],
        [true, false, true, false]
    );
}

// Its handler files alone fill it, and those of the next one would too.
#[test]
fn a_thread_full_right_after_its_start_is_not_replaced() {
    let mut simulation = three_chains();
    simulation.step_until("two threads", |simulation| {
        simulation.state.handler_threads.len() == 2
    });
    simulation.state.handler_threads[1].heap_use = 0.8;
    simulation.resources.memory = 0.75;
    simulation.step_until("the full thread ended", |simulation| {
        simulation.lifetimes()[1] == Lifetime::Ended
    });
    simulation.resources.memory = 0.4;
    simulation.settle();
    assert_eq!(
        (
            simulation.lifetimes(),
            (0..3).map(|index| simulation.held(index).0).collect(),
        ),
        (vec![Lifetime::Running, Lifetime::Ended], vec![40, 40, 40])
    );
}

// What the handler files hold alone takes most of the heap each new one gets.
#[test]
fn a_lone_thread_full_right_after_its_start_goes_on() {
    let mut simulation = three_chains();
    simulation.resources.memory = 0.75;
    simulation.state.handler_threads[0].heap_use = 0.8;
    simulation.step_until("the first thread without chains", |simulation| {
        simulation.lifetimes()[0] == Lifetime::Ended
    });
    simulation.state.handler_threads[1].heap_use = 0.9;
    simulation.settle();
    assert_eq!(
        (
            simulation.lifetimes(),
            (0..3).map(|index| simulation.held(index).0).collect(),
        ),
        (vec![Lifetime::Ended, Lifetime::Running], vec![40, 40, 40])
    );
}

// The third thread takes the place the first one had.
#[test]
fn a_replacement_full_right_after_its_start_goes_on_wherever_it_is() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![400],
        handler_threads: 1,
        ..three_chains().setup
    });
    simulation.resources.memory = 0.75;
    simulation.state.handler_threads[0].heap_use = 0.8;
    simulation.step_until("the first thread gone", |simulation| {
        simulation.state.handler_threads[0].has_exited
    });
    simulation.now_ms += 100_000.;
    simulation.state.handler_threads[1].heap_use = 0.9;
    simulation.step_until("the second thread gone", |simulation| {
        simulation.state.handler_threads[1].has_exited
    });
    simulation.state.handler_threads[0].heap_use = 0.9;
    simulation.decide(IndexerState::review_handler_threads);
    assert_eq!(
        simulation.lifetimes(),
        vec![Lifetime::Running, Lifetime::Ended]
    );
}

// The height comes in while the chain waits, and nothing else would have it
// fetch once the other chain is done.
#[test]
fn a_chain_fetches_what_arrived_while_it_waited_for_the_last_block_of_another() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![30, 30],
        shared_sequence: true,
        end_block: Some(40),
        ..three_chains().setup
    });
    simulation.settle();
    simulation.never_fits = Some((2, 40));
    simulation.throws = true;
    simulation.grow(1, 40);
    simulation.settle();
    simulation.grow(0, 35);
    simulation.settle();
    simulation.never_fits = None;
    simulation.waits_for_block_retries = true;
    simulation.settle();
    assert_eq!((simulation.held(0).0, simulation.held(1).0), (35, 40));
}

// The other chain has blocks left to index, and its source doesn't answer.
#[test]
fn a_block_is_tried_less_often_beside_a_backfill() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![400, 40],
        ..three_chains().setup
    });
    simulation.never_fits = Some((2, 10));
    simulation.throws = true;
    let is_slow = |task: &Outstanding| matches!(task, Outstanding::Query { chain_index: 0, .. });
    simulation.settle_but(is_slow);
    let mut pauses = Vec::new();
    for _ in 0..8 {
        let (due_ms, _) = simulation.state.next_deadline().unwrap();
        pauses.push(simulation.seconds_until(due_ms));
        simulation.now_ms = due_ms;
        simulation.run(Event::Advance { ms: 0 });
        simulation.settle_but(is_slow);
    }
    assert_eq!(pauses, [5., 15., 60., 300., 900., 3600., 3600., 3600.]);
}

// It lands while the block runs, so the chain seems to have more to do as the
// block fails.
#[test]
fn a_block_is_tried_every_minute_though_another_chain_gets_a_block_meanwhile() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![40, 40],
        handler_threads: 1,
        ..three_chains().setup
    });
    simulation.never_fits = Some((2, 10));
    simulation.throws = true;
    simulation.settle();
    let mut pauses = Vec::new();
    for height in 41..49 {
        let (due_ms, _) = simulation.state.next_deadline().unwrap();
        pauses.push(simulation.seconds_until(due_ms));
        simulation.now_ms = due_ms;
        simulation.run(Event::Advance { ms: 0 });
        simulation.step_until("the block on its way again", |simulation| {
            simulation
                .outstanding
                .iter()
                .any(|task| runs_block(task, 2, 10))
        });
        simulation.grow(0, height);
        simulation.settle_but(|task| runs_block(task, 2, 10));
        simulation.settle();
    }
    assert_eq!(pauses, [5., 15., 60., 60., 60., 60., 60., 60.]);
}

#[test]
fn a_heap_that_may_still_grow_leaves_what_is_kept_as_it_is() {
    let mut simulation = three_chains();
    simulation.step_until("two threads", |simulation| {
        simulation.state.handler_threads.len() == 2
    });
    simulation.state.handler_threads[1].heap_use = 0.95;
    let mut kept_at = |memory: f64, heap_growth: f64| -> usize {
        simulation.resources.memory = memory;
        simulation.resources.heap_growth = heap_growth;
        simulation.decide(IndexerState::review_handler_threads);
        simulation.state.in_memory_objects_per_thread(1_000)
    };
    // A small container has no room for what a heap grows by.
    assert_eq!((kept_at(0.4, 0.1), kept_at(0.4, 0.5)), (500, 100));
}

#[test]
fn a_first_thread_that_filled_its_heap_leaves_the_handlers_to_another() {
    let mut simulation = three_chains();
    simulation.resources.memory = 0.75;
    simulation.state.handler_threads[0].heap_use = 0.8;
    simulation.step_until("the first thread without chains", |simulation| {
        simulation.lifetimes()[0] == Lifetime::Ended
    });
    simulation.settle();
    let threads = chains_by_thread(&simulation);
    assert_eq!(
        (
            threads
                .into_iter()
                .filter(|chains| !chains.is_empty())
                .collect::<Vec<_>>(),
            (0..3).map(|index| simulation.held(index).0).collect(),
        ),
        (vec![vec![0, 1, 2]], vec![40, 40, 40])
    );
}

#[test]
fn a_full_thread_goes_on_when_handlers_load_on_no_other() {
    let mut simulation = three_chains();
    simulation.resources.memory = 0.75;
    simulation.state.handler_threads[0].heap_use = 0.8;
    simulation.settle_but(|task| matches!(task, Outstanding::StartHandlerThread { .. }));
    simulation
        .outstanding
        .retain(|task| !matches!(task, Outstanding::StartHandlerThread { .. }));
    simulation.tell(refused());
    simulation.settle();
    assert_eq!(
        (
            simulation.lifetimes(),
            (0..3).map(|index| simulation.held(index).0).collect(),
        ),
        (vec![Lifetime::Running], vec![40, 40, 40])
    );
}

/// The only thing the handlers can't do is run block 10 of the second chain.
/// The others still run when that is settled.
fn stop_a_chain_at_a_block(simulation: &mut Simulation) {
    let has_block = |task: &Outstanding| {
        matches!(task, Outstanding::RunBatch(run) if run.batch.chains.iter().any(|items|
            items.chain_id == 2 && items.items.meta.iter().any(|meta| meta.block_number == 10)))
    };
    while !simulation.state.stopped && simulation.state.chains[1].indexing_error.is_none() {
        simulation.step_until("block 10 on its way", |simulation| {
            simulation.outstanding.iter().any(has_block)
        });
        let position = simulation.outstanding.iter().position(has_block).unwrap();
        let Outstanding::RunBatch(run) = &simulation.outstanding[position] else {
            unreachable!()
        };
        simulation.run_out_of_memory(run.thread_index);
        simulation.answer(position, How::Fully);
    }
}

fn settle_with_a_block_that_never_fits(simulation: &mut Simulation) {
    stop_a_chain_at_a_block(simulation);
    simulation.settle();
}

#[test]
fn a_block_that_never_fits_stops_its_chain_and_the_others_go_on() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![400, 40, 400],
        ..three_chains().setup
    });
    settle_with_a_block_that_never_fits(&mut simulation);
    assert_eq!(
        (
            (0..3)
                .map(|index| simulation.held(index).0)
                .collect::<Vec<_>>(),
            simulation.state.chains[1]
                .indexing_error
                .map(|error| error.at_block),
            simulation.failures,
            simulation.exits,
        ),
        // The blocks after are inside the window the chains enter together.
        (vec![398, 9, 398], Some(10), 0, 0)
    );
}

/// How long the chain with the error, and the others, take to get to 60 once
/// the block fits and blocks arrive up to there, after `pauses` that didn't help.
fn goes_on_once_the_block_fits(setup: Setup, is_realtime: bool, pauses: u32, throws: bool) {
    let mut simulation = Simulation::new(setup);
    simulation.throws = throws;
    if is_realtime {
        simulation.settle();
        for chain_index in 0..3 {
            simulation.grow(chain_index, 60);
        }
    }
    let block = if is_realtime { 45 } else { 10 };
    simulation.never_fits = Some((2, block));
    simulation.settle();
    let error = |simulation: &Simulation| {
        simulation.state.chains[1]
            .indexing_error
            .map(|error| error.at_block)
    };
    let mut errors = vec![error(&simulation)];
    let mut minutes = Vec::new();
    for pause in 1..=pauses {
        let (due_ms, _) = simulation.state.next_deadline().unwrap();
        minutes.push((due_ms - simulation.now_ms) / 60_000.);
        simulation.now_ms = due_ms;
        if pause == pauses {
            simulation.never_fits = None;
        }
        simulation.run(Event::Advance { ms: 0 });
        simulation.settle();
        errors.push(error(&simulation));
    }
    let last_block = simulation.last_block(1);
    let mut expected_errors = vec![Some(block); pauses as usize];
    expected_errors.push(None);
    let running = simulation
        .lifetimes()
        .iter()
        .filter(|&&lifetime| lifetime == Lifetime::Running)
        .count();
    assert_eq!(
        (
            errors,
            // The others are done by then.
            minutes.iter().all(|&pause| pause <= 1.),
            (0..3).map(|index| simulation.held(index).0).collect(),
            simulation.state.is_realtime(),
            !is_realtime || running == 1,
            simulation.failures,
        ),
        (expected_errors, true, vec![last_block; 3], true, true, 0)
    );
}

#[test]
fn a_block_that_fits_later_lets_its_chain_go_on() {
    let setup = || three_chains().setup;
    let shared = || Setup {
        shared_sequence: true,
        ..three_chains().setup
    };
    for pauses in 1..=5 {
        for (is_realtime, throws) in [(true, true), (true, false), (false, true), (false, false)] {
            goes_on_once_the_block_fits(setup(), is_realtime, pauses, throws);
            goes_on_once_the_block_fits(shared(), is_realtime, pauses, throws);
        }
    }
}

// The error names the block, so what is before it isn't tried in ever smaller
// batches to find it.
#[test]
fn a_handler_that_throws_costs_one_thread_and_leaves_no_block_before_it_out() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![400, 400, 400],
        ..three_chains().setup
    });
    simulation.never_fits = Some((2, 100));
    simulation.throws = true;
    simulation.step_until("the chain stopped", |simulation| {
        simulation.state.chains[1].indexing_error.is_some()
    });
    let item_limits: Vec<_> = simulation
        .state
        .chains
        .iter()
        .map(|chain| chain.item_limit)
        .collect();
    let cut_off = simulation
        .lifetimes()
        .iter()
        .filter(|&&lifetime| lifetime != Lifetime::Running)
        .count();
    simulation.settle();
    assert_eq!(
        (
            item_limits,
            cut_off,
            (0..3)
                .map(|index| simulation.held(index).0)
                .collect::<Vec<_>>(),
            simulation.failures,
        ),
        (vec![None, None, None], 1, vec![398, 99, 398], 0)
    );
}

// A file can fail to load for a while, as when a service it asks is down.
#[test]
fn handlers_that_dont_load_after_one_threw_are_loaded_again() {
    let mut simulation = Simulation::new(Setup {
        handler_threads: 1,
        ..three_chains().setup
    });
    simulation.never_fits = Some((2, 10));
    simulation.throws = true;
    let mut pauses_in_seconds = Vec::new();
    for _ in 0..4 {
        simulation.step_until("the start of a thread", |simulation| {
            simulation
                .outstanding
                .iter()
                .any(|task| matches!(task, Outstanding::StartHandlerThread { .. }))
        });
        simulation
            .outstanding
            .retain(|task| !matches!(task, Outstanding::StartHandlerThread { .. }));
        simulation.tell(refused());
        let due_ms = simulation.state.next_replacement_ms().unwrap();
        #[expect(clippy::cast_possible_truncation, reason = "a minute at most")]
        pauses_in_seconds.push(((due_ms - simulation.now_ms) / 1000.) as i64);
    }
    simulation.never_fits = None;
    simulation.waits_for_block_retries = true;
    simulation.settle();
    assert_eq!(
        (
            pauses_in_seconds,
            (0..3).map(|index| simulation.held(index).0).collect(),
            simulation.failures,
        ),
        (vec![5, 15, 60, 60], vec![40, 40, 40], 0)
    );
}

// The files load on one thread only, which the other chain keeps busy.
#[test]
fn a_rollback_handler_runs_again_beside_a_chain_that_never_stops() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![40, 40],
        handler_threads: 1,
        max_reorg_depth: 5,
        ..three_chains().setup
    });
    simulation.settle();
    simulation.rollback_throws_for = Some(2);
    simulation.run(Event::Fork { chain: 1, depth: 1 });
    simulation.grow(1, 42);
    simulation.settle();
    let error_before = simulation.state.chains[1].indexing_error.is_some();
    simulation.tell(refused());
    simulation.rollback_throws_for = None;
    simulation.grow(0, 240);
    simulation.step_until("the write of its rollback", |simulation| {
        simulation.held(1).0 == 39
    });
    let has_other_blocks_left = simulation.held(0).0 < 200;
    simulation.settle();
    assert_eq!(
        (
            error_before,
            has_other_blocks_left,
            simulation.held(0).0,
            simulation.held(1).0,
            simulation.failures
        ),
        (true, true, 240, 42, 0)
    );
}

/// Whether the run was live once everything else was done, and after the chain
/// went on.
fn is_live_beside_an_error(max_reorg_depth: u8, fail: impl Fn(&mut Simulation)) -> [bool; 2] {
    let mut simulation = Simulation::new(Setup {
        heights: vec![250, 5],
        max_reorg_depth,
        registers_contracts: true,
        ..three_chains().setup
    });
    simulation.step_until("the short chain at its head", |simulation| {
        simulation.state.chains[1].is_progress_at_head
    });
    fail(&mut simulation);
    simulation.settle();
    assert!(simulation.state.chains[1].indexing_error.is_some());
    let is_live_with_error = simulation.state.is_realtime();
    simulation.never_fits = None;
    simulation.rollback_throws_for = None;
    simulation.now_ms = simulation.state.next_deadline().unwrap().0;
    simulation.run(Event::Advance { ms: 0 });
    simulation.settle();
    [is_live_with_error, simulation.state.is_realtime()]
}

#[test]
fn a_backfill_waits_at_the_head_for_a_chain_whatever_of_it_threw() {
    // Every third block registers contracts, the others only run handlers.
    let throws_at = |block: i64| {
        move |simulation: &mut Simulation| {
            simulation.throws = true;
            simulation.never_fits = Some((2, block));
            simulation.grow(1, block);
        }
    };
    let on_rollback_throws = |simulation: &mut Simulation| {
        simulation.rollback_throws_for = Some(2);
        simulation.run(Event::Fork { chain: 1, depth: 1 });
        simulation.grow(1, 6);
    };
    assert_eq!(
        [
            is_live_beside_an_error(0, throws_at(6)),
            is_live_beside_an_error(0, throws_at(7)),
            is_live_beside_an_error(5, throws_at(6)),
            is_live_beside_an_error(5, on_rollback_throws),
        ],
        [[false, true]; 4]
    );
}

// Each try ends a thread, and there is one a minute.
#[test]
fn a_block_that_keeps_failing_leaves_no_ended_threads_behind() {
    let mut simulation = three_chains();
    simulation.never_fits = Some((2, 10));
    simulation.throws = true;
    let mut threads = Vec::new();
    for _ in 0..2 {
        for _ in 0..20 {
            simulation.settle();
            simulation.now_ms = simulation.state.next_deadline().unwrap().0;
            simulation.run(Event::Advance { ms: 0 });
        }
        threads.push(simulation.state.handler_threads.len());
    }
    assert_eq!(threads[0], threads[1]);
}

// Only what the block itself is on is cut off when it fails again.
#[test]
fn a_block_is_tried_again_on_a_thread_without_chains_that_go_on() {
    let mut simulation = three_chains();
    simulation.settle();
    simulation.never_fits = Some((2, 45));
    for chain_index in 0..3 {
        simulation.grow(chain_index, 60);
    }
    simulation.settle();
    simulation.waits_for_block_retries = true;
    simulation.step_until("the block on its way again", |simulation| {
        simulation
            .outstanding
            .iter()
            .any(|task| runs_block(task, 2, 45))
    });
    let with_block = simulation.state.handler_thread_of(1);
    assert_eq!(
        simulation.state.handler_threads[with_block].chain_indexes,
        vec![1]
    );
}

#[test]
fn a_block_that_never_fits_stops_chains_that_read_each_other() {
    let mut simulation = Simulation::new(Setup {
        shared_sequence: true,
        ..three_chains().setup
    });
    settle_with_a_block_that_never_fits(&mut simulation);
    assert_eq!(
        (
            simulation.state.chains[1]
                .indexing_error
                .map(|error| error.at_block),
            (0..3).map(|index| simulation.held(index).0).collect(),
            simulation.failures,
            simulation.exits,
        ),
        (Some(10), vec![38, 9, 3], 0, 0)
    );
}

// What was cut off leaves nothing unwritten, which a move waits for, while the
// chain only goes back once the thread's other batch is given up too.
#[test]
fn a_chain_doesnt_move_past_the_blocks_cut_off_as_its_thread_ran_out_of_memory() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![400, 400, 400],
        handler_threads: 2,
        ..three_chains().setup
    });
    simulation.step_until("two threads", |simulation| {
        simulation.state.handler_threads.len() == 2
    });
    simulation.settle_but(|task| is_batch_of(task, 0));
    let batches: Vec<usize> = (0..simulation.outstanding.len())
        .filter(|&position| is_batch_of(&simulation.outstanding[position], 0))
        .collect();
    let [position, _] = batches[..] else {
        panic!("the first thread has {} batches", batches.len());
    };
    let Outstanding::RunBatch(run) = &simulation.outstanding[position] else {
        unreachable!()
    };
    let chain_index = simulation.chain_index(run.batch.chains[0].chain_id);
    simulation.state.thread_plan.chain_move = Some(ChainMove {
        chain_index,
        to_thread_index: 1,
    });
    simulation.run_out_of_memory(0);
    simulation.answer(position, How::Fully);
    // Each block has to run in order, which the simulation checks.
    simulation.step_until("block 20 of every chain", |simulation| {
        simulation.ran_to.values().all(|&block| block >= 20)
    });
}

// Such a batch gives the chain no checkpoint, so nothing of it counts as
// unwritten.
#[test]
fn a_chain_doesnt_move_while_a_batch_with_none_of_its_items_runs() {
    let mut simulation = three_chains();
    simulation.settle();
    simulation
        .state
        .handler_threads
        .push(HandlerThread::new(vec![], 0.));
    let to_thread_index = simulation.state.handler_threads.len() - 1;
    simulation.state.thread_plan.chain_move = Some(ChainMove {
        chain_index: 0,
        to_thread_index,
    });
    let mut has_moved = |blocks_running: i64| -> bool {
        let chain = &mut simulation.state.chains[0];
        chain.processing_block_number = chain.committed_progress_block_number + blocks_running;
        simulation.decide(IndexerState::finish_chain_move);
        simulation.state.thread_plan.chain_move.is_none()
    };
    assert_eq!((has_moved(1), has_moved(0)), (false, true));
}

// A resumed chain starts with small batches, and one that is done never grows
// out of them.
#[test]
fn a_chain_with_nothing_left_keeps_no_other_to_small_batches() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![6, 400],
        handler_threads: 1,
        batch_size: 40,
        ..three_chains().setup
    });
    let batch_sizes = |simulation: &Simulation| -> Vec<u32> {
        let mut sizes = Vec::new();
        for task in &simulation.outstanding {
            if let Outstanding::RunBatch(run) = task {
                sizes.push(run.batch.total_batch_size);
            }
        }
        sizes
    };
    // The rest of it is in the window the chains enter together.
    simulation.step_until("its last blocks for now", |simulation| {
        simulation.ran_to[&1] >= 4
    });
    simulation.state.chains[0].item_limit = Some(2);
    let is_batch = |task: &Outstanding| matches!(task, Outstanding::RunBatch(_));
    simulation.settle_but(is_batch);
    for _ in 0..2 {
        let batch = simulation.outstanding.iter().position(is_batch);
        simulation.answer(batch.unwrap(), How::Fully);
        simulation.state.chains[0].item_limit = Some(2);
        simulation.settle_but(is_batch);
    }
    assert_eq!(batch_sizes(&simulation), vec![40, 40]);
}

#[test]
fn a_chain_with_an_indexing_error_slows_no_other_down() {
    let mut simulation = three_chains();
    let runs_one_thing = |simulation: &Simulation| simulation.state.runs_one_thing_at_a_time(0);
    simulation.state.chains[1].item_limit = Some(1);
    let before = runs_one_thing(&simulation);
    simulation.state.chains[1].indexing_error = Some(IndexingError::until_next_start(0));
    assert_eq!((before, runs_one_thing(&simulation)), (true, false));
}

// The move waits for the runs of the chain that are going, and with one after
// another it would wait on.
#[test]
fn a_chain_that_waits_to_move_registers_nothing_more_where_it_is() {
    let mut simulation = three_chains();
    simulation.settle();
    simulation.state.thread_plan.chain_move = Some(ChainMove {
        chain_index: 0,
        to_thread_index: 1,
    });
    let registers = [0, 1].map(|chain_index| {
        let state = &mut simulation.state;
        state.chains[chain_index].fetch.contract_register_backlog = vec![1];
        state.start_contract_register(chain_index);
        state.chains[chain_index].fetch.is_registering_contracts()
    });
    assert_eq!(registers, [false, true]);
}

#[test]
fn a_chain_that_registers_contracts_as_it_moves_goes_on_registering() {
    let mut simulation = Simulation::new(Setup {
        handler_threads: 2,
        registers_contracts: true,
        ..three_chains().setup
    });
    let is_registering = |task: &Outstanding| is_register_of(task, 0);
    simulation.step_until("a second thread beside a run", |simulation| {
        simulation.state.handler_threads.len() == 2
            && simulation.outstanding.iter().any(is_registering)
    });
    let position = simulation.outstanding.iter().position(is_registering);
    let Some(Outstanding::RunContractRegister(run)) =
        position.map(|position| &simulation.outstanding[position])
    else {
        unreachable!()
    };
    simulation.state.thread_plan.chain_move = Some(ChainMove {
        chain_index: run.chain_index,
        to_thread_index: 1,
    });
    simulation.settle_but(is_registering);
    simulation.run_out_of_memory(0);
    simulation.settle();
    let progress: Vec<i64> = (0..3).map(|index| simulation.held(index).0).collect();
    assert_eq!(progress, vec![40, 40, 40]);
}

// The rollback has to be written before the thread can give the chain up.
#[test]
fn a_full_thread_still_registers_what_the_batch_that_writes_a_rollback_waits_for() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![41],
        handler_threads: 1,
        registers_contracts: true,
        ..three_chains().setup
    });
    simulation.settle();
    simulation.heap_use = 0.99;
    simulation.resources.memory = 0.75;
    simulation.run(Event::Grow {
        chain: 0,
        blocks: 1,
    });
    let is_write = |task: &Outstanding| matches!(task, Outstanding::Write { .. });
    simulation.settle_but(is_write);
    simulation.heap_use = 0.;
    simulation.run(Event::Fork { chain: 0, depth: 1 });
    simulation.settle_but(is_write);
    assert_eq!(simulation.lifetimes(), vec![Lifetime::GivingUpChains]);
    simulation.settle();
    assert_eq!(simulation.held(0).0, 43);
}

#[test]
fn a_rollback_is_loaded_again_once_no_prune_runs() {
    let loads_again = |is_pruning: bool| -> bool {
        let mut simulation = Simulation::new(Setup {
            handler_threads: 1,
            ..three_chains().setup
        });
        simulation.settle();
        simulation.run(Event::Fork { chain: 0, depth: 1 });
        simulation.answer_until_depth_search(0);
        simulation.settle_but(|task| is_fetch_of(task, 0));
        assert!(
            simulation.state.handler_threads[0]
                .pending_rollback
                .is_some()
        );
        simulation.run_out_of_memory(0);
        if is_pruning {
            simulation.state.commits.writer = Writer::pruning_after_write();
        }
        let is_loaded_again = |task: &Outstanding| matches!(task, Outstanding::LoadRollback(load) if load.loaded_for == RollbackLoadedFor::ThreadThatTakesItOver);
        simulation.settle_but(|task| is_fetch_of(task, 0) || is_loaded_again(task));
        simulation.outstanding.iter().any(is_loaded_again)
    };
    assert_eq!((loads_again(false), loads_again(true)), (true, false));
}

// It reads the history a prune deletes from, as the rollback itself does.
#[test]
fn no_prune_starts_beside_a_rollback_loaded_again() {
    let prunes_beside = |is_repeating_rollback: bool| -> bool {
        let mut simulation = three_chains();
        simulation.settle();
        simulation.state.handler_threads[0].is_repeating_rollback = is_repeating_rollback;
        simulation.decide(|state, lent| {
            state.start_prune(
                lent,
                PruneRun {
                    entities: vec![0],
                    checkpoints: true,
                    safe_checkpoints: Frontier::new(),
                },
            );
        });
        simulation
            .outstanding
            .iter()
            .any(|task| matches!(task, Outstanding::Prune(_)))
    };
    assert_eq!((prunes_beside(false), prunes_beside(true)), (true, false));
}

// Its own thread leaves the chain out of its batches until the move is over.
#[test]
fn a_chain_goes_on_where_it_is_once_the_thread_it_moves_to_ran_out_of_memory() {
    let mut simulation = Simulation::new(Setup {
        handler_threads: 2,
        in_memory_objects_target: 255,
        ..three_chains().setup
    });
    simulation.step_until("two threads", |simulation| {
        simulation.state.handler_threads.len() == 2
    });
    let chain_index = simulation.state.handler_threads[0].chain_indexes[0];
    simulation.state.thread_plan.chain_move = Some(ChainMove {
        chain_index,
        to_thread_index: 1,
    });
    // The move waits for a write.
    simulation.settle_but(|task| matches!(task, Outstanding::Write { .. }));
    assert_eq!(
        simulation.state.thread_plan.chain_move,
        Some(ChainMove {
            chain_index,
            to_thread_index: 1,
        })
    );
    simulation.run_out_of_memory(1);
    simulation.settle();
    let progress: Vec<i64> = (0..3).map(|index| simulation.held(index).0).collect();
    assert_eq!(progress, vec![40, 40, 40]);
}

// What was fetched of the chain leaves the others no room until it stops.
#[test]
fn chains_go_on_fetching_beside_one_with_an_indexing_error() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![300, 300],
        in_memory_objects_target: 1,
        ..three_chains().setup
    });
    simulation.never_fits = Some((1, 0));
    simulation.settle();
    assert_eq!(
        (simulation.held(1).0, simulation.failures),
        // The last block is inside the window the chains enter together.
        (298, 0),
        "{}",
        simulation.failure_message
    );
}

#[test]
fn a_block_that_never_fits_in_realtime_stops_only_its_chain() {
    let mut simulation = Simulation::new(Setup {
        end_block: Some(50),
        ..three_chains().setup
    });
    simulation.settle();
    let is_realtime = simulation.state.is_realtime();
    simulation.never_fits = Some((1, 45));
    for chain_index in 0..3 {
        simulation.grow(chain_index, 60);
    }
    simulation.settle();
    assert_eq!(
        (
            is_realtime,
            (0..3).map(|index| simulation.held(index).0).collect(),
            simulation.failures,
            simulation.exits,
        ),
        (true, vec![44, 50, 50], 0, 0)
    );
}

// What the other thread ran cancelled the step the whole run was about to take,
// and no more blocks arrive to wake the first.
#[test]
fn a_thread_held_for_a_step_goes_on_once_another_ran_out_of_memory() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![40, 40],
        handler_threads: 2,
        end_block: Some(60),
        ..three_chains().setup
    });
    simulation.step_until("a chain on each of two threads", |simulation| {
        let threads = chains_by_thread(simulation);
        threads.len() == 2 && threads.iter().all(|chains| chains.len() == 1)
    });
    let other_chain = simulation.state.handler_threads[1].chain_indexes[0];
    let own_chain = 1 - other_chain;
    let is_held = |task: &Outstanding| is_batch_of(task, 1);
    simulation.step_until("the other chain's last batch", |simulation| {
        let is_last = simulation.state.chains[other_chain].processing_block_number == 40;
        is_last && simulation.outstanding.iter().any(is_held)
    });
    simulation.settle_but(is_held);
    simulation.state.chains[other_chain].is_progress_at_head = true;
    simulation.grow(own_chain, 41);
    simulation.settle_but(is_held);
    let phase = simulation.state.phase;
    simulation.grow(own_chain, 60);
    simulation.settle_but(is_held);
    simulation.run_out_of_memory(1);
    simulation.settle();
    assert_eq!(
        (
            phase,
            simulation.held(own_chain).0,
            simulation.held(other_chain).0,
        ),
        (super::state::Phase::CaughtUp, 60, 40)
    );
}

// The batch of the other chain takes the first rollback along.
#[test]
fn a_rollback_goes_with_another_chain_s_batch_while_its_chain_has_a_second_reorg() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![10, 10],
        handler_threads: 1,
        max_reorg_depth: 5,
        ..three_chains().setup
    });
    simulation.settle();
    let is_fetch = |task: &Outstanding| is_fetch_of(task, 0);
    simulation.run(Event::Fork { chain: 0, depth: 2 });
    simulation.answer_until_depth_search(0);
    simulation.settle_but(is_fetch);
    simulation.run(Event::Fork { chain: 0, depth: 4 });
    simulation.answer_until_depth_search(0);
    simulation.grow(1, 20);
    simulation.settle_but(|task| matches!(task, Outstanding::FindReorgDepth { .. }));
    let before = (simulation.held(0).0, simulation.held(1).0);
    simulation.settle();
    assert_eq!((before.1, simulation.held(1).0), (20, 20));
}

// With no other thread to be had, the rollback goes to one that runs batches of
// its own chains, whose rows would be staged with those it restores.
#[test]
fn a_rollback_is_loaded_again_once_the_thread_has_run_its_batches() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![40, 40],
        handler_threads: 2,
        max_reorg_depth: 5,
        ..three_chains().setup
    });
    simulation.step_until("a chain on each of two threads", |simulation| {
        let threads = chains_by_thread(simulation);
        threads.len() == 2 && threads.iter().all(|chains| chains.len() == 1)
    });
    let rolled_back = simulation.state.handler_threads[1].chain_indexes[0];
    let other = 1 - rolled_back;
    simulation.step_until("the reorg window", |simulation| {
        simulation.state.is_in_reorg_threshold()
    });
    simulation.settle_but(|task| is_batch_of(task, 0));
    simulation.run(Event::Fork {
        chain: rolled_back,
        depth: 1,
    });
    simulation.answer_until_depth_search(rolled_back);
    simulation.settle_but(|task| is_batch_of(task, 0) || is_fetch_of(task, rolled_back));
    let is_ready = (
        simulation.state.handler_threads[1]
            .pending_rollback
            .is_some(),
        simulation.state.handler_threads[0].is_idle(),
    );
    simulation.tell(refused());
    simulation.run_out_of_memory(1);
    simulation.settle_but(|task| is_batch_of(task, 0));
    simulation.settle();
    assert_eq!(
        (
            is_ready,
            simulation.held(rolled_back).0,
            simulation.held(other).0,
        ),
        ((true, false), 41, 40)
    );
}

// The one that goes on has a rollback to write, for which it needs blocks that
// are not fetched while the other's fill what may be kept in memory.
#[test]
fn a_thread_gives_its_chains_to_one_that_has_a_rollback_to_write() {
    let mut simulation = Simulation::new(Setup {
        handler_threads: 1,
        ..three_chains().setup
    });
    simulation.settle();
    simulation.run(Event::Fork { chain: 0, depth: 1 });
    simulation.answer_until_depth_search(0);
    simulation.settle_but(|task| is_fetch_of(task, 0));
    let handler_threads = &mut simulation.state.handler_threads;
    let has_rollback = handler_threads[0].pending_rollback.is_some();
    let mut given_up = HandlerThread::new(handler_threads[0].chain_indexes.split_off(2), 0.);
    given_up.lifetime = Lifetime::GivingUpChains;
    handler_threads.push(given_up);
    simulation.decide(IndexerState::review_handler_threads);
    assert_eq!(
        (has_rollback, chains_by_thread(&simulation)),
        (true, vec![vec![0, 1, 2], vec![]])
    );
}

#[test]
fn a_rollback_that_never_fits_fails_the_run() {
    let mut simulation = three_chains();
    simulation.settle();
    simulation.expects_failure = true;
    simulation.run(Event::Fork { chain: 0, depth: 1 });
    for _ in 0..200 {
        if simulation.state.stopped {
            break;
        }
        let loading = |task: &Outstanding| {
            if let Outstanding::LoadRollback(load) = task {
                Some(load.thread_index)
            } else {
                None
            }
        };
        simulation.step_until("the load of a rollback", |simulation| {
            simulation.state.stopped
                || simulation
                    .outstanding
                    .iter()
                    .any(|task| loading(task).is_some())
        });
        if let Some(thread_index) = simulation.outstanding.iter().find_map(loading) {
            simulation.run_out_of_memory(thread_index);
            simulation.settle_but(|task| {
                matches!(task, Outstanding::LoadRollback(load) if load.thread_index != thread_index)
            });
        }
    }
    assert_eq!(
        (
            simulation.failures,
            simulation.state.handler_threads.len(),
            simulation.failure_message.as_str(),
        ),
        // Each new one takes the place of one that ended.
        (
            1,
            2,
            "The rows a reorg brings back need more memory than there is. Give the indexer more memory, and start it again."
        )
    );
}

// What had the process killed is among chain 2's blocks 1 to 20.
#[test]
fn after_a_kill_nothing_runs_beside_the_blocks_that_ran_then() {
    let mut simulation = Simulation::new(Setup {
        batch_size: 32,
        saves_running_batches: true,
        ..three_chains().setup
    });
    let left = |chain_id: i64, from_block: i64, to_block: i64| RunningBatch {
        chain_id,
        from_block,
        to_block,
        is_on_its_own: false,
    };
    // What chain 3 ran then is written.
    simulation.state.resume_with_small_batches(
        &simulation.chains,
        &simulation.settings,
        vec![left(2, 1, 20), left(3, -5, -1)],
    );
    let item_limits: Vec<Option<u32>> = simulation
        .state
        .chains
        .iter()
        .map(|chain| chain.item_limit)
        .collect();
    let mut ran = Vec::new();
    while simulation.state.chains[1].killed_around.is_some() {
        for task in &simulation.outstanding {
            if let Outstanding::RunBatch(run) = task
                && let Some(saved) = &run.saved_as_running
                && ran.last() != Some(&saved.running)
            {
                ran.push(saved.running.clone());
            }
        }
        assert!(simulation.step(|_| false), "settled before the blocks");
    }
    let one_block_each = ran
        .iter()
        .filter(|running| running.iter().any(|batch| batch.chain_id == 2))
        .all(|running| {
            let [batch] = running.as_slice() else {
                return false;
            };
            batch.from_block == batch.to_block
        });
    let threads = simulation.state.handler_threads.len();
    simulation.settle();
    assert_eq!(
        (
            item_limits,
            one_block_each,
            threads,
            (0..3).map(|index| simulation.held(index).0).collect(),
        ),
        (vec![None, Some(1), None], true, 1, vec![40, 40, 40])
    );
}

// The start after the kill on chain 2's block 7: it is known by then.
#[test]
fn a_block_known_to_end_the_process_holds_only_its_chain_back() {
    let mut simulation = Simulation::new(Setup {
        saves_running_batches: true,
        ..three_chains().setup
    });
    simulation.state.chains[1].killed_around = Some(RunningBatch {
        chain_id: 2,
        from_block: 7,
        to_block: 7,
        is_on_its_own: true,
    });
    simulation.tell(Outcome::Started);
    let mut saves = 0;
    let mut batches = 0;
    let mut is_settled = false;
    while !is_settled {
        for task in &simulation.outstanding {
            if let Outstanding::RunBatch(run) = task {
                batches += 1;
                saves += usize::from(run.saved_as_running.is_some());
            }
        }
        is_settled = !simulation.step(|_| false);
    }
    assert_eq!(
        (
            simulation.state.chains[1]
                .indexing_error
                .map(|error| error.at_block),
            saves < batches,
            (0..3).map(|index| simulation.held(index).0).collect(),
        ),
        // The blocks after are inside the window the chains enter together.
        (Some(7), true, vec![38, 6, 38])
    );
}

// A kill loses what isn't written, and the chain stops with those blocks missing.
#[test]
fn a_block_that_may_end_the_process_runs_once_those_before_are_written() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![40],
        saves_running_batches: true,
        ..three_chains().setup
    });
    simulation.state.chains[0].item_limit = Some(1);
    simulation.state.chains[0].killed_around = Some(RunningBatch {
        chain_id: 1,
        from_block: 0,
        to_block: 30,
        is_on_its_own: false,
    });
    simulation.tell(Outcome::Started);
    let mut missing_before = Vec::new();
    while simulation.step(|_| false) {
        // Writes land last.
        simulation.settle_but(|task| {
            matches!(task, Outstanding::Write { .. } | Outstanding::RunBatch(_))
        });
        let running = simulation.outstanding.iter().find_map(|task| {
            let Outstanding::RunBatch(run) = task else {
                return None;
            };
            run.batch.chains[0].items.meta.first()
        });
        if let Some(block) = running.map(|item| item.block_number.cast_signed())
            && block <= 30
            && simulation.held(0).0 < block - 1
        {
            missing_before.push(block);
        }
    }
    assert_eq!((missing_before, simulation.held(0).0), (vec![], 40));
}

// What the next start finds of it says which block.
#[test]
fn a_chain_with_an_indexing_error_stays_saved_as_running() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![400, 40, 400],
        saves_running_batches: true,
        handler_threads: 1,
        batch_size: 32,
        ..three_chains().setup
    });
    stop_a_chain_at_a_block(&mut simulation);
    // The chains that go on beside it are saved after it.
    simulation.state.chains[2].item_limit = Some(1);
    simulation.settle();
    assert_eq!(
        (
            simulation.state.chains[1]
                .indexing_error
                .map(|error| error.at_block),
            simulation.saved_as_running.get(&2),
        ),
        (
            Some(10),
            Some(&RunningBatch {
                chain_id: 2,
                from_block: 10,
                to_block: 10,
                // It didn't have the process killed, so the next start tries it.
                is_on_its_own: false,
            })
        )
    );
}

// The thread may have been full of something else, or full before it got to it.
#[test]
fn a_block_lost_on_its_own_once_gets_another_try() {
    let mut simulation = three_chains();
    simulation.settle_but(|task| is_batch_of(task, 0));
    for chain in &mut simulation.state.chains {
        chain.item_limit = Some(1);
    }
    simulation.run_out_of_memory(0);
    simulation.settle();
    assert_eq!(
        (0..3)
            .map(|index| simulation.held(index).0)
            .collect::<Vec<_>>(),
        vec![40, 40, 40]
    );
}

#[test]
fn only_a_resumed_chain_starts_with_small_batches() {
    let mut simulation = Simulation::new(three_chains().setup);
    simulation.state.chains[1].num_events_processed = 1.;
    let batch_size = simulation.settings.batch_size;
    simulation.state.resume_with_small_batches(
        &simulation.chains,
        &simulation.settings,
        Vec::new(),
    );
    let item_limits: Vec<Option<u32>> = simulation
        .state
        .chains
        .iter()
        .map(|chain| chain.item_limit)
        .collect();
    assert_eq!(
        item_limits,
        vec![None, Some((batch_size / 16).max(1)), None]
    );
}

// Otherwise the other chain could be blamed for what didn't fit.
#[test]
fn a_chain_on_its_last_try_has_its_thread_to_itself() {
    let started_beside = |has_batch: bool, item_limit: Option<u32>| -> Vec<bool> {
        let mut simulation = Simulation::new(Setup {
            handler_threads: 1,
            ..three_chains().setup
        });
        if has_batch {
            simulation.settle_but(|task| matches!(task, Outstanding::RunBatch(_)));
        } else {
            simulation.settle();
        }
        simulation.state.chains[1].item_limit = item_limit;
        [0, 2]
            .map(|chain_index| {
                let state = &mut simulation.state;
                state.chains[chain_index].fetch.contract_register_backlog = vec![1];
                state.start_contract_register(chain_index);
                state.chains[chain_index].fetch.is_registering_contracts()
            })
            .to_vec()
    };
    assert_eq!(
        (
            started_beside(true, None),
            started_beside(true, Some(1)),
            started_beside(false, Some(1)),
        ),
        (vec![true, true], vec![false, false], vec![true, false])
    );
}

#[test]
fn a_thread_out_of_memory_leaves_its_chains_to_a_new_one_in_smaller_batches() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![100, 100],
        handler_threads: 1,
        batch_size: 40,
        ..three_chains().setup
    });
    let is_batch = |task: &Outstanding| matches!(task, Outstanding::RunBatch(_));
    simulation.settle_but(is_batch);
    simulation.run_out_of_memory(0);
    simulation.settle_but(|task| is_batch(task) && !is_batch_of(task, 0));
    let sizes = |simulation: &Simulation| -> Vec<u32> {
        let mut sizes = Vec::new();
        for task in &simulation.outstanding {
            if let Outstanding::RunBatch(run) = task {
                sizes.push(run.batch.total_batch_size);
            }
        }
        sizes
    };
    let after = (sizes(&simulation), chains_by_thread(&simulation));
    simulation.settle();
    assert_eq!(
        (
            after,
            simulation.lifetimes(),
            (0..2)
                .map(|index| simulation.held(index).0)
                .collect::<Vec<_>>(),
        ),
        (
            (vec![2], vec![vec![], vec![0, 1]]),
            vec![Lifetime::Ended, Lifetime::Running],
            vec![100, 100],
        )
    );
}

/// Where each chain got to while the first one's sources are asked how deep a
/// reorg goes, and once they answered.
fn around_a_depth_search(shared_sequence: bool, handler_threads: u8) -> (Vec<i64>, Vec<i64>) {
    let mut simulation = Simulation::new(Setup {
        heights: vec![10, 10],
        shared_sequence,
        handler_threads,
        max_reorg_depth: 5,
        batch_size: 2,
        in_memory_objects_target: 100,
        end_block: None,
        runs_out_of_memory: true,
        is_short_on_memory: true,
        registers_contracts: false,
        saves_running_batches: false,
        blocks_per_item: 1,
        blocks_per_page: 255,
        handlers_are_slow: false,
    });
    simulation.settle();
    let progress = |simulation: &Simulation| (0..2).map(|index| simulation.held(index).0).collect();
    simulation.run(Event::Fork { chain: 0, depth: 2 });
    simulation.grow(1, 20);
    // The reorg first: under a shared sequence it stops the other chain.
    simulation.answer_until_depth_search(0);
    simulation.settle_but(|task| matches!(task, Outstanding::FindReorgDepth { .. }));
    let while_searching = progress(&simulation);
    simulation.settle();
    (while_searching, progress(&simulation))
}

#[test]
fn a_reorg_stops_only_the_chains_it_takes_back() {
    let resolved = vec![11, 20];
    assert_eq!(
        (
            around_a_depth_search(false, 1),
            around_a_depth_search(false, 2),
            around_a_depth_search(true, 1),
        ),
        (
            (vec![10, 20], resolved.clone()),
            (vec![10, 20], resolved.clone()),
            (vec![10, 10], resolved),
        )
    );
}

// The chain has nothing unwritten when its second reorg is found, and then the
// batch being built of the other chain takes its first rollback along.
#[test]
fn a_rollback_waits_for_the_write_that_carries_the_chain_s_earlier_one() {
    let mut simulation = Simulation::new(Setup {
        heights: vec![10, 10],
        shared_sequence: false,
        handler_threads: 1,
        max_reorg_depth: 5,
        batch_size: 2,
        in_memory_objects_target: 100,
        end_block: None,
        runs_out_of_memory: true,
        is_short_on_memory: true,
        registers_contracts: false,
        saves_running_batches: false,
        blocks_per_item: 1,
        blocks_per_page: 255,
        handlers_are_slow: false,
    });
    simulation.settle();
    let is_fetch = |task: &Outstanding| is_fetch_of(task, 0);
    let is_build = |task: &Outstanding| matches!(task, Outstanding::BuildBatch { .. });
    let is_write = |task: &Outstanding| matches!(task, Outstanding::Write { .. });

    simulation.run(Event::Fork { chain: 0, depth: 2 });
    simulation.answer_until_depth_search(0);
    simulation.settle_but(is_fetch);
    simulation.grow(1, 20);
    simulation.settle_but(|task| is_fetch(task) || is_build(task));
    // Asked for before the new blocks were fetched, so it comes out empty.
    let empty_build = simulation.outstanding.iter().position(is_build);
    simulation.answer(empty_build.unwrap(), How::Fully);
    simulation.settle_but(|task| is_fetch(task) || is_build(task));

    simulation.run(Event::Fork { chain: 0, depth: 4 });
    simulation.answer_until_depth_search(0);
    simulation.settle_but(is_build);
    // Starting the read beside this write fails the simulation.
    simulation.settle_but(is_write);
    let carries_the_first =
        matches!(&simulation.writing, Some(Commit::Batch(batch)) if batch.rollback.is_some());
    let is_waiting = matches!(
        simulation.state.chains[0].reorg,
        Reorg::WaitingForHandlerThread { .. }
    );
    simulation.settle();
    assert_eq!(
        (
            carries_the_first,
            is_waiting,
            simulation.state.counters.rollback_count
        ),
        (true, true, 2)
    );
}

// Auto-exit sets its end block while queries past it are in flight, and one of
// those can still show a reorg.
#[test]
fn the_run_ends_once_its_last_write_lands_unless_a_reorg_was_found_meanwhile() {
    let exits_after_the_last_write = |reorg: Reorg| {
        let mut simulation = Simulation::new(Setup {
            heights: vec![5],
            shared_sequence: false,
            handler_threads: 1,
            max_reorg_depth: 1,
            batch_size: 10,
            in_memory_objects_target: 100,
            end_block: Some(5),
            runs_out_of_memory: true,
            is_short_on_memory: true,
            registers_contracts: false,
            saves_running_batches: false,
            blocks_per_item: 1,
            blocks_per_page: 255,
            handlers_are_slow: false,
        });
        simulation.state.run_step = Some(RunStep::WritingBeforeExit);
        simulation.decide(|state, lent| {
            state.stage_chain_meta_rows(lent.chains);
            state.write_commit(lent, Commit::ChainMeta(Vec::new()));
        });
        simulation.state.chains[0].reorg = reorg;
        let write = simulation
            .outstanding
            .iter()
            .position(|task| matches!(task, Outstanding::Write { .. }));
        simulation.answer(write.unwrap(), How::Fully);
        simulation.exits
    };
    assert_eq!(
        (
            exits_after_the_last_write(Reorg::None),
            exits_after_the_last_write(Reorg::FindingDepth),
        ),
        (1, 0)
    );
}

fn chains_by_thread(simulation: &Simulation) -> Vec<Vec<usize>> {
    simulation
        .state
        .handler_threads
        .iter()
        .map(|thread| thread.chain_indexes.clone())
        .collect()
}

proptest! {
    #[test]
    fn storage_ends_up_holding_what_the_chains_hold(
        setup in setup(),
        events in prop::collection::vec(event(), 0..400),
    ) {
        let mut simulation = Simulation::new(setup);
        for event in events {
            simulation.run(event);
        }
        simulation.settle();
        // A fork the last events made is only found by a block on top of it.
        for chain_index in 0..simulation.chains.len() {
            let height = simulation.blockchains[chain_index].height() + 1;
            simulation.grow(chain_index, height);
        }
        simulation.settle();

        let chain_indexes = 0..simulation.chains.len();
        let held: Vec<Held> = chain_indexes.clone().map(|index| simulation.held(index)).collect();
        let expected: Vec<Held> = chain_indexes
            .map(|index| {
                let last_block = simulation.last_block(index);
                #[expect(clippy::cast_precision_loss, reason = "a few hundred blocks")]
                let events = (last_block / i64::from(simulation.setup.blocks_per_item) + 1) as f64;
                (last_block, events, Vec::new(), Some(last_block))
            })
            .collect();
        let ends = simulation.setup.end_block.is_some_and(|end_block| {
            simulation
                .blockchains
                .iter()
                .all(|blockchain| blockchain.height() >= i64::from(end_block))
        });
        prop_assert_eq!(
            (held, simulation.exits, simulation.state.is_realtime(), is_busy(&simulation.state)),
            (expected, u32::from(ends), true, false),
        );
    }

    #[test]
    fn the_block_that_never_fits_is_the_one_blamed(
        setup in setup(),
        chain in any::<usize>(),
        block in 0u16..40,
        throws in any::<bool>(),
        events in prop::collection::vec(event(), 0..400),
    ) {
        let chain_index = chain % setup.heights.len();
        // One with an item: nothing else runs handlers.
        let blocks_per_item = i64::from(setup.blocks_per_item);
        let block = i64::from(block) / blocks_per_item * blocks_per_item;
        let mut simulation = Simulation::new(setup);
        simulation.throws = throws;
        simulation.never_fits = Some((chain_id_at(chain_index), block));
        for event in events {
            simulation.run(event);
        }
        simulation.settle();
        for chain_index in 0..simulation.chains.len() {
            let height = simulation.blockchains[chain_index].height() + 1;
            simulation.grow(chain_index, height);
        }
        simulation.settle();
        let chain_count = simulation.chains.len();
        let progress: Vec<i64> = (0..chain_count).map(|index| simulation.held(index).0).collect();
        let errors: Vec<Option<i64>> = simulation
            .state
            .chains
            .iter()
            .map(|chain| chain.indexing_error.map(|error| error.at_block))
            .collect();
        let mut expected: Vec<i64> =
            (0..chain_count).map(|index| simulation.last_block(index)).collect();
        let mut expected_errors = vec![None; chain_count];
        let is_reached = expected[chain_index] >= block;
        if is_reached {
            expected[chain_index] = block - 1;
            expected_errors[chain_index] = Some(block);
            // Others stop where they need this one: in a backfill before the
            // window the chains enter together, and with a shared order at once.
            let others_need_it = simulation.setup.shared_sequence
                || (!simulation.state.is_realtime() && simulation.state.has_told_others_wait);
            if others_need_it {
                for index in (0..chain_count).filter(|&index| index != chain_index) {
                    expected[index] = progress[index].min(expected[index]);
                }
            }
        }
        prop_assert_eq!(
            (progress, errors, simulation.failures, simulation.exits > 0 && is_reached),
            (expected, expected_errors, 0, false)
        );
    }

    #[test]
    fn a_chain_goes_on_once_its_rollback_handler_passes(
        setup in setup(),
        chain in any::<usize>(),
        block in prop::option::of(0i64..40),
        events in prop::collection::vec(event(), 0..400),
    ) {
        let blocks_per_item = i64::from(setup.blocks_per_item);
        let mut simulation = Simulation::new(setup);
        let chain_index = chain % simulation.chains.len();
        let chain_id = chain_id_at(chain_index);
        simulation.rollback_throws_for = Some(chain_id);
        // A block of it may throw besides.
        simulation.throws = true;
        simulation.never_fits =
            block.map(|block| (chain_id, block / blocks_per_item * blocks_per_item));
        for event in events {
            simulation.run(event);
        }
        simulation.settle();
        prop_assert_eq!(simulation.failures, 0);
        if !simulation.setup.shared_sequence && simulation.state.is_realtime() {
            let others = |simulation: &Simulation, of: fn(&Simulation, usize) -> i64| -> Vec<i64> {
                (0..simulation.chains.len())
                    .filter(|&index| index != chain_index)
                    .map(|index| of(simulation, index))
                    .collect()
            };
            for index in 0..simulation.chains.len() {
                let height = simulation.blockchains[index].height() + 1;
                simulation.grow(index, height);
            }
            simulation.settle();
            prop_assert_eq!(
                others(&simulation, |simulation, index| simulation.held(index).0),
                others(&simulation, |simulation, index| simulation.last_block(index))
            );
        }
        simulation.never_fits = None;
        simulation.rollback_throws_for = None;
        simulation.waits_for_block_retries = true;
        simulation.settle();
        for chain_index in 0..simulation.chains.len() {
            let height = simulation.blockchains[chain_index].height() + 1;
            simulation.grow(chain_index, height);
        }
        simulation.settle();
        let chain_indexes = 0..simulation.chains.len();
        let progress: Vec<i64> =
            chain_indexes.clone().map(|index| simulation.held(index).0).collect();
        let expected: Vec<i64> =
            chain_indexes.clone().map(|index| simulation.last_block(index)).collect();
        let errors: Vec<bool> = chain_indexes
            .map(|index| simulation.state.chains[index].indexing_error.is_some())
            .collect();
        prop_assert_eq!(
            (progress, errors, simulation.failures),
            (expected.clone(), vec![false; expected.len()], 0)
        );
    }

    #[test]
    fn a_chain_goes_on_once_its_block_fits(
        setup in setup(),
        chain in any::<usize>(),
        block in 0i64..40,
        throws in any::<bool>(),
        events in prop::collection::vec(event(), 0..400),
    ) {
        let blocks_per_item = i64::from(setup.blocks_per_item);
        let block = block / blocks_per_item * blocks_per_item;
        let mut simulation = Simulation::new(setup);
        let chain_index = chain % simulation.chains.len();
        simulation.throws = throws;
        simulation.never_fits = Some((chain_id_at(chain_index), block));
        for event in events {
            simulation.run(event);
        }
        simulation.settle();
        simulation.never_fits = None;
        simulation.waits_for_block_retries = true;
        simulation.settle();
        for chain_index in 0..simulation.chains.len() {
            let height = simulation.blockchains[chain_index].height() + 1;
            simulation.grow(chain_index, height);
        }
        simulation.settle();
        let chain_indexes = 0..simulation.chains.len();
        let progress: Vec<i64> =
            chain_indexes.clone().map(|index| simulation.held(index).0).collect();
        let expected: Vec<i64> =
            chain_indexes.map(|index| simulation.last_block(index)).collect();
        prop_assert_eq!(
            (progress, simulation.failures, simulation.state.next_block_retry_ms()),
            (expected, 0, None)
        );
    }

    #[test]
    fn a_failed_run_stops_once_and_leaves_nothing_waiting(
        setup in setup(),
        before in prop::collection::vec(event(), 0..200),
        after in prop::collection::vec(event(), 0..60),
    ) {
        let mut simulation = Simulation::new(setup);
        for event in before {
            simulation.run(event);
        }
        // A run that already ended has nothing left to fail.
        if simulation.exits > 0 {
            return Ok(());
        }
        simulation.refuses_writes = true;
        for event in after {
            simulation.run(event);
        }
        for chain_index in 0..simulation.chains.len() {
            let height = simulation.blockchains[chain_index].height() + 1;
            simulation.grow(chain_index, height);
        }
        simulation.settle();
        // With its last write already in, the run ends instead.
        let has_failed = simulation.has_refused_a_write;
        prop_assert_eq!(
            (
                simulation.failures,
                simulation.state.stopped,
                has_failed || simulation.exits == 1,
                is_busy(&simulation.state),
            ),
            (u32::from(has_failed), has_failed, true, false),
        );
    }
}
