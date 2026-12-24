//! Fills a page's blocks and transactions for the logs a query returned.
//! `plan_blocks` and `plan_transactions` decide what that costs in requests.
//!
//! Whether a response is fetched is decided by what the page itself wants; how
//! much of it is decoded is not. A response already carries every field of what
//! it describes, so it is read for everything any registration on the chain
//! selects, but never for a field that would drag in a second response.
//!
//! Serving a field from the store rather than refetching it is safe because
//! every log carries its own `blockHash` into the page: a stored row from a
//! dead fork disagrees with the response, and the merge reports a reorg before
//! anything is materialised. Where a reorg is not handled at all (detect-only
//! mode, or a fork deeper than the configured window), such a row keeps the
//! dead fork's values until it is pruned.
//!
//! The checked head blocks are the exception. The comparison rests on them, so
//! they are never answered from the store. Each one's parent hash observes the
//! block below it, the seam to the previous range included.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};

use futures_util::future::join_all;
use hypersync_client::format::{self, Hex};
use hypersync_client::simple_types::{Block, Transaction};
use serde_json::{Value as Json, json};

use crate::chain_buffer::Ecosystem;
use crate::chain_buffer::page::PageData;
use crate::chain_buffer::tables::evm::{push_block, push_transaction};
use crate::ecosystems::evm::fields::{EvmBlockField, EvmTransactionField, fields_in_mask};
use crate::ecosystems::evm::rpc_fields::{
    BLOCK_HASH_MASK, BLOCK_KEY_MASK, BLOCK_OBSERVATION_MASK, BLOCK_TIMESTAMP_MASK, Carrier,
    TX_EAGER_EXCLUDED_MASK, tx_mask_of,
};
use crate::ecosystems::evm::rpc_responses::{self as responses, ResponseError};
use crate::sources::inflight::Inflight;
use crate::sources::json_rpc::{JsonRpcClient, RpcError};

/// What the chain already holds of each block and transaction, so a page
/// asks only for what it lacks.
pub(crate) trait Known: Sync {
    fn has_block_fields(&self, block_number: u64, mask: u64) -> bool;
    fn has_transaction_fields(&self, key: TxKey, mask: u64) -> bool;
}

impl Known for crate::chain_buffer::ChainBuffer {
    fn has_block_fields(&self, block_number: u64, mask: u64) -> bool {
        crate::chain_buffer::ChainBuffer::has_block_fields(self, block_number, mask)
    }

    fn has_transaction_fields(&self, key: TxKey, mask: u64) -> bool {
        crate::chain_buffer::ChainBuffer::has_transaction_fields(self, key.0, key.1, mask)
    }
}

/// What a shared read hands to every waiter. The failure rides inside the
/// value so that every waiter receives it.
type Fetched = std::result::Result<Arc<Json>, Arc<RpcError>>;

pub(crate) type Fetches = Inflight<FetchKey, Fetched>;

/// A transaction's place in its block, which is how the transactions table keys it.
pub(crate) type TxKey = (u64, u32);

/// One outstanding JSON-RPC read, as the deduplication map keys it. A hash is
/// held as its bytes (the one canonical form) and rendered where the request
/// is built.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum FetchKey {
    Block(u64),
    /// A block with its transactions in full, which answers a read of its
    /// header too.
    FullBlock(u64),
    Transaction([u8; 32]),
    Receipt([u8; 32]),
}

impl FetchKey {
    fn method(&self) -> &'static str {
        match self {
            FetchKey::Block(_) | FetchKey::FullBlock(_) => "eth_getBlockByNumber",
            FetchKey::Transaction(_) => "eth_getTransactionByHash",
            FetchKey::Receipt(_) => "eth_getTransactionReceipt",
        }
    }

    /// An in-flight read whose answer also answers this one.
    fn wider(&self) -> Option<FetchKey> {
        match self {
            FetchKey::Block(number) => Some(FetchKey::FullBlock(*number)),
            FetchKey::FullBlock(_) | FetchKey::Transaction(_) | FetchKey::Receipt(_) => None,
        }
    }

    fn params(&self) -> Json {
        match self {
            // `false`: transaction hashes only. The logs already name every
            // transaction this page cares about.
            FetchKey::Block(number) => json!([format!("0x{number:x}"), false]),
            FetchKey::FullBlock(number) => json!([format!("0x{number:x}"), true]),
            FetchKey::Transaction(hash) | FetchKey::Receipt(hash) => {
                json!([format::Hash::from(*hash).encode_hex()])
            }
        }
    }
}

pub(crate) enum EnrichError {
    /// A null row for something the chain has: the provider load-balances
    /// across nodes that drift from each other near the head, and the one that
    /// answered has not reached this block yet. Reported as the block it
    /// belongs to, so SourceManager retries it on the same schedule as any
    /// other source behind the head.
    BehindHead { block_number: u64 },
    /// The provider's answer is unusable, but the next one may not be: a
    /// response for a block other than the one asked for, a value that will not
    /// decode. A node can answer badly once without answering badly again, so
    /// the caller waits and retries rather than failing the sync.
    Transient(String),
    /// Transport or JSON-RPC failure. Shared, because every waiter on one
    /// request receives it.
    Rpc(Arc<RpcError>),
    /// The provider answered, but cannot serve the fields the selection needs.
    /// Retrying asks the same question of the same chain, so the block it
    /// happened on is the one thing that makes it diagnosable.
    FieldSelection {
        block_number: u64,
        error: anyhow::Error,
    },
}

impl std::fmt::Display for EnrichError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EnrichError::BehindHead { block_number } => {
                write!(f, "The RPC node hasn't reached block {block_number} yet.")
            }
            EnrichError::Transient(message) => write!(f, "{message}"),
            EnrichError::FieldSelection { error, .. } => write!(f, "{error:#}"),
            EnrichError::Rpc(err) => write!(f, "{err}"),
        }
    }
}

impl EnrichError {
    /// How much a failure forecloses. Only the highest disables the source, so
    /// when a page fails several ways at once this is what decides which one it
    /// reports.
    fn severity(&self) -> u8 {
        match self {
            EnrichError::Transient(_) => 0,
            // A node that hasn't reached the block explains any bad answer it
            // gave beside it, and its retry is the one built for that.
            EnrichError::BehindHead { .. } => 1,
            EnrichError::Rpc(_) => 2,
            EnrichError::FieldSelection { .. } => 3,
        }
    }

