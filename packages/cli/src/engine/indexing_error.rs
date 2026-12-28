//! What follows a block that needs more memory than there is, even on its own
//! (`out_of_memory`). Its chain stops there with an indexing error, and the
//! others go on without it. The process stays up, whatever is left: one that
//! ends is only started again, until its hosting platform gives up on it.
//!
//! The block may have failed for what else was in memory, so it is tried again
//! after a pause: a short one once live, when every minute counts, and longer
//! ones in a backfill, which has other chains to index and whose memory frees up
//! once they are done. A try fills the memory again, so it has a thread to
//! itself, where nothing else is lost when it fails. A block that got the process
//! killed waits for the next start instead, as another try could end the others.

use serde_json::json;

use super::commits::Sequence;
use super::handler_threads::ChainMove;
use super::state::IndexerState;
use super::tasks::Lent;
use crate::logger::Level;

const FIX_MESSAGE: &str = "Keep less in memory in the handlers that run on it, or give the indexer more memory, and start it again.";

const REALTIME_PAUSE_MINUTES: u32 = 1;
/// After the first failure, the second, and so on. The last one repeats.
const BACKFILL_PAUSES_MINUTES: [u32; 4] = [1, 5, 15, 60];

/// The block a chain stopped at, until it is past it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct IndexingError {
    pub(crate) at_block: i64,
    failed_retries: usize,
    retry: Retry,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Retry {
    OnNextStart,
    AfterPause { until_ms: f64 },
    WaitingForHandlerThread,
    Running,
}

fn pause_minutes(is_realtime: bool, failed_retries: usize) -> u32 {
    if is_realtime {
        REALTIME_PAUSE_MINUTES
    } else {
        BACKFILL_PAUSES_MINUTES[failed_retries.min(BACKFILL_PAUSES_MINUTES.len() - 1)]
    }
}

impl IndexingError {
    #[cfg(test)]
    pub(super) fn until_next_start(at_block: i64) -> IndexingError {
        IndexingError {
            at_block,
            failed_retries: 0,
            retry: Retry::OnNextStart,
        }
    }

    fn is_being_retried(&self) -> bool {
        matches!(self.retry, Retry::WaitingForHandlerThread | Retry::Running)
    }
}

