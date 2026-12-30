//! How many threads run handlers, and which chains each one runs.
//!
//! A run starts on one thread. It gets another when chains wait for a thread
//! while the machine has processor and memory to spare, and gives one up when
//! memory runs out, when that thread's own heap does (a new one starts empty),
//! and once every chain has caught up.

use serde_json::json;

use super::indexing_error::in_words;
use super::process::{HandlerThread, Lifetime, NextBatch};
use super::state::{ChainState, IndexerState};
use super::tasks::{Lent, Task};
use crate::logger::Level;
use crate::process_resources::{FULL_MEMORY, ResourceUse};

/// Full batches a chain needs waiting for another thread to take it over: less
/// is done sooner than the move.
const BATCHES_WORTH_A_MOVE: u32 = 2;

/// Between two moves of which the second evens nothing out: the entities a
/// thread keeps of a chain are read from storage again on the next one.
const UNEVEN_MOVE_INTERVAL_MS: f64 = 10_000.;

/// A thread starts only below these parts of the memory and the processors.
const START_BELOW_MEMORY: f64 = 0.5;
const START_BELOW_PROCESSORS: f64 = 0.9;

/// Every thread has had something to run for this long before another starts.
/// Threads that run out of events now and then have room for the chains.
const START_AFTER_BUSY_MS: f64 = 1_000.;

/// Once a thread had nothing to run for this long, there is one too many: its
/// chains are done, or caught up while others aren't.
const GIVE_UP_AFTER_IDLE_MS: f64 = 60_000.;

const GIVE_UP_FROM_MEMORY: f64 = FULL_MEMORY;
/// Sooner than what it runs is cut off and has to run again.
const GIVE_UP_FROM_HEAP: f64 = 0.75;
/// A thread this full so soon after its start is given up without another one
/// started for a while.
const FILLED_UP_SOON_MS: f64 = 60_000.;
/// Below this part of the memory, a heap at its limit gets a higher one
/// (`heap_guard`).
const FULL_HEAPS_GROW_BELOW_MEMORY: f64 = 0.7;
/// The memory of a thread is free some time after it is told to end.
const GIVE_UP_INTERVAL_MS: f64 = 1_000.;
/// After memory ran out, no thread starts for this long: what filled it is
/// likely still being indexed.
const NO_START_AFTER_GIVE_UP_MS: f64 = 300_000.;
/// Seconds after the only thread failed to be replaced once, twice, and so on.
/// The last one repeats.
const PAUSES_BEFORE_REPLACEMENT: [u32; 3] = [5, 15, 60];

/// What is kept in memory shrinks from the first of these parts of the memory
/// on, down to `LEAST_KEPT` at the second.
const KEEP_LESS_FROM: f64 = 0.6;
const KEEP_LEAST_FROM: f64 = 0.9;
const LEAST_KEPT: f64 = 0.1;

/// A chain on its way to another handler thread. The thread it leaves builds
/// nothing more of it, and the move ends once what that thread ran of it is
/// written: the other one reads the chain's entities from storage.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ChainMove {
    pub(crate) chain_index: usize,
    pub(crate) to_thread_index: usize,
}

/// What decides about threads remembers between outcomes.
#[derive(Debug, Default)]
pub(crate) struct ThreadPlan {
    /// One at a time, and dropped by a reorg of the chain.
    pub(crate) chain_move: Option<ChainMove>,
    last_chain_move_ms: f64,
    /// JavaScript is starting one.
    is_starting: bool,
    /// The handlers didn't load on a thread beside another, so none is started
    /// but to replace the only one.
    load_on_one_thread_only: bool,
    /// When to load the handlers again, after they failed to with no thread left
    /// to run them. None once it is time.
    replacement_due_ms: Option<f64>,
    failed_replacements: usize,
    no_start_before_ms: f64,
    /// A block tried again once live has a second one for a while.
    has_told_of_one_thread: bool,
    last_given_up_ms: Option<f64>,
    /// How full the memory or the fullest heap was, for what is asked outside
    /// an outcome.
    memory_use: f64,
}