    /// Carry a rejected response's own verdict on whether trying again is worth
    /// anything, rather than treating every unreadable response as a selection
    /// the provider cannot serve.
    pub(crate) fn from_response(block_number: u64, error: ResponseError) -> Self {
        match error {
            ResponseError::Unservable(error) => EnrichError::FieldSelection {
                block_number,
                error,
            },
            ResponseError::Malformed(error) => EnrichError::Transient(format!(
                "The RPC gave an unusable answer while reading block {block_number}: {error:#}. \
                 The provider may be load-balanced between nodes that answer inconsistently; \
                 indexing continues correctly once the query is retried."
            )),
        }
    }
}

/// The most severe of several failures, rather than whichever settled first. A
/// page's reads are grouped by field selection in a `HashMap`, so "first" is
/// not stable between runs, and the choice decides whether the source is
/// disabled or merely backs off.
fn worst_of(errors: impl IntoIterator<Item = EnrichError>) -> Option<EnrichError> {
    errors.into_iter().max_by_key(EnrichError::severity)
}

/// Collect a fan-out's results, or its worst failure.
pub(crate) fn collect_worst<T>(
    results: impl IntoIterator<Item = Result<T, EnrichError>>,
) -> Result<Vec<T>, EnrichError> {
    let mut values = Vec::new();
    let mut errors = Vec::new();
    for result in results {
        match result {
            Ok(value) => values.push(value),
            Err(error) => errors.push(error),
        }
    }
    match worst_of(errors) {
        Some(error) => Err(error),
        None => Ok(values),
    }
}

/// Block and transaction fields as table field masks: what one registration selects,
/// unioned per referenced key into what a page wants, and over the whole chain
/// into what a response is read for.
#[derive(Clone, Copy, Default)]
pub(crate) struct SelectedFields {
    pub block_mask: u64,
    pub tx_mask: u64,
}

/// Whether this provider's `blockTimestamp` on logs can stand in for a header
/// read. Not every node's can: Arbitrum's own sends 0 on every log. A provider
/// is judged by the first header a page needs that its logs gave a timestamp
/// for, and distrusted for good once any header disagrees with its logs.
#[derive(Default)]
pub(crate) struct LogTimestampTrust(AtomicU8);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum LogTimestampVerdict {
    Unverified,
    Trusted,
    Distrusted,
}

impl LogTimestampTrust {
    const UNVERIFIED: u8 = 0;
    const TRUSTED: u8 = 1;
    const DISTRUSTED: u8 = 2;

    fn verdict(&self) -> LogTimestampVerdict {
        match self.0.load(Ordering::Relaxed) {
            Self::UNVERIFIED => LogTimestampVerdict::Unverified,
            Self::TRUSTED => LogTimestampVerdict::Trusted,
            _ => LogTimestampVerdict::Distrusted,
        }
    }

    /// Trust an unverified provider; a distrusted one stays distrusted.
    fn trust(&self) {
        let _ = self.0.compare_exchange(
            Self::UNVERIFIED,
            Self::TRUSTED,
            Ordering::Relaxed,
            Ordering::Relaxed,
        );
    }

    fn distrust(&self) {
        self.0.store(Self::DISTRUSTED, Ordering::Relaxed);
    }
}

/// What the logs of one block say its timestamp is.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum LogTimestamp {
    /// No log references the block: a block handler runs on it.
    NoLogs,
    /// Every log of the block carried this one.
    Agreed(u64),
    /// A log carried none, or two carried different ones, so only the
    /// header can say.
    Unknown,
}

impl LogTimestamp {
    fn with(self, carried: Option<u64>) -> Self {
        match (self, carried) {
            (LogTimestamp::NoLogs, Some(timestamp)) => LogTimestamp::Agreed(timestamp),
            (LogTimestamp::Agreed(agreed), Some(timestamp)) if agreed == timestamp => self,
            _ => LogTimestamp::Unknown,
        }
    }
}

struct ReferencedBlock {
    mask: u64,
    log_timestamp: LogTimestamp,
    /// Every distinct hash the logs of this block reported. Each enters the
    /// page as its own observation, so two selections whose `eth_getLogs`
    /// responses straddle a fork disagree inside the page and are caught,
    /// rather than the second hash being dropped as a duplicate.
    log_hashes: Vec<format::Hash>,
}

struct ReferencedTransaction {
    mask: u64,
    /// The hash the first log of this transaction reported. Two logs sharing a
    /// (block, index) but naming different transactions could only come from
    /// different forks, and their blocks disagree too, which the block
    /// observations above catch before anything is materialised.
    hash: format::Hash,
}

/// The blocks and transactions a page's matched logs reference, with the fields
/// their items selected unioned per key.
#[derive(Default)]
pub(crate) struct PageRefs {
    blocks: BTreeMap<u64, ReferencedBlock>,
    transactions: BTreeMap<TxKey, ReferencedTransaction>,
}

impl PageRefs {
    /// `block_timestamp` is the one the log carried, if any.
    pub(crate) fn add(
        &mut self,
        block_number: u64,
        transaction_index: u32,
        block_hash: &format::Hash,
        block_timestamp: Option<u64>,
        transaction_hash: &format::Hash,
        fields: SelectedFields,
    ) {
        let block = self
            .blocks
            .entry(block_number)
            .or_insert_with(ReferencedBlock::new);
        block.mask |= fields.block_mask;
        block.log_timestamp = block.log_timestamp.with(block_timestamp);
        if !block.log_hashes.contains(block_hash) {
            block.log_hashes.push(block_hash.clone());
        }
        let transaction = self
            .transactions
            .entry((block_number, transaction_index))
            .or_insert_with(|| ReferencedTransaction {
                mask: 0,
                hash: transaction_hash.clone(),
            });
        transaction.mask |= fields.tx_mask;
    }

    /// A block a block handler runs on, which no log of the page has to have
    /// landed on.
    pub(crate) fn add_block(&mut self, block_number: u64, block_mask: u64) {
        self.blocks
            .entry(block_number)
            .or_insert_with(ReferencedBlock::new)
            .mask |= block_mask;
    }
}

impl ReferencedBlock {
    fn new() -> Self {
        ReferencedBlock {
            mask: 0,
            log_timestamp: LogTimestamp::NoLogs,
            log_hashes: Vec::new(),
        }
    }

    /// The timestamp to take from the logs rather than the header, when the
    /// provider is trusted with it.
    fn trusted_timestamp(&self, verdict: LogTimestampVerdict) -> Option<u64> {
        match (verdict, self.log_timestamp) {
            (LogTimestampVerdict::Trusted, LogTimestamp::Agreed(timestamp)) => Some(timestamp),
            _ => None,
        }
    }

    /// The block fields its logs fill, so that a block wanting no more costs
    /// no header read: the hash every log carries, and the timestamp.
    fn fields_from_logs(&self, verdict: LogTimestampVerdict) -> u64 {
        let hash = if self.log_hashes.is_empty() {
            0
        } else {
            BLOCK_HASH_MASK
        };
        let timestamp = match self.trusted_timestamp(verdict) {
            Some(_) => BLOCK_TIMESTAMP_MASK,
            None => 0,
        };
        BLOCK_KEY_MASK | hash | timestamp
    }
}

