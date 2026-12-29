//! What the engine writes, in what order, and under which checkpoint ids: the
//! commit queue. Pure: the executor (`commit_executor`) takes what
//! `next_commit` hands out to storage and reports back through `on_outcome`.
//!
//! One commit is in flight at a time. Adjacent batches whose history policies
//! agree merge into one write, each staged table's rows appended in order, so
//! a merged write lands exactly what writing them one after the other would.
//! Checkpoint ids are handed out when a batch is built, the rollback diff's
//! first, so a batch retried after a lost connection carries the same ones.

use std::collections::{BTreeMap, VecDeque};

use anyhow::Result;

/// A checkpoint id per chain.
pub(crate) type Frontier = BTreeMap<u64, i64>;

/// A chain that has committed nothing stands at this id.
pub(crate) const INITIAL_CHECKPOINT_ID: i64 = 0;

/// How checkpoint ids are handed out. A schema with a cross-chain entity has
/// rows any chain's reorg can reach, so its checkpoints come from one counter
/// shared by every chain. Without one, each chain counts its own, which is
/// what lets a rollback, a prune or a resume name one chain alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Sequence {
    SharedAcrossChains,
    PerChain,
}

impl Sequence {
    /// Where a chain stands: under one shared counter, wherever the counter
    /// got to, whichever chain moved it last.
    pub(crate) fn position(self, frontier: &Frontier, chain_id: u64) -> i64 {
        match self {
            Sequence::SharedAcrossChains => frontier
                .values()
                .copied()
                .max()
                .unwrap_or(INITIAL_CHECKPOINT_ID),
            Sequence::PerChain => frontier
                .get(&chain_id)
                .copied()
                .unwrap_or(INITIAL_CHECKPOINT_ID),
        }
    }
}

/// Every id in `later` that is higher than `earlier`'s for the same chain.
fn merge_max(earlier: &mut Frontier, later: &Frontier) {
    for (&chain_id, &checkpoint_id) in later {
        let entry = earlier.entry(chain_id).or_insert(checkpoint_id);
        *entry = (*entry).max(checkpoint_id);
    }
}

fn merge_min(earlier: &mut Frontier, later: &Frontier) {
    for (&chain_id, &checkpoint_id) in later {
        let entry = earlier.entry(chain_id).or_insert(checkpoint_id);
        *entry = (*entry).min(checkpoint_id);
    }
}

/// The ids handed out and the ids storage holds. A batch is numbered from
/// `allocated`, which runs ahead of `committed` by what the queue holds.
#[derive(Clone, Debug)]
pub(crate) struct CheckpointIds {
    pub(crate) sequence: Sequence,
    pub(crate) allocated: Frontier,
    pub(crate) committed: Frontier,
}

impl CheckpointIds {
    pub(crate) fn new(sequence: Sequence, committed: Frontier) -> Self {
        Self {
            sequence,
            allocated: committed.clone(),
            committed,
        }
    }

    fn next(&mut self, chain_id: u64) -> i64 {
        let checkpoint_id = self.sequence.position(&self.allocated, chain_id) + 1;
        self.allocated.insert(chain_id, checkpoint_id);
        checkpoint_id
    }

    /// Numbers the rollback diff's blocks, then the batch's, in that order,
    /// each following the last id handed out.
    pub(crate) fn allocate(
        &mut self,
        diff_blocks: &[(u64, i64)],
        checkpoint_chain_ids: &[u64],
    ) -> (Vec<DiffCheckpoint>, Vec<i64>) {
        let diff = diff_blocks
            .iter()
            .map(|&(chain_id, block_number)| DiffCheckpoint {
                chain_id,
                checkpoint_id: self.next(chain_id),
                block_number,
            })
            .collect();
        let ids = checkpoint_chain_ids
            .iter()
            .map(|&chain_id| self.next(chain_id))
            .collect();
        (diff, ids)
    }

    /// Takes back ids handed out to a batch that never finished, and to those
    /// after it.
    pub(crate) fn take_back(&mut self, ids: impl IntoIterator<Item = (u64, i64)>) {
        for (chain_id, id) in ids {
            for (&allocated_to, allocated) in &mut self.allocated {
                if self.sequence == Sequence::SharedAcrossChains || allocated_to == chain_id {
                    *allocated = (*allocated).min(id - 1);
                }
            }
        }
    }

    /// Whether a batch of the chain is built and not written yet.
    pub(crate) fn has_unwritten(&self, chain_id: u64) -> bool {
        self.sequence.position(&self.allocated, chain_id) != self.committed_position(chain_id)
    }

    /// Where storage stands for the chain, as a prune or a rollback with no
    /// stored target reads it.
    pub(crate) fn committed_position(&self, chain_id: u64) -> i64 {
        self.sequence.position(&self.committed, chain_id)
    }
}

/// The checkpoint a chain the rollback moved stamps its diff with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DiffCheckpoint {
    pub(crate) chain_id: u64,
    pub(crate) checkpoint_id: i64,
    pub(crate) block_number: i64,
}

/// A checkpoint a batch commits.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Checkpoint {
    pub(crate) id: i64,
    pub(crate) chain_id: u64,
    pub(crate) block_number: i64,
    pub(crate) block_hash: Option<String>,
    pub(crate) events_processed: u32,
}

