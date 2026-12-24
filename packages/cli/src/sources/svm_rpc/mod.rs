//! Solana JSON-RPC, the fallback to HyperSync: a `getBlock` for every slot of
//! a range.
//!
//! A slot can hold no block, and a provider answers for one it lacks the way
//! it answers for one the chain skipped. So a slot counts as skipped only once
//! a later block names a parent before it: what a page covers is always a run
//! of blocks each linked to the last.

use std::collections::HashMap;
use std::sync::Arc;

use anyhow::Context;
use futures_util::StreamExt;
use futures_util::stream::FuturesOrdered;
use hypersync_client_solana::simple_types as simple;
use serde_json::json;

mod block;
mod shared_blocks;
#[cfg(test)]
mod source_tests;

use crate::chain_buffer::page::{Page, PageData};
use crate::chain_buffer::tables::svm::{SvmBlockField, push_block};
use crate::chain_buffer::{ChainBuffer, Ecosystem, Shared, SvmRegistrations};
use crate::clock::Clock;
use crate::sources::failure::{ClientError, SourceFailure, backoff, block_u32};
use crate::sources::json_rpc::{AnswerSize, JsonRpcClient, MAX_CONCURRENT_REQUESTS, RpcError};
use crate::sources::request_pacer::RequestPacer;
use crate::sources::request_stats::RequestStat;
use crate::sources::svm_page::{ItemsQuery, ItemsResponse, add_parent_links, build_page};
use block::{BlockRows, TransactionQuery};
use shared_blocks::{Detail, SharedBlocks};

const REQUEST_TIMEOUT_MILLIS: u64 = 20_000;
const MAX_SLOTS_PER_PAGE: u64 = 100;
/// How far behind the others a server may be and still answer: a node calls
/// itself unhealthy past it.
const MAX_SLOTS_BEHIND_HEAD: u64 = 128;

/// The newest transaction format `block` reads.
const MAX_TRANSACTION_VERSION: u8 = 1;

/// The error codes of a slot the provider has no block for, whether the chain
/// skipped it, the provider is missing it or hasn't reached it.
/// https://github.com/anza-xyz/agave/blob/master/rpc-client-api/src/custom_error.rs
const NO_BLOCK_CODES: [i64; 4] = [
    -32004, // BLOCK_NOT_AVAILABLE
    -32007, // SLOT_SKIPPED
    -32009, // LONG_TERM_STORAGE_SLOT_SKIPPED
    -32014, // BLOCK_STATUS_NOT_AVAILABLE_YET
];
const BLOCK_CLEANED_UP: i64 = -32001;
const TRANSACTION_HISTORY_NOT_AVAILABLE: i64 = -32011;
const UNSUPPORTED_TRANSACTION_VERSION: i64 = -32015;
const METHOD_NOT_FOUND: i64 = -32601;

/// What a refused request about the block of `slot` means for the caller.
fn request_failure(method: &str, slot: u64, error: &RpcError) -> SourceFailure {
    match error {
        RpcError::JsonRpc {
            code: BLOCK_CLEANED_UP,
            message,
        } => SourceFailure::WrongSourceForQuery {
            message: format!(
                "The RPC provider no longer has the block of slot {slot}: {message}. Use an RPC \
                 with the chain's full history to index old slots"
            ),
        },
        RpcError::JsonRpc {
            code: UNSUPPORTED_TRANSACTION_VERSION,
            ..
        } => SourceFailure::WrongSourceForQuery {
            message: format!(
                "The block of slot {slot} has a transaction of a version newer than \
                 {MAX_TRANSACTION_VERSION}, the last one the RPC source reads. Update envio to \
                 index it from the RPC"
            ),
        },
        RpcError::JsonRpc {
            code: TRANSACTION_HISTORY_NOT_AVAILABLE | METHOD_NOT_FOUND,
            message,
        } => SourceFailure::Unusable {
            message: format!(
                "The RPC provider doesn't serve {method}: {message}. Use an RPC that does"
            ),
            block_number: Some(block_u32(slot)),
        },
        RpcError::RateLimited {
            retry_after_millis, ..
        } => SourceFailure::Backoff {
            message: format!("{method} of slot {slot} was {error}"),
            backoff_millis: retry_after_millis.map(block_u32),
            cause: None,
        },
        RpcError::JsonRpc { .. }
        | RpcError::Timeout(_)
        | RpcError::MalformedResponse(_)
        | RpcError::Other(_) => backoff(format!("{method} of slot {slot} failed: {error}")),
    }
}

