//! Which stale history rows a write prunes, and how far back. Pure: the
//! executor runs what `select` picks.
//!
//! A prune must never run beside a write to the same entity's history table:
//! its anchor deletion relies on "no history after the safe checkpoint", which
//! a batch committing meanwhile can falsify, losing the anchor and breaking a
//! later rollback. So the concurrent group holds only entities absent from the
//! write it runs beside, and the forced group runs alone after it.

#![allow(dead_code, reason = "TEMP: wired up by the commit executor")]

use std::collections::{BTreeSet, HashMap};

use super::commits::{Frontier, Sequence};

pub(crate) const MAX_ENTITIES_PER_WRITE: usize = 5;
pub(crate) const FORCED_INTERVAL_MULTIPLIER: f64 = 5.;

/// An entity a prune may pick: one Postgres keeps history for.
#[derive(Clone, Debug)]
pub(crate) struct PrunableEntity {
    pub(crate) index: u32,
    /// Postgres keeps it. ClickHouse keeps every history row.
    pub(crate) postgres: bool,
}

/// What one write prunes.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Targets {
    /// Where each chain's history may be pruned back to.
    pub(crate) safe_checkpoints: Frontier,
    /// Pruned beside the write.
    pub(crate) concurrent: Vec<u32>,
    /// Pruned after the write: starved too long to wait for a write without
    /// them.
    pub(crate) forced: Vec<u32>,
    /// The checkpoints are due. They keep an interval of their own: with every
    /// entity kept in ClickHouse, Postgres has no entity history to prune
    /// beside them.
    pub(crate) checkpoints: bool,
    /// A rollback's write must not overlap their prune, so beside one the
    /// checkpoints wait for the forced group, after the write.
    pub(crate) is_rollback: bool,
}

/// What a prune last ran on, for the interval.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Pruned {
    Entity(u32),
    Checkpoints,
}

/// When each target was last pruned, in milliseconds since the epoch. A target
/// with no entry was never pruned, which counts as overdue.
#[derive(Default, Debug)]
pub(crate) struct PruneSchedule {
    last_pruned_at: HashMap<Pruned, f64>,
}

impl PruneSchedule {
    fn last_pruned_at(&self, pruned: Pruned) -> f64 {
        self.last_pruned_at.get(&pruned).copied().unwrap_or(0.)
    }

    /// Recorded for a failed prune too, so it retries on the same interval
    /// rather than on every write.
    pub(crate) fn mark(&mut self, pruned: Pruned, now_ms: f64) {
        self.last_pruned_at.insert(pruned, now_ms);
    }

    pub(crate) fn select(
        &self,
        entities: &[PrunableEntity],
        written: &BTreeSet<u32>,
        is_rollback: bool,
        now_ms: f64,
        interval_ms: f64,
        safe_checkpoints: Frontier,
    ) -> Targets {
        let mut concurrent = Vec::new();
        let mut forced = Vec::new();
        for entity in entities.iter().filter(|entity| entity.postgres) {
            let last_pruned_at = self.last_pruned_at(Pruned::Entity(entity.index));
            let waited = now_ms - last_pruned_at;
            if !is_rollback && !written.contains(&entity.index) && waited >= interval_ms {
                concurrent.push((last_pruned_at, entity.index));
            } else if waited >= interval_ms * FORCED_INTERVAL_MULTIPLIER {
                forced.push((last_pruned_at, entity.index));
            }
        }
        let by_oldest_prune = |a: &(f64, u32), b: &(f64, u32)| a.0.total_cmp(&b.0);
        concurrent.sort_by(by_oldest_prune);
        // Those past the cap are not selected, so the starved among them
        // still qualify for the forced group.
        for &(last_pruned_at, index) in concurrent.iter().skip(MAX_ENTITIES_PER_WRITE) {
            if now_ms - last_pruned_at >= interval_ms * FORCED_INTERVAL_MULTIPLIER {
                forced.push((last_pruned_at, index));
            }
        }
        concurrent.truncate(MAX_ENTITIES_PER_WRITE);
        forced.sort_by(by_oldest_prune);
        forced.truncate(MAX_ENTITIES_PER_WRITE);
        Targets {
            safe_checkpoints,
            concurrent: concurrent.into_iter().map(|(_, index)| index).collect(),
            forced: forced.into_iter().map(|(_, index)| index).collect(),
            checkpoints: now_ms - self.last_pruned_at(Pruned::Checkpoints) >= interval_ms,
            is_rollback,
        }
    }
}

/// Where each chain's history may be pruned back to, or None while nowhere
/// can. `safe_by_chain` is each chain's safe checkpoint, None while it has
/// none.
///
/// A rollback only deletes a chain's rows down to that chain's own floor,
/// which its own reorg sets and so never reaches below its own safe
/// checkpoint. Each chain can therefore prune to its own, and a chain with
/// nothing safe yet holds only itself back. Unless the sequence is shared: a
/// reorg on any chain then rolls every chain back to one checkpoint, which can
/// sit below another chain's safe point, so the bound is the lowest, which
/// only exists once every chain has one.
pub(crate) fn safe_checkpoints(
    sequence: Sequence,
    safe_by_chain: &[(u64, Option<i64>)],
) -> Option<Frontier> {
    let safe: Frontier = safe_by_chain
        .iter()
        .filter_map(|&(chain_id, checkpoint_id)| Some((chain_id, checkpoint_id?)))
        .collect();
    let has_bound = match sequence {
        Sequence::PerChain => !safe.is_empty(),
        Sequence::SharedAcrossChains => safe.len() == safe_by_chain.len(),
    };
    has_bound.then_some(safe)
}