/// Where a batch or a rollback leaves a chain, as storage writes it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ChainProgress {
    pub(crate) chain_id: u64,
    pub(crate) progress_block: i64,
    pub(crate) progress_block_time: Option<i64>,
    pub(crate) source_block: i64,
    pub(crate) events_processed: f64,
}

/// A chain's metadata row, as storage writes it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ChainMeta {
    pub(crate) chain_id: u64,
    pub(crate) first_event_block: Option<i64>,
    pub(crate) buffer_block: i64,
    /// Milliseconds since the epoch.
    pub(crate) ready_at: Option<f64>,
    pub(crate) is_hyper_sync: bool,
    pub(crate) indexing_error_block: Option<i64>,
}

/// An address a batch registered.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RegisteredAddress {
    pub(crate) chain_id: u64,
    pub(crate) address: Vec<u8>,
    pub(crate) contract_id: u32,
    pub(crate) registration_block: i32,
}

/// An address a rollback dropped.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct AddressKey {
    pub(crate) chain_id: u64,
    pub(crate) address: Vec<u8>,
    pub(crate) contract_id: u32,
}

/// How far back a rollback takes each chain: the last checkpoint each keeps,
/// and for a chain whose own reorg set its floor, the last block that reorg
/// left valid. A rollback that supersedes one not yet written is merged by a
/// pointwise minimum, so a merge can neither lose a chain's floor nor raise it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct RollbackFloors {
    pub(crate) checkpoints: Frontier,
    /// Progress recomputed from the surviving checkpoints alone can land above
    /// the fork: the blocks between it and the chain's next checkpoint carried
    /// no events on the orphaned chain, but the chain replacing it can have
    /// its own. Absent for a chain dragged along by another chain's reorg.
    pub(crate) fork_blocks: BTreeMap<u64, i64>,
}

impl RollbackFloors {
    /// Under one shared sequence a reorg on any chain can have changed any
    /// chain's rows, so every chain goes back to the same checkpoint; with a
    /// counter per chain the floor names the reorg chain alone.
    pub(crate) fn new(
        sequence: Sequence,
        chain_ids: &[u64],
        reorg_chain_id: u64,
        floor_checkpoint_id: i64,
        fork_block: i64,
    ) -> Self {
        let checkpoints = match sequence {
            Sequence::SharedAcrossChains => chain_ids
                .iter()
                .map(|&chain_id| (chain_id, floor_checkpoint_id))
                .collect(),
            Sequence::PerChain => Frontier::from([(reorg_chain_id, floor_checkpoint_id)]),
        };
        Self {
            checkpoints,
            fork_blocks: BTreeMap::from([(reorg_chain_id, fork_block)]),
        }
    }

    /// The floors of the chains asked for.
    pub(crate) fn of_chains(&self, chain_ids: &[u64]) -> RollbackFloors {
        let mut own = self.clone();
        own.checkpoints
            .retain(|chain_id, _| chain_ids.contains(chain_id));
        own.fork_blocks
            .retain(|chain_id, _| chain_ids.contains(chain_id));
        own
    }

    /// Keeps the deeper of the two floors for every chain.
    pub(crate) fn merge(&mut self, later: &RollbackFloors) {
        merge_min(&mut self.checkpoints, &later.checkpoints);
        for (&chain_id, &block) in &later.fork_blocks {
            let entry = self.fork_blocks.entry(chain_id).or_insert(block);
            *entry = (*entry).min(block);
        }
    }
}

/// A rollback read from storage and not yet written: the next batch built
/// carries it. A reorg before then merges into it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PendingRollback {
    pub(crate) floors: RollbackFloors,
    /// Where the rollback left each chain it moved. A later rollback's row
    /// for a chain wins, being the later reading of the same chain state.
    pub(crate) progress: Vec<ChainProgress>,
    /// The progress block of each chain it moved before the first of these
    /// rollbacks.
    pub(crate) blocks_before: Vec<(u64, i64)>,
    /// Every registration the rollbacks dropped: the address store reports
    /// each once, so a merge keeps the earlier ones.
    pub(crate) removed_addresses: Vec<AddressKey>,
    /// The block each chain the floors name stands at after the rollback,
    /// which its diff checkpoint records.
    pub(crate) diff_blocks: Vec<(u64, i64)>,
    /// Unix milliseconds: when the deliveries it cancels finished.
    pub(crate) cancelled_at: f64,
    /// What it took from each chain's events counter, which a rollback redone
    /// before it is written gives back first.
    pub(crate) events_processed_diff: BTreeMap<u64, f64>,
    /// How many threads in a row ran out of memory as they loaded it again.
    pub(crate) repeats_out_of_memory: u32,
}

impl PendingRollback {
    #[cfg(test)]
    pub(super) fn progress_of(&self, chain_id: u64) -> Option<i64> {
        self.progress
            .iter()
            .find(|progress| progress.chain_id == chain_id)
            .map(|progress| progress.progress_block)
    }

