//! What one batch holds: each chain's items, built in the order the batch
//! takes the chains, and a checkpoint per block they cover, as columns.
//! `Batch.make` as it was in ReScript.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::time::Instant;

use anyhow::Result;

use crate::chain_buffer::{ChainBuffer, HeldItems};
use crate::js_number::u64_to_js;

/// One checkpoint per block a chain's items cover, plus one per scanned
/// block between them while the chain can roll back, so a reorg finds the
/// hash of every block it could fork at. In the order the blocks' handlers
/// run: the write numbers them in this order.
#[derive(Default, Debug, PartialEq)]
pub(crate) struct Checkpoints {
    pub(crate) chain_ids: Vec<u64>,
    pub(crate) block_numbers: Vec<i64>,
    pub(crate) block_hashes: Vec<Option<String>>,
    /// The items each carries, which is what indexes the batch's items.
    pub(crate) items_count: Vec<u32>,
    /// The logs each carries: one log matched to several registrations is
    /// one event, however many items it made.
    pub(crate) events_processed: Vec<u32>,
}

impl Checkpoints {
    fn push(&mut self, chain_id: u64, block_number: i64, hash: Option<String>) {
        self.chain_ids.push(chain_id);
        self.block_numbers.push(block_number);
        self.block_hashes.push(hash);
        self.items_count.push(0);
        self.events_processed.push(0);
    }

    /// The block of the chain's first checkpoint carrying an item.
    pub(crate) fn first_item_block(&self, chain_id: u64) -> Option<i64> {
        (0..self.chain_ids.len())
            .find(|&index| self.chain_ids[index] == chain_id && self.items_count[index] > 0)
            .map(|index| self.block_numbers[index])
    }
}

/// The scanned block hashes still inside the reorg threshold, ascending,
/// taken when the batch begins: a merge meanwhile can't shift them.
pub(crate) struct ScannedHashes {
    /// The lowest block that can still reorg.
    pub(crate) from_block: i64,
    pub(crate) block_numbers: Vec<i64>,
    pub(crate) hashes: Vec<String>,
    /// Whether a scanned block with no items still gets a checkpoint: only
    /// on a chain that rolls back on a reorg.
    pub(crate) checkpoint_every_block: bool,
}

impl ScannedHashes {
    fn hash_of(&self, block_number: i64) -> Option<String> {
        self.block_numbers
            .binary_search(&block_number)
            .ok()
            .map(|index| self.hashes[index].clone())
    }

    /// The block a batch cut after `last_item_block` runs on to, where that
    /// block has no hash. Another chain's checkpoints can follow the batch, and
    /// a rollback of that chain takes this one back to the batch's end: with no
    /// hash there, a reorg of its own since the last one would pass unseen.
    fn next_hashed_block(&self, last_item_block: i64, batch_end: i64) -> Option<i64> {
        if !self.checkpoint_every_block || last_item_block < self.from_block {
            return None;
        }
        let index = self
            .block_numbers
            .partition_point(|block| *block < last_item_block);
        self.block_numbers
            .get(index)
            .copied()
            .filter(|next_hashed| *next_hashed > batch_end)
    }

    /// Adds a checkpoint for each scanned block in `(from_exclusive,
    /// to_exclusive)`.
    fn add_checkpoints(
        &self,
        checkpoints: &mut Checkpoints,
        chain_id: u64,
        from_exclusive: i64,
        to_exclusive: i64,
    ) {
        if !self.checkpoint_every_block {
            return;
        }
        let start = self
            .block_numbers
            .partition_point(|block| *block <= from_exclusive);
        for index in start..self.block_numbers.len() {
            let block_number = self.block_numbers[index];
            if block_number >= to_exclusive {
                break;
            }
            checkpoints.push(chain_id, block_number, Some(self.hashes[index].clone()));
        }
    }
}

