//! Invariants batches and checkpoint tracking are relied on for, checked
//! against reference models with proptest.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    reason = "test models draw small bounded integers, so the casts are exact"
)]

use std::collections::{BTreeMap, BTreeSet};

use proptest::prelude::*;

use super::batch::{self, ChainBeforeBatch, ScannedHashes};
use super::checkpoints::{SafeCheckpointTracking, WrittenOnChain};
use crate::chain_buffer::ChainBuffer;
use crate::chain_buffer::schedule::BlockHandlerInput;
use crate::chain_buffer::schedule_invariant_tests::{input, walk_buffer};
use crate::chain_buffer::walk::ItemMeta;

#[derive(Debug, Clone)]
struct ChainCase {
    handlers: Vec<BlockHandlerInput>,
    transactions: Vec<(u64, u32)>,
    events: Vec<(u64, u64, Option<u32>, u32)>,
    /// The last block a batch has taken, as the run starts.
    progress: i64,
    buffer_block_number: i64,
    scanned: Vec<i64>,
    checkpoint_every_block: bool,
}

fn chain_case() -> impl Strategy<Value = ChainCase> {
    let handlers = prop::collection::vec((1i64..8, 0i64..20, prop::option::of(0i64..40)), 0..3)
        .prop_map(|hs| {
            hs.into_iter()
                .enumerate()
                .map(|(i, (interval, start, end))| input(i as i64, Some(start), end, interval))
                .collect::<Vec<_>>()
        });
    (
        handlers,
        prop::collection::btree_set((0u64..40, 0u32..4), 0..15),
        prop::collection::btree_set((0u64..40, 0u64..6, 0u32..2), 0..20),
        -1i64..15,
        0i64..45,
        prop::collection::btree_set(0i64..45, 0..30),
        any::<bool>(),
    )
        .prop_map(
            |(handlers, transactions, events, progress, length, scanned, every)| ChainCase {
                handlers,
                transactions: transactions.into_iter().collect(),
                events: events
                    .into_iter()
                    .map(|(block, log, registration)| {
                        (
                            block,
                            log,
                            (log % 3 != 0).then_some((log / 2) as u32),
                            registration,
                        )
                    })
                    .collect(),
                progress,
                buffer_block_number: progress + length - 5,
                scanned: scanned.into_iter().collect(),
                checkpoint_every_block: every,
            },
        )
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
}

fn hash(block: i64) -> String {
    format!("0x{block:x}")
}

struct RunChain {
    id: u64,
    buffer: ChainBuffer,
    case: ChainCase,
    progress: i64,
}

impl RunChain {
    fn before_batch(&self) -> ChainBeforeBatch {
        ChainBeforeBatch {
            chain_id: self.id,
            buffer: self.buffer.clone(),
            buffer_block_number: self.case.buffer_block_number,
            // Further behind goes first.
            progress_percentage: self.progress as f64 / 100.,
            progress_block_number: self.progress,
            scanned_hashes: ScannedHashes {
                block_numbers: self.case.scanned.clone(),
                hashes: self.case.scanned.iter().map(|b| hash(*b)).collect(),
                checkpoint_every_block: self.case.checkpoint_every_block,
            },
            source_block_number: 100,
            total_events_processed: 0.,
            block_lag: 0,
            should_save_history: false,
            prebuilt: None,
        }
    }
}