pub(crate) struct EnrichRequest<'a> {
    /// Blocks read fresh, whatever the store holds: the head blocks whose logs
    /// were checked against these headers, in ascending order.
    pub checked_blocks: &'a [u64],
    /// Block responses already read for this page, by number.
    pub prefetched_blocks: &'a HashMap<u64, Arc<Json>>,
    pub refs: PageRefs,
    pub known: &'a dyn Known,
    /// What every block is decoded for, resolved once for the chain.
    pub block_read: &'a BlockRead,
    /// The union of every registration's transaction selection on this chain.
    pub chain_tx_mask: u64,
    pub log_timestamps: &'a LogTimestampTrust,
}

/// Read one JSON-RPC result, sharing an identical request already in flight.
/// Everything read here is something the chain must have, so a null answer is
/// the node being behind `block_number` rather than an absence to be handled.
pub(crate) async fn require(
    client: &Arc<JsonRpcClient>,
    fetches: &Fetches,
    key: FetchKey,
    block_number: u64,
) -> Result<Arc<Json>, EnrichError> {
    let result = fetches
        .get(key, key.wider(), || {
            let client = client.clone();
            let params = key.params();
            async move {
                client
                    .request::<Json>(key.method(), params)
                    .await
                    .map(Arc::new)
                    .map_err(Arc::new)
            }
        })
        .await;

    let value = result.map_err(EnrichError::Rpc)?;
    if value.is_null() {
        return Err(EnrichError::BehindHead { block_number });
    }
    Ok(value)
}

/// Which responses a transaction's selected fields need. Fields carried by
/// both come from the transaction unless only the receipt is being read
/// anyway, so a selection never pays for two requests where one would do.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
struct ResponsesToRead {
    transaction: bool,
    receipt: bool,
}

impl ResponsesToRead {
    fn for_mask(mask: u64) -> Self {
        let wants = |carrier| mask & tx_mask_of(carrier) != 0;
        let receipt = wants(Carrier::Receipt);
        ResponsesToRead {
            // A selection of only shared fields is served by the transaction.
            transaction: wants(Carrier::Transaction) || (wants(Carrier::Either) && !receipt),
            receipt,
        }
    }

    fn is_empty(self) -> bool {
        !self.transaction && !self.receipt
    }

    /// Every field these responses can fill, which is how far a read may widen
    /// beyond what the page asked for without costing another request.
    fn carries(self) -> u64 {
        let mut mask = 0;
        if self.transaction {
            mask |= tx_mask_of(Carrier::Transaction);
        }
        if self.receipt {
            mask |= tx_mask_of(Carrier::Receipt);
        }
        if !self.is_empty() {
            mask |= tx_mask_of(Carrier::Either);
        }
        mask
    }
}

pub(crate) async fn page(
    client: &Arc<JsonRpcClient>,
    fetches: &Fetches,
    request: EnrichRequest<'_>,
    page: &mut PageData,
) -> Result<(), EnrichError> {
    let EnrichRequest {
        checked_blocks,
        prefetched_blocks,
        refs,
        known,
        block_read,
        chain_tx_mask,
        log_timestamps,
    } = request;

    // A source not yet judged first reads one header the page needs and whose
    // logs gave a timestamp, so the page that trusts the source reads no other
    // header for a timestamp. That header is one of the page's reads, filled
    // and checked with the rest.
    let mut verification_header = Vec::new();
    if log_timestamps.verdict() == LogTimestampVerdict::Unverified {
        let unverified = plan_blocks(
            &refs,
            checked_blocks,
            known,
            LogTimestampVerdict::Unverified,
        );
        if let Some(number) = first_block_with_log_timestamp(&refs, &unverified) {
            verification_header =
                fetch_blocks(client, fetches, block_read, &[number], prefetched_blocks).await?;
            if log_timestamps_disagree(&refs, &verification_header) {
                log_timestamps.distrust();
            } else {
                log_timestamps.trust();
            }
        }
    }

    // Read once, so the page plans and fills under the same verdict.
    let verdict = log_timestamps.verdict();
    let mut block_numbers = plan_blocks(&refs, checked_blocks, known, verdict);
    block_numbers.retain(|&number| {
        !verification_header
            .iter()
            .any(|header| header.number == Some(number))
    });
    let tx_plan = plan_transactions(&refs, known, chain_tx_mask);

    // Both sides are awaited, then judged together. Taking whichever failed
    // first would make the verdict a race: an unservable selection on the block
    // side would be reported on the attempts where the transactions happened to
    // answer and swallowed as a backoff on the ones where they did not. Waiting
    // on the slower side costs at most one more request timeout, since every
    // read is bounded by its own.
    let (blocks, transactions) = futures_util::future::join(
        fetch_blocks(
            client,
            fetches,
            block_read,
            &block_numbers,
            prefetched_blocks,
        ),
        fetch_transactions(client, fetches, &tx_plan),
    )
    .await;
    let (blocks, transactions) = match (blocks, transactions) {
        (Ok(mut blocks), Ok(transactions)) => {
            blocks.extend(verification_header);
            (blocks, transactions)
        }
        (blocks, transactions) => {
            return Err(
                worst_of([blocks.err(), transactions.err()].into_iter().flatten())
                    .expect("one of the two sides failed"),
            );
        }
    };

    check_trusted_log_timestamps(&refs, &blocks, log_timestamps, verdict)?;

    // What the logs themselves observed of each block, which the fetched blocks
    // and the stored chain are then cross-validated against.
    let log_observations: Vec<Block> = refs
        .blocks
        .iter()
        .flat_map(|(&number, block_ref)| {
            let timestamp = block_ref.trusted_timestamp(verdict);
            block_ref.log_hashes.iter().map(move |hash| Block {
                number: Some(number),
                hash: Some(hash.clone()),
                timestamp: timestamp.map(Into::into),
                ..Default::default()
            })
        })
        .collect();
    fill_block_page(page, log_observations, block_read.covering, blocks);

    // Every referenced transaction gets its log-derived row even when nothing
    // was fetched for it, so `hash` and `transactionIndex` resolve from the
    // page alone.
    let log_rows: Vec<Transaction> = refs
        .transactions
        .iter()
        .map(|(&(block_number, transaction_index), tx_ref)| Transaction {
            block_number: Some(block_number.into()),
            transaction_index: Some(u64::from(transaction_index).into()),
            hash: Some(tx_ref.hash.clone()),
            ..Default::default()
        })
        .collect();
    add_transactions(page, &log_rows, LOG_TRANSACTION_FIELDS)?;
    for (covering, txs) in transactions {
        add_transactions(page, &txs, covering)?;
    }
    Ok(())
}

