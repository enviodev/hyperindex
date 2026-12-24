//! The blocks a chain's pages read. A block costs the same request whatever a
//! page wants of it, so each is read for every registration of the chain and
//! shared: by pages of several partitions, and by a page with the one after it
//! that shows its last slots were skipped.

use std::collections::BTreeMap;
use std::sync::Arc;

use futures_util::future::{self, Either};
use parking_lot::Mutex;
use serde_json::json;
use tokio::sync::oneshot;

use super::block::{BlockRows, RpcBlock, TransactionQuery};
use super::{MAX_TRANSACTION_VERSION, NO_BLOCK_CODES, request_failure};
use crate::clock::Clock;
use crate::sources::failure::{SourceFailure, backoff};
use crate::sources::inflight::Inflight;
use crate::sources::json_rpc::{AnswerSize, JsonRpcClient, RpcError};

/// How many rows the blocks kept for another partition's page may hold
/// together, a few hundred bytes each. Past it the lowest slots go first.
const MAX_KEPT_ROWS: usize = 200_000;
/// A block none of whose transactions is indexed still takes some room.
const ROWS_OF_AN_EMPTY_BLOCK: usize = 10;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Detail {
    Header,
    Transactions,
}

/// `None` where the provider has no block for the slot.
pub(super) type SlotRead = Result<Option<Arc<BlockRows>>, SourceFailure>;

#[derive(Default)]
struct KeptBlocks {
    by_slot: BTreeMap<u64, Arc<BlockRows>>,
    rows: usize,
}

fn weight(block: &BlockRows) -> usize {
    ROWS_OF_AN_EMPTY_BLOCK
        + block.transactions.len()
        + block.instruction_calls.len()
        + block.logs.len()
        + block.account_activity.len()
}

impl KeptBlocks {
    fn keep(&mut self, block: Arc<BlockRows>) {
        self.rows += weight(&block);
        if let Some(replaced) = self.by_slot.insert(block.slot, block) {
            self.rows -= weight(&replaced);
        }
        while self.rows > MAX_KEPT_ROWS
            && let Some((_, dropped)) = self.by_slot.pop_first()
        {
            self.rows -= weight(&dropped);
        }
    }
}

pub(super) struct SharedBlocks {
    rpc: Arc<JsonRpcClient>,
    clock: Arc<dyn Clock>,
    /// What any registration of the chain reads.
    query: Arc<TransactionQuery>,
    pending: Inflight<(u64, Detail), SlotRead>,
    /// A read keeps its block in the set there was when it was asked for, so one
    /// from before `clear` reaches no page after it.
    kept: Mutex<Arc<Mutex<KeptBlocks>>>,
}

impl SharedBlocks {
    pub(super) fn new(
        rpc: Arc<JsonRpcClient>,
        clock: Arc<dyn Clock>,
        query: TransactionQuery,
    ) -> Self {
        SharedBlocks {
            rpc,
            clock,
            query: Arc::new(query),
            pending: Inflight::default(),
            kept: Mutex::default(),
        }
    }

    /// Forgets every block, of a fork the chain may have left.
    pub(super) fn clear(&self) {
        self.pending.clear();
        *self.kept.lock() = Arc::default();
    }

    pub(super) async fn read(&self, slot: u64, detail: Detail) -> SlotRead {
        let kept = self.kept.lock().lock().by_slot.get(&slot).cloned();
        if let Some(block) = kept {
            return Ok(Some(block));
        }
        let wider = (detail == Detail::Header).then_some((slot, Detail::Transactions));
        self.pending
            .get((slot, detail), wider, || self.request(slot, detail))
            .await
    }

    /// The read on a task of its own: a page's reads are all polled by the
    /// page, which would decode their blocks one after another.
    fn request(
        &self,
        slot: u64,
        detail: Detail,
    ) -> impl Future<Output = SlotRead> + Send + 'static {
        let query = match detail {
            Detail::Header => None,
            Detail::Transactions => Some(self.query.clone()),
        };
        let (rpc, kept) = (self.rpc.clone(), self.kept.lock().clone());
        let (mut sender, received) = oneshot::channel();
        self.clock.spawn(Box::pin(async move {
            let read = Box::pin(request_block(&rpc, slot, query.as_deref()));
            // Nobody waits for it any more once the receiver is gone.
            let answer = match future::select(read, Box::pin(sender.closed())).await {
                Either::Left((answer, _)) => answer,
                Either::Right(_) => return,
            };
            if detail == Detail::Transactions
                && let Ok(Some(block)) = &answer
            {
                kept.lock().keep(block.clone());
            }
            drop(sender.send(answer));
        }));
        async move {
            received.await.unwrap_or_else(|_| {
                Err(backoff(format!(
                    "The read of slot {slot} stopped before it answered"
                )))
            })
        }
    }
}

async fn request_block(
    rpc: &JsonRpcClient,
    slot: u64,
    query: Option<&TransactionQuery>,
) -> SlotRead {
    let (transaction_details, answer_size) = if query.is_some() {
        ("full", AnswerSize::ManyItems)
    } else {
        ("none", AnswerSize::OneItem)
    };
    let params = json!([slot, {
        "commitment": "confirmed",
        "encoding": "json",
        "transactionDetails": transaction_details,
        "maxSupportedTransactionVersion": MAX_TRANSACTION_VERSION,
        "rewards": false,
    }]);
    let method = "getBlock";
    match rpc
        .request::<Option<RpcBlock>>(method, params, answer_size)
        .await
    {
        Ok(Some(block)) => BlockRows::read(slot, block, query)
            .map(|rows| Some(Arc::new(rows)))
            .map_err(|error| backoff(format!("Can't read the block of slot {slot}: {error:#}"))),
        Ok(None) => Ok(None),
        Err(RpcError::JsonRpc { code, .. }) if NO_BLOCK_CODES.contains(&code) => Ok(None),
        Err(error) => Err(request_failure(method, slot, &error)),
    }
}