/// Whether an item opens a new event: what `batch::make` counts, the first
/// item of each log; a block or transaction item is one of its own.
fn events_of(meta: &[ItemMeta]) -> Vec<bool> {
    meta.iter()
        .enumerate()
        .map(|(index, item)| {
            let previous = index.checked_sub(1).map(|p| &meta[p]);
            match (
                previous.and_then(|p| p.log.as_ref().map(|l| (p.block_number, l))),
                &item.log,
            ) {
                (Some((block, previous)), Some(log)) => {
                    block != item.block_number || !log.is_same_log(previous)
                }
                _ => true,
            }
        })
        .collect()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(250))]

    // B1-B8: batches made one after another, each from where the last left
    // every chain, deliver each chain's whole range once, in order, with a
    // checkpoint per block they cover and per scanned block in between.
    #[test]
    fn consecutive_batches_cover_each_chain_once_with_consistent_checkpoints(
        cases in prop::collection::vec(chain_case(), 1..4),
        target in 1u32..10,
    ) {
        let rt = runtime();
        let mut chains: Vec<RunChain> = cases
            .into_iter()
            .enumerate()
            .map(|(index, case)| RunChain {
                // Ids out of order, so sorting by id is observable.
                id: [7, 2, 5][index],
                buffer: walk_buffer(&case.handlers, &case.transactions, &case.events),
                progress: case.progress,
                case,
            })
            .collect();
        // The reference: each chain's whole range, built at once.
        let mut whole: BTreeMap<u64, Vec<ItemMeta>> = BTreeMap::new();
        for chain in &chains {
            let from = chain.progress + 1;
            let max = chain.case.buffer_block_number;
            let meta = if max < from {
                Vec::new()
            } else {
                rt.block_on(chain.buffer.build_handlers(from, max, u32::MAX)).unwrap().meta.clone()
            };
            whole.insert(chain.id, meta);
        }
        let mut delivered: BTreeMap<u64, Vec<ItemMeta>> = BTreeMap::new();
        let mut checkpointed: BTreeMap<u64, Vec<i64>> = BTreeMap::new();
        let mut batches = 0;
        loop {
            batches += 1;
            prop_assert!(batches < 500, "batches make no progress");
            let before: BTreeMap<u64, i64> = chains.iter().map(|c| (c.id, c.progress)).collect();
            let made = rt
                .block_on(batch::make(
                    chains.iter().map(RunChain::before_batch).collect(),
                    target,
                    false,
                ))
                .unwrap();

            // B1: progressed chains by id, once each, moved forward to at most
            // the chain's buffer bound.
            let ids: Vec<u64> = made.progressed_chains.iter().map(|c| c.chain_id).collect();
            prop_assert!(ids.windows(2).all(|w| w[0] < w[1]), "{:?}", ids);
            for after in &made.progressed_chains {
                let chain = chains.iter().find(|c| c.id == after.chain_id).unwrap();
                prop_assert!(before[&after.chain_id] < after.progress_block_number);
                prop_assert!(after.progress_block_number <= chain.case.buffer_block_number);
            }
            // B2: a batch moves no chain only when every chain is at its bound.
            if made.progressed_chains.is_empty() {
                prop_assert!(chains.iter().all(|c| c.progress >= c.case.buffer_block_number));
                break;
            }

            // B3: the size is the items built; past the target by no more
            // than the last block of the last chain built.
            let sizes: u32 = made.chains.iter().map(|c| c.items.meta.len() as u32).sum();
            prop_assert_eq!(made.total_batch_size, sizes);
            if let Some(last) = made.chains.last()
                && made.total_batch_size >= target
            {
                let last_block = last.items.meta.last().unwrap().block_number;
                let in_last_block =
                    last.items.meta.iter().filter(|m| m.block_number == last_block).count() as u32;
                prop_assert!(made.total_batch_size - in_last_block < target);
            }

            // B4: each chain's checkpoints are contiguous in the batch.
            let cp = &made.checkpoints;
            let mut seen_chains: Vec<u64> = Vec::new();
            for id in &cp.chain_ids {
                if seen_chains.last() != Some(id) {
                    prop_assert!(!seen_chains.contains(id), "chain {} interleaved", id);
                    seen_chains.push(*id);
                }
            }

            for chain in &mut chains {
                let id = chain.id;
                let after = made.progressed(id).map(|a| a.progress_block_number);
                let items: Vec<ItemMeta> = made
                    .chains
                    .iter()
                    .filter(|c| c.chain_id == id)
                    .flat_map(|c| c.items.meta.clone())
                    .collect();
                let rows: Vec<usize> = (0..cp.chain_ids.len()).filter(|&i| cp.chain_ids[i] == id).collect();
                let blocks: Vec<i64> = rows.iter().map(|&i| cp.block_numbers[i]).collect();
                let Some(after) = after else {
                    prop_assert!(items.is_empty() && rows.is_empty());
                    continue;
                };
                let previous = before[&id];
                // B5: checkpoints strictly ascend inside (before, after].
                prop_assert!(blocks.windows(2).all(|w| w[0] < w[1]), "{:?}", blocks);
                prop_assert!(blocks.iter().all(|b| previous < *b && *b <= after));
                // B6: a checkpoint per item block, carrying its items and its
                // events; per scanned block too where the chain rolls back,
                // with its hash, and no other.
                let item_blocks: BTreeSet<i64> = items.iter().map(|m| m.block_number as i64).collect();
                let scanned: BTreeSet<i64> = if chain.case.checkpoint_every_block {
                    chain.case.scanned.iter().copied().filter(|b| previous < *b && *b <= after).collect()
                } else {
                    BTreeSet::new()
                };
                let expected_blocks: Vec<i64> = item_blocks.union(&scanned).copied().collect();
                prop_assert_eq!(&blocks, &expected_blocks);
                let events = events_of(&items);
                for &row in &rows {
                    let block = cp.block_numbers[row];
                    let in_block = || items.iter().zip(&events).filter(|(m, _)| m.block_number as i64 == block);
                    prop_assert_eq!(cp.items_count[row] as usize, in_block().count());
                    prop_assert_eq!(cp.events_processed[row] as usize, in_block().filter(|(_, e)| **e).count());
                    let expected_hash = chain.case.scanned.binary_search(&block).ok().map(|_| hash(block));
                    prop_assert_eq!(&cp.block_hashes[row], &expected_hash);
                }
                // B7: the items lie in (before, after].
                prop_assert!(items.iter().all(|m| previous < m.block_number as i64 && m.block_number as i64 <= after));
                delivered.entry(id).or_default().extend(items);
                checkpointed.entry(id).or_default().extend(blocks);
                chain.progress = after;
            }
        }
        // B8: no item twice, none skipped, in order; checkpoints ascend across
        // batches.
        for chain in &chains {
            prop_assert_eq!(
                delivered.remove(&chain.id).unwrap_or_default(),
                whole.remove(&chain.id).unwrap()
            );
            let blocks = checkpointed.remove(&chain.id).unwrap_or_default();
            prop_assert!(blocks.windows(2).all(|w| w[0] < w[1]));
            prop_assert_eq!(chain.progress, chain.case.buffer_block_number.max(chain.case.progress));
        }
    }
}

