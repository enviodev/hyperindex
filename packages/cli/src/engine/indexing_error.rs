//! What follows a block that can't be indexed: its handler throws, or needs more
//! memory than there is, even on its own (`cut_off_threads`). The chain is indexed
//! up to that block and stops there with an indexing error, and the others go on
//! without it. The process stays up, whatever is left: one that ends is only
//! started again, until its hosting platform gives up on it.
//!
//! What failed may pass, such as an API that is down or what else was in memory,
//! so the block is tried again after a pause: a short one when nothing else is
//! left to do or the run is live, when every minute counts, and longer ones while
//! a backfill has other chains to index, whose memory frees up once they are
//! done. A try that fails takes its thread along, so it has one to itself, where
//! nothing else is lost. A block that got the process killed waits for the next
//! start instead, as another try could end the others.

use serde_json::json;

use super::commits::Sequence;
use super::handler_threads::ChainMove;
use super::state::{ChainState, IndexerState};
use super::tasks::Lent;
use crate::logger::Level;

/// Seconds after the first failure, the second, and so on. The last one repeats.
/// An error often passes at once, which memory doesn't.
const SHORT_PAUSES: [u32; 3] = [5, 15, 60];
const PAUSES_BESIDE_A_BACKFILL: [u32; 6] = [5, 15, 60, 5 * 60, 15 * 60, 60 * 60];
const FIRST_PAUSE_OF_MEMORY: usize = 2;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Cause {
    OutOfMemory,
    KilledProcess,
    HandlerThrew,
    /// Its rollback is kept to run it again: `rollback_to_retry`.
    RollbackHandlerThrew,
}

impl Cause {
    fn what_to_fix(self) -> &'static str {
        match self {
            Cause::OutOfMemory | Cause::KilledProcess => {
                "keep less in memory in the handlers that run on it, or give the indexer more memory, and start it again."
            }
            Cause::HandlerThrew => "fix the handler and start the indexer again.",
            Cause::RollbackHandlerThrew => {
                "fix the onRollback handler and start the indexer again."
            }
        }
    }
}

/// The block a chain stopped at, until it is past it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct IndexingError {
    pub(crate) at_block: i64,
    cause: Cause,
    failed_retries: usize,
    retry: Retry,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Retry {
    OnNextStart,
    AfterPause {
        until_ms: f64,
    },
    WaitingForHandlerThread,
    /// Its thread starts no batch until the chain's rollback is loaded there.
    WaitingForIdleHandlerThread,
    Running,
}

fn pause_seconds(cause: Cause, is_beside_a_backfill: bool, failed_retries: usize) -> u32 {
    let pauses: &[u32] = if is_beside_a_backfill {
        &PAUSES_BESIDE_A_BACKFILL
    } else {
        &SHORT_PAUSES
    };
    let first = match cause {
        Cause::HandlerThrew | Cause::RollbackHandlerThrew => 0,
        Cause::OutOfMemory | Cause::KilledProcess => FIRST_PAUSE_OF_MEMORY,
    };
    pauses[(first + failed_retries).min(pauses.len() - 1)]
}

pub(super) fn in_words(seconds: u32) -> String {
    match seconds {
        0..60 => format!("{seconds} seconds"),
        60 => "1 minute".to_string(),
        _ => format!("{} minutes", seconds / 60),
    }
}

impl IndexingError {
    #[cfg(test)]
    pub(super) fn until_next_start(at_block: i64) -> IndexingError {
        IndexingError {
            at_block,
            cause: Cause::KilledProcess,
            failed_retries: 0,
            retry: Retry::OnNextStart,
        }
    }

    pub(super) fn is_running(&self) -> bool {
        self.retry == Retry::Running
    }

    fn is_being_retried(&self) -> bool {
        self.waits_for_handler_thread() || self.is_running()
    }

    fn waits_for_handler_thread(&self) -> bool {
        matches!(
            self.retry,
            Retry::WaitingForHandlerThread | Retry::WaitingForIdleHandlerThread
        )
    }
}

impl ChainState {
    /// The next start is to be as careful with it.
    pub(super) fn has_block_that_does_not_fit(&self) -> bool {
        self.indexing_error.is_some_and(|error| match error.cause {
            Cause::OutOfMemory | Cause::KilledProcess => true,
            Cause::HandlerThrew | Cause::RollbackHandlerThrew => false,
        })
    }

