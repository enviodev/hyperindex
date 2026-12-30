//! Writing, decided: which commit goes out next, when an attempt that lost the
//! connection is tried again, and what a batch prunes beside its write and
//! after it. `commit_executor` makes each attempt and each prune, and answers
//! `Outcome::Wrote` and `Outcome::Pruned`.

use std::collections::BTreeSet;

use serde_json::json;

use super::checkpoints::WrittenOnChain;
use super::commit_executor::PreparedWrite;
use super::commits::{BatchCommit, Commit, Done, Frontier, Outcome as CommitOutcome, StagedTable};
use super::prune::{self, Pruned, Targets};
use super::state::{IndexerState, QueuedCommit};
use super::tasks::{Failure, Lent, Task};
use crate::logger::Level;

const WRITE_FAILED_MESSAGE: &str = "Failed writing batch to the database";

const LOST_CONNECTION_MESSAGE: &str =
    "Lost the connection to the database. Retrying until it answers.";

/// Long enough for a restart, a failover or a pooler blip. Past it the outage
/// is for an operator to look at, and a process that exits is what a
/// supervisor and its alerting notice.
const RETRY_DEADLINE_MS: f64 = 60_000.;

const UNREACHABLE_MESSAGE: &str = "The database has been unreachable for 60 seconds. The \"Lost the connection to the database\" warnings above show the error behind it. Check that Postgres is running and that ENVIO_PG_HOST and ENVIO_PG_PORT point at it. Once the issue is resolved and the indexer is restarted, it resumes from the last block it saved.";

/// The exponent stops growing once the cap is reached, so an outage of any
/// length never overflows the delay.
fn retry_delay_ms(attempt: u32) -> u64 {
    (500u64 << attempt.min(4)).min(5_000)
}

/// One attempt at a commit.
pub(crate) struct WriteAttempt {
    pub(crate) commit: WritePayload,
    /// The chains a batch moves, with where it moves them: what shows it
    /// landed.
    pub(crate) moved: Frontier,
    /// An earlier attempt's COMMIT was cut off on its way: look for the batch
    /// before writing it, since written twice it would store its history and
    /// checkpoints twice.
    pub(crate) may_have_landed: bool,
}

pub(crate) enum WritePayload {
    /// The first attempt: the executor prepares it for storage.
    Queued(QueuedCommit),
    /// A retry, with what the first attempt prepared.
    Prepared(PreparedWrite),
}

/// What an attempt wrote.
pub(crate) struct Written {
    /// Each store's write time, empty when an earlier attempt's COMMIT is
    /// found landed.
    pub(crate) timings: Vec<(&'static str, f64)>,
    /// When the backfill's finalize dated the chains ready.
    pub(crate) ready_at: Option<f64>,
}

/// Why an attempt did not write.
pub(crate) enum WriteFailure {
    /// The connection went: the attempt is safe to make again.
    ConnectionLost {
        message: String,
        /// The COMMIT may have reached storage.
        may_have_landed: bool,
        prepared: PreparedWrite,
    },
    /// The run can't go on.
    Unrecoverable(Failure),
}

impl WriteFailure {
    pub(crate) fn failed(cause: String) -> WriteFailure {
        WriteFailure::Unrecoverable(Failure::new(WRITE_FAILED_MESSAGE, Some(cause)))
    }

    /// Storage refused the write: what it was doing, and its own error.
    pub(crate) fn refused(context: String, cause: String) -> WriteFailure {
        WriteFailure::Unrecoverable(Failure {
            refused_while: Some(context),
            ..Failure::new(WRITE_FAILED_MESSAGE, Some(cause))
        })
    }
}

/// Prune one group of a batch's targets.
pub(crate) struct PruneRun {
    pub(crate) entities: Vec<u32>,
    pub(crate) checkpoints: bool,
    pub(crate) safe_checkpoints: Frontier,
}

/// What a handler thread is told of a committed write, of its own chains: it
/// drops what it kept for it.
pub(crate) struct CommittedBatch {
    pub(crate) thread_index: usize,
    pub(crate) committed: Frontier,
    pub(crate) written_blocks: std::collections::BTreeMap<u64, i64>,
    pub(crate) rollback_bounds: Option<Frontier>,
}

/// The commit being written, if one is.
#[derive(Default)]
pub(crate) enum Writer {
    #[default]
    Idle,
    Writing(Box<Writing>),
}

impl Writer {
    pub(crate) fn is_idle(&self) -> bool {
        matches!(self, Writer::Idle)
    }