/// The lowest of `planned` whose logs agree on a timestamp, so that which
/// header judges a source does not depend on map order.
fn first_block_with_log_timestamp(refs: &PageRefs, planned: &[u64]) -> Option<u64> {
    planned
        .iter()
        .copied()
        .filter(|number| {
            refs.blocks
                .get(number)
                .is_some_and(|block| matches!(block.log_timestamp, LogTimestamp::Agreed(_)))
        })
        .min()
}

/// Whether a header disagrees with the timestamp its block's logs agreed on.
fn log_timestamps_disagree(refs: &PageRefs, headers: &[Block]) -> bool {
    headers.iter().any(|header| {
        let logs = header
            .number
            .and_then(|number| refs.blocks.get(&number))
            .map(|block| block.log_timestamp);
        match (logs, header.timestamp.as_ref()) {
            (Some(LogTimestamp::Agreed(from_logs)), Some(timestamp)) => {
                *timestamp != from_logs.into()
            }
            _ => false,
        }
    })
}

/// A page that took timestamps from its logs fails when a header it read
/// anyway disagrees with them, so that the retry reads headers; as it does when
/// another page saw a disagreement while this one was in flight.
fn check_trusted_log_timestamps(
    refs: &PageRefs,
    headers: &[Block],
    trust: &LogTimestampTrust,
    verdict: LogTimestampVerdict,
) -> Result<(), EnrichError> {
    if verdict != LogTimestampVerdict::Trusted {
        return Ok(());
    }
    if log_timestamps_disagree(refs, headers) {
        trust.distrust();
    }
    match trust.verdict() {
        LogTimestampVerdict::Distrusted => Err(EnrichError::Transient(
            "The RPC sent block timestamps on its logs that disagree with its block headers, \
             so block timestamps are read from the headers from now on. Retrying the block \
             range."
                .to_string(),
        )),
        LogTimestampVerdict::Unverified | LogTimestampVerdict::Trusted => Ok(()),
    }
}

/// What a transaction row built from its log holds: its key and hash.
const LOG_TRANSACTION_FIELDS: u64 = (1
    << crate::ecosystems::evm::fields::EvmTransactionField::TransactionIndex as u32)
    | (1 << crate::ecosystems::evm::fields::EvmTransactionField::Hash as u32);

fn add_transactions(
    page: &mut PageData,
    transactions: &[Transaction],
    fetched: u64,
) -> Result<(), EnrichError> {
    let mut rows = page.transactions.builder();
    for transaction in transactions {
        push_transaction(&mut rows, transaction, fetched)
            .map_err(|error| EnrichError::Transient(format!("{error:#}")))?;
    }
    page.add_transactions(rows.finish());
    Ok(())
}

/// Merge a plan's results into a page: the observations first, each covering
/// its hash and any timestamp it holds, then the fetched blocks under the fields
/// they were read for. Every fetched block contributes its parent as one more
/// observation: this response's own view of the block below, which
/// cross-validates against the stored chain at no extra request.
fn fill_block_page(
    page: &mut PageData,
    mut observations: Vec<Block>,
    covering: u64,
    fetched: Vec<Block>,
) {
    observations.extend(fetched.iter().filter_map(|block| {
        // Genesis has no parent to observe, and its `parentHash` is
        // zero rather than absent, so it would enter the page as a
        // hash-only row for block -1 if it were not skipped.
        let number = block.number.filter(|&number| number > 0)?;
        Some(Block {
            number: Some(number - 1),
            hash: Some(block.parent_hash.clone()?),
            ..Default::default()
        })
    }));
    let mut rows = page.blocks.builder();
    for block in &observations {
        let timestamp = if block.timestamp.is_some() {
            BLOCK_TIMESTAMP_MASK
        } else {
            0
        };
        push_block(&mut rows, block, BLOCK_HASH_MASK | timestamp);
    }
    page.add_blocks(rows.finish());
    let mut rows = page.blocks.builder();
    for block in &fetched {
        push_block(&mut rows, block, covering);
    }
    page.add_blocks(rows.finish());
}

/// What a page's blocks are decoded for: the chain's registrations, widened by
/// the block handlers the page runs. One response carries the whole header, so
/// every block of the page reads the same fields and merges into the chain buffer in a
/// single batch.
pub(crate) struct BlockRead {
    pub covering: u64,
    fields: Vec<EvmBlockField>,
    /// The subset of `fields` some registration on this chain selected. The
    /// rest are read for the reorg check alone, and a response missing one of
    /// those is a bad answer rather than a selection the chain cannot serve.
    selected: Vec<EvmBlockField>,
}

impl BlockRead {
    pub(crate) fn for_chain(chain_mask: u64) -> Self {
        let covering = chain_mask | BLOCK_OBSERVATION_MASK;
        BlockRead {
            covering,
            fields: fields_in_mask::<EvmBlockField>(covering),
            selected: fields_in_mask::<EvmBlockField>(chain_mask & !BLOCK_OBSERVATION_MASK),
        }
    }

    /// Hash observations only, for the rollback-depth search.
    fn observations_only() -> Self {
        BlockRead {
            covering: BLOCK_OBSERVATION_MASK,
            fields: fields_in_mask::<EvmBlockField>(BLOCK_OBSERVATION_MASK),
            selected: Vec::new(),
        }
    }
}

/// The transactions to read from one pair of responses. Unlike blocks, what a
/// transaction costs depends on its selection (a receipt, a transaction, or
/// both), so the page's rows are grouped by that and each group is read for as
/// much as its own responses happen to carry.
struct TxReadPlan {
    covering: u64,
    fields: Vec<EvmTransactionField>,
    reads: ResponsesToRead,
    entries: Vec<(TxKey, format::Hash)>,
}

/// Which blocks to read: every checked block, and each other referenced block
/// the chain buffer does not already hold everything this page needs of. The
/// range's own boundaries get no read of their own: the checked blocks reach
/// at least as deep as the reorg window, and nothing below it is compared.
/// What the block's logs fill needs no read. `checked` is ascending.
fn plan_blocks(
    refs: &PageRefs,
    checked: &[u64],
    known: &dyn Known,
    verdict: LogTimestampVerdict,
) -> Vec<u64> {
    let mut numbers = checked.to_vec();
    numbers.extend(
        refs.blocks
            .iter()
            .filter(|(number, block_ref)| {
                checked.binary_search(number).is_err()
                    && !known.has_block_fields(
                        **number,
                        block_ref.mask & !block_ref.fields_from_logs(verdict),
                    )
            })
            .map(|(&number, _)| number),
    );
    numbers
}