/// A chain as the batch begins.
pub(crate) struct ChainBeforeBatch {
    pub(crate) chain_id: u64,
    pub(crate) buffer: ChainBuffer,
    /// The latest block whose items are all in the buffer.
    pub(crate) buffer_block_number: i64,
    /// How far the chain's next item sits along its range: lower goes first.
    pub(crate) progress_percentage: f64,
    /// The last block a batch has taken.
    pub(crate) progress_block_number: i64,
    pub(crate) scanned_hashes: ScannedHashes,
    pub(crate) source_block_number: i64,
    pub(crate) total_events_processed: f64,
    pub(crate) block_lag: i64,
    /// Whether the chain's writes keep history, as the batch begins: entering
    /// the reorg threshold after this batch leaves its decision as it was.
    pub(crate) should_save_history: bool,
    /// Items built ahead for this batch, taken when they answer its build.
    pub(crate) prebuilt: Option<Prebuilt>,
}

/// Items built ahead from `from_block` for `target_items`, reading no further
/// than `max_block`.
pub(crate) struct Prebuilt {
    pub(crate) from_block: i64,
    pub(crate) max_block: i64,
    pub(crate) target_items: u32,
    pub(crate) items: tokio::sync::oneshot::Receiver<Result<HeldItems>>,
}

/// Builds a prebuilt's items: what it is waiting on.
pub(crate) struct Prebuild {
    buffer: ChainBuffer,
    from_block: i64,
    max_block: i64,
    target_items: u32,
    items: tokio::sync::oneshot::Sender<Result<HeldItems>>,
}

impl Prebuild {
    /// The items to wait for, and the build that sends them.
    pub(crate) fn start(
        buffer: ChainBuffer,
        from_block: i64,
        max_block: i64,
        target_items: u32,
    ) -> (Prebuilt, Prebuild) {
        let (sender, receiver) = tokio::sync::oneshot::channel();
        (
            Prebuilt {
                from_block,
                max_block,
                target_items,
                items: receiver,
            },
            Prebuild {
                buffer,
                from_block,
                max_block,
                target_items,
                items: sender,
            },
        )
    }

    pub(crate) async fn run(self) {
        let built = self
            .buffer
            .build_handlers(self.from_block, self.max_block, self.target_items)
            .await;
        // The batch it was for may have gone without it.
        let _ = self.items.send(built);
    }
}

/// Where a batch leaves a chain it moved.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ChainAfterBatch {
    pub(crate) chain_id: u64,
    pub(crate) batch_size: u32,
    pub(crate) progress_block_number: i64,
    /// The time of `progress_block_number` itself, never of a lower block, so
    /// it measures how far behind chain time the progress is. None when the
    /// source returned no header for it: a backfill returns only blocks with
    /// items, and an SVM slot may have no block.
    pub(crate) progress_block_time: Option<i64>,
    pub(crate) source_block_number: i64,
    pub(crate) total_events_processed: f64,
    pub(crate) is_progress_at_head_when_batch_created: bool,
}

pub(crate) struct ChainItems {
    pub(crate) chain_id: u64,
    pub(crate) items: HeldItems,
    /// Seconds spent building them.
    pub(crate) parse_seconds: f64,
}

pub(crate) struct Batch {
    pub(crate) total_batch_size: u32,
    /// In the order the batch took the chains.
    pub(crate) chains: Vec<ChainItems>,
    pub(crate) progressed_chains: Vec<ChainAfterBatch>,
    pub(crate) checkpoints: Checkpoints,
    /// Every chain's id with whether its writes keep history, by chain id.
    pub(crate) history: Vec<(u64, bool)>,
}

impl Batch {
    pub(crate) fn progressed(&self, chain_id: u64) -> Option<&ChainAfterBatch> {
        self.progressed_chains
            .iter()
            .find(|chain| chain.chain_id == chain_id)
    }

    /// The block of the chain's last item a handler of an event or a
    /// transaction runs on, for the latency metric.
    pub(crate) fn last_item_block(&self, chain_id: u64) -> Option<i64> {
        self.chains
            .iter()
            .filter(|chain| chain.chain_id == chain_id)
            .flat_map(|chain| chain.items.meta.iter().rev())
            .find(|meta| !meta.is_block)
            .map(|meta| u64_to_js(meta.block_number))
    }
}

/// What a batch's chain order reads of a chain.
pub(crate) struct ChainOrderInput<'a> {
    pub(crate) buffer: &'a ChainBuffer,
    /// The latest block whose items are all in the buffer.
    pub(crate) buffer_block_number: i64,
    /// How far the chain's next item sits along its range: lower goes first.
    pub(crate) progress_percentage: f64,
    /// The last block a batch has taken.
    pub(crate) progress_block_number: i64,
}