pub(crate) fn no_more_threads_message(reason: &str) -> String {
    format!(
        "The handler files failed to load on another thread, so handlers run on no more threads than now: {reason}\nMake the handler files loadable on several threads for faster indexing."
    )
}

fn percent(part: f64) -> i64 {
    #[expect(clippy::cast_possible_truncation, reason = "a percentage")]
    let percent = (part * 100.).round() as i64;
    percent
}

/// How full a heap is that uses this part of what it started with. While there
/// is memory it may take more, up to what the user allows.
fn heap_fullness(lent: &Lent, heap_use: f64) -> f64 {
    if has_memory_for_larger_heaps(lent) {
        heap_use / lent.settings.max_heap_growth
    } else {
        heap_use
    }
}

fn has_memory_for_larger_heaps(lent: &Lent) -> bool {
    let ResourceUse {
        memory,
        heap_growth,
        ..
    } = lent.resources;
    memory < FULL_HEAPS_GROW_BELOW_MEMORY && memory + heap_growth < FULL_MEMORY
}

impl HandlerThread {
    pub(super) fn is_running(&self) -> bool {
        self.lifetime == Lifetime::Running
    }

    pub(super) fn has_been_cut_off(&self) -> bool {
        matches!(
            self.lifetime,
            Lifetime::TakingBackUnfinishedWork { .. } | Lifetime::WaitingForReplacement
        )
    }
}

impl IndexerState {
    /// Asked after every outcome, as each may free what a thread waits for.
    pub(super) fn review_handler_threads(&mut self, lent: &Lent) {
        let fullest_heap = self
            .handler_threads
            .iter()
            .filter(|thread| thread.lifetime != Lifetime::Ended)
            .map(|thread| heap_fullness(lent, thread.heap_use))
            .fold(0., f64::max);
        self.thread_plan.memory_use = lent.resources.memory.max(fullest_heap);
        self.end_pauses_before_retries(lent.now_ms);
        self.thread_plan
            .replacement_due_ms
            .take_if(|due_ms| *due_ms <= lent.now_ms);
        if self.stopped || self.run_step.is_some() {
            return;
        }
        self.watch_idle_threads(lent);
        if lent.settings.can_move_chains {
            self.choose_threads_to_give_up(lent);
            self.finish_chain_move(lent);
            self.empty_threads_given_up(lent);
            self.retry_blocks(lent);
        }
        self.tell_once_others_wait(lent);
    }

    fn watch_idle_threads(&mut self, lent: &Lent) {
        for thread_index in 0..self.handler_threads.len() {
            let is_busy = !self.has_nothing_to_run(lent, thread_index);
            let thread = &mut self.handler_threads[thread_index];
            if thread.is_busy != is_busy {
                thread.is_busy = is_busy;
                thread.busy_or_idle_since_ms = lent.now_ms;
            }
        }
    }

    /// JavaScript loaded the handlers on another thread.
    pub(super) fn handler_thread_started(&mut self, lent: &Lent, thread_index: usize) {
        self.thread_plan.is_starting = false;
        self.thread_plan.failed_replacements = 0;
        let mut started = HandlerThread::new(Vec::new(), lent.now_ms);
        started.started_during_the_run = true;
        match self.handler_threads.get_mut(thread_index) {
            Some(place) => {
                // Counted for the whole run.
                started.stalled_on_fetch = std::mem::take(&mut place.stalled_on_fetch);
                *place = started;
            }
            None => self.handler_threads.push(started),
        }
        let thread_count = self.running_handler_threads();
        // The only one replaces one given up, which was logged.
        if thread_count > 1 && !self.is_retrying_a_block() {
            lent.logger.log(
                Level::INFO,
                &format!("Handlers run on {thread_count} threads, each running different chains."),
                &json!({}),
            );
        }
    }