/// Which transactions to read, and from which responses. A transaction whose
/// selected fields all come off the log, or which the store already covers,
/// needs no request at all.
///
/// Whether to read is decided by what the page itself wants; how much to decode
/// is not. Once a response is being fetched anyway it is read for everything
/// the chain selects that it happens to carry, but never for a field that
/// would drag in a second response, which would turn a wider selection
/// elsewhere into requests this page does not need.
fn plan_transactions(refs: &PageRefs, known: &dyn Known, chain_mask: u64) -> Vec<TxReadPlan> {
    #[derive(Default)]
    struct Group {
        wanted: u64,
        entries: Vec<(TxKey, format::Hash)>,
    }

    let mut by_reads: HashMap<ResponsesToRead, Group> = HashMap::new();
    for (&key, tx_ref) in &refs.transactions {
        let wanted = tx_ref.mask & !tx_mask_of(Carrier::Log);
        if known.has_transaction_fields(key, wanted) {
            continue;
        }
        let reads = ResponsesToRead::for_mask(wanted);
        // Nothing to ask a provider for: every selected field is on the log.
        if reads.is_empty() {
            continue;
        }
        let group = by_reads.entry(reads).or_default();
        group.wanted |= wanted;
        group.entries.push((key, tx_ref.hash.clone()));
    }
    by_reads
        .into_iter()
        .map(|(reads, group)| {
            // Every bit of `wanted` is already in the chain-wide term but the
            // excluded ones, which only a group that named them gets. It is
            // unioned whole rather than masked down to those, so that a mask
            // reaching here from somewhere other than a registration cannot
            // silently lose the fields its rows were fetched for.
            let covering = group.wanted | (chain_mask & !TX_EAGER_EXCLUDED_MASK & reads.carries());
            TxReadPlan {
                covering,
                fields: fields_in_mask::<EvmTransactionField>(covering),
                reads,
                entries: group.entries,
            }
        })
        .collect()
}

/// Re-read the given blocks as a page of hash observations, for the
/// rollback-depth search. Each block is a separate request, so responses can
/// straddle a fork; every block's parent hash goes in as a second row, which
/// makes consecutive requests cross-validate each other through the page's own
/// hash-conflict check.
pub(crate) async fn fetch_block_hashes(
    client: &Arc<JsonRpcClient>,
    fetches: &Fetches,
    block_numbers: &[u64],
) -> Result<PageData, EnrichError> {
    let read = BlockRead::observations_only();
    let blocks = fetch_blocks(client, fetches, &read, block_numbers, &HashMap::new()).await?;

    let mut page = PageData::new(Ecosystem::Evm);
    fill_block_page(&mut page, Vec::new(), read.covering, blocks);
    Ok(page)
}

/// Read the given blocks' responses concurrently, undecoded, for a caller that
/// needs them before the page is planned: with their transactions in full
/// when `full`.
pub(crate) async fn fetch_block_responses(
    client: &Arc<JsonRpcClient>,
    fetches: &Fetches,
    numbers: &[u64],
    full: bool,
) -> Result<HashMap<u64, Arc<Json>>, EnrichError> {
    let responses = join_all(numbers.iter().map(|&number| async move {
        let key = if full {
            FetchKey::FullBlock(number)
        } else {
            FetchKey::Block(number)
        };
        require(client, fetches, key, number)
            .await
            .map(|response| (number, response))
    }))
    .await;
    Ok(collect_worst(responses)?.into_iter().collect())
}

/// Fetch and decode every planned block concurrently, keeping the rows together
/// for a single insert. A block already in `prefetched` costs no request.
async fn fetch_blocks(
    client: &Arc<JsonRpcClient>,
    fetches: &Fetches,
    read: &BlockRead,
    numbers: &[u64],
    prefetched: &HashMap<u64, Arc<Json>>,
) -> Result<Vec<Block>, EnrichError> {
    let blocks = join_all(numbers.iter().map(|&number| async move {
        let response = match prefetched.get(&number) {
            Some(response) => response.clone(),
            None => require(client, fetches, FetchKey::Block(number), number).await?,
        };
        responses::build_block(&response, number, &read.fields, &read.selected)
            .map_err(|error| EnrichError::from_response(number, error))
    }))
    .await;
    collect_worst(blocks)
}

async fn fetch_transactions(
    client: &Arc<JsonRpcClient>,
    fetches: &Fetches,
    groups: &[TxReadPlan],
) -> Result<Vec<(u64, Vec<Transaction>)>, EnrichError> {
    let fetches = groups.iter().map(|group| async move {
        let txs = join_all(group.entries.iter().map(
            |((block_number, transaction_index), hash)| {
                let key = ***hash;
                async move {
                    let (transaction, receipt) = futures_util::future::try_join(
                        read_opt(
                            client,
                            fetches,
                            group
                                .reads
                                .transaction
                                .then_some(FetchKey::Transaction(key)),
                            *block_number,
                        ),
                        read_opt(
                            client,
                            fetches,
                            group.reads.receipt.then_some(FetchKey::Receipt(key)),
                            *block_number,
                        ),
                    )
                    .await?;

                    let mut tx = responses::build_transaction(
                        *block_number,
                        *transaction_index,
                        hash,
                        transaction.as_deref(),
                        receipt.as_deref(),
                        &group.fields,
                    )
                    .map_err(|error| EnrichError::from_response(*block_number, error))?;

                    if responses::needs_effective_gas_price(&tx, &group.fields) {
                        // The receipt came back without it, so this chain predates
                        // EIP-1559 and the transaction's own gasPrice is the answer.
                        // Only a selection that did not already read the transaction
                        // pays for a request here.
                        let transaction = match transaction {
                            Some(transaction) => transaction,
                            None => {
                                require(client, fetches, FetchKey::Transaction(key), *block_number)
                                    .await?
                            }
                        };
                        responses::fill_effective_gas_price(&mut tx, &transaction)
                            .map_err(|error| EnrichError::from_response(*block_number, error))?;
                    }

                    responses::check_transaction(&tx, &group.fields)
                        .map_err(|error| EnrichError::from_response(*block_number, error))?;
                    Ok(tx)
                }
            },
        ))
        .await;
        let txs = collect_worst(txs)?;
        Ok((group.covering | tx_mask_of(Carrier::Log), txs))
    });
    collect_worst(join_all(fetches).await)
}