    pub(super) fn waits_for_idle_handler_thread(&self) -> bool {
        self.rollback_to_retry.is_some()
            && self
                .indexing_error
                .is_some_and(|error| error.retry == Retry::WaitingForIdleHandlerThread)
    }

    /// Up to the one before the block it stopped at, which is tried on its own
    /// later.
    pub(super) fn last_block_to_run(&self) -> i64 {
        self.indexing_error
            .filter(|error| !error.is_running())
            .map_or(i64::MAX, |error| error.at_block - 1)
    }

    fn is_at_its_indexing_error(&self) -> bool {
        self.processing_block_number >= self.last_block_to_run()
    }
}

impl IndexerState {
    pub(super) fn stop_at_block(
        &mut self,
        lent: &Lent,
        chain_index: usize,
        at_block: i64,
        cause: Cause,
    ) {
        let failed_retries = self.chains[chain_index]
            .indexing_error
            .filter(IndexingError::is_running)
            .map_or(0, |error| error.failed_retries + 1);
        let pause_seconds = pause_seconds(
            cause,
            self.is_backfilling_beside(lent, chain_index),
            failed_retries,
        );
        let is_retried = cause != Cause::KilledProcess;
        self.chains[chain_index].indexing_error = Some(IndexingError {
            at_block,
            cause,
            failed_retries,
            retry: if is_retried {
                Retry::AfterPause {
                    until_ms: lent.now_ms + f64::from(pause_seconds) * 1000.,
                }
            } else {
                Retry::OnNextStart
            },
        });
        let reason = match (cause, failed_retries) {
            (Cause::KilledProcess, _) => {
                "the process was killed each time it ran, even with no other block beside it. Most likely its handlers need more memory than there is."
            }
            (Cause::OutOfMemory, 0) => {
                "its handlers need more memory than there is, even with no other block beside it."
            }
            (Cause::OutOfMemory, _) => "its handlers still need more memory than there is.",
            (Cause::HandlerThrew, 0) => "a handler failed with the error above.",
            (Cause::HandlerThrew, _) => "a handler failed with the error above, again.",
            (Cause::RollbackHandlerThrew, 0) => {
                "an onRollback handler failed with the error above."
            }
            (Cause::RollbackHandlerThrew, _) => {
                "an onRollback handler failed with the error above, again."
            }
        };
        let others = match (failed_retries, self.can_others_go_on()) {
            (0, true) => " This chain stops there, and the other chains go on without it.",
            (0, false) => " Nothing more is indexed until it gets past the block.",
            _ => "",
        };
        let what_next = match (is_retried, failed_retries) {
            (true, 0) => format!(
                " The block is tried again in {}. If it keeps failing, {}",
                in_words(pause_seconds),
                cause.what_to_fix()
            ),
            (true, _) => format!(" The block is tried again in {}.", in_words(pause_seconds)),
            (false, _) => format!(" To go on, {}", cause.what_to_fix()),
        };
        let message = format!("Indexing error at block {at_block}: {reason}{others}{what_next}");
        lent.chains[chain_index]
            .logger
            .log(Level::ERROR, &message, &json!({}));
        if failed_retries == 0 {
            self.has_told_others_wait = false;
        }
        self.stage_chain_meta(lent);
        // What was fetched of it may have left the others no room.
        self.plan_fetch(lent);
    }

    /// The chain ran its blocks up to this one.
    pub(super) fn end_indexing_error_before(
        &mut self,
        lent: &Lent,
        chain_index: usize,
        progress_block_number: i64,
    ) {
        let error = &mut self.chains[chain_index].indexing_error;
        if let Some(IndexingError { at_block, .. }) = *error
            && progress_block_number >= at_block
        {
            *error = None;
            // Others may have waited for it with blocks left to fetch.
            self.plan_fetch(lent);
            lent.chains[chain_index].logger.log(
                Level::INFO,
                &format!(
                    "The chain is past block {at_block}, and goes on after its indexing error."
                ),
                &json!({}),
            );
        }
    }

    /// No chain goes on without one whose entities it may read.
    fn can_others_go_on(&self) -> bool {
        self.chains.len() > 1 && self.commits.ids.sequence == Sequence::PerChain
    }