    pub(super) fn handler_thread_refused(&mut self, lent: &Lent, reason: &str) {
        self.thread_plan.is_starting = false;
        // A full thread goes on when no other can take its chains.
        let full_index = self
            .handler_threads
            .iter()
            .position(|thread| thread.lifetime == Lifetime::GivingUpChains);
        let has_running = self.running_handler_threads() > 0;
        if has_running || full_index.is_some() {
            self.thread_plan.load_on_one_thread_only = true;
            lent.logger
                .log(Level::WARN, &no_more_threads_message(reason), &json!({}));
            if !has_running && let Some(full_index) = full_index {
                self.handler_threads[full_index].lifetime = Lifetime::Running;
                self.start_contract_registers(full_index);
                self.kick_handler_thread(lent, full_index);
            }
            return;
        }
        let pauses = PAUSES_BEFORE_REPLACEMENT;
        let pause_seconds = pauses[self.thread_plan.failed_replacements.min(pauses.len() - 1)];
        self.thread_plan.failed_replacements += 1;
        self.thread_plan.replacement_due_ms = Some(lent.now_ms + f64::from(pause_seconds) * 1000.);
        lent.logger.log(
            Level::ERROR,
            &format!(
                "Indexing is on hold: the handler files failed to load again, which they do on a new thread after a handler failed. {reason}\nThey are loaded again in {}. If it keeps failing, fix the handler files and start the indexer again.",
                in_words(pause_seconds)
            ),
            &json!({}),
        );
    }

    pub(super) fn next_replacement_ms(&self) -> Option<f64> {
        self.thread_plan.replacement_due_ms
    }

    pub(super) fn can_start_more_threads(&self) -> bool {
        !self.thread_plan.load_on_one_thread_only
    }

    /// Memory ran out: what filled it is likely still being indexed.
    pub(super) fn start_no_more_threads_for_now(&mut self, lent: &Lent) {
        self.thread_plan.no_start_before_ms = lent.now_ms + NO_START_AFTER_GIVE_UP_MS;
    }

    pub(crate) fn running_handler_threads(&self) -> usize {
        self.handler_threads
            .iter()
            .filter(|thread| thread.is_running())
            .count()
    }

    /// Writes keep up and there is room, so handlers are what a waiting chain
    /// waits for.
    fn is_another_thread_worth_starting(&self, lent: &Lent) -> bool {
        let plan = &self.thread_plan;
        lent.now_ms >= plan.no_start_before_ms
            // What had the process killed shows with one thing at a time.
            && !self.chains.iter().any(ChainState::is_looking_for_a_block)
            && self
                .handler_threads
                .iter()
                .filter(|thread| thread.is_running())
                .all(|thread| {
                    thread.is_busy
                        && lent.now_ms >= thread.busy_or_idle_since_ms + START_AFTER_BUSY_MS
                })
            && self.running_handler_threads() < lent.settings.max_handler_threads
            && lent.resources.memory < START_BELOW_MEMORY
            && lent.resources.processors < START_BELOW_PROCESSORS
            && self.commits.queue.staged_rows() < self.in_memory_objects_target(lent) / 2
    }