    /// Takes out what it says of these chains. None if that is nothing.
    pub(crate) fn split_off(&mut self, chain_ids: &[u64]) -> Option<PendingRollback> {
        let is_own = |chain_id: u64| chain_ids.contains(&chain_id);
        let floors = self.floors.of_chains(chain_ids);
        if floors.checkpoints.is_empty() {
            return None;
        }
        self.floors.checkpoints.retain(|&id, _| !is_own(id));
        self.floors.fork_blocks.retain(|&id, _| !is_own(id));
        Some(PendingRollback {
            floors,
            progress: self
                .progress
                .extract_if(.., |progress| is_own(progress.chain_id))
                .collect(),
            blocks_before: self
                .blocks_before
                .extract_if(.., |&mut (chain_id, _)| is_own(chain_id))
                .collect(),
            removed_addresses: self
                .removed_addresses
                .extract_if(.., |address| is_own(address.chain_id))
                .collect(),
            diff_blocks: self
                .diff_blocks
                .extract_if(.., |&mut (chain_id, _)| is_own(chain_id))
                .collect(),
            cancelled_at: self.cancelled_at,
            events_processed_diff: self
                .events_processed_diff
                .extract_if(.., |&chain_id, _| is_own(chain_id))
                .collect(),
            repeats_out_of_memory: 0,
        })
    }

    /// `self` is the pending one. `later` supersedes it for the chains it
    /// takes back, and was read against its floors for them; what `self` says
    /// of other chains stays.
    pub(crate) fn merge(&mut self, later: PendingRollback) {
        self.repeats_out_of_memory = self.repeats_out_of_memory.max(later.repeats_out_of_memory);
        self.floors.merge(&later.floors);
        for progress in later.progress {
            match self
                .progress
                .iter_mut()
                .find(|pending| pending.chain_id == progress.chain_id)
            {
                Some(pending) => *pending = progress,
                None => self.progress.push(progress),
            }
        }
        for (chain_id, block_number) in later.blocks_before {
            if !self
                .blocks_before
                .iter()
                .any(|&(pending, _)| pending == chain_id)
            {
                self.blocks_before.push((chain_id, block_number));
            }
        }
        self.removed_addresses.extend(later.removed_addresses);
        let later_chains = &later.floors.checkpoints;
        self.diff_blocks
            .retain(|(chain_id, _)| !later_chains.contains_key(chain_id));
        self.diff_blocks.extend(later.diff_blocks);
        self.events_processed_diff
            .retain(|chain_id, _| !later_chains.contains_key(chain_id));
        self.events_processed_diff
            .extend(later.events_processed_diff);
        self.cancelled_at = later.cancelled_at;
    }
}

/// Rows staged for one write. Generic so this module stays free of storage:
/// the executor stages arenas, the proptest plain values.
pub(crate) trait Staged: Sized {
    fn rows(&self) -> usize;
    /// `later`'s rows after these, in order.
    fn append(&mut self, later: Self) -> Result<()>;
}

/// Which table a part of a staged batch goes to. Parts of one table merge.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum StagedTable {
    RawEvents,
    Deliveries,
    /// One entity's changes within one chain scope: the chain, for a
    /// per-chain entity.
    Changes {
        entity: u32,
        chain_id: Option<u64>,
    },
    EffectCache {
        table: String,
    },
}

#[derive(Debug)]
pub(crate) struct StagedPart<S> {
    pub(crate) table: StagedTable,
    pub(crate) rows: S,
}

/// A batch's write, built when its handlers have run.
#[derive(Debug)]
pub(crate) struct BatchCommit<S> {
    pub(crate) checkpoints: Vec<Checkpoint>,
    pub(crate) diff_checkpoints: Vec<DiffCheckpoint>,
    pub(crate) staged: Vec<StagedPart<S>>,
    /// Whether the rows of each chain of its thread keep history, as the
    /// history policy decided it: batches merge only while they agree.
    pub(crate) history: BTreeMap<u64, bool>,
    /// Where the batch leaves each chain it moved. A merge keeps the last.
    pub(crate) progress: Vec<ChainProgress>,
    pub(crate) addresses: Vec<RegisteredAddress>,
    pub(crate) chain_meta: Vec<ChainMeta>,
    pub(crate) rollback: Option<PendingRollback>,
    /// The items the batch ran, which the queue counts against its capacity
    /// until they commit.
    pub(crate) items: usize,
}

impl<S: Staged> BatchCommit<S> {
    /// Where the write leaves each chain's sequence.
    pub(crate) fn frontier(&self) -> Frontier {
        let mut frontier = Frontier::new();
        for diff in &self.diff_checkpoints {
            frontier.insert(diff.chain_id, diff.checkpoint_id);
        }
        for checkpoint in &self.checkpoints {
            frontier.insert(checkpoint.chain_id, checkpoint.id);
        }
        frontier
    }

    /// What processing holds back on: the entity and effect cache changes,
    /// and the items.
    fn staged_rows(&self) -> usize {
        self.staged
            .iter()
            .filter(|part| match part.table {
                StagedTable::Changes { .. } | StagedTable::EffectCache { .. } => true,
                StagedTable::RawEvents | StagedTable::Deliveries => false,
            })
            .map(|part| part.rows.rows())
            .sum::<usize>()
            + self.items
    }

    /// Whether `later` can join this write: no chain of both changed whether
    /// it keeps history, and it has no rollback of its own, which only ever
    /// comes first.
    fn takes(&self, later: &BatchCommit<S>) -> bool {
        later.rollback.is_none()
            && later
                .history
                .iter()
                .all(|(chain_id, keeps)| self.history.get(chain_id).is_none_or(|own| own == keeps))
    }