    /// Whether no more of the chain is indexed for now, as it, or one whose
    /// entities it may read, stopped at a block. It gets to that block first.
    pub(super) fn is_stopped_by_indexing_error(&self, chain_index: usize) -> bool {
        let chain_state = &self.chains[chain_index];
        if chain_state.indexing_error.is_some() {
            return chain_state.is_at_its_indexing_error();
        }
        // Until the other is past the block, which nothing is to run beside.
        self.chains[self.chains_rolled_back_with(chain_index)]
            .iter()
            .any(|chain| chain.indexing_error.is_some())
    }

    /// A block has, or is about to have, a thread to itself.
    pub(super) fn is_retrying_a_block(&self) -> bool {
        self.chains
            .iter()
            .filter_map(|chain| chain.indexing_error)
            .any(|error| error.is_being_retried())
    }

    pub(super) fn is_retrying(&self, chain_index: usize) -> bool {
        self.chains[chain_index]
            .indexing_error
            .is_some_and(|error| error.is_running())
    }

    pub(super) fn next_block_retry_ms(&self) -> Option<f64> {
        self.chains
            .iter()
            .filter(|chain| chain.is_at_its_indexing_error())
            .filter_map(|chain| match chain.indexing_error?.retry {
                Retry::AfterPause { until_ms } => Some(until_ms),
                Retry::OnNextStart
                | Retry::WaitingForHandlerThread
                | Retry::WaitingForIdleHandlerThread
                | Retry::Running => None,
            })
            .min_by(f64::total_cmp)
    }

    pub(super) fn end_pauses_before_retries(&mut self, now_ms: f64) {
        for error in self
            .chains
            .iter_mut()
            .filter(|chain| chain.is_at_its_indexing_error())
            .filter_map(|chain| chain.indexing_error.as_mut())
        {
            if let Retry::AfterPause { until_ms } = error.retry
                && until_ms <= now_ms
            {
                error.retry = Retry::WaitingForHandlerThread;
            }
        }
    }

    /// Runs each block whose pause is over, on a thread with no chain beside it
    /// that goes on.
    pub(super) fn retry_blocks(&mut self, lent: &Lent) {
        for chain_index in 0..self.chains.len() {
            let Some(error) = self.chains[chain_index]
                .indexing_error
                .filter(IndexingError::waits_for_handler_thread)
            else {
                continue;
            };
            let from_thread_index = self.handler_thread_of(chain_index);
            let from = &self.handler_threads[from_thread_index];
            if !from.takes_work()
                || self.is_rolling_back(chain_index)
                // Taken back meanwhile, a batch being built may hold the chain.
                || !self.is_stopped_by_indexing_error(chain_index)
                || !self.is_everything_run_written(lent, chain_index)
            {
                continue;
            }
            let has_others_beside = from.chain_indexes.iter().any(|&other| {
                !self.is_stopped_by_indexing_error(other)
                    && !self.has_nothing_left_without_others(lent, other)
            });
            let mut thread_index = from_thread_index;
            if has_others_beside
                && self.can_start_more_threads()
                && !self.chains[chain_index].waits_for_idle_handler_thread()
            {
                // The next batch there writes what it restores.
                if from.pending_rollback.is_some() {
                    continue;
                }
                let is_taken = |thread_index: usize| {
                    matches!(self.thread_plan.chain_move,
                        Some(ChainMove { to_thread_index, .. }) if to_thread_index == thread_index)
                };
                let empty = (0..self.handler_threads.len()).find(|&index| {
                    let thread = &self.handler_threads[index];
                    thread.is_running()
                        && thread.is_idle()
                        && thread.chain_indexes.is_empty()
                        && !self.is_held_by_rollback(index)
                        && !is_taken(index)
                });
                let Some(empty) = empty else {
                    self.start_handler_thread();
                    continue;
                };
                self.move_chain(lent, chain_index, empty);
                thread_index = empty;
            }
            let can_repeat_rollback = self.can_repeat_rollback_on(thread_index);
            let chain_state = &mut self.chains[chain_index];
            let is_ready = chain_state.rollback_to_retry.is_none() || can_repeat_rollback;
            chain_state.indexing_error = Some(IndexingError {
                retry: if is_ready {
                    Retry::Running
                } else {
                    Retry::WaitingForIdleHandlerThread
                },
                ..error
            });
            if !is_ready {
                continue;
            }
            chain_state.item_limit = Some(1);
            // It had its tries, so one more failure is enough.
            chain_state.block_lost_on_its_own = Some(error.at_block);
            if let Some(rollback) = chain_state.rollback_to_retry.take() {
                self.repeat_rollback(thread_index, rollback);
            }
            self.plan_fetch(lent);
            self.start_contract_registers(thread_index);
            self.kick_handler_thread(lent, thread_index);
        }
    }