/// Read a response only if the selection needs one.
async fn read_opt(
    client: &Arc<JsonRpcClient>,
    fetches: &Fetches,
    key: Option<FetchKey>,
    block_number: u64,
) -> Result<Option<Arc<Json>>, EnrichError> {
    match key {
        None => Ok(None),
        Some(key) => require(client, fetches, key, block_number).await.map(Some),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ecosystems::evm::fields::{EvmBlockField, EvmTransactionField};
    use parking_lot::Mutex;

    /// What an earlier page left the chain holding, by the fields each row
    /// was read for.
    #[derive(Default)]
    struct TestKnown {
        blocks: Mutex<HashMap<u64, u64>>,
        transactions: Mutex<HashMap<TxKey, u64>>,
    }

    impl TestKnown {
        fn insert_evm_blocks_covering(&self, blocks: Vec<Block>, covering: u64) {
            for block in blocks {
                *self.blocks.lock().entry(block.number.unwrap()).or_default() |= covering;
            }
        }

        fn insert_evm_txs_covering(&self, transactions: Vec<Transaction>, covering: u64) {
            for transaction in transactions {
                let key = (
                    u64::from(transaction.block_number.unwrap()),
                    u32::try_from(u64::from(transaction.transaction_index.unwrap())).unwrap(),
                );
                *self.transactions.lock().entry(key).or_default() |= covering;
            }
        }
    }

    impl Known for TestKnown {
        fn has_block_fields(&self, block_number: u64, mask: u64) -> bool {
            mask == 0
                || self
                    .blocks
                    .lock()
                    .get(&block_number)
                    .is_some_and(|covered| covered & mask == mask)
        }

        fn has_transaction_fields(&self, key: TxKey, mask: u64) -> bool {
            mask == 0
                || self
                    .transactions
                    .lock()
                    .get(&key)
                    .is_some_and(|covered| covered & mask == mask)
        }
    }

    fn hash(byte: u8) -> format::Hash {
        format::Hash::from([byte; 32])
    }

    fn block_bit(field: EvmBlockField) -> u64 {
        1u64 << (field as u32)
    }

    fn tx_bit(field: EvmTransactionField) -> u64 {
        1u64 << (field as u32)
    }

    /// One item in block `number`, transaction 0, wanting `block_mask` of its
    /// block and `tx_mask` of its transaction.
    fn refs_for(number: u64, block_mask: u64, tx_mask: u64) -> PageRefs {
        let mut refs = PageRefs::default();
        refs.add(
            number,
            0,
            &hash(0xbb),
            None,
            &hash(0xcc),
            SelectedFields {
                block_mask,
                tx_mask,
            },
        );
        refs
    }

    fn planned_numbers(numbers: &[u64]) -> Vec<u64> {
        let mut numbers = numbers.to_vec();
        numbers.sort_unstable();
        numbers
    }

    fn planned_keys(groups: &[TxReadPlan]) -> Vec<TxKey> {
        let mut keys: Vec<TxKey> = groups
            .iter()
            .flat_map(|group| group.entries.iter().map(|(key, _)| *key))
            .collect();
        keys.sort_unstable();
        keys
    }

    #[test]
    fn a_block_the_store_already_covers_is_not_read_again() {
        // The case several partitions scanning the same range hit: the first
        // fetched the block, and the rest must not fetch it again.
        let wanted = block_bit(EvmBlockField::GasUsed);
        let known = TestKnown::default();
        known.insert_evm_blocks_covering(
            vec![Block {
                number: Some(50),
                ..Default::default()
            }],
            wanted,
        );
        let plan = plan_blocks(
            &refs_for(50, wanted, 0),
            &[],
            &known,
            LogTimestampVerdict::Unverified,
        );
        assert_eq!(planned_numbers(&plan), Vec::<u64>::new());
    }

    #[test]
    fn a_block_covered_only_for_other_fields_is_still_read() {
        let known = TestKnown::default();
        known.insert_evm_blocks_covering(
            vec![Block {
                number: Some(50),
                ..Default::default()
            }],
            block_bit(EvmBlockField::GasUsed),
        );
        let miner = block_bit(EvmBlockField::Miner);
        let plan = plan_blocks(
            &refs_for(50, miner, 0),
            &[],
            &known,
            LogTimestampVerdict::Unverified,
        );
        assert_eq!(planned_numbers(&plan), vec![50]);
    }

    #[test]
    fn a_page_with_no_checked_blocks_and_no_wanted_fields_reads_nothing() {
        // Below the checked head blocks no reorg can reach the range, so its
        // boundaries are not worth a request.
        let plan = plan_blocks(
            &PageRefs::default(),
            &[],
            &TestKnown::default(),
            LogTimestampVerdict::Unverified,
        );
        assert_eq!(planned_numbers(&plan), Vec::<u64>::new());
    }

    #[test]
    fn a_checked_head_block_is_read_once_even_when_the_store_covers_it() {
        // A checked block is this range's reorg observation, so a stored answer
        // (which is some earlier response's view of it) will not do.
        let known = TestKnown::default();
        known.insert_evm_blocks_covering(
            vec![Block {
                number: Some(58),
                hash: Some(hash(1)),
                ..Default::default()
            }],
            BLOCK_OBSERVATION_MASK,
        );
        let plan = plan_blocks(
            &refs_for(59, 0, 0),
            &[58, 59, 60],
            &known,
            LogTimestampVerdict::Unverified,
        );
        assert_eq!(planned_numbers(&plan), vec![58, 59, 60]);
    }

    #[test]
    fn a_block_no_item_wants_fields_from_is_not_read() {
        // Its hash still reaches the page as an observation off the log, which
        // is all reorg detection needs from it.
        let plan = plan_blocks(
            &refs_for(50, 0, 0),
            &[],
            &TestKnown::default(),
            LogTimestampVerdict::Unverified,
        );
        assert_eq!(planned_numbers(&plan), Vec::<u64>::new());
    }

    #[test]
    fn a_checked_block_an_item_wants_nothing_from_is_still_read() {
        // The item makes the block referenced but selects no field of it; it is
        // still checked, so its reorg observation is read.
        let plan = plan_blocks(
            &refs_for(60, 0, 0),
            &[60],
            &TestKnown::default(),
            LogTimestampVerdict::Unverified,
        );
        assert_eq!(planned_numbers(&plan), vec![60]);
    }

    #[test]
    fn a_transaction_selected_only_for_log_derived_fields_is_not_read() {
        let refs = refs_for(
            50,
            0,
            tx_bit(EvmTransactionField::Hash) | tx_bit(EvmTransactionField::TransactionIndex),
        );
        let plan = plan_transactions(&refs, &TestKnown::default(), 0);
        assert_eq!(planned_keys(&plan), Vec::<TxKey>::new());
    }

    #[test]
    fn a_transaction_the_store_already_covers_is_not_read_again() {
        let wanted = tx_bit(EvmTransactionField::Gas);
        let known = TestKnown::default();
        known.insert_evm_txs_covering(
            vec![Transaction {
                block_number: Some(50u64.into()),
                transaction_index: Some(0u64.into()),
                ..Default::default()
            }],
            wanted,
        );
        let plan = plan_transactions(&refs_for(50, 0, wanted), &known, wanted);
        assert_eq!(planned_keys(&plan), Vec::<TxKey>::new());
    }

    #[test]
    fn a_field_that_came_back_null_still_counts_as_covered() {
        // `to` is null on a contract creation. Judged by stored values alone
        // the row would look unfetched and be requested on every later page.
        let wanted = tx_bit(EvmTransactionField::To);
        let known = TestKnown::default();
        known.insert_evm_txs_covering(
            vec![Transaction {
                block_number: Some(50u64.into()),
                transaction_index: Some(0u64.into()),
                to: None,
                ..Default::default()
            }],
            wanted,
        );
        let plan = plan_transactions(&refs_for(50, 0, wanted), &known, wanted);
        assert_eq!(planned_keys(&plan), Vec::<TxKey>::new());
    }

    #[test]
    fn one_item_selecting_nothing_does_not_widen_anothers_fetch() {
        // Masks are unioned per key, not taken across the whole partition, so an
        // event that selects no transaction fields adds no requests.
        let mut refs = PageRefs::default();
        refs.add(
            50,
            0,
            &hash(0xbb),
            None,
            &hash(0xcc),
            SelectedFields {
                block_mask: 0,
                tx_mask: 0,
            },
        );
        refs.add(
            50,
            1,
            &hash(0xbb),
            None,
            &hash(0xdd),
            SelectedFields {
                block_mask: 0,
                tx_mask: tx_bit(EvmTransactionField::Gas),
            },
        );
        let plan = plan_transactions(
            &refs,
            &TestKnown::default(),
            tx_bit(EvmTransactionField::Gas),
        );
        assert_eq!(planned_keys(&plan), vec![(50, 1)]);
    }

    #[test]
    fn two_logs_disagreeing_on_a_blocks_hash_both_reach_the_page() {
        // One `eth_getLogs` per selection means a page's responses can straddle
        // a reorg. Keeping only the first hash would let the two forks' items
        // merge into one accepted page; keeping both makes the page conflict
        // with itself, which is what forces the retry.
        let mut refs = PageRefs::default();
        for (index, block_hash) in [(0u32, hash(0xaa)), (1, hash(0xbb)), (2, hash(0xaa))] {
            refs.add(
                50,
                index,
                &block_hash,
                None,
                &hash(0xcc),
                SelectedFields {
                    block_mask: 0,
                    tx_mask: 0,
                },
            );
        }
        assert_eq!(refs.blocks[&50].log_hashes, vec![hash(0xaa), hash(0xbb)]);
    }

    #[test]
    fn a_block_takes_its_timestamp_from_its_logs_only_when_every_log_agrees() {
        // Each selection's `eth_getLogs` can be answered by a different node,
        // and one may not send the field or send another value.
        let fold = |carried: &[Option<u64>]| {
            carried
                .iter()
                .fold(LogTimestamp::NoLogs, |folded, &timestamp| {
                    folded.with(timestamp)
                })
        };
        assert_eq!(
            [
                fold(&[Some(7), Some(7)]),
                fold(&[Some(7), None]),
                fold(&[None, Some(7)]),
                fold(&[Some(7), Some(8)]),
            ],
            [
                LogTimestamp::Agreed(7),
                LogTimestamp::Unknown,
                LogTimestamp::Unknown,
                LogTimestamp::Unknown,
            ]
        );
    }

    #[test]
    fn rows_read_from_the_same_responses_are_planned_as_one_group() {
        // Grouping is what keeps the per-row work off the hot path: the field
        // list is resolved once per group and the rows merge in one batch. Two
        // selections that differ but are answered by the same request share a
        // group, since what they are decoded for no longer depends on the row.
        let mut refs = PageRefs::default();
        let gas = tx_bit(EvmTransactionField::Gas);
        let input = tx_bit(EvmTransactionField::Input);
        let gas_used = tx_bit(EvmTransactionField::GasUsed);
        for (index, mask) in [(0u32, gas), (1, input), (2, gas_used)] {
            refs.add(
                50,
                index,
                &hash(0xbb),
                None,
                &hash(0xc0 + u8::try_from(index).unwrap()),
                SelectedFields {
                    block_mask: 0,
                    tx_mask: mask,
                },
            );
        }
        let mut sizes: Vec<usize> = plan_transactions(&refs, &TestKnown::default(), 0)
            .iter()
            .map(|group| group.entries.len())
            .collect();
        sizes.sort_unstable();
        assert_eq!(sizes, vec![1, 2]);
    }

    #[test]
    fn a_block_is_read_for_every_field_the_chain_selects() {
        // The response carries them whether or not they are decoded, and a page
        // that asks for one of them later must not have to ask again.
        let miner = block_bit(EvmBlockField::Miner);
        let gas_used = block_bit(EvmBlockField::GasUsed);
        let read = BlockRead::for_chain(miner | gas_used);
        assert_eq!(
            (read.covering, read.fields, read.selected),
            (
                miner | gas_used | BLOCK_OBSERVATION_MASK,
                fields_in_mask::<EvmBlockField>(miner | gas_used | BLOCK_OBSERVATION_MASK),
                fields_in_mask::<EvmBlockField>(miner | gas_used),
            )
        );
    }

    #[test]
    fn a_page_is_served_from_what_an_earlier_pages_read_left_behind() {
        // The payoff, end to end: one page reads block 50 for its own field,
        // the store records what that read covered, and a page selecting a
        // different field of the same block plans no request for it.
        let miner = block_bit(EvmBlockField::Miner);
        let gas_used = block_bit(EvmBlockField::GasUsed);
        let read = BlockRead::for_chain(miner | gas_used);
        let known = TestKnown::default();
        let first = plan_blocks(
            &refs_for(50, miner, 0),
            &[],
            &known,
            LogTimestampVerdict::Unverified,
        );
        known.insert_evm_blocks_covering(
            vec![Block {
                number: Some(50),
                ..Default::default()
            }],
            read.covering,
        );
        let second = plan_blocks(
            &refs_for(50, gas_used, 0),
            &[],
            &known,
            LogTimestampVerdict::Unverified,
        );
        assert_eq!(
            (planned_numbers(&first), planned_numbers(&second)),
            (vec![50], vec![])
        );
    }

    #[test]
    fn a_transaction_is_read_for_every_chain_field_its_responses_carry() {
        // `input` rides the same `eth_getTransactionByHash` the page already
        // pays for, so it is decoded too, but `gasUsed` is on the receipt, and
        // widening to it would cost a request this page never needed.
        let gas = tx_bit(EvmTransactionField::Gas);
        let input = tx_bit(EvmTransactionField::Input);
        let gas_used = tx_bit(EvmTransactionField::GasUsed);
        let plan = plan_transactions(
            &refs_for(50, 0, gas),
            &TestKnown::default(),
            gas | input | gas_used,
        );
        assert_eq!(
            plan.iter()
                .map(|group| (group.covering, group.reads))
                .collect::<Vec<_>>(),
            vec![(
                gas | input,
                ResponsesToRead {
                    transaction: true,
                    receipt: false
                }
            )]
        );
    }

    #[test]
    fn a_chain_wide_selection_never_turns_into_a_request_of_its_own() {
        // The rule the widening lives under: what the chain selects decides how
        // much of a response is read, never whether one is read. A page whose
        // every field comes off the log still costs nothing.
        let plan = plan_transactions(
            &refs_for(50, 0, tx_bit(EvmTransactionField::Hash)),
            &TestKnown::default(),
            tx_bit(EvmTransactionField::Gas) | tx_bit(EvmTransactionField::GasUsed),
        );
        assert_eq!(planned_keys(&plan), Vec::<TxKey>::new());
    }

    #[test]
    fn fields_that_cost_more_than_the_response_are_left_to_the_page_that_wants_them() {
        // `effectiveGasPrice` falls back to a second request on chains predating
        // EIP-1559, and the list-shaped fields are the only ones whose decoding
        // is more than a word. None is worth reading for a page that did not ask.
        let gas = tx_bit(EvmTransactionField::Gas);
        let plan = plan_transactions(
            &refs_for(50, 0, gas),
            &TestKnown::default(),
            gas | TX_EAGER_EXCLUDED_MASK,
        );
        assert_eq!(
            plan.iter().map(|group| group.covering).collect::<Vec<_>>(),
            vec![gas]
        );
    }

    #[test]
    fn a_page_that_wants_an_excluded_field_is_still_read_for_it() {
        // Excluded from the widening, not from the selection.
        let access_list = tx_bit(EvmTransactionField::AccessList);
        let plan = plan_transactions(
            &refs_for(50, 0, access_list),
            &TestKnown::default(),
            access_list,
        );
        assert_eq!(
            plan.iter().map(|group| group.covering).collect::<Vec<_>>(),
            vec![access_list]
        );
    }

    #[test]
    fn the_carrier_of_the_selected_fields_decides_which_responses_are_read() {
        let plans = (
            // Transaction-only.
            ResponsesToRead::for_mask(tx_bit(EvmTransactionField::Input)),
            // Receipt-only.
            ResponsesToRead::for_mask(tx_bit(EvmTransactionField::GasUsed)),
            // One of each.
            ResponsesToRead::for_mask(
                tx_bit(EvmTransactionField::Input) | tx_bit(EvmTransactionField::GasUsed),
            ),
            // Carried by both, so the transaction alone answers it.
            ResponsesToRead::for_mask(tx_bit(EvmTransactionField::From)),
            // Carried by both, alongside a receipt-only field: no second request.
            ResponsesToRead::for_mask(
                tx_bit(EvmTransactionField::From) | tx_bit(EvmTransactionField::GasUsed),
            ),
        );
        assert_eq!(
            plans,
            (
                ResponsesToRead {
                    transaction: true,
                    receipt: false
                },
                ResponsesToRead {
                    transaction: false,
                    receipt: true
                },
                ResponsesToRead {
                    transaction: true,
                    receipt: true
                },
                ResponsesToRead {
                    transaction: true,
                    receipt: false
                },
                ResponsesToRead {
                    transaction: false,
                    receipt: true
                },
            )
        );
    }
}

#[cfg(test)]
mod shared_read_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    /// A JSON-RPC server that answers every request with a block after
    /// `delay`, counting what it served.
    async fn rpc_server(delay: Duration, served: Arc<AtomicUsize>) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let served = served.clone();
                tokio::spawn(async move {
                    let mut buffered = Vec::new();
                    while let Ok(Some(_)) =
                        crate::sources::testing::mock_http::read_request(&mut stream, &mut buffered)
                            .await
                    {
                        tokio::time::sleep(delay).await;
                        served.fetch_add(1, Ordering::SeqCst);
                        crate::sources::testing::mock_http::write_response(
                            &mut stream,
                            200,
                            &[("Content-Type", "application/json")],
                            br#"{"jsonrpc":"2.0","id":1,"result":{"number":"0x1"}}"#,
                        )
                        .await
                        .unwrap();
                    }
                });
            }
        });
        url
    }

    fn client(url: String) -> Arc<JsonRpcClient> {
        Arc::new(
            JsonRpcClient::new(
                url,
                5_000,
                crate::sources::request_pacer::RequestPacer::fixed(10),
                None,
            )
            .unwrap(),
        )
    }

    #[tokio::test]
    async fn callers_sharing_one_read_bill_it_once() {
        // Two partitions at the head read the same block at once. One request
        // goes out, and the source's metrics must count exactly one.
        let served = Arc::new(AtomicUsize::new(0));
        let client = client(rpc_server(Duration::from_millis(30), served.clone()).await);
        let fetches = Fetches::default();
        let (first, second) = tokio::join!(
            require(&client, &fetches, FetchKey::Block(1), 1),
            require(&client, &fetches, FetchKey::Block(1), 1),
        );
        assert_eq!(
            (
                first.is_ok(),
                second.is_ok(),
                served.load(Ordering::SeqCst),
                client.take_stats().len(),
            ),
            (true, true, 1, 1)
        );
    }

    #[tokio::test]
    async fn a_read_whose_creator_gave_up_is_still_billed_once_it_answers() {
        // The call that issued the request gives up; another that joined it
        // drives it to the end, and the request it cost still reaches the
        // source's metrics.
        let served = Arc::new(AtomicUsize::new(0));
        let client = client(rpc_server(Duration::from_millis(100), served.clone()).await);
        let fetches = Fetches::default();
        let cancelled = tokio::time::timeout(
            Duration::from_millis(30),
            require(&client, &fetches, FetchKey::Block(1), 1),
        );
        let joined = async {
            tokio::time::sleep(Duration::from_millis(1)).await;
            require(&client, &fetches, FetchKey::Block(1), 1).await
        };
        let (cancelled, joined) = tokio::join!(cancelled, joined);
        assert_eq!(
            (
                cancelled.is_err(),
                joined.is_ok(),
                served.load(Ordering::SeqCst),
                client.take_stats().len(),
            ),
            (true, true, 1, 1)
        );
    }
}