    /// `later`'s write after this one's, in one.
    fn absorb(&mut self, later: BatchCommit<S>) -> Result<()> {
        self.checkpoints.extend(later.checkpoints);
        for part in later.staged {
            match self
                .staged
                .iter_mut()
                .find(|staged| staged.table == part.table)
            {
                Some(staged) => {
                    staged.rows.append(part.rows)?;
                }
                None => self.staged.push(part),
            }
        }
        for progress in later.progress {
            match self
                .progress
                .iter_mut()
                .find(|earlier| earlier.chain_id == progress.chain_id)
            {
                Some(earlier) => *earlier = progress,
                None => self.progress.push(progress),
            }
        }
        self.addresses.extend(later.addresses);
        self.history.extend(later.history);
        self.items += later.items;
        Ok(())
    }
}

/// What the queue holds and hands out.
#[derive(Debug)]
pub(crate) enum Commit<S> {
    Batch(Box<BatchCommit<S>>),
    /// The chains' metadata alone, when no batch has carried it for a while.
    ChainMeta(Vec<ChainMeta>),
    /// Build the indexes the schema promises these chains, then stamp them
    /// ready: the executor dates it once everything before it is written.
    Finalize {
        chain_ids: Vec<u64>,
    },
}

/// What a commit reported, as the executor read it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    Committed,
    /// Nothing is sent after it.
    Failed,
}

/// What the commit in flight was, once it is done.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Done {
    Batch {
        /// Every chain's committed checkpoint after it.
        committed: Frontier,
        checkpoints: Vec<Checkpoint>,
        /// The last block of each chain it committed a checkpoint for.
        written_blocks: BTreeMap<u64, i64>,
        rollback_floors: Option<RollbackFloors>,
    },
    ChainMeta,
    Finalize,
}

/// The in-flight commit as the queue remembers it.
#[derive(Debug)]
enum InFlight {
    Batch {
        frontier: Frontier,
        checkpoints: Vec<Checkpoint>,
        rollback_floors: Option<RollbackFloors>,
        staged_rows: usize,
    },
    ChainMeta,
    Finalize,
}

/// Commits waiting, the one in flight, and the chains' latest metadata.
#[derive(Debug)]
pub(crate) struct CommitQueue<S> {
    queued: VecDeque<Commit<S>>,
    in_flight: Option<InFlight>,
    failed: bool,
    /// The metadata staged for each chain, and whether any changed since it
    /// was last written.
    chain_meta: BTreeMap<u64, ChainMeta>,
    chain_meta_dirty: bool,
}

impl<S> Default for CommitQueue<S> {
    fn default() -> Self {
        Self {
            queued: VecDeque::new(),
            in_flight: None,
            failed: false,
            chain_meta: BTreeMap::new(),
            chain_meta_dirty: false,
        }
    }
}

impl<S: Staged> CommitQueue<S> {
    pub(crate) fn enqueue(&mut self, commit: Commit<S>) {
        if !self.failed {
            self.queued.push_back(commit);
        }
    }

    /// Nothing queued and nothing in flight: everything handed to the queue
    /// is written, or never will be.
    #[cfg(test)]
    pub(crate) fn is_empty(&self) -> bool {
        self.failed || (self.queued.is_empty() && self.in_flight.is_none())
    }

    #[cfg(test)]
    pub(crate) fn has_failed(&self) -> bool {
        self.failed
    }

    /// Stages each chain's metadata for the next write, dirtying the stage
    /// only on a real change. Whether anything changed.
    pub(crate) fn stage_chain_meta(&mut self, chains: Vec<ChainMeta>) -> bool {
        for meta in chains {
            if self.chain_meta.get(&meta.chain_id) != Some(&meta) {
                self.chain_meta.insert(meta.chain_id, meta);
                self.chain_meta_dirty = true;
            }
        }
        self.chain_meta_dirty
    }

    /// Takes a `ready_at` the finalize wrote as written, so staging it
    /// again is no change.
    pub(crate) fn record_written_ready_at(&mut self, ready_at: f64) {
        for meta in self.chain_meta.values_mut() {
            meta.ready_at.get_or_insert(ready_at);
        }
    }

    /// Whether chain metadata waits for a write.
    pub(crate) fn has_staged_chain_meta(&self) -> bool {
        self.chain_meta_dirty
    }

    fn take_chain_meta(&mut self) -> Vec<ChainMeta> {
        if std::mem::take(&mut self.chain_meta_dirty) {
            self.chain_meta.values().cloned().collect()
        } else {
            Vec::new()
        }
    }

    /// A batch waits behind the write in flight.
    pub(crate) fn has_queued_batch(&self) -> bool {
        self.queued
            .iter()
            .any(|commit| matches!(commit, Commit::Batch(_)))
    }

    /// The rows and items the queue holds until they commit, the one in
    /// flight included.
    pub(crate) fn staged_rows(&self) -> usize {
        let in_flight = match &self.in_flight {
            Some(InFlight::Batch { staged_rows, .. }) => *staged_rows,
            _ => 0,
        };
        in_flight
            + self
                .queued
                .iter()
                .map(|commit| match commit {
                    Commit::Batch(batch) => batch.staged_rows(),
                    Commit::ChainMeta(_) | Commit::Finalize { .. } => 0,
                })
                .sum::<usize>()
    }

