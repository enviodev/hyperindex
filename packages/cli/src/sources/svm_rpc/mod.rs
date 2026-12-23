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
use futures_util::stream::{self, FuturesOrdered};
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
use crate::sources::failure::{ClientError, SourceFailure, block_u32};
use crate::sources::json_rpc::{JsonRpcClient, RpcError};
use crate::sources::request_pacer::RequestPacer;
use crate::sources::request_stats::RequestStat;
use crate::sources::svm_page::{ItemsQuery, ItemsResponse, build_page};
use block::{BlockRows, TransactionQuery, selects};
use shared_blocks::{Detail, SharedBlocks};

pub(crate) struct SvmRpcClientConfig {
    pub url: String,
    pub headers: Option<HashMap<String, String>>,
}

/// How many requests a provider that keeps up may have at once.
const MAX_CONCURRENT_REQUESTS: usize = 100;
/// How many header reads may be out for one page at once, each a fraction of
/// what a block takes.
const CONCURRENT_HEADER_READS: usize = 10;
const REQUEST_TIMEOUT_MILLIS: u64 = 20_000;
const MAX_SLOTS_PER_PAGE: u64 = 100;
/// How long a page goes on asking for further blocks. Handlers wait for whole
/// pages, and a slow provider takes a minute over one of the most slots.
const PAGE_MILLIS: f64 = 3_000.;

/// How far past a range to look for the block that shows its last slots were
/// skipped. A cluster restart skips hundreds.
const MAX_SKIPPED_SLOTS: u64 = 1_000;
/// How far past the known height that search goes: a leader skips the slots of
/// its turn together.
const SLOTS_PER_LEADER_TURN: u64 = 4;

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

/// Why a range ends before its last slot.
enum ReadError {
    Request {
        slot: u64,
        error: RpcError,
    },
    Undecodable {
        slot: u64,
        error: anyhow::Error,
    },
    /// A block names a parent the provider answered it has no block for.
    MissingParent {
        slot: u64,
        parent_slot: u64,
    },
    /// Two blocks came from different forks.
    Unlinked {
        slot: u64,
    },
    /// No block after `slot` shows whether it was skipped.
    NotReached {
        slot: u64,
    },
}

impl ReadError {
    fn to_failure(&self) -> SourceFailure {
        let backoff = |message: String, backoff_millis: Option<u64>| SourceFailure::Backoff {
            message,
            backoff_millis: backoff_millis.map(|millis| u32::try_from(millis).unwrap_or(u32::MAX)),
            cause: None,
        };
        match self {
            ReadError::Request {
                slot,
                error: RpcError::JsonRpc { code, message },
            } => match *code {
                BLOCK_CLEANED_UP => SourceFailure::WrongSourceForQuery {
                    message: format!(
                        "The RPC provider no longer has the block of slot {slot}: {message}. Use \
                         an RPC with the chain's full history to index old slots"
                    ),
                },
                UNSUPPORTED_TRANSACTION_VERSION => SourceFailure::WrongSourceForQuery {
                    message: format!(
                        "The block of slot {slot} has a transaction of a version newer than \
                         {MAX_TRANSACTION_VERSION}, the last one the RPC source reads. Update \
                         envio to index it from the RPC"
                    ),
                },
                TRANSACTION_HISTORY_NOT_AVAILABLE | METHOD_NOT_FOUND => SourceFailure::Unusable {
                    message: format!(
                        "The RPC provider doesn't serve getBlock: {message}. Use an RPC that does"
                    ),
                    block_number: Some(block_u32(*slot)),
                },
                _ => backoff(
                    format!("getBlock of slot {slot} failed with JSON-RPC error {code}: {message}"),
                    None,
                ),
            },
            ReadError::Request {
                slot,
                error:
                    error @ RpcError::RateLimited {
                        retry_after_millis, ..
                    },
            } => backoff(
                format!("getBlock of slot {slot} was {error}"),
                *retry_after_millis,
            ),
            ReadError::Request {
                slot,
                error:
                    error @ (RpcError::Timeout(_) | RpcError::MalformedResponse(_) | RpcError::Other(_)),
            } => backoff(format!("getBlock of slot {slot} failed: {error}"), None),
            ReadError::Undecodable { slot, error } => backoff(
                format!("Can't read the block of slot {slot}: {error:#}"),
                None,
            ),
            ReadError::MissingParent { slot, parent_slot } => backoff(
                format!(
                    "The RPC provider has no block for slot {parent_slot}, though the block of \
                     slot {slot} was built on it"
                ),
                None,
            ),
            ReadError::Unlinked { slot } => backoff(
                format!(
                    "The RPC provider answered with blocks of two forks: the block of slot \
                     {slot} isn't built on the one before it"
                ),
                None,
            ),
            ReadError::NotReached { slot } => SourceFailure::BehindHead {
                block_number: block_u32(*slot),
            },
        }
    }
}