    /// Whether other chains have a backfill to go on with meanwhile.
    fn is_backfilling_beside(&self, lent: &Lent, chain_index: usize) -> bool {
        !self.is_realtime()
            && self.can_others_go_on()
            && (0..self.chains.len()).any(|other| {
                other != chain_index
                    && self.chains[other].indexing_error.is_none()
                    && !self.has_nothing_left_without_others(lent, other)
            })
    }

    /// The chain is at its end block. In a backfill it can also be at its head,
    /// or have only blocks left inside its reorg window, which the chains enter
    /// together.
    fn has_nothing_left_without_others(&self, lent: &Lent, chain_index: usize) -> bool {
        let chain = &lent.chains[chain_index];
        let state = &self.chains[chain_index];
        if self.is_realtime() {
            return state.has_processed_to_end_block();
        }
        state.has_caught_up(chain)
            || state.is_ready_to_enter_reorg_threshold(chain, state.committed_progress_block_number)
    }

    /// The run isn't over with a chain stopped at an indexing error. Once the
    /// others have nothing left to index without it, and it is written, the log
    /// says what they wait for, and the block gets a try with the memory they
    /// needed.
    pub(super) fn tell_once_others_wait(&mut self, lent: &Lent) {
        if !self.can_others_go_on() || !self.is_processing_idle() || !self.commits_idle() {
            return;
        }
        let mut stopped_at = None;
        for (chain_index, state) in self.chains.iter().enumerate() {
            match state.indexing_error {
                // Still on its way to the block, or trying it again.
                Some(_) if !self.is_stopped_by_indexing_error(chain_index) => return,
                Some(error) => stopped_at = Some((chain_index, error)),
                None if self.has_nothing_left_without_others(lent, chain_index) => {}
                None => return,
            }
        }
        let Some((
            chain_index,
            IndexingError {
                at_block, cause, ..
            },
        )) = stopped_at
        else {
            return;
        };
        let is_first_time = !std::mem::replace(&mut self.has_told_others_wait, true);
        if is_first_time {
            lent.chains[chain_index].logger.log(
                Level::ERROR,
                &format!(
                    "Indexing error at block {at_block} holds up the indexer. The other chains have indexed what they can without this one, and wait for it. To go on, {}",
                    cause.what_to_fix()
                ),
                &json!({}),
            );
        }
        for error in self
            .chains
            .iter_mut()
            .filter_map(|chain| chain.indexing_error.as_mut())
        {
            if let Retry::AfterPause { until_ms } = &mut error.retry {
                // The first pause is short anyway.
                let pause_seconds = if is_first_time && error.failed_retries > 0 {
                    0
                } else {
                    pause_seconds(error.cause, false, error.failed_retries)
                };
                *until_ms = until_ms.min(lent.now_ms + f64::from(pause_seconds) * 1000.);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn pauses_grow_only_beside_a_backfill() {
        let pauses = |cause, is_beside_a_backfill| {
            [0, 1, 2, 3, 4, 9]
                .map(|failed_retries| pause_seconds(cause, is_beside_a_backfill, failed_retries))
        };
        assert_eq!(
            [
                pauses(Cause::HandlerThrew, true),
                pauses(Cause::HandlerThrew, false),
                pauses(Cause::OutOfMemory, true),
                pauses(Cause::OutOfMemory, false),
            ],
            [
                [5, 15, 60, 300, 900, 3600],
                [5, 15, 60, 60, 60, 60],
                [60, 300, 900, 3600, 3600, 3600],
                [60, 60, 60, 60, 60, 60],
            ]
        );
    }
}