    /// Has a thread with nothing to run take over one of this one's chains when
    /// several of them have batches waiting, or starts a thread to. The chain is
    /// the one that leaves both threads with about as much to do. A thread can
    /// also run dry because its chains' sources are slow: then a move that evens
    /// nothing out keeps both busy, once in a while.
    pub(super) fn offer_chain(&mut self, lent: &Lent, from_thread_index: usize) {
        let from = &self.handler_threads[from_thread_index];
        if lent.settings.max_handler_threads < 2
            || self.is_realtime()
            || self.thread_plan.chain_move.is_some()
            || !from.is_running()
            || from.chain_indexes.len() < 2
            // Its next batch restores rows of the chains it runs now.
            || from.pending_rollback.is_some()
        {
            return;
        }
        let batch_size = lent.settings.batch_size;
        let busy_chains: Vec<(usize, u32)> = from
            .chain_indexes
            .iter()
            .map(|&chain_index| (chain_index, self.ready_item_count(lent, chain_index)))
            .filter(|&(chain_index, ready_items)| {
                ready_items >= batch_size && !self.is_paused(chain_index)
            })
            .collect();
        let is_worth_a_move =
            |ready_items: u32| ready_items >= batch_size.saturating_mul(BATCHES_WORTH_A_MOVE);
        if busy_chains.len() < 2 || !busy_chains.iter().any(|&(_, ready)| is_worth_a_move(ready)) {
            return;
        }
        let Some(to_thread_index) = (0..self.handler_threads.len())
            .position(|thread_index| self.has_nothing_to_run(lent, thread_index))
        else {
            if self.is_another_thread_worth_starting(lent) {
                self.start_handler_thread();
            }
            return;
        };
        let events_left_on = |thread_index: usize| -> f64 {
            self.handler_threads[thread_index]
                .chain_indexes
                .iter()
                .map(|&chain_index| self.events_left(lent, chain_index))
                .sum()
        };
        let difference = events_left_on(from_thread_index) - events_left_on(to_thread_index);
        let Some((chain_index, difference_after)) = busy_chains
            .into_iter()
            .filter(|&(_, ready_items)| is_worth_a_move(ready_items))
            .map(|(chain_index, _)| {
                let moved = self.events_left(lent, chain_index);
                (chain_index, (difference - 2. * moved).abs())
            })
            .min_by(|(_, one), (_, other)| one.total_cmp(other))
        else {
            return;
        };
        let evens_out = difference_after < difference;
        if !evens_out && lent.now_ms < self.thread_plan.last_chain_move_ms + UNEVEN_MOVE_INTERVAL_MS
        {
            return;
        }
        self.thread_plan.last_chain_move_ms = lent.now_ms;
        self.thread_plan.chain_move = Some(ChainMove {
            chain_index,
            to_thread_index,
        });
        self.finish_chain_move(lent);
    }

    /// The events the chain still has to index, as its density so far says.
    fn events_left(&self, lent: &Lent, chain_index: usize) -> f64 {
        let chain_state = &self.chains[chain_index];
        let last_block = chain_state.fetch.fetch_ceiling();
        #[expect(clippy::cast_precision_loss, reason = "an estimate")]
        let blocks_left = 0.max(last_block - chain_state.processing_block_number) as f64;
        (blocks_left * chain_state.chain_density.unwrap_or(0.))
            .max(f64::from(self.ready_item_count(lent, chain_index)))
    }

    fn has_nothing_to_run(&self, lent: &Lent, thread_index: usize) -> bool {
        let thread = &self.handler_threads[thread_index];
        thread.is_running()
            && thread.is_idle()
            && !self.is_held_by_rollback(thread_index)
            && !thread.chain_indexes.iter().any(|&chain_index| {
                !self.is_stopped_by_indexing_error(chain_index)
                    && self.chains[chain_index].has_ready_item(&lent.chains[chain_index])
            })
    }