/// The blocks of a range from its first slot on, each linked to the last.
struct LinkedBlocks {
    from_slot: u64,
    head: u64,
    blocks: Vec<Arc<BlockRows>>,
    /// Exclusive. Every slot before it has its block here or was skipped.
    read_until: u64,
    /// The block after the range, when it is what shows that the chain skipped
    /// the last slots.
    block_after: Option<Arc<BlockRows>>,
}

impl LinkedBlocks {
    fn new(from_slot: u64, head: u64) -> Self {
        LinkedBlocks {
            from_slot,
            head,
            blocks: Vec::new(),
            read_until: from_slot,
            block_after: None,
        }
    }

    /// Whether `next` was built on the last block, or on one before the range,
    /// so the chain skipped every slot between the two.
    fn check_link(&mut self, next: &BlockRows) -> Result<(), SourceFailure> {
        let is_missing_parent = match self.blocks.last() {
            Some(last) if last.slot == next.parent_slot && last.hash == next.parent_hash => {
                return Ok(());
            }
            Some(last) => last.slot < next.parent_slot,
            // The first block of the chain names itself as its parent.
            None if next.parent_slot < self.from_slot || next.slot == 0 => return Ok(()),
            None => true,
        };
        if is_missing_parent {
            let slot = next.parent_slot;
            return Err(if slot + MAX_SLOTS_BEHIND_HEAD < self.head {
                SourceFailure::WrongSourceForQuery {
                    message: format!(
                        "The RPC provider has no block of slot {slot}, though a later one is \
                         built on it. Use an RPC with the chain's full history"
                    ),
                }
            } else {
                // The server that answered for it hasn't got it yet.
                SourceFailure::BehindHead {
                    block_number: block_u32(slot),
                }
            });
        }
        // The last block may be the one the chain left.
        self.blocks.pop();
        self.read_until = self
            .blocks
            .last()
            .map_or(self.from_slot, |block| block.slot + 1);
        Err(backoff(format!(
            "The RPC provider answered with blocks of two forks: the block of slot {} isn't \
             built on the one before it",
            next.slot
        )))
    }
}

pub(crate) struct SvmRpcClient {
    rpc: Arc<JsonRpcClient>,
    blocks: SharedBlocks,
    chain: Arc<Shared>,
    svm: Arc<SvmRegistrations>,
}

impl SvmRpcClient {
    pub(crate) fn new(
        url: String,
        headers: Option<HashMap<String, String>>,
        buffer: &ChainBuffer,
        clock: Arc<dyn Clock>,
    ) -> anyhow::Result<Self> {
        let chain = buffer.shared();
        let svm = chain.svm()?;
        let rpc = Arc::new(JsonRpcClient::new(
            url,
            REQUEST_TIMEOUT_MILLIS,
            RequestPacer::adaptive(MAX_CONCURRENT_REQUESTS, clock.clone()),
            headers,
        )?);
        let whole_chain = svm.selection.build(&svm.selection.registration_indexes())?;
        Ok(SvmRpcClient {
            blocks: SharedBlocks::new(rpc.clone(), clock, TransactionQuery::new(whole_chain)),
            rpc,
            chain,
            svm,
        })
    }

    /// The blocks read so far may be of a fork the chain left.
    pub(crate) fn on_reorg(&self) {
        self.blocks.clear();
    }

