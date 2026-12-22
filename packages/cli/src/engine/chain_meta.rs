//! The chains' metadata: staged for the next write, which a batch carries, or
//! written on its own at most once per interval.

use super::commits::Commit;
use super::state::IndexerState;
use super::tasks::{Lent, Task};

impl IndexerState {
    /// Stages the chains' metadata, and writes it if it changed since it was
    /// last written and the throttle lets it.
    pub(super) fn stage_chain_meta(&mut self, lent: &Lent) {
        if self.stage_chain_meta_rows(lent.chains) {
            self.throttle_chain_meta(lent);
        }
    }

    fn throttle_chain_meta(&mut self, lent: &Lent) {
        if self.stopped {
            return;
        }
        if self
            .commits
            .chain_meta_throttle
            .should_run(lent.now_ms, lent.chain_meta_interval_ms)
        {
            self.commits.queue.enqueue(Commit::ChainMeta(Vec::new()));
            self.tasks.push(Task::WriteCommits);
        }
    }

    /// The throttle's interval is up: what was staged meanwhile goes out.
    pub(super) fn fire_chain_meta_timer(&mut self, lent: &Lent) {
        if self.commits.chain_meta_throttle.take_due(lent.now_ms) {
            self.throttle_chain_meta(lent);
        }
    }
}