    fn choose_threads_to_give_up(&mut self, lent: &Lent) {
        // The block may fill the memory, and ends its own thread at most.
        if self.is_retrying_a_block() {
            return;
        }
        // A caught-up run handles a few events a second, which one thread does
        // for a fraction of the memory.
        if self.is_realtime() && self.running_handler_threads() > 1 {
            let running = self.handler_threads.iter_mut();
            for thread in running.filter(|thread| thread.is_running()).skip(1) {
                thread.lifetime = Lifetime::GivingUpChains;
            }
            if !self.thread_plan.has_told_of_one_thread {
                self.thread_plan.has_told_of_one_thread = true;
                lent.logger.log(
                    Level::INFO,
                    "Every chain has caught up. Handlers run on one thread from now on.",
                    &json!({}),
                );
            }
        }
        let is_any_given_up = self
            .handler_threads
            .iter()
            .any(|thread| thread.lifetime == Lifetime::GivingUpChains);
        if is_any_given_up {
            return;
        }
        let has_other = self.running_handler_threads() > 1;
        let is_replaceable = has_other || self.can_start_more_threads();
        if is_replaceable
            && let Some(full) = self
                .handler_threads
                .iter_mut()
                .filter(|thread| thread.is_running())
                .find(|thread| {
                    // One that takes over from it alone would fill up as fast.
                    let is_replacement_as_full = !has_other
                        && thread.started_during_the_run
                        && lent.now_ms < thread.started_ms + FILLED_UP_SOON_MS;
                    heap_fullness(lent, thread.heap_use) >= GIVE_UP_FROM_HEAP
                        && !is_replacement_as_full
                })
        {
            full.lifetime = Lifetime::GivingUpChains;
            lent.logger.log(
                Level::WARN,
                "A thread running handlers has filled its memory, so its chains continue on another one. If this repeats, keep less in variables of the handler files, or give the indexer more memory.",
                &json!({ "threadMemoryUsedPercent": percent(heap_fullness(lent, full.heap_use)) }),
            );
            // The next one would fill up as fast.
            if has_other && lent.now_ms < full.started_ms + FILLED_UP_SOON_MS {
                self.start_no_more_threads_for_now(lent);
            }
            return;
        }
        if self.running_handler_threads() < 2 {
            return;
        }
        let memory = lent.resources.memory;
        let gave_up_lately = self
            .thread_plan
            .last_given_up_ms
            .is_some_and(|at_ms| lent.now_ms < at_ms + GIVE_UP_INTERVAL_MS);
        if memory >= GIVE_UP_FROM_MEMORY && !gave_up_lately {
            let Some(fullest) = self
                .handler_threads
                .iter_mut()
                .filter(|thread| thread.is_running())
                .max_by(|one, other| one.heap_use.total_cmp(&other.heap_use))
            else {
                return;
            };
            fullest.lifetime = Lifetime::GivingUpChains;
            self.thread_plan.last_given_up_ms = Some(lent.now_ms);
            self.start_no_more_threads_for_now(lent);
            lent.logger.log(
                Level::WARN,
                "Memory is running out, so handlers go on with one thread less, which is slower and uses less. Give the indexer more memory to keep it fast.",
                &json!({ "memoryUsedPercent": percent(memory) }),
            );
            return;
        }
        let is_idle_for_long = |thread: &HandlerThread| {
            thread.is_running()
                && !thread.is_busy
                && lent.now_ms >= thread.busy_or_idle_since_ms + GIVE_UP_AFTER_IDLE_MS
        };
        if let Some(idle) = self
            .handler_threads
            .iter_mut()
            .find(|thread| is_idle_for_long(thread))
        {
            idle.lifetime = Lifetime::GivingUpChains;
        }
    }

    /// Moves the chains of each thread given up to one that goes on, once
    /// storage holds everything it changed, and ends it.
    fn empty_threads_given_up(&mut self, lent: &Lent) {
        for from_thread_index in 0..self.handler_threads.len() {
            if !self.can_be_emptied(lent, from_thread_index) {
                continue;
            }
            let Some(to_thread_index) = self.thread_to_go_on_on(from_thread_index) else {
                self.start_handler_thread();
                return;
            };
            // One to load again reads the history a prune deletes from, and a
            // batch would stage the rows it restores.
            let has_rollback = self.handler_threads[from_thread_index]
                .pending_rollback
                .is_some();
            if self.is_held_by_rollback(to_thread_index)
                || (has_rollback
                    && (self.commits.writer.is_pruning()
                        || !self.handler_threads[to_thread_index].is_idle()))
            {
                return;
            }
            self.empty_thread(lent, from_thread_index, to_thread_index);
        }
    }