/// The blocks of a range from its first slot on, each linked to the last.
struct LinkedBlocks {
    from_slot: u64,
    blocks: Vec<Arc<BlockRows>>,
    /// Exclusive. Every slot before it has its block here or was skipped.
    read_until: u64,
    /// What kept it from reading to the end of the range.
    stopped_by: Option<Arc<ReadError>>,
}

impl LinkedBlocks {
    /// Whether `next` was built on the last block, or on one before the range,
    /// so the chain skipped every slot between the two.
    fn check_link(&self, next: &BlockRows) -> Result<(), ReadError> {
        let (slot, parent_slot) = (next.slot, next.parent_slot);
        let missing_parent = ReadError::MissingParent { slot, parent_slot };
        match self.blocks.last() {
            Some(last) if last.slot == parent_slot && last.hash == next.parent_hash => Ok(()),
            Some(last) if last.slot < parent_slot => Err(missing_parent),
            Some(_) => Err(ReadError::Unlinked { slot }),
            None if parent_slot < self.from_slot => Ok(()),
            None => Err(missing_parent),
        }
    }
}

pub(crate) struct SvmRpcClient {
    rpc: Arc<JsonRpcClient>,
    clock: Arc<dyn Clock>,
    blocks: SharedBlocks,
    chain: Arc<Shared>,
    svm: Arc<SvmRegistrations>,
}

impl SvmRpcClient {
    pub(crate) fn new(
        cfg: SvmRpcClientConfig,
        buffer: &ChainBuffer,
        clock: Arc<dyn Clock>,
    ) -> anyhow::Result<Self> {
        let chain = buffer.shared();
        let svm = chain.svm()?;
        let rpc = Arc::new(JsonRpcClient::new(
            cfg.url,
            REQUEST_TIMEOUT_MILLIS,
            RequestPacer::adaptive(MAX_CONCURRENT_REQUESTS, clock.clone()),
            cfg.headers,
        )?);
        let whole_chain = svm.selection.build(&svm.selection.registration_indexes())?;
        Ok(SvmRpcClient {
            blocks: SharedBlocks::new(
                rpc.clone(),
                clock.clone(),
                TransactionQuery::new(whole_chain),
            ),
            rpc,
            clock,
            chain,
            svm,
        })
    }

    /// The blocks read so far may be of a fork the chain left.
    pub(crate) fn on_reorg(&self) {
        self.blocks.clear();
    }

    async fn read_height(&self) -> Result<u64, RpcError> {
        self.rpc
            .request("getSlot", json!([{ "commitment": "confirmed" }]))
            .await
    }

    pub(crate) async fn get_height(&self) -> (Result<u64, ClientError>, Vec<RequestStat>) {
        let height = self
            .read_height()
            .await
            .map_err(|error| ClientError::Other(anyhow::anyhow!("{error}")));
        (height, self.rpc.take_stats())
    }

    /// Reads the slots of `[from_slot, to_slot]` in order until one fails or
    /// `asking_millis` have passed, keeping what came before it.
    async fn read_range(
        &self,
        from_slot: u64,
        to_slot: u64,
        known_height: u64,
        detail: Detail,
        asking_millis: f64,
    ) -> LinkedBlocks {
        let mut linked = LinkedBlocks {
            from_slot,
            blocks: Vec::new(),
            read_until: from_slot,
            stopped_by: None,
        };
        let mut reads = FuturesOrdered::new();
        let mut unread = from_slot..=to_slot;
        let mut first_block_at = None;
        loop {
            // Asking stops, and what was asked for is waited out: another
            // page would ask for it again.
            let is_time_up =
                first_block_at.is_some_and(|first| self.clock.now_ms() - first > asking_millis);
            if !is_time_up {
                // Twice the window, so one slow answer at the front doesn't
                // hold up the ones behind it.
                while reads.len() < 2 * self.rpc.window()
                    && let Some(slot) = unread.next()
                {
                    reads.push_back(self.blocks.read(slot, detail));
                }
            }
            let Some(read) = reads.next().await else {
                break;
            };
            let added = read.and_then(|block| match block {
                Some(block) => linked
                    .check_link(&block)
                    .map(|()| Some(block))
                    .map_err(Arc::new),
                None => Ok(None),
            });
            match added {
                Ok(Some(block)) => {
                    first_block_at.get_or_insert_with(|| self.clock.now_ms());
                    linked.read_until = block.slot + 1;
                    linked.blocks.push(block);
                }
                Ok(None) => {}
                Err(error) => {
                    self.forget_forked(&error);
                    linked.stopped_by = Some(error);
                    return linked;
                }
            }
        }
        if unread.is_empty() && linked.read_until <= to_slot {
            match self.check_skipped_to(&linked, to_slot, known_height).await {
                Ok(()) => linked.read_until = to_slot + 1,
                Err(error) => {
                    self.forget_forked(&error);
                    linked.stopped_by = Some(error);
                }
            }
        }
        linked
    }