    /// The next commit to write, if none is in flight. A batch takes every
    /// batch after it with the same history, and the chains' metadata staged
    /// since the last write. A metadata commit with nothing staged is
    /// skipped.
    pub(crate) fn next_commit(&mut self) -> Result<Option<Commit<S>>> {
        if self.failed || self.in_flight.is_some() {
            return Ok(None);
        }
        while let Some(commit) = self.queued.pop_front() {
            match commit {
                Commit::Batch(mut batch) => {
                    while let Some(Commit::Batch(later)) = self.queued.front() {
                        if !batch.takes(later) {
                            break;
                        }
                        let Some(Commit::Batch(later)) = self.queued.pop_front() else {
                            unreachable!("the front was a batch");
                        };
                        batch.absorb(*later)?;
                    }
                    batch.chain_meta = self.take_chain_meta();
                    self.in_flight = Some(InFlight::Batch {
                        frontier: batch.frontier(),
                        checkpoints: batch.checkpoints.clone(),
                        rollback_floors: batch.rollback.as_ref().map(|r| r.floors.clone()),
                        staged_rows: batch.staged_rows(),
                    });
                    return Ok(Some(Commit::Batch(batch)));
                }
                // A batch next carries the chain metadata in its own write.
                Commit::ChainMeta(_) if matches!(self.queued.front(), Some(Commit::Batch(_))) => {}
                Commit::ChainMeta(_) => {
                    let chains = self.take_chain_meta();
                    if !chains.is_empty() {
                        self.in_flight = Some(InFlight::ChainMeta);
                        return Ok(Some(Commit::ChainMeta(chains)));
                    }
                }
                Commit::Finalize { chain_ids } => {
                    self.in_flight = Some(InFlight::Finalize);
                    return Ok(Some(Commit::Finalize { chain_ids }));
                }
            }
        }
        Ok(None)
    }