    /// It loads the rollback of one that ran out of memory once its own batches
    /// are done.
    pub(super) fn is_to_take_over_a_rollback(&self, thread_index: usize) -> bool {
        self.handler_threads
            .iter()
            .enumerate()
            .any(|(from_thread_index, from)| {
                from.lifetime == Lifetime::WaitingForReplacement
                    && from.pending_rollback.is_some()
                    && self.thread_to_go_on_on(from_thread_index) == Some(thread_index)
            })
    }

    fn can_be_emptied(&self, lent: &Lent, thread_index: usize) -> bool {
        let thread = &self.handler_threads[thread_index];
        let is_done = match thread.lifetime {
            Lifetime::Running | Lifetime::TakingBackUnfinishedWork { .. } | Lifetime::Ended => {
                false
            }
            Lifetime::GivingUpChains => {
                thread.is_idle()
                    && thread.pending_rollback.is_none()
                    && !self.is_registering_contracts(thread_index)
                    && !thread
                        .chain_indexes
                        .iter()
                        .any(|&chain_index| self.is_rolling_back(chain_index))
            }
            Lifetime::WaitingForReplacement => true,
        };
        is_done
            && !thread.chain_indexes.iter().any(|&chain_index| {
                let chain_id = lent.chains[chain_index].config.chain_id;
                self.commits.ids.has_unwritten(chain_id)
            })
    }

    /// None while it has to be started. What ran out of memory gets one of its
    /// own, not to take other chains along if it does again, but for realtime,
    /// which keeps to one.
    fn thread_to_go_on_on(&self, from_thread_index: usize) -> Option<usize> {
        let find = |is_fit: fn(&HandlerThread) -> bool| {
            self.handler_threads
                .iter()
                .position(|thread| thread.is_running() && is_fit(thread))
        };
        let needs_empty = self.handler_threads[from_thread_index].lifetime
            == Lifetime::WaitingForReplacement
            && !self.is_realtime()
            && self.can_start_more_threads()
            && self.handler_threads[from_thread_index]
                .chain_indexes
                .iter()
                .any(|&chain_index| !self.is_stopped_by_indexing_error(chain_index));
        if needs_empty {
            find(|thread| thread.chain_indexes.is_empty())
        } else {
            find(|_| true)
        }
    }

    fn empty_thread(&mut self, lent: &Lent, from_thread_index: usize, to_thread_index: usize) {
        let from = &mut self.handler_threads[from_thread_index];
        let has_ended = from.lifetime == Lifetime::WaitingForReplacement;
        from.lifetime = Lifetime::Ended;
        let chain_indexes = from.chain_indexes.clone();
        let rollback = from.pending_rollback.take();
        for chain_index in chain_indexes {
            self.move_chain(lent, chain_index, to_thread_index);
        }
        if let Some(rollback) = rollback {
            self.repeat_rollback(to_thread_index, rollback);
        }
        // One cut off has ended already.
        if !has_ended {
            self.tasks.push(Task::EndHandlerThread {
                thread_index: from_thread_index,
            });
        }
        self.start_contract_registers(to_thread_index);
        self.advance_rollbacks(lent);
        self.kick_handler_thread(lent, to_thread_index);
    }

    pub(super) fn start_handler_thread(&mut self) {
        let may_load = self.can_start_more_threads() || self.running_handler_threads() == 0;
        let plan = &mut self.thread_plan;
        if plan.is_starting || !may_load || plan.replacement_due_ms.is_some() {
            return;
        }
        plan.is_starting = true;
        // A block that keeps failing ends a thread with each try.
        let thread_index = self
            .handler_threads
            .iter()
            .position(|thread| thread.lifetime == Lifetime::Ended && thread.has_exited)
            .unwrap_or(self.handler_threads.len());
        self.tasks.push(Task::StartHandlerThread { thread_index });
    }