    /// Blocks that don't link are read again, not taken from the ones kept.
    fn forget_forked(&self, error: &ReadError) {
        if matches!(
            error,
            ReadError::Unlinked { .. } | ReadError::MissingParent { .. }
        ) {
            self.blocks.clear();
        }
    }

    /// Whether the chain skipped every slot from the last block up to
    /// `to_slot`, which the next block it produced shows.
    async fn check_skipped_to(
        &self,
        linked: &LinkedBlocks,
        to_slot: u64,
        known_height: u64,
    ) -> Result<(), Arc<ReadError>> {
        let search_to = (to_slot + MAX_SKIPPED_SLOTS).min(known_height + SLOTS_PER_LEADER_TURN);
        let mut reads = stream::iter(to_slot + 1..=search_to)
            .map(|slot| self.blocks.read(slot, Detail::Header))
            .buffered(CONCURRENT_HEADER_READS);
        while let Some(read) = reads.next().await {
            if let Some(next) = read? {
                return linked.check_link(&next).map_err(Arc::new);
            }
        }
        Err(Arc::new(ReadError::NotReached {
            slot: linked.read_until,
        }))
    }

    /// The hashes of the blocks spanning `block_numbers`, with the slots
    /// between them the chain skipped.
    async fn read_block_hashes(&self, block_numbers: &[u32]) -> Result<Page, SourceFailure> {
        let mut page = PageData::new(Ecosystem::Svm);
        if let (Some(&from), Some(&to)) = (block_numbers.iter().min(), block_numbers.iter().max()) {
            let (from_slot, to_slot) = (u64::from(from), u64::from(to));
            let other = |error: anyhow::Error| SourceFailure::Backoff {
                message: format!("{error:#}"),
                backoff_millis: None,
                cause: None,
            };
            let known_height = self
                .read_height()
                .await
                .map_err(|error| other(anyhow::anyhow!("getSlot failed: {error}")))?;
            // What was read before is what these are to be compared with.
            self.blocks.clear();
            // A lookup cut short is refused and asked again from its start.
            let linked = self
                .read_range(
                    from_slot,
                    to_slot,
                    known_height,
                    Detail::Header,
                    f64::INFINITY,
                )
                .await;
            if let Some(error) = linked.stopped_by {
                return Err(error.to_failure());
            }
            let mut rows = page.blocks.builder();
            for block in &linked.blocks {
                push_block(&mut rows, &block.block, None).map_err(other)?;
            }
            page.add_blocks(rows.finish());
            page.add_covered(from_slot, linked.read_until);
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
        let page_end = from_slot + MAX_SLOTS_PER_PAGE - 1;
        let to_slot = block_query
            .to_block
            .map_or(page_end, |to_slot| to_slot.min(page_end));

        let linked = self
            .read_range(from_slot, to_slot, known_height, detail, PAGE_MILLIS)
            .await;
        if linked.read_until == from_slot
            && let Some(error) = linked.stopped_by
        {
            return Ok(Err(error.to_failure()));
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
                    .filter(|call| {
                        built
                            .instruction_selections
                            .iter()
                            .any(|selection| selects(selection, call))
                    })
                    .cloned(),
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
        let handler_slots = block_query
            .selection
            .blocks_run_on(from_slot..linked.read_until);
        let page = tokio::task::block_in_place(|| {
            build_page(
                &mut response,
                &built,
                &self.svm.matcher,
                &handler_slots,
                counts.as_ref(),
            )
        })?;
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