    pub(crate) async fn get_height(&self) -> (Result<u64, ClientError>, Vec<RequestStat>) {
        let height = self
            .rpc
            .request(
                "getSlot",
                json!([{ "commitment": "confirmed" }]),
                AnswerSize::OneItem,
            )
            .await
            .map_err(|error| ClientError::Other(anyhow::anyhow!("{error}")));
        (height, self.rpc.take_stats())
    }

    /// Reads on up to `to_slot`. What came before a failure stays in `linked`.
    async fn read_range(
        &self,
        linked: &mut LinkedBlocks,
        to_slot: u64,
        detail: Detail,
    ) -> Result<(), SourceFailure> {
        let mut reads: FuturesOrdered<_> = (linked.read_until..=to_slot)
            .map(|slot| self.blocks.read(slot, detail))
            .collect();
        while let Some(read) = reads.next().await {
            if let Some(block) = read? {
                self.check_link_or_forget_blocks(linked, &block)?;
                linked.read_until = block.slot + 1;
                linked.blocks.push(block);
            }
        }
        if linked.read_until <= to_slot {
            self.check_skipped_to(linked, to_slot).await?;
            linked.read_until = to_slot + 1;
        }
        Ok(())
    }

    /// Blocks that don't link are read again, not taken from the ones kept.
    fn check_link_or_forget_blocks(
        &self,
        linked: &mut LinkedBlocks,
        next: &BlockRows,
    ) -> Result<(), SourceFailure> {
        linked.check_link(next).inspect_err(|_| self.blocks.clear())
    }

    /// Whether the chain skipped every slot from the last block up to
    /// `to_slot`, which the next block it produced shows.
    async fn check_skipped_to(
        &self,
        linked: &mut LinkedBlocks,
        to_slot: u64,
    ) -> Result<(), SourceFailure> {
        let method = "getBlocksWithLimit";
        let after: Vec<u64> = self
            .rpc
            .request(
                method,
                json!([to_slot + 1, 1, { "commitment": "confirmed" }]),
                AnswerSize::OneItem,
            )
            .await
            .map_err(|error| request_failure(method, to_slot + 1, &error))?;
        if let Some(&slot) = after.first()
            && let Some(next) = self.blocks.read(slot, Detail::Header).await?
        {
            self.check_link_or_forget_blocks(linked, &next)?;
            linked.block_after = Some(next);
            return Ok(());
        }
        Err(SourceFailure::BehindHead {
            block_number: block_u32(linked.read_until),
        })
    }

    /// The hashes of the blocks spanning `block_numbers`, with the slots
    /// between them the chain skipped.
    async fn read_block_hashes(&self, block_numbers: &[u32]) -> Result<Page, SourceFailure> {
        let mut page = PageData::new(Ecosystem::Svm);
        if let (Some(&from), Some(&to)) = (block_numbers.iter().min(), block_numbers.iter().max()) {
            let mut linked = LinkedBlocks::new(u64::from(from), u64::from(to));
            self.read_range(&mut linked, u64::from(to), Detail::Header)
                .await?;
            let mut rows = page.blocks.builder();
            for block in &linked.blocks {
                push_block(&mut rows, &block.block, None)
                    .map_err(|error| backoff(format!("{error:#}")))?;
            }
            page.add_blocks(rows.finish());
            page.add_covered(linked.from_slot, linked.read_until);
        }
        Ok(Page::from_data(page))
    }

    pub(crate) async fn get_block_hashes(
        &self,
        block_numbers: &[u32],
    ) -> (Result<Page, SourceFailure>, Vec<RequestStat>) {
        let page = self.read_block_hashes(block_numbers).await;
        (page, self.rpc.take_stats())
    }