    /// Storage holds everything its handlers changed, and none of them runs.
    pub(super) fn is_everything_run_written(&self, lent: &Lent, chain_index: usize) -> bool {
        let chain_state = &self.chains[chain_index];
        chain_state.processing_block_number == chain_state.committed_progress_block_number
            && !chain_state.fetch.is_registering_contracts()
            && !self
                .commits
                .ids
                .has_unwritten(lent.chains[chain_index].config.chain_id)
    }

    /// Hands the leaving chain over once storage holds everything run of it. A
    /// thread given up or out of memory ends the move: its chains go on from
    /// where they are after what was cut off.
    pub(super) fn finish_chain_move(&mut self, lent: &Lent) {
        let Some(ChainMove {
            chain_index,
            to_thread_index,
        }) = self.thread_plan.chain_move
        else {
            return;
        };
        let from_thread_index = self.handler_thread_of(chain_index);
        if !(self.handler_threads[from_thread_index].is_running()
            && self.handler_threads[to_thread_index].is_running())
        {
            self.thread_plan.chain_move = None;
            // It left the chain out until now.
            self.start_contract_register(chain_index);
            self.kick_handler_thread(lent, from_thread_index);
            return;
        }
        // A batch being built has no checkpoints yet, and may hold the chain.
        if self.handler_threads[from_thread_index].next_batch == NextBatch::Building
            || !self.is_everything_run_written(lent, chain_index)
        {
            return;
        }
        self.thread_plan.chain_move = None;
        self.move_chain(lent, chain_index, to_thread_index);
        self.start_contract_register(chain_index);
        self.kick_handler_thread(lent, to_thread_index);
    }

    /// Its thread takes nothing more of it on.
    pub(super) fn is_leaving(&self, chain_index: usize) -> bool {
        self.thread_plan
            .chain_move
            .is_some_and(|chain_move| chain_move.chain_index == chain_index)
    }

    pub(super) fn move_chain(&mut self, lent: &Lent, chain_index: usize, to_thread_index: usize) {
        let from_thread_index = self.handler_thread_of(chain_index);
        let chain = &lent.chains[chain_index];
        self.handler_threads[from_thread_index]
            .chain_indexes
            .retain(|&own| own != chain_index);
        let to = &mut self.handler_threads[to_thread_index].chain_indexes;
        to.push(chain_index);
        to.sort_unstable();
        self.tasks.push(Task::TellChainMoved {
            from_thread_index,
            chain_id: chain.config.chain_id,
        });
        chain.logger.log(
            Level::DEBUG,
            "Its handlers run on another thread from now on.",
            &json!({}),
        );
    }

    /// The part of what the run is configured to keep in memory that it keeps
    /// now.
    fn kept_part(&self) -> f64 {
        ((KEEP_LEAST_FROM - self.thread_plan.memory_use) / (KEEP_LEAST_FROM - KEEP_LESS_FROM))
            .clamp(LEAST_KEPT, 1.)
    }

    fn kept_part_of(&self, objects_target: usize) -> usize {
        #[expect(
            clippy::cast_precision_loss,
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a part of a count"
        )]
        let kept = (objects_target as f64 * self.kept_part()) as usize;
        kept.max(1)
    }

    /// Rows and items the commit queue may hold before processing waits for
    /// writes.
    pub(super) fn in_memory_objects_target(&self, lent: &Lent) -> usize {
        self.kept_part_of(lent.in_memory_objects_target)
    }

    pub(super) fn target_buffer_size(&self, lent: &Lent) -> f64 {
        lent.settings.target_buffer_size * self.kept_part()
    }

    /// Changes each handler thread may keep before it drops those written.
    /// They share the process's memory, so each keeps its part.
    pub(crate) fn in_memory_objects_per_thread(&self, objects_target: usize) -> usize {
        // One that gives up its chains still keeps their changes.
        let thread_count = self
            .handler_threads
            .iter()
            .filter(|thread| thread.lifetime != Lifetime::Ended)
            .count();
        self.kept_part_of(objects_target) / thread_count
    }
}