    pub(crate) fn is_pruning(&self) -> bool {
        matches!(self, Writer::Writing(writing) if writing.prunes_running > 0)
    }

    /// Done writing, with the prune after it still running.
    #[cfg(test)]
    pub(super) fn pruning_after_write() -> Writer {
        Writer::Writing(Box::new(Writing {
            kind: CommitKind::ChainMeta,
            attempt: Attempt::WaitingForPrunesAfterWrite,
            lost: 0,
            first_lost_at_ms: None,
            may_have_landed: false,
            prunes_running: 1,
        }))
    }
}

pub(crate) struct Writing {
    kind: CommitKind,
    attempt: Attempt,
    /// Attempts that lost the connection so far.
    lost: u32,
    first_lost_at_ms: Option<f64>,
    may_have_landed: bool,
    /// Prunes started and not answered. The next write waits for them, or a
    /// prune still running could overlap its history writes and lose an
    /// anchor.
    prunes_running: u32,
}

enum CommitKind {
    Batch {
        moved: Frontier,
        prune: Option<Targets>,
    },
    ChainMeta,
    Finalize,
}

impl CommitKind {
    /// The chains a batch moves, with where it moves them.
    fn moved(&self) -> Frontier {
        match self {
            CommitKind::Batch { moved, .. } => moved.clone(),
            CommitKind::ChainMeta | CommitKind::Finalize => Frontier::new(),
        }
    }

    fn operation(&self) -> &'static str {
        match self {
            CommitKind::Batch { .. } => "batch write",
            CommitKind::ChainMeta => "chain metadata write",
            CommitKind::Finalize => "finalize",
        }
    }
}

enum Attempt {
    WritingToStorage,
    WaitingToRetry {
        at_ms: f64,
        prepared: PreparedWrite,
    },
    WrittenButNotApplied(Written),
    /// Its outcome applied; the prune after it runs.
    WaitingForPrunesAfterWrite,
    /// Ended without writing, once the run stopped.
    AbandonedWhenRunStopped,
}

impl IndexerState {
    /// Queues a commit, the one way in, and starts it unless one is being
    /// written.
    pub(super) fn write_commit(&mut self, lent: &Lent, commit: QueuedCommit) {
        self.commits.queue.enqueue(commit);
        self.write_next(lent);
    }

    /// Starts the next queued commit, unless one is being written.
    fn write_next(&mut self, lent: &Lent) {
        if self.stopped || !self.commits.writer.is_idle() {
            return;
        }
        let commit = match self.commits.queue.next_commit() {
            Ok(Some(commit)) => commit,
            Ok(None) => return,
            Err(error) => {
                self.fail(lent, Failure::unexpected(format!("{error:#}")));
                return;
            }
        };
        let kind = match &commit {
            Commit::Batch(batch) => {
                let committed = &self.commits.ids.committed;
                let moved = batch
                    .frontier()
                    .into_iter()
                    .filter(|(chain_id, checkpoint_id)| {
                        committed.get(chain_id) != Some(checkpoint_id)
                    })
                    .collect();
                CommitKind::Batch {
                    moved,
                    prune: self.select_prune(lent, batch),
                }
            }
            Commit::ChainMeta(_) => CommitKind::ChainMeta,
            Commit::Finalize { .. } => CommitKind::Finalize,
        };
        self.tasks.push(Task::Write(WriteAttempt {
            commit: WritePayload::Queued(commit),
            moved: kind.moved(),
            may_have_landed: false,
        }));
        let mut writing = Writing {
            kind,
            attempt: Attempt::WritingToStorage,
            lost: 0,
            first_lost_at_ms: None,
            may_have_landed: false,
            prunes_running: 0,
        };
        // Beside the write, but only for entities absent from it, so they
        // never touch the same history table.
        if let CommitKind::Batch {
            prune: Some(targets),
            ..
        } = &writing.kind
        {
            let run = PruneRun {
                entities: targets.concurrent.clone(),
                checkpoints: targets.checkpoints && !targets.is_rollback,
                safe_checkpoints: targets.safe_checkpoints.clone(),
            };
            writing.prunes_running += self.start_prune(lent, run);
        }
        self.commits.writer = Writer::Writing(Box::new(writing));
    }