impl IndexerState {
    /// The block fit no thread that ran it on its own, or had the process killed.
    pub(super) fn stop_at_block(&mut self, lent: &Lent, chain_index: usize, at_block: i64) {
        let has_ended_the_process = self.chains[chain_index].has_ended_the_process();
        let failed_retries = self.chains[chain_index]
            .indexing_error
            .filter(|error| error.retry == Retry::Running)
            .map_or(0, |error| error.failed_retries + 1);
        let minutes = pause_minutes(self.is_realtime(), failed_retries);
        // With no thread to go on on, running out of memory ends the run.
        let is_retried = !has_ended_the_process && self.can_start_handler_threads();
        self.chains[chain_index].indexing_error = Some(IndexingError {
            at_block,
            failed_retries,
            retry: if is_retried {
                Retry::AfterPause {
                    until_ms: lent.now_ms + f64::from(minutes) * 60_000.,
                }
            } else {
                Retry::OnNextStart
            },
        });
        let reason = if has_ended_the_process {
            "the process was killed each time it ran, even with no other block beside it. Most likely its handlers need more memory than there is."
        } else if failed_retries > 0 {
            "its handlers still need more memory than there is."
        } else {
            "its handlers need more memory than there is, even with no other block beside it."
        };
        let others = match (failed_retries, self.can_others_go_on()) {
            (0, true) => " This chain stops there, and the other chains go on without it.",
            (0, false) => " Nothing more is indexed until it gets past the block.",
            _ => "",
        };
        let next_try = match (is_retried, minutes) {
            (true, 1) => " The block is tried again in 1 minute.".to_string(),
            (true, _) => format!(" The block is tried again in {minutes} minutes."),
            (false, _) => String::new(),
        };
        let fix = match (is_retried, failed_retries) {
            (true, 0) => " If it keeps failing, keep less in memory in the handlers that run on it, or give the indexer more memory, and start it again.".to_string(),
            (true, _) => String::new(),
            (false, _) => format!(" {FIX_MESSAGE}"),
        };
        let message =
            format!("Indexing error at block {at_block}: {reason}{others}{next_try}{fix}");
        lent.chains[chain_index]
            .logger
            .log(Level::ERROR, &message, &json!({}));
        if failed_retries == 0 {
            self.has_told_others_wait = false;
        }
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
    /// entities it may read, stopped at a block.
    pub(super) fn is_stopped_by_indexing_error(&self, chain_index: usize) -> bool {
        self.chains[self.chains_rolled_back_with(chain_index)]
            .iter()
            .filter_map(|chain| chain.indexing_error)
            .any(|error| error.retry != Retry::Running)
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
            .is_some_and(|error| error.retry == Retry::Running)
    }

    pub(super) fn next_block_retry_ms(&self) -> Option<f64> {
        self.chains
            .iter()
            .filter_map(|chain| match chain.indexing_error?.retry {
                Retry::AfterPause { until_ms } => Some(until_ms),
                Retry::OnNextStart | Retry::WaitingForHandlerThread | Retry::Running => None,
            })
            .min_by(f64::total_cmp)
    }

    pub(super) fn end_pauses_before_retries(&mut self, now_ms: f64) {
        for error in self
            .chains
            .iter_mut()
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
                .filter(|error| error.retry == Retry::WaitingForHandlerThread)
            else {
                continue;
            };
            // Running out of memory again would then end the run.
            if !self.can_start_handler_threads() {
                self.set_retry(chain_index, error, Retry::OnNextStart);
                continue;
            }
            let from_thread_index = self.handler_thread_of(chain_index);
            let from = &self.handler_threads[from_thread_index];
            if !from.is_running()
                || self.is_rolling_back(chain_index)
                || self.chains[chain_index].fetch.is_registering_contracts()
                || self
                    .commits
                    .ids
                    .has_unwritten(lent.chains[chain_index].config.chain_id)
            {
                continue;
            }
            let has_others_beside = from.chain_indexes.iter().any(|&other| {
                !self.is_stopped_by_indexing_error(other)
                    && !self.has_nothing_left_without_others(lent, other)
            });
            let mut thread_index = from_thread_index;
            if has_others_beside {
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
            self.set_retry(chain_index, error, Retry::Running);
            let chain_state = &mut self.chains[chain_index];
            chain_state.item_limit = Some(1);
            // It had its tries, so one more failure is enough.
            chain_state.block_lost_on_its_own = Some(error.at_block);
            self.plan_fetch(lent);
            self.start_contract_registers(thread_index);
            self.kick_handler_thread(lent, thread_index);
        }
    }

    fn set_retry(&mut self, chain_index: usize, error: IndexingError, retry: Retry) {
        self.chains[chain_index].indexing_error = Some(IndexingError { retry, ..error });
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
        if self.has_told_others_wait
            || !self.can_others_go_on()
            || !self.is_processing_idle()
            || !self.commits_idle()
        {
            return;
        }
        let mut stopped_at = None;
        for (chain_index, state) in self.chains.iter().enumerate() {
            match state.indexing_error {
                Some(error) => stopped_at = Some((chain_index, error.at_block)),
                None if self.has_nothing_left_without_others(lent, chain_index) => {}
                None => return,
            }
        }
        let Some((chain_index, block_number)) = stopped_at else {
            return;
        };
        self.has_told_others_wait = true;
        lent.chains[chain_index].logger.log(
            Level::ERROR,
            &format!(
                "Indexing error at block {block_number} holds up the indexer. The other chains have indexed what they can without this one, and wait for it. {FIX_MESSAGE}"
            ),
            &json!({}),
        );
        for error in self
            .chains
            .iter_mut()
            .filter_map(|chain| chain.indexing_error.as_mut())
        {
            // The first pause is short anyway.
            if error.failed_retries > 0
                && let Retry::AfterPause { until_ms } = &mut error.retry
            {
                *until_ms = lent.now_ms;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn pauses_grow_in_a_backfill_and_stay_short_once_live() {
        let pauses = |is_realtime| [0, 1, 2, 3, 9].map(|failed| pause_minutes(is_realtime, failed));
        assert_eq!(
            [pauses(false), pauses(true)],
            [[1, 5, 15, 60, 60], [1, 1, 1, 1, 1]]
        );
    }
}
