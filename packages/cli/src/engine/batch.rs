//! What one batch holds: each chain's items, built in the order the batch
//! takes the chains, and a checkpoint per block they cover, as columns.
//! `Batch.make` as it was in ReScript.

use std::cmp::Ordering;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

use anyhow::Result;
use tokio::sync::oneshot;

use crate::chain_buffer::{ChainBuffer, HeldItems};
use crate::js_number::{count_to_js, u64_to_js};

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
    /// Items built ahead for this batch and those after it. The batch takes them
    /// if building them now would give the same.
    pub(crate) prebuilt: VecDeque<Prebuilt>,
}

/// Items built ahead from `from_block` for `target_items`, reading no further
/// than `max_block`.
pub(crate) struct Prebuilt {
    pub(crate) chunk: u32,
    from_block: i64,
    max_block: i64,
    target_items: u32,
    built: Arc<OnceLock<BuiltAhead>>,
    items: oneshot::Receiver<Result<BatchItems>>,
}

/// What is known of items built ahead before a batch takes them.
#[derive(Clone, Copy)]
pub(crate) struct BuiltAhead {
    /// The last block they cover whole.
    pub(crate) last_block: i64,
    pub(crate) count: u32,
}

/// What it takes to build the items of a `Prebuilt`.
pub(crate) struct Prebuild {
    pub(crate) chunk: u32,
    /// The chunk of the chain it comes after.
    pub(crate) follows: Option<u32>,
    pub(crate) chain_id: u64,
    pub(crate) buffer: ChainBuffer,
    pub(crate) from_block: i64,
    pub(crate) max_block: i64,
    pub(crate) target_items: u32,
}

/// A `Prebuild` with where to send what it builds.
pub(crate) struct Prebuilding {
    prebuild: Prebuild,
    built: Arc<OnceLock<BuiltAhead>>,
    items: oneshot::Sender<Result<BatchItems>>,
}

/// A chain's items. JavaScript has them already if they have the number of a
/// chunk.
pub(crate) struct BatchItems {
    pub(crate) items: HeldItems,
    pub(crate) chunk: Option<u32>,
}

impl Prebuilt {
    /// Whether a batch of up to `target_items` from `from_block` on, with the
    /// blocks up to `max_block` ready, can take the items.
    fn fits(&self, from_block: i64, max_block: i64, target_items: u32) -> bool {
        self.from_block == from_block
            && self.max_block <= max_block
            && self.target_items == target_items
    }

    /// Whether building the items now would give the same ones.
    pub(crate) fn is_up_to_date(&self, chain: &ChainOrderInput, target_items: u32) -> bool {
        let from_block = chain.progress_block_number + 1;
        self.fits(from_block, chain.buffer_block_number, target_items)
            && (self.max_block == chain.buffer_block_number
                || chain
                    .buffer
                    .count_items_in_block_range(from_block, self.max_block)
                    >= target_items)
    }

    /// Whether the items start where the chain got to.
    pub(crate) fn starts_after(&self, progress_block_number: i64) -> bool {
        self.from_block == progress_block_number + 1
    }

    /// None until they are built.
    pub(crate) fn built(&self) -> Option<BuiltAhead> {
        self.built.get().copied()
    }
}

impl Prebuild {
    /// The items to wait for, and the build that sends them.
    pub(crate) fn start(self) -> (Prebuilt, Prebuilding) {
        let (items_sender, items) = oneshot::channel();
        let built = Arc::new(OnceLock::new());
        (
            Prebuilt {
                chunk: self.chunk,
                from_block: self.from_block,
                max_block: self.max_block,
                target_items: self.target_items,
                built: built.clone(),
                items,
            },
            Prebuilding {
                prebuild: self,
                built,
                items: items_sender,
            },
        )
    }
}

