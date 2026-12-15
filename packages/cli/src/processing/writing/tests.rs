use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::*;

fn entities(names: &[&str]) -> Vec<PrunableEntity> {
    names
        .iter()
        .enumerate()
        .map(|(index, name)| PrunableEntity {
            index: u32::try_from(index).unwrap(),
            name: (*name).to_string(),
        })
        .collect()
}

fn pruned_at(entries: &[(&str, f64)]) -> HashMap<String, f64> {
    entries
        .iter()
        .map(|&(name, at)| (name.to_string(), at))
        .collect()
}

fn written(entities: &[PrunableEntity], names: &[&str]) -> BTreeSet<u32> {
    entities
        .iter()
        .filter(|entity| names.contains(&entity.name.as_str()))
        .map(|entity| entity.index)
        .collect()
}

/// The concurrent and forced groups by name, whether the checkpoints are due
/// and whether it is a rollback's.
fn summary(targets: &PruneTargets) -> (Vec<&str>, Vec<&str>, bool, bool) {
    fn names(group: &[PrunableEntity]) -> Vec<&str> {
        group.iter().map(|entity| entity.name.as_str()).collect()
    }
    (
        names(&targets.concurrent),
        names(&targets.forced),
        targets.checkpoints,
        targets.is_rollback,
    )
}

const INTERVAL_MS: f64 = 1000.;
const NOW_MS: f64 = 100_000.;

fn select(
    entities: &[PrunableEntity],
    last_pruned_at_ms: &HashMap<String, f64>,
    written_entities: &BTreeSet<u32>,
    is_rollback: bool,
) -> PruneTargets {
    select_prunes(
        &PruneSelection {
            entities,
            last_pruned_at_ms,
            written_entities,
            is_rollback,
            now_ms: NOW_MS,
            interval_ms: INTERVAL_MS,
        },
        Frontier::from([(1, 100)]),
    )
}

#[test]
fn prunes_up_to_five_overdue_entities_oldest_first_leaving_out_the_written_ones() {
    let entities = entities(&["recent", "written", "never", "oldA", "oldB", "oldC", "oldD"]);
    let targets = select(
        &entities,
        &pruned_at(&[
            ("recent", 99_500.),
            ("written", 95_500.),
            ("oldA", 95_000.),
            ("oldB", 96_000.),
            ("oldC", 97_000.),
            ("oldD", 99_000.),
        ]),
        &written(&entities, &["written"]),
        false,
    );
    assert_eq!(
        (targets.safe.clone(), summary(&targets)),
        (
            Frontier::from([(1, 100)]),
            (
                vec!["never", "oldA", "oldB", "oldC", "oldD"],
                vec![],
                true,
                false
            )
        )
    );
}

#[test]
fn caps_concurrent_prunes_at_five_and_forces_starved_entities_even_written_ones() {
    let entities = entities(&["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8"]);
    let targets = select(
        &entities,
        &pruned_at(&[
            ("e2", 10_000.),
            ("e3", 20_000.),
            ("e4", 30_000.),
            ("e5", 40_000.),
            ("e6", 50_000.),
            ("e7", 60_000.),
            ("e8", 70_000.),
        ]),
        &written(&entities, &["e1", "e2"]),
        false,
    );
    assert_eq!(
        summary(&targets),
        (
            vec!["e3", "e4", "e5", "e6", "e7"],
            vec!["e1", "e2", "e8"],
            true,
            false
        )
    );
}

#[test]
fn prunes_nothing_beside_a_rollbacks_write_but_keeps_the_forced_prunes() {
    let entities = entities(&["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8"]);
    let targets = select(
        &entities,
        &pruned_at(&[
            ("e2", 10_000.),
            ("e3", 20_000.),
            ("e4", 30_000.),
            ("e5", 40_000.),
            ("e6", 50_000.),
            ("e7", 60_000.),
            ("e8", 70_000.),
        ]),
        &BTreeSet::new(),
        true,
    );
    assert_eq!(
        summary(&targets),
        (vec![], vec!["e1", "e2", "e3", "e4", "e5"], true, true)
    );
}

// With every entity in ClickHouse, Postgres has no history to prune the
// checkpoints beside, so they keep an interval of their own.
#[test]
fn prunes_the_checkpoints_once_their_own_interval_is_up_with_no_entity_to_prune() {
    let checkpoints_pruned_at = |at: f64| {
        select(
            &[],
            &pruned_at(&[(CHECKPOINTS_PRUNE_KEY, at)]),
            &BTreeSet::new(),
            false,
        )
    };
    assert_eq!(
        (
            summary(&checkpoints_pruned_at(99_500.)),
            summary(&checkpoints_pruned_at(98_000.))
        ),
        (
            (vec![], vec![], false, false),
            (vec![], vec![], true, false)
        )
    );
}

fn settings(sequence: Sequence, should_save_full_history: bool) -> WriteSettings {
    WriteSettings {
        sequence,
        should_save_full_history,
        chain_meta_interval_ms: 0.,
        prune_interval_ms: 0.,
        prunable_entities: Vec::new(),
        intercepts_storage: false,
    }
}

// Only chain 1 is still reachable by a rollback.
const ONLY_CHAIN_1: [(u64, bool); 2] = [(1, true), (137, false)];
const NEITHER: [(u64, bool); 2] = [(1, false), (137, false)];

