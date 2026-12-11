//! The run's state, kept once for the whole indexer: where it is between
//! backfill and realtime, and how far a reorg is resolved. Fetching
//! decides on it and records a reorg the moment it detects one; processing
//! moves both forward.

/// Where the run is between backfill and realtime. Moves only forward, except
/// that a rollback takes `CaughtUp` back to `Backfill`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Phase {
    /// Some chain still has blocks to process before it reaches its head.
    Backfill,
    /// Every chain has caught up with nothing left to process, and the
    /// deferred indexes and `ready_at` are owed: the FinalizingIndexes phase.
    CaughtUp,
    /// The deferred indexes and `ready_at` are committed.
    Realtime,
}

/// A reorg from its detection until its rollback is written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Reorg {
    None,
    /// Recorded by fetching with the response that showed it.
    Detected {
        chain_id: u64,
        block_number: i64,
    },
    FindingDepth,
    FoundDepth {
        chain_id: u64,
        target_block_number: i64,
    },
    /// Taken by the one pass that runs the rollback, so another pass the
    /// same reorg scheduled finds it taken.
    RollingBack,
}

#[derive(Debug)]
pub(crate) struct RunState {
    /// A response or new-block wait carrying an older one is discarded.
    pub(super) fetch_epoch: u64,
    /// Bumped as a reorg is detected: work started on an older one read state
    /// the rollback changes.
    reorg_epoch: u64,
    /// Set once on a fatal error or a stop: every loop stops at it.
    pub(super) stopped: bool,
    /// Moved only by the transitions below.
    phase: Phase,
    /// Fetching plans nothing and processing runs no batch while it is not
    /// `None`.
    pub(crate) reorg: Reorg,
}

impl RunState {
    pub(super) fn new(phase: Phase) -> RunState {
        RunState {
            fetch_epoch: 0,
            reorg_epoch: 0,
            stopped: false,
            phase,
            reorg: Reorg::None,
        }
    }

    pub(super) fn detect_reorg(&mut self, chain_id: u64, block_number: i64) {
        self.reorg_epoch += 1;
        self.reorg = Reorg::Detected {
            chain_id,
            block_number,
        };
    }

    pub(crate) fn reorg_epoch(&self) -> u64 {
        self.reorg_epoch
    }

    pub(crate) fn is_stopped(&self) -> bool {
        self.stopped
    }

    pub(crate) fn is_resolving_reorg(&self) -> bool {
        self.reorg != Reorg::None
    }

    /// Whether a stop or a reorg came since `reorg_epoch` was read.
    pub(crate) fn is_stale(&self, reorg_epoch: u64) -> bool {
        self.stopped || self.reorg_epoch != reorg_epoch
    }

    pub(crate) fn phase(&self) -> Phase {
        self.phase
    }

    pub(crate) fn catch_up(&mut self) {
        if self.phase == Phase::Backfill {
            self.phase = Phase::CaughtUp;
        }
    }

    /// The deferred indexes and `ready_at` are committed.
    pub(crate) fn enter_realtime(&mut self) {
        self.phase = Phase::Realtime;
    }

    /// The rollback is written: what a backfill caught up to was rewound, so
    /// it catches up again before finalizing. Realtime stays realtime.
    pub(crate) fn end_rollback(&mut self) {
        self.reorg = Reorg::None;
        if self.phase == Phase::CaughtUp {
            self.phase = Phase::Backfill;
        }
    }
}