impl Prebuilding {
    /// Builds the items and hands them to whom waits for them, `hand_over`
    /// first: whether it gave them to JavaScript.
    pub(crate) async fn run(self, hand_over: impl FnOnce(&Prebuild, &mut HeldItems) -> bool) {
        let Prebuilding {
            prebuild,
            built,
            items: answer,
        } = self;
        let items = prebuild
            .buffer
            .build_handlers(
                prebuild.from_block,
                prebuild.max_block,
                prebuild.target_items,
            )
            .await;
        // The batch it was for may have gone without it.
        if answer.is_closed() {
            return;
        }
        let _ = answer.send(items.map(|mut items| {
            let _ = built.set(BuiltAhead {
                last_block: items.last_block.unwrap_or(prebuild.max_block),
                count: count_to_js(items.meta.len()),
            });
            BatchItems {
                chunk: hand_over(&prebuild, &mut items).then_some(prebuild.chunk),
                items,
            }
        }));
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
    /// Set when JavaScript has the items already, as this chunk.
    pub(crate) chunk: Option<u32>,
    /// Seconds spent building them.
    pub(crate) parse_seconds: f64,
}

pub(crate) struct Batch {
    pub(crate) total_batch_size: u32,
    /// In the order the batch took the chains.
    pub(crate) chains: Vec<ChainItems>,
    pub(crate) progressed_chains: Vec<ChainAfterBatch>,
    pub(crate) checkpoints: Checkpoints,
    /// Built ahead for the batches after it, by chain id.
    pub(crate) unused_prebuilt: Vec<(u64, VecDeque<Prebuilt>)>,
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
pub(crate) fn has_full_batch(chain: &ChainOrderInput, target_items: u32) -> bool {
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

async fn build_items(chain: &mut ChainBeforeBatch, target_items: u32) -> Result<BatchItems> {
    let from_block = chain.progress_block_number + 1;
    let max_block = chain.buffer_block_number;
    if let Some(prebuilt) = chain.prebuilt.pop_front() {
        if prebuilt.fits(from_block, max_block, target_items)
            && let Ok(built) = prebuilt.items.await
        {
            return built;
        }
        // The items after them start where these would have ended, so they are of no use either.
        chain.prebuilt.clear();
    }
    let items = chain
        .buffer
        .build_handlers(from_block, max_block, target_items)
        .await?;
    Ok(BatchItems { items, chunk: None })
}

/// Builds a batch from `chains`, by chain id. Within a chain, checkpoints
/// ascend with block order.
pub(crate) async fn make(
    mut chains: Vec<ChainBeforeBatch>,
    target_items: u32,
    is_realtime: bool,
) -> Result<Batch> {
    let mut order = sort_for_batch(
        &chains
            .iter()
            .map(ChainBeforeBatch::order_input)
            .collect::<Vec<_>>(),
        target_items,
    );
    // Items built ahead come in the order they were built. JavaScript runs them ahead in that
    // order, and would have to run them all over again in any other.
    order.sort_by_key(|&index| {
        let next = chains[index].prebuilt.front();
        next.map_or(u32::MAX, |prebuilt| prebuilt.chunk)
    });
    let mut total_batch_size: u32 = 0;
    let mut checkpoints = Checkpoints::default();
    let mut built_chains = Vec::new();
    let mut progress_after: HashMap<u64, (i64, u32, u32)> = HashMap::new();

    // Chain by chain, each built for what is left of the target, so the
    // handlers see as many items of one chain together as possible.
    for index in order {
        if total_batch_size >= target_items {
            break;
        }
        let chain = &mut chains[index];
        // Items built ahead make up a batch of their own.
        if total_batch_size > 0 && !chain.prebuilt.is_empty() {
            break;
        }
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
            let built = build_items(chain, target_items - total_batch_size).await?;
            let last_block = built.items.last_block.unwrap_or(max_block);
            let parse_seconds = started.elapsed().as_secs_f64();
            (Some((built, parse_seconds)), last_block)
        };

        let mut previous_block = chain.progress_block_number;
        let mut batch_size = 0;
        let mut events_processed = 0;
        if let Some((BatchItems { items, chunk }, parse_seconds)) = items {
            let mut previous_event = None;
            for meta in &items.meta {
                let block_number = u64_to_js(meta.block_number);
                // Items are built in order, so a log's items are consecutive:
                // the first of them is the only one that counts as an event.
                let is_new_event = match (previous_event, &meta.event) {
                    (Some(previous), Some(event)) => {
                        previous_block != block_number || event != previous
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
                previous_event = meta.event.as_ref();
            }
            batch_size = u32::try_from(items.meta.len()).unwrap_or(u32::MAX);
            total_batch_size = total_batch_size.saturating_add(batch_size);
            if batch_size > 0 {
                built_chains.push(ChainItems {
                    chain_id,
                    items,
                    chunk,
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
        unused_prebuilt: chains
            .iter_mut()
            .map(|chain| (chain.chain_id, std::mem::take(&mut chain.prebuilt)))
            .collect(),
        progressed_chains,
        checkpoints,
        history,
    })
}