impl ChainBeforeBatch {
    fn order_input(&self) -> ChainOrderInput<'_> {
        ChainOrderInput {
            buffer: &self.buffer,
            buffer_block_number: self.buffer_block_number,
            progress_percentage: self.progress_percentage,
            progress_block_number: self.progress_block_number,
        }
    }
}

/// Whether the chain's next `target_items` rows all sit in its ready range.
fn has_full_batch(chain: &ChainOrderInput, target_items: u32) -> bool {
    chain
        .buffer
        .get_block_number_of_row_at(
            chain.progress_block_number + 1,
            target_items.saturating_sub(1),
        )
        .is_some_and(|block| block <= chain.buffer_block_number)
}

/// Orders a batch's chains: those with a full batch ready first, then the
/// furthest behind. Returns indexes into `chains`.
pub(crate) fn sort_for_batch(chains: &[ChainOrderInput], target_items: u32) -> Vec<usize> {
    let keys: Vec<(bool, f64)> = chains
        .iter()
        .map(|chain| {
            (
                has_full_batch(chain, target_items),
                chain.progress_percentage,
            )
        })
        .collect();
    let mut order: Vec<usize> = (0..chains.len()).collect();
    order.sort_by(|&a, &b| {
        let ((a_full, a_progress), (b_full, b_progress)) = (keys[a], keys[b]);
        b_full.cmp(&a_full).then(
            a_progress
                .partial_cmp(&b_progress)
                .unwrap_or(Ordering::Equal),
        )
    });
    order
}

async fn build_items(chain: &mut ChainBeforeBatch, target_items: u32) -> Result<HeldItems> {
    let from_block = chain.progress_block_number + 1;
    let max_block = chain.buffer_block_number;
    if let Some(prebuilt) = chain.prebuilt.take()
        && prebuilt.from_block == from_block
        && prebuilt.max_block <= max_block
        && prebuilt.target_items == target_items
        && let Ok(built) = prebuilt.items.await
    {
        return built;
    }
    chain
        .buffer
        .build_handlers(from_block, max_block, target_items)
        .await
}