#[cfg(test)]
mod tests {
    use super::*;

    const INTERVAL_MS: f64 = 1000.;
    const NOW_MS: f64 = 100_000.;

    fn entities(count: u32) -> Vec<PrunableEntity> {
        (0..count)
            .map(|index| PrunableEntity {
                index,
                postgres: true,
            })
            .collect()
    }

    fn schedule(last_pruned_at: &[(Pruned, f64)]) -> PruneSchedule {
        PruneSchedule {
            last_pruned_at: last_pruned_at.iter().copied().collect(),
        }
    }

    fn safe() -> Frontier {
        Frontier::from([(1, 100)])
    }

    #[test]
    fn up_to_five_overdue_entities_oldest_first_but_none_the_write_takes() {
        // 0 recent, 1 written, 2 never pruned, 3..=6 old.
        let schedule = schedule(&[
            (Pruned::Entity(0), 99_500.),
            (Pruned::Entity(1), 95_500.),
            (Pruned::Entity(3), 95_000.),
            (Pruned::Entity(4), 96_000.),
            (Pruned::Entity(5), 97_000.),
            (Pruned::Entity(6), 99_000.),
        ]);
        assert_eq!(
            schedule.select(
                &entities(7),
                &BTreeSet::from([1]),
                false,
                NOW_MS,
                INTERVAL_MS,
                safe()
            ),
            Targets {
                safe_checkpoints: safe(),
                concurrent: vec![2, 3, 4, 5, 6],
                forced: vec![],
                checkpoints: true,
                is_rollback: false,
            }
        );
    }

    #[test]
    fn concurrent_caps_at_five_and_starved_entities_are_forced_even_when_written() {
        // 0 never pruned, 1..=7 from 10s to 70s.
        let schedule = schedule(
            &(1..=7)
                .map(|index| (Pruned::Entity(index), f64::from(index) * 10_000.))
                .collect::<Vec<_>>(),
        );
        let targets = schedule.select(
            &entities(8),
            &BTreeSet::from([0, 1]),
            false,
            NOW_MS,
            INTERVAL_MS,
            safe(),
        );
        assert_eq!(
            (targets.concurrent, targets.forced),
            (vec![2, 3, 4, 5, 6], vec![0, 1, 7])
        );
    }

    #[test]
    fn a_rollback_write_prunes_nothing_beside_it_but_keeps_the_forced_group() {
        let schedule = schedule(
            &(1..=7)
                .map(|index| (Pruned::Entity(index), f64::from(index) * 10_000.))
                .collect::<Vec<_>>(),
        );
        let targets = schedule.select(
            &entities(8),
            &BTreeSet::new(),
            true,
            NOW_MS,
            INTERVAL_MS,
            safe(),
        );
        assert_eq!(
            (targets.concurrent, targets.forced, targets.is_rollback),
            (vec![], vec![0, 1, 2, 3, 4], true)
        );
    }

    #[test]
    fn entities_postgres_does_not_keep_are_skipped() {
        let entities = [
            PrunableEntity {
                index: 0,
                postgres: true,
            },
            PrunableEntity {
                index: 1,
                postgres: false,
            },
        ];
        assert_eq!(
            PruneSchedule::default()
                .select(
                    &entities,
                    &BTreeSet::new(),
                    false,
                    NOW_MS,
                    INTERVAL_MS,
                    safe()
                )
                .concurrent,
            vec![0]
        );
    }

    // With every entity in ClickHouse, Postgres has no history to prune the
    // checkpoints beside, so they keep an interval of their own.
    #[test]
    fn the_checkpoints_are_pruned_once_their_own_interval_is_up() {
        let select = |last_pruned_at| {
            schedule(&[(Pruned::Checkpoints, last_pruned_at)])
                .select(&[], &BTreeSet::new(), false, NOW_MS, INTERVAL_MS, safe())
                .checkpoints
        };
        assert_eq!([select(99_500.), select(98_000.)], [false, true]);
    }

    #[test]
    fn a_shared_sequence_has_a_bound_only_once_every_chain_has_one() {
        let partial = [(1, Some(5)), (137, None)];
        assert_eq!(
            [
                safe_checkpoints(Sequence::PerChain, &partial),
                safe_checkpoints(Sequence::SharedAcrossChains, &partial),
                safe_checkpoints(
                    Sequence::SharedAcrossChains,
                    &[(1, Some(5)), (137, Some(9))]
                ),
                safe_checkpoints(Sequence::PerChain, &[(1, None)]),
            ],
            [
                Some(Frontier::from([(1, 5)])),
                None,
                Some(Frontier::from([(1, 5), (137, 9)])),
                None,
            ]
        );
    }
}