    /// Reports how the commit in flight went. The committed frontier only
    /// moves on a batch that committed.
    pub(crate) fn on_outcome(&mut self, outcome: Outcome, ids: &mut CheckpointIds) -> Option<Done> {
        let in_flight = self.in_flight.take()?;
        if outcome == Outcome::Failed {
            self.failed = true;
            self.queued.clear();
            return None;
        }
        Some(match in_flight {
            InFlight::Batch {
                frontier,
                checkpoints,
                rollback_floors,
                ..
            } => {
                merge_max(&mut ids.committed, &frontier);
                let mut written_blocks = BTreeMap::new();
                for checkpoint in &checkpoints {
                    written_blocks.insert(checkpoint.chain_id, checkpoint.block_number);
                }
                Done::Batch {
                    committed: ids.committed.clone(),
                    checkpoints,
                    written_blocks,
                    rollback_floors,
                }
            }
            InFlight::ChainMeta => Done::ChainMeta,
            InFlight::Finalize => Done::Finalize,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    /// Rows a test stages: the labels it can follow through a merge.
    #[derive(Clone, Debug, PartialEq)]
    struct Rows(Vec<u32>);

    impl Staged for Rows {
        fn rows(&self) -> usize {
            self.0.len()
        }
        fn append(&mut self, later: Self) -> Result<()> {
            self.0.extend(later.0);
            Ok(())
        }
    }

    const CHAINS: [u64; 2] = [1, 137];

    /// What a test does to the queue, as the engine would.
    #[derive(Clone, Debug)]
    enum Step {
        /// A batch over these chains' blocks, keeping history or not, with
        /// rows staged in these tables.
        Batch {
            chains: Vec<u64>,
            keeps_history: bool,
            tables: Vec<u32>,
        },
        /// Each rollback waits for the queue to drain, then arms one for the
        /// next batch.
        Rollback {
            floor: i64,
        },
        ChainMeta,
        Finalize,
        /// Writes what is in flight with this outcome.
        Write(Outcome),
    }

    fn step() -> impl Strategy<Value = Step> {
        prop_oneof![
            4 => (
                prop::collection::vec(prop::sample::select(CHAINS.to_vec()), 1..4),
                any::<bool>(),
                prop::collection::vec(0u32..3, 0..3),
            )
                .prop_map(|(chains, keeps_history, tables)| Step::Batch {
                    chains,
                    keeps_history,
                    tables,
                }),
            1 => (0i64..5).prop_map(|floor| Step::Rollback { floor }),
            1 => Just(Step::ChainMeta),
            1 => Just(Step::Finalize),
            6 => prop_oneof![
                6 => Just(Outcome::Committed),
                1 => Just(Outcome::Failed),
            ]
            .prop_map(Step::Write),
        ]
    }

    /// What one batch the test enqueued writes, as it would alone.
    #[derive(Clone, Debug, PartialEq)]
    struct Expected {
        checkpoint_ids: Vec<i64>,
        rows: BTreeMap<StagedTable, Vec<u32>>,
        has_rollback: bool,
    }

    struct Model {
        queue: CommitQueue<Rows>,
        ids: CheckpointIds,
        pending: Option<PendingRollback>,
        next_label: u32,
        /// What each batch enqueued and not yet seen in a write would write.
        expected: VecDeque<Expected>,
        in_flight: Option<Commit<Rows>>,
        /// Ids handed out per chain, in order.
        handed_out: BTreeMap<u64, Vec<i64>>,
        rollbacks_armed: usize,
        rollbacks_written: usize,
        batches_enqueued: usize,
        batches_taken: usize,
        /// The batches enqueued before each finalize still queued.
        finalizes: VecDeque<usize>,
        committed_before: Frontier,
    }

    impl Model {
        fn new(sequence: Sequence) -> Self {
            Self {
                queue: CommitQueue::default(),
                ids: CheckpointIds::new(sequence, Frontier::from([(1, 3)])),
                pending: None,
                next_label: 0,
                expected: VecDeque::new(),
                in_flight: None,
                handed_out: BTreeMap::new(),
                rollbacks_armed: 0,
                rollbacks_written: 0,
                batches_enqueued: 0,
                batches_taken: 0,
                finalizes: VecDeque::new(),
                committed_before: Frontier::from([(1, 3)]),
            }
        }

        fn batch(&mut self, chains: &[u64], keeps_history: bool, tables: &[u32]) {
            let rollback = self.pending.take();
            let diff_blocks = rollback
                .as_ref()
                .map(|rollback| rollback.diff_blocks.clone())
                .unwrap_or_default();
            let (diff, ids) = self.ids.allocate(&diff_blocks, chains);
            for (chain_id, id) in diff
                .iter()
                .map(|diff| (diff.chain_id, diff.checkpoint_id))
                .chain(chains.iter().copied().zip(ids.iter().copied()))
            {
                self.handed_out.entry(chain_id).or_default().push(id);
            }
            let mut rows = BTreeMap::<StagedTable, Vec<u32>>::new();
            let staged = tables
                .iter()
                .map(|&table| {
                    let label = self.next_label;
                    self.next_label += 1;
                    let table = StagedTable::Changes {
                        entity: table,
                        chain_id: None,
                    };
                    rows.entry(table.clone()).or_default().push(label);
                    (table, label)
                })
                .fold(
                    Vec::<StagedPart<Rows>>::new(),
                    |mut parts, (table, label)| {
                        match parts.iter_mut().find(|part| part.table == table) {
                            Some(part) => part.rows.0.push(label),
                            None => parts.push(StagedPart {
                                table,
                                rows: Rows(vec![label]),
                            }),
                        }
                        parts
                    },
                );
            self.batches_enqueued += 1;
            self.expected.push_back(Expected {
                checkpoint_ids: diff
                    .iter()
                    .map(|diff| diff.checkpoint_id)
                    .chain(ids.iter().copied())
                    .collect(),
                rows,
                has_rollback: rollback.is_some(),
            });
            self.queue.enqueue(Commit::Batch(Box::new(BatchCommit {
                checkpoints: chains
                    .iter()
                    .zip(&ids)
                    .map(|(&chain_id, &id)| Checkpoint {
                        id,
                        chain_id,
                        block_number: id,
                        block_hash: None,
                        events_processed: 1,
                    })
                    .collect(),
                diff_checkpoints: diff,
                staged,
                history: CHAINS
                    .iter()
                    .map(|&chain_id| (chain_id, keeps_history))
                    .collect(),
                progress: Vec::new(),
                addresses: Vec::new(),
                chain_meta: Vec::new(),
                rollback,
                items: chains.len(),
            })));
        }

        /// Takes the next commit out, checking it against what its batches
        /// would have written one by one.
        fn take_next(&mut self) {
            if self.in_flight.is_some() {
                assert!(
                    self.queue.next_commit().unwrap().is_none(),
                    "a second commit was handed out while one was in flight"
                );
                return;
            }
            let Some(commit) = self.queue.next_commit().unwrap() else {
                return;
            };
            assert!(
                !self.queue.has_failed(),
                "a commit was sent after a failure"
            );
            if let Commit::Batch(batch) = &commit {
                let mut ids = Vec::new();
                let mut rows = BTreeMap::<StagedTable, Vec<u32>>::new();
                let mut has_rollback = false;
                let written = batch
                    .diff_checkpoints
                    .iter()
                    .map(|diff| diff.checkpoint_id)
                    .chain(batch.checkpoints.iter().map(|checkpoint| checkpoint.id))
                    .collect::<Vec<_>>();
                // The batches it merged are the next ones, in order.
                while ids.len() < written.len() || (written.is_empty() && ids.is_empty()) {
                    let expected = self.expected.pop_front().expect("a batch written twice");
                    self.batches_taken += 1;
                    ids.extend(expected.checkpoint_ids);
                    for (table, labels) in expected.rows {
                        rows.entry(table).or_default().extend(labels);
                    }
                    has_rollback |= expected.has_rollback;
                    if written.is_empty() {
                        break;
                    }
                }
                assert_eq!(written, ids, "a merged write numbers as its batches did");
                assert_eq!(
                    batch
                        .staged
                        .iter()
                        .map(|part| (part.table.clone(), part.rows.0.clone()))
                        .collect::<BTreeMap<_, _>>(),
                    rows,
                    "a merged write stages what its batches staged, in order"
                );
                assert_eq!(batch.rollback.is_some(), has_rollback);
                if has_rollback {
                    self.rollbacks_written += 1;
                }
            }
            if let Commit::Finalize { .. } = &commit {
                let enqueued_before = self.finalizes.pop_front().expect("a finalize enqueued");
                assert_eq!(
                    self.batches_taken, enqueued_before,
                    "a finalize ran with batches before it unwritten"
                );
            }
            self.in_flight = Some(commit);
        }

        fn write(&mut self, outcome: Outcome) {
            if self.in_flight.is_none() {
                return;
            }
            self.queue.on_outcome(outcome, &mut self.ids);
            self.in_flight = None;
            for (chain_id, &id) in &self.ids.committed {
                assert!(
                    id >= self.committed_before.get(chain_id).copied().unwrap_or(0),
                    "the committed frontier stepped back"
                );
            }
            self.committed_before = self.ids.committed.clone();
        }

        fn drain(&mut self) {
            for _ in 0..1000 {
                self.take_next();
                if self.queue.is_empty() {
                    return;
                }
                self.write(Outcome::Committed);
            }
            panic!("the queue never drained");
        }

        fn run(&mut self, step: Step) {
            match step {
                Step::Batch {
                    chains,
                    keeps_history,
                    tables,
                } => self.batch(&chains, keeps_history, &tables),
                Step::Rollback { floor } => {
                    self.drain();
                    let rollback = PendingRollback {
                        floors: RollbackFloors::new(self.ids.sequence, &CHAINS, 1, floor, floor),
                        progress: Vec::new(),
                        blocks_before: Vec::new(),
                        removed_addresses: Vec::new(),
                        diff_blocks: vec![(1, floor)],
                        cancelled_at: 0.,
                        events_processed_diff: BTreeMap::new(),
                        repeats_out_of_memory: 0,
                    };
                    match &mut self.pending {
                        Some(pending) => pending.merge(rollback),
                        None => {
                            self.rollbacks_armed += 1;
                            self.pending = Some(rollback);
                        }
                    }
                }
                Step::ChainMeta => {
                    self.queue.stage_chain_meta(vec![ChainMeta {
                        chain_id: 1,
                        first_event_block: None,
                        buffer_block: i64::from(self.next_label),
                        ready_at: None,
                        is_hyper_sync: false,
                        indexing_error_block: None,
                    }]);
                    self.next_label += 1;
                    self.queue.enqueue(Commit::ChainMeta(Vec::new()));
                }
                Step::Finalize => {
                    if !self.queue.has_failed() {
                        self.finalizes.push_back(self.batches_enqueued);
                    }
                    self.queue.enqueue(Commit::Finalize { chain_ids: vec![1] });
                }
                Step::Write(outcome) => {
                    self.take_next();
                    self.write(outcome);
                }
            }
            self.take_next();
        }
    }

    fn check(sequence: Sequence, steps: Vec<Step>) {
        let mut model = Model::new(sequence);
        for step in steps {
            model.run(step);
        }
        if !model.queue.has_failed() {
            model.drain();
            assert_eq!(
                model.rollbacks_written,
                model.rollbacks_armed - usize::from(model.pending.is_some()),
                "each rollback is written once, with the first batch after it"
            );
        }
        for (chain_id, ids) in &model.handed_out {
            let increasing = ids.windows(2).all(|pair| pair[0] < pair[1]);
            assert!(increasing, "chain {chain_id} was handed {ids:?}");
        }
        if sequence == Sequence::SharedAcrossChains {
            let mut all: Vec<i64> = model.handed_out.values().flatten().copied().collect();
            let count = all.len();
            all.sort_unstable();
            all.dedup();
            assert_eq!(all.len(), count, "one shared counter hands an id out once");
        }
    }

    proptest! {
        #[test]
        fn the_queue_writes_what_was_enqueued_in_order(
            shared in any::<bool>(),
            steps in prop::collection::vec(step(), 0..60),
        ) {
            check(
                if shared { Sequence::SharedAcrossChains } else { Sequence::PerChain },
                steps,
            );
        }
    }

    #[test]
    fn chain_meta_rides_the_next_write_and_only_a_change_is_written() {
        let meta = |chain_id, buffer_block| ChainMeta {
            chain_id,
            first_event_block: None,
            buffer_block,
            ready_at: None,
            is_hyper_sync: false,
            indexing_error_block: None,
        };
        let mut model = Model::new(Sequence::PerChain);
        let mut written = Vec::new();
        let mut write = |model: &mut Model| {
            let commit = model.queue.next_commit().unwrap();
            written.push(match &commit {
                Some(Commit::Batch(batch)) => Some(("batch", batch.chain_meta.clone())),
                Some(Commit::ChainMeta(chains)) => Some(("chain meta", chains.clone())),
                Some(Commit::Finalize { .. }) => Some(("finalize", Vec::new())),
                None => None,
            });
            if commit.is_some() {
                model.queue.on_outcome(Outcome::Committed, &mut model.ids);
            }
        };
        // Staged before a batch: the batch's write carries it.
        model.queue.stage_chain_meta(vec![meta(1, 10)]);
        model.batch(&[1], true, &[0]);
        write(&mut model);
        // The same value again stages nothing, so nothing is written.
        model.queue.stage_chain_meta(vec![meta(1, 10)]);
        model.queue.enqueue(Commit::ChainMeta(Vec::new()));
        write(&mut model);
        // One chain changed: the write carries every chain's.
        model.queue.stage_chain_meta(vec![meta(1, 10), meta(2, 20)]);
        model.queue.enqueue(Commit::ChainMeta(Vec::new()));
        write(&mut model);
        model.queue.stage_chain_meta(vec![meta(1, 10), meta(2, 25)]);
        model.queue.enqueue(Commit::ChainMeta(Vec::new()));
        write(&mut model);
        // A batch queued behind the throttle's write takes its place.
        model.queue.stage_chain_meta(vec![meta(1, 11), meta(2, 25)]);
        model.queue.enqueue(Commit::ChainMeta(Vec::new()));
        model.batch(&[1], true, &[0]);
        write(&mut model);
        write(&mut model);
        assert_eq!(
            written,
            vec![
                Some(("batch", vec![meta(1, 10)])),
                None,
                Some(("chain meta", vec![meta(1, 10), meta(2, 20)])),
                Some(("chain meta", vec![meta(1, 10), meta(2, 25)])),
                Some(("batch", vec![meta(1, 11), meta(2, 25)])),
                None,
            ]
        );
    }

    #[test]
    fn adjacent_batches_merge_only_while_their_history_is_equal() {
        let mut model = Model::new(Sequence::PerChain);
        model.in_flight = Some(Commit::ChainMeta(Vec::new()));
        model.queue.in_flight = Some(InFlight::ChainMeta);
        model.batch(&[1], true, &[0]);
        model.batch(&[1], true, &[0, 1]);
        model.batch(&[1], false, &[0]);
        model.write(Outcome::Committed);
        let Some(Commit::Batch(merged)) = model.queue.next_commit().unwrap() else {
            panic!("no batch");
        };
        assert_eq!(
            (
                merged.checkpoints.iter().map(|c| c.id).collect::<Vec<_>>(),
                merged
                    .staged
                    .iter()
                    .map(|part| (part.table.clone(), part.rows.0.clone()))
                    .collect::<Vec<_>>(),
                model.queue.queued.len(),
            ),
            (
                vec![4, 5],
                vec![
                    (
                        StagedTable::Changes {
                            entity: 0,
                            chain_id: None
                        },
                        vec![0, 1]
                    ),
                    (
                        StagedTable::Changes {
                            entity: 1,
                            chain_id: None
                        },
                        vec![2]
                    ),
                ],
                1,
            )
        );
    }

    #[test]
    fn a_rollback_merged_into_a_pending_one_keeps_the_lowest_floors() {
        let mut pending = PendingRollback {
            floors: RollbackFloors::new(Sequence::SharedAcrossChains, &CHAINS, 1, 10, 100),
            progress: vec![ChainProgress {
                chain_id: 1,
                progress_block: 100,
                progress_block_time: None,
                source_block: 300,
                events_processed: 5.,
            }],
            blocks_before: Vec::new(),
            removed_addresses: vec![AddressKey {
                chain_id: 1,
                address: vec![1],
                contract_id: 0,
            }],
            diff_blocks: vec![(1, 100), (137, 50)],
            cancelled_at: 1.,
            events_processed_diff: BTreeMap::from([(1, 5.)]),
            repeats_out_of_memory: 0,
        };
        pending.merge(PendingRollback {
            floors: RollbackFloors::new(Sequence::SharedAcrossChains, &CHAINS, 137, 7, 40),
            progress: vec![ChainProgress {
                chain_id: 137,
                progress_block: 40,
                progress_block_time: None,
                source_block: 60,
                events_processed: 2.,
            }],
            blocks_before: Vec::new(),
            removed_addresses: vec![AddressKey {
                chain_id: 137,
                address: vec![2],
                contract_id: 0,
            }],
            diff_blocks: vec![(1, 100), (137, 40)],
            cancelled_at: 2.,
            events_processed_diff: BTreeMap::from([(1, 5.), (137, 2.)]),
            repeats_out_of_memory: 0,
        });
        assert_eq!(
            (
                pending.floors,
                pending
                    .progress
                    .iter()
                    .map(|p| (p.chain_id, p.progress_block))
                    .collect::<Vec<_>>(),
                pending.removed_addresses.len(),
                pending.diff_blocks,
            ),
            (
                RollbackFloors {
                    checkpoints: Frontier::from([(1, 7), (137, 7)]),
                    fork_blocks: BTreeMap::from([(1, 100), (137, 40)]),
                },
                vec![(1, 100), (137, 40)],
                2,
                vec![(1, 100), (137, 40)],
            )
        );
    }

    #[test]
    fn a_shared_sequence_numbers_every_chain_from_one_counter_and_the_diff_first() {
        let mut ids = CheckpointIds::new(
            Sequence::SharedAcrossChains,
            Frontier::from([(1, 4), (137, 9)]),
        );
        let (diff, batch) = ids.allocate(&[(1, 20)], &[137, 1, 137]);
        let position = ids.committed_position(1);
        assert_eq!(
            (diff, batch, ids.allocated, position),
            (
                vec![DiffCheckpoint {
                    chain_id: 1,
                    checkpoint_id: 10,
                    block_number: 20
                }],
                vec![11, 12, 13],
                Frontier::from([(1, 12), (137, 13)]),
                9,
            )
        );
    }
}