    /// Applies an attempt's answer. `Err(None)`: the run stopped before the
    /// attempt started.
    pub(super) fn apply_write(
        &mut self,
        lent: &Lent,
        result: Result<Written, Option<WriteFailure>>,
    ) {
        let Writer::Writing(writing) = &mut self.commits.writer else {
            return;
        };
        let failure = match result {
            Ok(written) => {
                writing.attempt = Attempt::WrittenButNotApplied(written);
                self.finish_write(lent);
                return;
            }
            // A failure after another one stopped the run says nothing: a
            // warning that it is retrying would contradict the error before
            // it.
            Err(failure) => failure.filter(|_| !self.stopped),
        };
        let Some(failure) = failure else {
            writing.attempt = Attempt::AbandonedWhenRunStopped;
            self.finish_write(lent);
            return;
        };
        match failure {
            WriteFailure::ConnectionLost {
                message,
                may_have_landed,
                prepared,
            } => {
                writing.may_have_landed |= may_have_landed;
                // The deadline counts from the first lost connection, and the
                // last attempt is made at it.
                let failed_at = *writing.first_lost_at_ms.get_or_insert(lent.now_ms);
                let left_ms = RETRY_DEADLINE_MS - (lent.now_ms - failed_at).trunc();
                if left_ms <= 0. {
                    self.end_write(CommitOutcome::Failed);
                    self.fail(lent, Failure::new(UNREACHABLE_MESSAGE, Some(message)));
                    return;
                }
                #[expect(
                    clippy::cast_possible_truncation,
                    clippy::cast_sign_loss,
                    reason = "positive and below the deadline"
                )]
                let left_ms = left_ms as u64;
                let delay_ms = (lent.jitter)(retry_delay_ms(writing.lost)).min(left_ms);
                lent.logger.log(
                    Level::WARN,
                    LOST_CONNECTION_MESSAGE,
                    &json!({
                        "operation": writing.kind.operation(),
                        "err": message,
                        "attempt": writing.lost + 1,
                        "retryInMillis": delay_ms,
                        "stopsInSeconds": left_ms.div_ceil(1000),
                    }),
                );
                writing.lost += 1;
                #[expect(
                    clippy::cast_precision_loss,
                    reason = "a delay in milliseconds, far below 2^53"
                )]
                let at_ms = lent.now_ms + delay_ms as f64;
                writing.attempt = Attempt::WaitingToRetry { at_ms, prepared };
            }
            WriteFailure::Unrecoverable(failure) => {
                self.end_write(CommitOutcome::Failed);
                self.fail(lent, failure);
            }
        }
    }

    /// A prune ended: its timings, by entity name.
    pub(super) fn apply_prune(&mut self, lent: &Lent, timings: Vec<(String, f64)>) {
        for (entity, seconds) in timings {
            self.counters
                .history_prunes
                .entry(entity)
                .or_default()
                .record(seconds);
        }
        if let Writer::Writing(writing) = &mut self.commits.writer {
            writing.prunes_running -= 1;
            self.finish_write(lent);
            self.advance_rollbacks(lent);
        }
    }

    /// The retry is due: the attempt goes out again.
    pub(super) fn retry_write_if_due(&mut self, lent: &Lent) {
        let Writer::Writing(writing) = &mut self.commits.writer else {
            return;
        };
        let Attempt::WaitingToRetry { at_ms, .. } = writing.attempt else {
            return;
        };
        if at_ms > lent.now_ms {
            return;
        }
        let Attempt::WaitingToRetry { prepared, .. } =
            std::mem::replace(&mut writing.attempt, Attempt::WritingToStorage)
        else {
            unreachable!("matched above");
        };
        self.tasks.push(Task::Write(WriteAttempt {
            commit: WritePayload::Prepared(prepared),
            moved: writing.kind.moved(),
            may_have_landed: writing.may_have_landed,
        }));
    }

    /// When the attempt that lost the connection goes out again.
    pub(super) fn write_retry_due_ms(&self) -> Option<f64> {
        match &self.commits.writer {
            Writer::Writing(writing) => match writing.attempt {
                Attempt::WaitingToRetry { at_ms, .. } => Some(at_ms),
                Attempt::WritingToStorage
                | Attempt::WrittenButNotApplied(_)
                | Attempt::WaitingForPrunesAfterWrite
                | Attempt::AbandonedWhenRunStopped => None,
            },
            Writer::Idle => None,
        }
    }

    /// The run stopped: a retry still waiting is never made.
    pub(super) fn abandon_write_retry(&mut self) {
        if let Writer::Writing(writing) = &mut self.commits.writer
            && matches!(writing.attempt, Attempt::WaitingToRetry { .. })
        {
            writing.attempt = Attempt::AbandonedWhenRunStopped;
            if writing.prunes_running == 0 {
                self.end_write(CommitOutcome::Failed);
            }
        }
    }

    /// Once the write and the prunes beside it have ended, applies what it
    /// wrote, then starts the prune after it or the next commit.
    fn finish_write(&mut self, lent: &Lent) {
        let Writer::Writing(mut writing) = std::mem::take(&mut self.commits.writer) else {
            return;
        };
        if writing.prunes_running == 0 {
            match std::mem::replace(&mut writing.attempt, Attempt::WaitingForPrunesAfterWrite) {
                Attempt::WrittenButNotApplied(written) => {
                    writing.prunes_running = self.apply_written(lent, written, &writing.kind);
                }
                Attempt::WaitingForPrunesAfterWrite => {}
                Attempt::AbandonedWhenRunStopped => {
                    self.end_write(CommitOutcome::Failed);
                    return;
                }
                attempt @ (Attempt::WritingToStorage | Attempt::WaitingToRetry { .. }) => {
                    writing.attempt = attempt;
                    self.commits.writer = Writer::Writing(writing);
                    return;
                }
            }
        }
        if writing.prunes_running > 0 {
            self.commits.writer = Writer::Writing(writing);
            return;
        }
        self.write_next(lent);
        self.advance_rollbacks(lent);
        self.commits_moved(lent);
    }

    /// Applies what a commit wrote: how many prunes start after it.
    fn apply_written(&mut self, lent: &Lent, written: Written, kind: &CommitKind) -> u32 {
        let commits = &mut self.commits;
        match commits
            .queue
            .on_outcome(CommitOutcome::Committed, &mut commits.ids)
        {
            Some(Done::Batch {
                committed,
                checkpoints,
                written_blocks,
                rollback_floors,
            }) => {
                let mut written_by_chain = vec![WrittenOnChain::default(); self.chains.len()];
                for checkpoint in &checkpoints {
                    if let Some(chain_index) = lent.chain_index(checkpoint.chain_id) {
                        written_by_chain[chain_index].push(checkpoint.id, checkpoint.block_number);
                    }
                }
                for (chain_state, written) in self.chains.iter_mut().zip(&written_by_chain) {
                    chain_state.record_written_checkpoints(written);
                }
                for (store, seconds) in written.timings {
                    let staging_seconds = self
                        .counters
                        .unwritten_staging_seconds
                        .remove(store)
                        .unwrap_or(0.);
                    self.counters
                        .storage_writes
                        .entry(store.to_string())
                        .or_default()
                        .record(seconds + staging_seconds);
                }
                self.tell_handler_threads_committed(
                    lent,
                    &committed,
                    &written_blocks,
                    rollback_floors.map(|floors| floors.checkpoints).as_ref(),
                );
                // Entities starved of the prune beside the write, eg written
                // in every batch, are pruned here with no other write running.
                let CommitKind::Batch {
                    prune: Some(targets),
                    ..
                } = kind
                else {
                    return 0;
                };
                self.start_prune(
                    lent,
                    PruneRun {
                        entities: targets.forced.clone(),
                        checkpoints: targets.checkpoints && targets.is_rollback,
                        safe_checkpoints: targets.safe_checkpoints.clone(),
                    },
                )
            }
            Some(Done::Finalize) => {
                // Only after the commit: readiness never runs ahead of the
                // `ready_at` a restart reads back.
                if let Some(ready_at) = written.ready_at {
                    self.mark_ready(lent.chains, ready_at);
                    self.commits.queue.record_written_ready_at(ready_at);
                }
                0
            }
            Some(Done::ChainMeta) | None => 0,
        }
    }

    /// Queues the prune, if it has anything to prune: how many started.
    /// Recorded when it starts, so a failing prune retries on the same
    /// interval instead of on every write. None starts beside a rollback,
    /// which reads the history it deletes from: the next write picks it again.
    pub(super) fn start_prune(&mut self, lent: &Lent, run: PruneRun) -> u32 {
        let is_rollback_reading = (0..self.handler_threads.len())
            .any(|thread_index| self.is_held_by_rollback(thread_index));
        if is_rollback_reading || (run.entities.is_empty() && !run.checkpoints) {
            return 0;
        }
        if run.checkpoints {
            self.commits.prune.mark(Pruned::Checkpoints, lent.wall_ms);
        }
        for &entity in &run.entities {
            self.commits
                .prune
                .mark(Pruned::Entity(entity), lent.wall_ms);
        }
        self.tasks.push(Task::Prune(run));
        1
    }

    fn end_write(&mut self, outcome: CommitOutcome) {
        let commits = &mut self.commits;
        commits.queue.on_outcome(outcome, &mut commits.ids);
        commits.writer = Writer::Idle;
    }

    fn select_prune<S>(&self, lent: &Lent, commit: &BatchCommit<S>) -> Option<Targets> {
        let policy = lent.history_policy;
        let any_chain_saves_history = lent
            .chains
            .iter()
            .zip(&self.chains)
            .any(|(chain, chain_state)| chain_state.should_save_history(chain));
        if !policy.may_prune(any_chain_saves_history) {
            return None;
        }
        let ids = &self.commits.ids;
        let safe_by_chain: Vec<(u64, Option<i64>)> = lent
            .chains
            .iter()
            .zip(&self.chains)
            .map(|(chain, chain_state)| {
                let chain_id = chain.config.chain_id;
                let safe = match &chain_state.safe_checkpoint_tracking {
                    Some(tracking) => tracking.safe_checkpoint_id(chain_state.fetch.known_height),
                    None => Some(ids.committed_position(chain_id)),
                };
                (chain_id, safe)
            })
            .collect();
        let safe_checkpoints = prune::safe_checkpoints(policy.sequence, &safe_by_chain)?;
        let written: BTreeSet<u32> = commit
            .staged
            .iter()
            .filter_map(|part| match part.table {
                StagedTable::Changes { entity, .. } => Some(entity),
                StagedTable::RawEvents
                | StagedTable::Deliveries
                | StagedTable::EffectCache { .. } => None,
            })
            .collect();
        Some(self.commits.prune.select(
            lent.prunable_entities,
            &written,
            commit.rollback.is_some(),
            lent.wall_ms,
            lent.prune_interval_ms,
            safe_checkpoints,
        ))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::{PreparedWrite, WriteFailure};
    use crate::engine::tasks::Outcome;
    use crate::engine::tasks::tests::{chain_meta, state, tasks_after};

    fn lost() -> Outcome {
        Outcome::Wrote(Err(Some(WriteFailure::ConnectionLost {
            message: "connection reset".to_string(),
            may_have_landed: false,
            prepared: PreparedWrite::Finalize(Arc::from([])),
        })))
    }

    #[test]
    fn a_lost_connection_retries_with_backoff_until_its_deadline_then_fails() {
        let mut state = state();
        state.commits.queue.stage_chain_meta(vec![chain_meta(10)]);
        let mut steps = vec![tasks_after(&mut state, Outcome::ChainMetaFlushed, 0.)];
        // Each retry goes out once its wake-up is due, and not before.
        for (lost_at_ms, woke_at_ms) in [(10., 510.), (600., 1_600.), (59_000., 60_010.)] {
            steps.push(tasks_after(&mut state, lost(), lost_at_ms));
            steps.push(tasks_after(
                &mut state,
                Outcome::Woke { at_ms: woke_at_ms },
                woke_at_ms,
            ));
        }
        steps.push(tasks_after(&mut state, lost(), 60_010.));
        steps.push(tasks_after(
            &mut state,
            Outcome::Woke { at_ms: 0. },
            60_020.,
        ));
        assert_eq!(
            (steps, state.commits.writer.is_idle()),
            (
                vec![
                    vec!["Write queued".to_string()],
                    vec!["WakeAt 510 Storage retry".to_string()],
                    vec!["Write prepared".to_string()],
                    vec!["WakeAt 1600 Storage retry".to_string()],
                    vec!["Write prepared".to_string()],
                    // Capped at what is left of the 60 seconds.
                    vec!["WakeAt 60010 Storage retry".to_string()],
                    vec!["Write prepared".to_string()],
                    vec![
                        "TellFailed The database has been unreachable for 60 seconds. The \"Lost the connection to the database\" warnings above show the error behind it. Check that Postgres is running and that ENVIO_PG_HOST and ENVIO_PG_PORT point at it. Once the issue is resolved and the indexer is restarted, it resumes from the last block it saved. Some(\"connection reset\")".to_string()
                    ],
                    Vec::new(),
                ],
                true,
            )
        );
    }
}