/// Builds a batch from `chains`, by chain id. Within a chain, checkpoints
/// ascend with block order.
pub(crate) async fn make(
    mut chains: Vec<ChainBeforeBatch>,
    target_items: u32,
    is_realtime: bool,
) -> Result<Batch> {
    let order = sort_for_batch(
        &chains
            .iter()
            .map(ChainBeforeBatch::order_input)
            .collect::<Vec<_>>(),
        target_items,
    );
    let mut total_batch_size: u32 = 0;
    let mut checkpoints = Checkpoints::default();
    let mut built_chains = Vec::new();
    let mut progress_after: HashMap<u64, (i64, u32, u32)> = HashMap::new();

    // Chain by chain, each built for what is left of the target, so the
    // loaders see as many items of one chain together as possible.
    for index in order {
        if total_batch_size >= target_items {
            break;
        }
        let chain = &mut chains[index];
        let chain_id = chain.chain_id;
        let from_block = chain.progress_block_number + 1;
        let max_block = chain.buffer_block_number;

        let (items, progress_block_number) = if max_block < from_block {
            (None, chain.progress_block_number)
        } else if chain
            .buffer
            .count_items_in_block_range(from_block, max_block)
            == 0
        {
            // Nothing to build: the whole ready range is processed as it is.
            (None, max_block)
        } else {
            let started = Instant::now();
            let mut items = build_items(chain, target_items - total_batch_size).await?;
            let mut last_block = items.last_block().unwrap_or(max_block);
            let next_hashed_block = items.meta.last().and_then(|last_item| {
                chain
                    .scanned_hashes
                    .next_hashed_block(u64_to_js(last_item.block_number), last_block)
            });
            if let Some(next_hashed_block) = next_hashed_block.filter(|block| *block <= max_block) {
                items = chain
                    .buffer
                    .build_handlers(from_block, next_hashed_block, u32::MAX)
                    .await?;
                last_block = next_hashed_block;
            }
            (Some((items, started.elapsed().as_secs_f64())), last_block)
        };

        let mut previous_block = chain.progress_block_number;
        let mut batch_size = 0;
        let mut events_processed = 0;
        if let Some((items, parse_seconds)) = items {
            let mut previous_log = None;
            for meta in &items.meta {
                let block_number = u64_to_js(meta.block_number);
                // Items are built in order, so a log's items are consecutive:
                // the first of them is the only one that counts as an event.
                let is_new_event = match (previous_log, &meta.log) {
                    (Some(previous), Some(log)) => {
                        previous_block != block_number || !log.is_same_log(previous)
                    }
                    _ => true,
                };
                if is_new_event {
                    events_processed += 1;
                }
                if block_number != previous_block {
                    chain.scanned_hashes.add_checkpoints(
                        &mut checkpoints,
                        chain_id,
                        previous_block,
                        block_number,
                    );
                    let hash = chain.scanned_hashes.hash_of(block_number);
                    checkpoints.push(chain_id, block_number, hash);
                    previous_block = block_number;
                }
                let last = checkpoints.chain_ids.len() - 1;
                checkpoints.items_count[last] += 1;
                if is_new_event {
                    checkpoints.events_processed[last] += 1;
                }
                previous_log = meta.log.as_ref();
            }
            batch_size = u32::try_from(items.meta.len()).unwrap_or(u32::MAX);
            total_batch_size = total_batch_size.saturating_add(batch_size);
            if batch_size > 0 {
                built_chains.push(ChainItems {
                    chain_id,
                    items,
                    parse_seconds,
                });
            }
        }

        chain.scanned_hashes.add_checkpoints(
            &mut checkpoints,
            chain_id,
            previous_block,
            progress_block_number + 1,
        );
        progress_after.insert(
            chain_id,
            (progress_block_number, batch_size, events_processed),
        );
    }

    // A chain progresses whenever its progress block moves, which a batch
    // with no items of the chain does at the head too: a batch always takes
    // whole blocks.
    let mut progressed_chains: Vec<ChainAfterBatch> = chains
        .iter()
        .filter_map(|chain| {
            let &(progress_block_number, batch_size, events_processed) =
                progress_after.get(&chain.chain_id)?;
            (chain.progress_block_number < progress_block_number).then(|| ChainAfterBatch {
                chain_id: chain.chain_id,
                batch_size,
                progress_block_number,
                // A slot with no block counts as skipped only where the query
                // covered every slot of its range, as one at the head does.
                progress_block_time: chain
                    .buffer
                    .get_block_timestamp(progress_block_number, is_realtime),
                source_block_number: chain.source_block_number,
                total_events_processed: chain.total_events_processed + f64::from(events_processed),
                is_progress_at_head_when_batch_created: progress_block_number
                    >= chain.source_block_number - chain.block_lag,
            })
        })
        .collect();
    progressed_chains.sort_by_key(|chain| chain.chain_id);
    let mut history: Vec<(u64, bool)> = chains
        .iter()
        .map(|chain| (chain.chain_id, chain.should_save_history))
        .collect();
    history.sort_by_key(|&(chain_id, _)| chain_id);

    Ok(Batch {
        total_batch_size,
        chains: built_chains,
        progressed_chains,
        checkpoints,
        history,
    })
}

#[cfg(test)]
mod tests {
    use super::ScannedHashes;

    // The head at 300 with 199 blocks that can reorg, scanned at 110 and 140.
    #[test]
    fn a_batch_runs_on_only_from_a_block_without_a_hash_that_can_still_reorg() {
        let next_hashed_block = |checkpoint_every_block, last_item_block, batch_end| {
            ScannedHashes {
                from_block: 101,
                block_numbers: vec![110, 140],
                hashes: vec!["0x110".to_string(), "0x140".to_string()],
                checkpoint_every_block,
            }
            .next_hashed_block(last_item_block, batch_end)
        };
        assert_eq!(
            [
                next_hashed_block(true, 130, 130),
                // The batch ends on a block with a hash, or past one.
                next_hashed_block(true, 110, 120),
                next_hashed_block(true, 130, 145),
                // Nothing above has a hash.
                next_hashed_block(true, 145, 145),
                // Block 90 can't reorg any more.
                next_hashed_block(true, 90, 90),
                // The chain never rolls back.
                next_hashed_block(false, 130, 130),
            ],
            [Some(140), None, None, None, None, None]
        );
    }
}