// --- Safe checkpoint tracking -------------------------------------------------

/// The reference: the last checkpoint at or below the safe block.
fn reference_safe(tracked: &[(i64, i64)], source: i64, depth: i64) -> Option<i64> {
    let safe_block = source - depth - 1;
    tracked
        .iter()
        .rev()
        .find(|(_, block)| *block <= safe_block)
        .map(|(id, _)| *id)
}

#[derive(Debug, Clone)]
enum Op {
    /// A write of checkpoints on the next `blocks` blocks (some skipped), at
    /// a head that moved by `head_step`.
    Write { blocks: Vec<i64>, head_step: i64 },
    /// A rollback to `back` blocks below the last checkpoint.
    Rollback { back: i64 },
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        3 => (prop::collection::btree_set(1i64..12, 0..5), 0i64..6).prop_map(|(blocks, head_step)| Op::Write {
            blocks: blocks.into_iter().collect(),
            head_step,
        }),
        1 => (0i64..8).prop_map(|back| Op::Rollback { back }),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(400))]

    // C1: through writes and rollbacks, with ids ascending and blocks
    // strictly ascending per chain, the tracking keeps exactly the reference's
    // checkpoints from the safe one on; `safe_checkpoint_id` is the last at or
    // below the safe block; a rollback keeps those at or below its target.
    #[test]
    fn safe_checkpoint_tracking_matches_the_reference(
        depth in 1i64..6,
        ops in prop::collection::vec(op(), 1..25),
    ) {
        let mut tracking = SafeCheckpointTracking::new(depth, true, vec![], vec![]).unwrap();
        // Everything written, by the reference's rule.
        let mut model: Vec<(i64, i64)> = Vec::new();
        let mut next_id = 1;
        let mut progress = 0i64;
        let mut head = 0i64;
        for op in ops {
            match op {
                Op::Write { blocks, head_step } => {
                    head += head_step;
                    let mut written = WrittenOnChain::default();
                    let mut appended = Vec::new();
                    for offset in blocks {
                        let block = progress + offset;
                        // Ids interleave with other chains' in a write.
                        next_id += 1 + offset % 2;
                        written.push(next_id, block);
                        appended.push((next_id, block));
                    }
                    if let Some((_, last)) = appended.last() {
                        progress = *last;
                    }
                    head = head.max(progress);
                    let safe = reference_safe(&model, head, depth).unwrap_or(0);
                    model.retain(|(id, _)| *id >= safe);
                    model.extend(appended);
                    tracking.update_on_write(head, &written);
                }
                Op::Rollback { back } => {
                    let target = progress - back;
                    model.retain(|(_, block)| *block <= target);
                    tracking.rollback(target);
                    progress = target;
                }
            }
            for source in head - 3..head + 8 {
                prop_assert_eq!(
                    tracking.safe_checkpoint_id(source),
                    reference_safe(&model, source, depth),
                    "source {}", source
                );
            }
        }
        // The kept blocks ascend.
        prop_assert!(model.windows(2).all(|w| w[0].1 < w[1].1 && w[0].0 < w[1].0));
    }
}