// Each chain's rows are only reachable by its own rollback, so the chain
// nothing can reach keeps nothing. One cross-chain entity makes any chain's
// rollback reach every chain's rows, so the whole run keeps history as soon as
// one chain can be rolled back.
#[test]
fn decides_history_chain_by_chain_unless_one_sequence_is_shared() {
    assert_eq!(
        [
            decide_history(&settings(Sequence::PerChain, false), &ONLY_CHAIN_1),
            decide_history(
                &settings(Sequence::SharedAcrossChains, false),
                &ONLY_CHAIN_1
            ),
            decide_history(&settings(Sequence::PerChain, false), &NEITHER),
            decide_history(&settings(Sequence::SharedAcrossChains, false), &NEITHER),
            decide_history(&settings(Sequence::PerChain, true), &NEITHER),
        ],
        [
            BTreeMap::from([(1, true), (137, false)]),
            BTreeMap::from([(1, true), (137, true)]),
            BTreeMap::from([(1, false), (137, false)]),
            BTreeMap::from([(1, false), (137, false)]),
            BTreeMap::from([(1, true), (137, true)]),
        ]
    );
}

// The rollback diff's checkpoints come first, then the batch's, each id
// following the committed frontier: per chain with a counter per chain, and
// after the highest of any chain under one shared counter.
#[test]
fn numbers_the_diffs_checkpoints_then_the_batches_from_the_committed_frontier() {
    let committed = Frontier::from([(1, 4), (137, 9)]);
    let number = |sequence| {
        number_checkpoints(
            sequence,
            &committed,
            &[(1, 20)],
            &[1, 137, 1],
            &[21, 50, 22],
        )
    };
    assert_eq!(
        [
            number(Sequence::PerChain),
            number(Sequence::SharedAcrossChains)
        ],
        [
            NumberedCheckpoints {
                diff: vec![DiffCheckpoint {
                    chain_id: 1,
                    checkpoint_id: 5,
                    block_number: 20,
                }],
                ids: vec![6, 10, 7],
                frontier: Frontier::from([(1, 7), (137, 10)]),
                written_blocks: WrittenBlocks {
                    by_chain: BTreeMap::from([(1, 22), (137, 50)]),
                    is_rollback_diff_written: true,
                },
            },
            NumberedCheckpoints {
                diff: vec![DiffCheckpoint {
                    chain_id: 1,
                    checkpoint_id: 10,
                    block_number: 20,
                }],
                ids: vec![11, 12, 13],
                frontier: Frontier::from([(1, 13), (137, 12)]),
                written_blocks: WrittenBlocks {
                    by_chain: BTreeMap::from([(1, 22), (137, 50)]),
                    is_rollback_diff_written: true,
                },
            },
        ]
    );
}

#[test]
fn a_write_moves_only_the_chains_whose_frontier_it_changes() {
    assert_eq!(
        moved_frontier(
            &Frontier::from([(1, 4), (137, 9)]),
            &Frontier::from([(1, 4), (137, 10), (10, 1)])
        ),
        Frontier::from([(137, 10), (10, 1)])
    );
}

fn meta(chain_id: i64, buffer_block: i32) -> ChainMeta {
    ChainMeta {
        chain_id,
        first_event_block: None,
        buffer_block,
        ready_at: None,
        is_hyper_sync: false,
    }
}

// Each stage is followed by what the next write would carry: unchanged
// metadata is not written twice, and any chain changing writes every chain's.
#[test]
fn writes_staged_chain_metadata_once_and_whole() {
    let mut writes = Writes::new(Frontier::new(), WrittenBlocks::default(), 0.);
    let mut stage_then_take = |chains: Vec<ChainMeta>| {
        if stage_chain_meta(&mut writes.chain_meta, chains) {
            writes.is_chain_meta_dirty = true;
        }
        writes.take_chain_meta()
    };
    assert_eq!(
        [
            stage_then_take(vec![meta(1, 10), meta(2, 20)]),
            stage_then_take(vec![meta(1, 10), meta(2, 20)]),
            stage_then_take(vec![meta(1, 10), meta(2, 25)]),
        ],
        [
            Some(vec![meta(1, 10), meta(2, 20)]),
            None,
            Some(vec![meta(1, 10), meta(2, 25)]),
        ]
    );
}

// A rollback superseding an unwritten one keeps the lower floor of each
// chain, so a merge can neither lose a chain's floor nor raise it.
#[test]
fn merges_rollback_floors_pointwise_to_the_lowest() {
    let first = Floors::new(Sequence::PerChain, &[1, 137], 1, 7, 100);
    let second = Floors::new(Sequence::PerChain, &[1, 137], 137, 3, 40);
    let shared = Floors::new(Sequence::SharedAcrossChains, &[1, 137], 1, 7, 100);
    assert_eq!(
        [
            first.merge(&second),
            first.merge(&Floors::new(Sequence::PerChain, &[1, 137], 1, 9, 90)),
            shared,
        ],
        [
            Floors {
                bounds: Frontier::from([(1, 7), (137, 3)]),
                fork_blocks: BTreeMap::from([(1, 100), (137, 40)]),
            },
            Floors {
                bounds: Frontier::from([(1, 7)]),
                fork_blocks: BTreeMap::from([(1, 90)]),
            },
            Floors {
                bounds: Frontier::from([(1, 7), (137, 7)]),
                fork_blocks: BTreeMap::from([(1, 100)]),
            },
        ]
    );
}

#[test]
fn backs_off_exponentially_up_to_five_seconds() {
    assert_eq!(
        (0..7).map(retry_delay_ms).collect::<Vec<_>>(),
        vec![500, 1000, 2000, 4000, 5000, 5000, 5000]
    );
}