    async fn read_items(
        &self,
        params: ItemsQuery,
        known_height: u64,
    ) -> anyhow::Result<Result<(ItemsResponse, Page), SourceFailure>> {
        let built = self
            .svm
            .selection
            .build(&params.on_event_registration_indexes)?;
        let known_height_limit = i64::try_from(known_height).context("known_height overflow")?;
        let block_query = self.chain.schedule.plan(
            &params.on_block_registration_indexes,
            params.from_slot,
            // A request per slot needs an end, and none is past the head.
            Some(
                params
                    .to_slot
                    .map_or(known_height_limit, |to_slot| {
                        to_slot.min(known_height_limit)
                    })
                    .max(params.from_slot),
            ),
            params.on_event_registration_indexes.is_empty(),
            params.reorgable_from,
            |_, _| false,
        )?;
        let answer = |next_slot: u64, page: PageData| {
            anyhow::Ok((
                ItemsResponse {
                    next_slot: i64::try_from(next_slot).context("next_slot overflow")?,
                },
                Page::from_data(page),
            ))
        };
        if let Some(next_slot) = block_query.unread_until() {
            return answer(next_slot, PageData::new(Ecosystem::Svm)).map(Ok);
        }
        let mask = block_query.selection.mask();
        let counts_transactions = mask & SvmBlockField::TRANSACTION_COUNTS_MASK != 0;
        let detail = if counts_transactions || !built.instruction_selections.is_empty() {
            Detail::Transactions
        } else {
            Detail::Header
        };
        let from_slot = block_query.from_block;
        // Handlers wait for whole pages, so a provider that takes few requests
        // at once gets short ones.
        let slots = MAX_SLOTS_PER_PAGE.min(2 * self.rpc.window() as u64);
        let page_end = from_slot + slots - 1;
        let to_slot = block_query
            .to_block
            .map_or(page_end, |to_slot| to_slot.min(page_end));

        let mut linked = LinkedBlocks::new(from_slot, known_height);
        if let Err(failure) = self.read_range(&mut linked, to_slot, detail).await
            && linked.read_until == from_slot
        {
            return Ok(Err(failure));
        }
        let counts = counts_transactions.then(|| {
            linked
                .blocks
                .iter()
                .map(|block| (block.slot, block.counts))
                .collect()
        });
        let include_all_blocks = block_query.include_all_blocks();
        let mut response = simple::SolanaResponse::default();
        for block in linked.blocks {
            let calls = response.instruction_calls.len();
            // The block was read for every registration of the chain.
            response.instruction_calls.extend(
                block
                    .instruction_calls
                    .iter()
                    .filter(|selected| {
                        selected
                            .registrations
                            .iter()
                            .any(|index| params.on_event_registration_indexes.contains(index))
                    })
                    .map(|selected| selected.call.clone()),
            );
            let has_calls = response.instruction_calls.len() > calls;
            if include_all_blocks || has_calls {
                response.blocks.push(block.block.clone());
            }
            if has_calls {
                if !built.transaction_columns.is_empty() {
                    response.transactions.extend_from_slice(&block.transactions);
                }
                if !built.log_columns.is_empty() {
                    response.logs.extend_from_slice(&block.logs);
                }
                if !built.account_activity_columns.is_empty() {
                    response
                        .account_activity
                        .extend_from_slice(&block.account_activity);
                }
            }
        }
        // Kept with the page, so a fork that gave one of the last slots a block
        // shows as another hash here.
        if block_query.read_every_block
            && let Some(next) = &linked.block_after
        {
            response.blocks.push(next.block.clone());
        }
        let handler_slots = block_query
            .selection
            .blocks_run_on(from_slot..linked.read_until);
        let mut page = tokio::task::block_in_place(|| {
            build_page(
                &mut response,
                &built,
                &self.svm.matcher,
                &handler_slots,
                counts.as_ref(),
            )
        })?;
        if block_query.read_every_block {
            add_parent_links(&mut page, &response.blocks)?;
        }
        answer(block_query.fetched_until(linked.read_until), page).map(Ok)
    }

    /// The outer error is a bug, which stops the indexer.
    pub(crate) async fn get_items(
        &self,
        params: ItemsQuery,
        known_height: u64,
    ) -> anyhow::Result<(
        Result<(ItemsResponse, Page), SourceFailure>,
        Vec<RequestStat>,
    )> {
        let answer = self.read_items(params, known_height).await?;
        Ok((answer, self.rpc.take_stats()))
    }
}
