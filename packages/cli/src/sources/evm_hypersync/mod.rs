use std::sync::{Arc, Once};

use anyhow::{Context, Result};
use arrow::array::{Array, BinaryArray, RecordBatch, UInt8Array, UInt64Array};
use hypersync_client::{
    format::{Address, LogArgument},
    net_types, simple_types,
};

use crate::address_store::AddressSet;
use crate::chain_buffer::{
    self, ChainBuffer, Ecosystem, EvmRegistrations, Shared,
    matching::EvmMatcher,
    matching::transactions::TransactionMatcher,
    page::{Page, PageData},
    selection::evm::BuiltLogSelection,
    tables::evm::{LogRow, LogView},
};
use crate::ecosystems::evm::fields::{
    EvmBlockField, EvmTransactionField, block_field_missing, fields_in_mask,
    transaction_field_missing,
};
use crate::ecosystems::evm::format::map_i64;
use crate::ecosystems::evm::log_filter::LogContent;
use crate::js_number::u64_to_js;
use crate::sources::block_hash_pagination::{HashPage, paginate_block_hashes};
use crate::sources::failure::ClientError;
use crate::sources::request_stats::RequestStat;

#[cfg(test)]
mod block_handler_tests;
pub(crate) mod config;
mod field_selection;
#[cfg(test)]
mod served_page_tests;
#[cfg(test)]
mod source_tests;
mod transaction_selection;
mod transport;

use crate::arrow_columns::{bytes_at, fixed_bytes_at, primitive_at, typed_column, u64_at};
use crate::ecosystems::field_conditions::{AllowedValues, FieldConditions};
pub(crate) use config::ClientConfig;
use field_selection::field_selection;
use net_types::LogField;
use transport::{QueryOutcome, Transport};

static LOGGER_INIT: Once = Once::new();

/// The client logs through the `log` facade, which has one logger per
/// process, so only the first client's filter takes effect.
fn init_logger(filter: &str) {
    LOGGER_INIT.call_once(|| {
        env_logger::Builder::new()
            .parse_filters(filter)
            .target(env_logger::Target::Pipe(Box::new(crate::tui::LogWriter)))
            .init();
    });
}

pub(crate) fn rate_limited(info: &hypersync_client::RateLimitInfo) -> ClientError {
    ClientError::RateLimited {
        reset_ms: info.suggested_wait_secs().unwrap_or(1) * 1000,
    }
}

/// The first line of a client error: the client embeds a `{:?}` dump (a full
/// backtrace when RUST_BACKTRACE is set) in its message.
pub(crate) fn first_line(error: &anyhow::Error) -> String {
    let message = format!("{error}");
    message.lines().next().unwrap_or_default().to_string()
}

pub(crate) struct EvmHyperSyncClient {
    transport: Transport,
    chain: Arc<Shared>,
    evm: Arc<EvmRegistrations>,
}

impl EvmHyperSyncClient {
    /// Execute one raw HyperSync page. Public methods decide how much of the
    /// response to convert for their specific caller.
    async fn get_raw(&self, query: net_types::Query) -> Result<transport::Response, ClientError> {
        match self
            .transport
            .query(&query)
            .await
            .context("run inner query")?
        {
            QueryOutcome::Response(response) => Ok(response),
            QueryOutcome::RateLimited(info) => Err(rate_limited(&info)),
        }
    }

    pub(crate) fn new(
        cfg: ClientConfig,
        user_agent: String,
        buffer: &ChainBuffer,
    ) -> anyhow::Result<EvmHyperSyncClient> {
        init_logger(&cfg.log_filter);
        let chain = buffer.shared();
        let evm = chain.evm()?;
        let transport = cfg.into_transport(user_agent).context("build client")?;
        Ok(EvmHyperSyncClient {
            transport,
            chain,
            evm,
        })
    }

    pub(crate) async fn get_height(&self) -> Result<u64, ClientError> {
        self.transport.height().await.map_err(|error| {
            ClientError::Other(anyhow::anyhow!(
                "Failed to get HyperSync height: {}",
                first_line(&error)
            ))
        })
    }

    /// Fetch the complete inclusive range spanning `block_numbers` into one
    /// response store. Query construction, pagination, and the no-progress
    /// retry stay on the Rust side so block-only response data never needs to
    /// cross into ReScript.
    pub(crate) async fn get_block_hashes(
        &self,
        block_numbers: &[u32],
    ) -> (Result<Page, ClientError>, Vec<RequestStat>) {
        let aggregate = Page::from_data(PageData::new(Ecosystem::Evm));
        let (result, request_stats) = paginate_block_hashes(
            block_numbers,
            &aggregate,
            |request_from, to_block_exclusive| async move {
                let query = net_types::Query {
                    from_block: request_from,
                    to_block: Some(to_block_exclusive),
                    include_all_blocks: true,
                    field_selection: field_selection(
                        &[EvmBlockField::Number, EvmBlockField::Hash],
                        &[],
                        &[],
                    ),
                    ..Default::default()
                };
                let response = self.get_raw(query).await?;
                let (next, page) = block_hash_page(response)?;
                // `include_all_blocks` leaves no gaps, so the last block the
                // page covered is the one before where it stopped.
                Ok(HashPage {
                    next,
                    last_returned: next.checked_sub(1),
                    page,
                })
            },
        )
        .await;
        (result.map(|()| aggregate), request_stats)
    }

    pub(crate) async fn get_items(
        &self,
        params: ItemsQuery,
        address_set: &AddressSet,
        buffer: &ChainBuffer,
    ) -> Result<(ItemsResponse, Page), ClientError> {
        let client_filtered =
            crate::address_store::client_filtered_contracts::ClientFilteredContracts::from_vec(
                params.client_filtered_contracts.unwrap_or_default(),
            );
        let selects_logs = !params.on_event_registration_indexes.is_empty();
        let transaction_registrations = if params.on_transaction_registration_indexes.is_empty() {
            &[]
        } else {
            self.chain.transaction_matcher.registrations()
        };
        let selects_transactions = !transaction_registrations.is_empty();
        let built_transactions = transaction_selection::build(transaction_registrations);
        let built = self.evm.selection.build(
            &params.on_event_registration_indexes,
            address_set,
            &client_filtered,
        )?;
        let block_query = self.chain.schedule.plan(
            &params.on_block_registration_indexes,
            params.from_block,
            params.to_block,
            !selects_logs && !selects_transactions,
            params.reorgable_from,
            |block, mask| buffer.has_block_fields(block, mask),
        )?;
        let block_selection = &block_query.selection;
        if let Some(next_block) = block_query.unread_until() {
            let next_block = i64::try_from(next_block).context("convert next_block")?;
            return Ok((
                ItemsResponse {
                    // No request was made, so the source learned no height.
                    archive_height: None,
                    next_block,
                    response_blocks: 0,
                },
                Page::from_data(PageData::new(Ecosystem::Evm)),
            ));
        }

        let mut requested_transaction_fields = built.transaction_fields;
        for &field in &built_transactions.transaction_fields {
            push_unique(&mut requested_transaction_fields, field);
        }
        let mut block_fields = built.block_fields;
        // Force-add the always-required block fields, then validate the full
        // set. Validating the forced fields (not just the selection's) is what
        // guarantees the consumer's unconditional number/timestamp/hash reads
        // (the presence check, not the request, is the guarantee).
        for field in fields_in_mask::<EvmBlockField>(block_selection.mask())
            .into_iter()
            .chain(built_transactions.block_fields.iter().copied())
            .chain(REQUIRED_BLOCK_FIELDS.iter().copied())
        {
            if !block_fields.contains(&field) {
                block_fields.push(field);
            }
        }
        let validated_block_fields = block_fields;

        let logs = if selects_logs {
            built
                .log_selections
                .iter()
                .map(log_selection_from_built)
                .collect::<Result<Vec<_>>>()
                .context("parse query")?
        } else {
            Vec::new()
        };
        let mut field_selection = field_selection(
            &validated_block_fields,
            if selects_logs || selects_transactions {
                &requested_transaction_fields
            } else {
                &[]
            },
            // Everything get_items reads off the log: decode inputs, the
            // flattened item fields, and the transaction-store keys.
            if selects_logs {
                &[
                    LogField::Address,
                    LogField::Data,
                    LogField::LogIndex,
                    LogField::Topic0,
                    LogField::Topic1,
                    LogField::Topic2,
                    LogField::Topic3,
                    LogField::BlockNumber,
                    LogField::TransactionIndex,
                ]
            } else {
                &[]
            },
        );
        // Transactions are accumulated into the store keyed by
        // (blockNumber, transactionIndex), so those keys must come back on each
        // transaction row whenever any transaction field is requested, or a
        // transaction handler runs on rows of none.
        if !field_selection.transaction.is_empty() || selects_transactions {
            field_selection.transaction.extend([
                net_types::TransactionField::BlockNumber,
                net_types::TransactionField::TransactionIndex,
            ]);
        }
        let query = net_types::Query {
            from_block: block_query.from_block,
            to_block: block_query.to_block.map(|b| b + 1),
            logs,
            transactions: if selects_transactions {
                built_transactions.selections()
            } else {
                Vec::new()
            },
            field_selection,
            include_all_blocks: block_query.include_all_blocks(),
            ..Default::default()
        };

        let response = self.get_raw(query).await?;
        let response_blocks = u64_to_js(
            response
                .blocks
                .iter()
                .map(RecordBatch::num_rows)
                .sum::<usize>() as u64,
        );

        let next_block = response.next_block;
        // The range the page covered: `include_all_blocks` leaves no gaps in it.
        let handler_blocks = block_selection.blocks_run_on(block_query.from_block..next_block);
        let matcher = &self.evm.matcher;
        let transaction_matcher = selects_transactions.then_some(&self.chain.transaction_matcher);
        // Inline rather than `block_in_place`: matching reads the columns in
        // place, and handing the worker's slot to a fresh thread on every page
        // cost more than the work.
        let mut page = process_response(
            &response.blocks,
            &response.transactions,
            &response.logs,
            matcher,
            transaction_matcher,
            &validated_block_fields,
            &requested_transaction_fields,
            &handler_blocks,
        )?;

        // The rollback guard's blocks are reorg-detection inputs like any
        // other: the guard's head block covers the tip of the scanned range,
        // and the parent of the first in-memory block the seam right below it.
        if let Some(guard) = &response.rollback_guard {
            add_rollback_guard_blocks(&mut page, guard);
        }

        let items = ItemsResponse {
            archive_height: response
                .archive_height
                .map(|h| h.try_into())
                .transpose()
                .context("convert archive_height")?,
            next_block: i64::try_from(block_query.fetched_until(next_block))
                .context("convert next_block")?,
            response_blocks,
        };
        Ok((items, Page::from_data(page)))
    }
}

/// The whole per-query input for `get_items` beside the partition's address
/// set: the block range and what it selects from each table. Log selections,
/// field selection, and the matching index are all derived internally from the
/// registrations passed at construction and the set.
pub(crate) struct ItemsQuery {
    pub from_block: i64,
    /// Inclusive; `None` queries to the end of available data.
    pub to_block: Option<i64>,
    /// The event registrations selecting logs, by the index the client was
    /// constructed with. Empty selects no logs.
    pub on_event_registration_indexes: Vec<i64>,
    /// The block handlers selecting blocks, by the index the client was
    /// constructed with. Empty selects no more blocks than the logs come from,
    /// unless the range reaches `reorgable_from`.
    pub on_block_registration_indexes: Vec<i64>,
    /// The transaction handlers selecting transactions. Empty selects none
    /// beyond the logs' own.
    pub on_transaction_registration_indexes: Vec<i64>,
    /// Contract names to fetch address-free even though their registrations
    /// depend on addresses (client-side filtering). Absent or empty
    /// means every address-dependent contract is filtered server-side.
    pub client_filtered_contracts: Option<Vec<String>>,
    /// Blocks at or above this number can still be reorged on the chain. A
    /// page reaching them must link to the page before it for reorg
    /// detection, so it reads every block of its range. Absent when the whole
    /// range is final.
    pub reorgable_from: Option<i64>,
}

fn log_selection_from_built(built: &BuiltLogSelection) -> Result<net_types::LogSelection> {
    let address = built
        .addresses()
        .iter()
        .map(|address| Address::try_from(address.as_str()))
        .collect::<std::result::Result<Vec<_>, _>>()
        .context("Failed to parse address")?;
    let mut topics = arrayvec::ArrayVec::new();
    for topic_vec in &built.topics {
        if topics.is_full() {
            anyhow::bail!("Log filter has more than 4 topics");
        }
        let parsed_topics = topic_vec
            .iter()
            .map(|topic| LogArgument::try_from(topic.as_str()))
            .collect::<std::result::Result<Vec<_>, _>>()
            .context("Failed to parse topic")?;
        topics.push(parsed_topics);
    }
    Ok(net_types::LogSelection::new(net_types::LogFilter {
        address,
        address_filter: None,
        topics,
    }))
}

/// What a page covered. Its rows are in the `Page` returned beside it.
pub(crate) struct ItemsResponse {
    pub archive_height: Option<i64>,
    pub next_block: i64,
    /// Blocks the server returned for this query, before the page drops the
    /// ones no kept log joins to. The server returns one block per number, so this is a
    /// distinct count.
    pub response_blocks: i64,
}

/// Convert only the two values needed by the block-hash paginator. Raw blocks
/// move directly into the response store without constructing napi block DTOs.
fn block_hash_page(response: transport::Response) -> Result<(u64, PageData)> {
    let mut page = PageData::new(Ecosystem::Evm);
    let mut rows = page.blocks.builder();
    for batch in &response.blocks {
        let columns = ObservedBlockColumns::of(batch)?;
        for row in 0..batch.num_rows() {
            if let Some(number) = u64_at(columns.number, row) {
                chain_buffer::tables::evm::push_observed_block(
                    &mut rows,
                    number,
                    fixed_bytes_at(columns.hash, row, 32, "block.hash")?,
                    None,
                );
            }
        }
    }
    page.add_blocks(rows.finish());
    Ok((response.next_block, page))
}

/// The guard's head block, with its time, and the parent of the first block
/// the server holds in memory.
fn add_rollback_guard_blocks(page: &mut PageData, guard: &net_types::RollbackGuard) {
    let mut rows = page.blocks.builder();
    chain_buffer::tables::evm::push_observed_block(
        &mut rows,
        guard.block_number,
        Some(guard.hash.as_slice()),
        u64::try_from(guard.timestamp).ok(),
    );
    if guard.first_block_number > 0 {
        chain_buffer::tables::evm::push_observed_block(
            &mut rows,
            guard.first_block_number - 1,
            Some(guard.first_parent_hash.as_slice()),
            None,
        );
    }
    page.add_blocks(rows.finish());
}

pub(super) fn push_unique<T: PartialEq>(values: &mut Vec<T>, value: T) {
    if !values.contains(&value) {
        values.push(value);
    }
}

/// Keys sorted and deduplicated, looked up by binary search.
fn sorted_set<T: Ord>(mut keys: Vec<T>) -> Vec<T> {
    keys.sort_unstable();
    keys.dedup();
    keys
}

/// Builds the page: the logs some registration matches now, the
/// transactions they belong to or a transaction handler runs on, and the
/// blocks of the range, each validated for the fields the query asked for. A
/// block a kept row or a block handler reads keeps every field fetched; any
/// other keeps its number, hash and time for reorg detection and progress.
/// Returns `ClientError::MissingFields` when the source omitted a requested
/// non-nullable field or a joined row.
fn process_response(
    blocks: &[RecordBatch],
    transactions: &[RecordBatch],
    logs: &[RecordBatch],
    matcher: &EvmMatcher,
    transaction_matcher: Option<&TransactionMatcher>,
    validated_block_fields: &[EvmBlockField],
    requested_transaction_fields: &[EvmTransactionField],
    handler_blocks: &[u64],
) -> std::result::Result<PageData, ClientError> {
    let mut missing: Vec<String> = Vec::new();
    let mut page = PageData::new(Ecosystem::Evm);

    let mut referenced_transactions: Vec<(u64, u32)> = Vec::new();
    let mut registering_blocks = Vec::new();
    let mut log_rows = page.events.builder();
    {
        let store = matcher.read_store();
        // Every fetched log is matched here, most of them to be dropped under
        // client-side filtering, so a log is read in place and only a kept one
        // is copied.
        for batch in logs {
            let columns = LogColumns::of(batch)?;
            for row in 0..batch.num_rows() {
                let block_number =
                    u64_at(columns.block_number, row).context("log.blockNumber missing")?;
                let transaction_index = u64_at(columns.transaction_index, row)
                    .context("log.transactionIndex missing")?;
                let transaction_index = u32::try_from(transaction_index).with_context(|| {
                    format!(
                        "log.transactionIndex {transaction_index} is past {}",
                        u32::MAX
                    )
                })?;
                let address = fixed_bytes_at(columns.address, row, 20, "log.address")?
                    .context("log.address missing")?;
                let mut topics = [None; 4];
                for (position, topic) in topics.iter_mut().enumerate() {
                    *topic = fixed_bytes_at(columns.topics[position], row, 32, "log.topic")?;
                }
                let data = bytes_at(columns.data, row).unwrap_or(&[]);
                let view = LogView {
                    block_number,
                    address,
                    content: LogContent { topics, data },
                };
                let found = matcher.classify(&view, &store);
                if !found.kept {
                    continue;
                }
                if found.registers {
                    registering_blocks.push(block_number);
                }
                referenced_transactions.push((block_number, transaction_index));
                chain_buffer::tables::evm::push_log_row(
                    &mut log_rows,
                    &LogRow {
                        block_number,
                        log_index: u64_at(columns.log_index, row)
                            .context("log.logIndex missing")?,
                        transaction_index,
                        address,
                        topics,
                        data,
                    },
                );
            }
        }
    }
    page.add_events(log_rows.finish());
    page.add_registering_blocks(registering_blocks);

    let referenced_transactions = sorted_set(referenced_transactions);
    let mut handled_transactions: Vec<(u64, u32)> = Vec::new();
    if !requested_transaction_fields.is_empty() || transaction_matcher.is_some() {
        let fetched = EvmTransactionField::mask_of(requested_transaction_fields.iter().copied());
        let mut kept = Vec::new();
        let mut rows = page.transactions.builder();
        for batch in transactions {
            let block_numbers = typed_column::<UInt64Array>(batch, "block_number")?;
            let transaction_indexes = typed_column::<UInt64Array>(batch, "transaction_index")?;
            let filtered_columns = transaction_matcher
                .map_or(&[][..], TransactionMatcher::registrations)
                .iter()
                .map(|registration| {
                    FilteredTransactionColumns::of(
                        batch,
                        &registration.conditions.transaction,
                        &mut missing,
                    )
                })
                .collect::<Result<Vec<_>>>()?;
            for row in 0..batch.num_rows() {
                // A row without its key backs no log; if a kept log wanted it,
                // the coverage check below reports the transaction missing. A
                // transaction selection returned it as one the handlers may run
                // on, and nothing later would notice it dropped.
                let (Some(block_number), Some(transaction_index)) =
                    (u64_at(block_numbers, row), u64_at(transaction_indexes, row))
                else {
                    if transaction_matcher.is_some() {
                        let name = if u64_at(block_numbers, row).is_none() {
                            "blockNumber"
                        } else {
                            "transactionIndex"
                        };
                        push_unique(&mut missing, format!("transaction.{name}"));
                    }
                    continue;
                };
                let transaction_index = u32::try_from(transaction_index).with_context(|| {
                    format!(
                        "transaction.transactionIndex {transaction_index} is past {}",
                        u32::MAX
                    )
                })?;
                let key = (block_number, transaction_index);
                let referenced = referenced_transactions.binary_search(&key).is_ok();
                // Checked in place: only a row the page keeps is read whole.
                if !referenced && transaction_matcher.is_none() {
                    continue;
                }
                let handled = filtered_columns
                    .iter()
                    .any(|columns| columns.match_row(row, transaction_index));
                if handled {
                    handled_transactions.push(key);
                } else if !referenced {
                    continue;
                }
                let tx = read_transaction(batch, row)?;
                for &field in requested_transaction_fields {
                    if let Some(name) = transaction_field_missing(&tx, field) {
                        push_unique(&mut missing, format!("transaction.{}", name));
                    }
                }
                kept.push(key);
                chain_buffer::tables::evm::push_transaction(&mut rows, &tx, fetched)?;
            }
        }
        page.add_transactions(rows.finish());
        let kept = sorted_set(kept);
        for key in &referenced_transactions {
            if kept.binary_search(key).is_err() {
                push_unique(&mut missing, "transaction".into());
            }
        }
    }

    let referenced_blocks = sorted_set(
        referenced_transactions
            .iter()
            .chain(&handled_transactions)
            .map(|(block_number, _)| *block_number)
            .chain(handler_blocks.iter().copied())
            .collect(),
    );
    let is_referenced = |number: u64| referenced_blocks.binary_search(&number).is_ok();
    // A block a kept row reads is read whole; any other block only for its
    // number, hash and time, in place.
    let mut returned_blocks = Vec::new();
    for batch in blocks {
        let columns = ObservedBlockColumns::of(batch)?;
        for row in 0..batch.num_rows() {
            let number = u64_at(columns.number, row);
            let block = if number.is_some_and(is_referenced) {
                let block = read_block(batch, row)?;
                for &field in validated_block_fields {
                    if let Some(name) = block_field_missing(&block, field) {
                        push_unique(&mut missing, format!("block.{}", name));
                    }
                }
                ReturnedBlock::Read(Box::new(block))
            } else {
                let observed = ObservedBlock {
                    number,
                    hash: fixed_bytes_at(columns.hash, row, 32, "block.hash")?,
                    timestamp: bytes_at(columns.timestamp, row),
                };
                for &field in validated_block_fields {
                    if let Some(name) = observed.required_field_missing(field) {
                        push_unique(&mut missing, format!("block.{}", name));
                    }
                }
                ReturnedBlock::Observed(observed)
            };
            returned_blocks.push(block);
        }
    }
    if !validated_block_fields.is_empty() {
        let present_block_numbers = sorted_set(
            returned_blocks
                .iter()
                .filter_map(ReturnedBlock::number)
                .collect(),
        );
        for block_number in &referenced_blocks {
            if present_block_numbers.binary_search(block_number).is_err() {
                push_unique(&mut missing, "block".into());
            }
        }
    }
    if !missing.is_empty() {
        return Err(ClientError::MissingFields(missing));
    }

    let fetched = EvmBlockField::mask_of(validated_block_fields.iter().copied());
    let mut rows = page.blocks.builder();
    for block in returned_blocks {
        match block {
            ReturnedBlock::Read(block) => {
                chain_buffer::tables::evm::push_block(&mut rows, &block, fetched)
            }
            ReturnedBlock::Observed(ObservedBlock {
                number: Some(number),
                hash,
                timestamp,
            }) => chain_buffer::tables::evm::push_observed_block(
                &mut rows,
                number,
                hash,
                timestamp
                    .and_then(|time| map_i64(Some(&time)).ok().flatten())
                    .and_then(|time| u64::try_from(time).ok()),
            ),
            ReturnedBlock::Observed(ObservedBlock { number: None, .. }) => {}
        }
    }
    page.add_blocks(rows.finish());
    Ok(page)
}

/// The columns of the log table a page reads.
struct LogColumns<'a> {
    block_number: Option<&'a UInt64Array>,
    log_index: Option<&'a UInt64Array>,
    transaction_index: Option<&'a UInt64Array>,
    address: Option<&'a BinaryArray>,
    data: Option<&'a BinaryArray>,
    topics: [Option<&'a BinaryArray>; 4],
}

impl<'a> LogColumns<'a> {
    fn of(batch: &'a RecordBatch) -> Result<Self> {
        Ok(LogColumns {
            block_number: typed_column(batch, "block_number")?,
            log_index: typed_column(batch, "log_index")?,
            transaction_index: typed_column(batch, "transaction_index")?,
            address: typed_column(batch, "address")?,
            data: typed_column(batch, "data")?,
            topics: [
                typed_column(batch, "topic0")?,
                typed_column(batch, "topic1")?,
                typed_column(batch, "topic2")?,
                typed_column(batch, "topic3")?,
            ],
        })
    }
}

struct ObservedBlockColumns<'a> {
    number: Option<&'a UInt64Array>,
    hash: Option<&'a BinaryArray>,
    timestamp: Option<&'a BinaryArray>,
}

impl<'a> ObservedBlockColumns<'a> {
    fn of(batch: &'a RecordBatch) -> Result<Self> {
        Ok(ObservedBlockColumns {
            number: typed_column(batch, "number")?,
            hash: typed_column(batch, "hash")?,
            timestamp: typed_column(batch, "timestamp")?,
        })
    }
}

/// The columns one handler's conditions read, found once per batch.
struct FilteredTransactionColumns<'a> {
    conditions: Vec<(TransactionCells<'a>, &'a AllowedValues)>,
}

enum TransactionCells<'a> {
    /// The row's own index, read by the caller.
    TransactionIndex,
    Bytes(&'a BinaryArray),
    Byte(&'a UInt8Array),
    /// The server serves the chain no such field.
    Missing,
}

impl TransactionCells<'_> {
    fn has_gaps(&self) -> bool {
        match self {
            TransactionCells::TransactionIndex => false,
            TransactionCells::Bytes(column) => column.null_count() > 0,
            TransactionCells::Byte(column) => column.null_count() > 0,
            TransactionCells::Missing => true,
        }
    }
}

impl<'a> FilteredTransactionColumns<'a> {
    fn of(
        batch: &'a RecordBatch,
        conditions: &'a FieldConditions<EvmTransactionField>,
        missing: &mut Vec<String>,
    ) -> Result<Self> {
        let mut cells_of = |field: EvmTransactionField| -> Result<TransactionCells<'a>> {
            use EvmTransactionField::{Status, TransactionIndex, Type};
            if field == TransactionIndex {
                return Ok(TransactionCells::TransactionIndex);
            }
            let column = net_types::TransactionField::from(field);
            let cells = if matches!(field, Status | Type) {
                typed_column(batch, column.as_ref())?.map(TransactionCells::Byte)
            } else {
                typed_column(batch, column.as_ref())?.map(TransactionCells::Bytes)
            };
            let cells = cells.unwrap_or(TransactionCells::Missing);
            // A cell every transaction has, left out, would match no filter on
            // it, which would silently drop the transaction.
            if let Some(name) = transaction_field_missing(&Default::default(), field)
                && cells.has_gaps()
            {
                push_unique(missing, format!("transaction.{name}"));
            }
            Ok(cells)
        };
        Ok(FilteredTransactionColumns {
            conditions: conditions
                .iter()
                .map(|(field, allowed)| Ok((cells_of(field)?, allowed)))
                .collect::<Result<_>>()?,
        })
    }

    fn match_row(&self, row: usize, transaction_index: u32) -> bool {
        self.conditions.iter().all(|(cells, allowed)| {
            let allows = |bytes: &[u8]| allowed.allow_bytes(bytes, |_, _| false);
            match cells {
                TransactionCells::TransactionIndex => allows(&transaction_index.to_be_bytes()),
                TransactionCells::Bytes(column) => bytes_at(Some(column), row).is_some_and(allows),
                TransactionCells::Byte(column) => {
                    primitive_at(Some(column), row).is_some_and(|value| allows(&[value]))
                }
                TransactionCells::Missing => false,
            }
        })
    }
}

/// A block no kept row reads: what reorg detection and progress need of it.
struct ObservedBlock<'a> {
    number: Option<u64>,
    hash: Option<&'a [u8]>,
    timestamp: Option<&'a [u8]>,
}

impl ObservedBlock<'_> {
    /// Only the required fields are demanded of a block nothing reads.
    fn required_field_missing(&self, field: EvmBlockField) -> Option<&'static str> {
        match field {
            EvmBlockField::Number => self.number.is_none().then_some("number"),
            EvmBlockField::Hash => self.hash.is_none().then_some("hash"),
            EvmBlockField::Timestamp => self.timestamp.is_none().then_some("timestamp"),
            EvmBlockField::ParentHash
            | EvmBlockField::Nonce
            | EvmBlockField::Sha3Uncles
            | EvmBlockField::LogsBloom
            | EvmBlockField::TransactionsRoot
            | EvmBlockField::StateRoot
            | EvmBlockField::ReceiptsRoot
            | EvmBlockField::Miner
            | EvmBlockField::Difficulty
            | EvmBlockField::TotalDifficulty
            | EvmBlockField::ExtraData
            | EvmBlockField::Size
            | EvmBlockField::GasLimit
            | EvmBlockField::GasUsed
            | EvmBlockField::Uncles
            | EvmBlockField::BaseFeePerGas
            | EvmBlockField::BlobGasUsed
            | EvmBlockField::ExcessBlobGas
            | EvmBlockField::ParentBeaconBlockRoot
            | EvmBlockField::WithdrawalsRoot
            | EvmBlockField::L1BlockNumber
            | EvmBlockField::SendCount
            | EvmBlockField::SendRoot
            | EvmBlockField::MixHash => None,
        }
    }
}

enum ReturnedBlock<'a> {
    Read(Box<simple_types::Block>),
    Observed(ObservedBlock<'a>),
}

impl ReturnedBlock<'_> {
    fn number(&self) -> Option<u64> {
        match self {
            ReturnedBlock::Read(block) => block.number,
            ReturnedBlock::Observed(observed) => observed.number,
        }
    }
}

fn read_block(batch: &RecordBatch, row: usize) -> Result<simple_types::Block> {
    simple_types::Block::try_from(hypersync_client::arrow_reader::BlockReader::new(
        batch, row,
    )?)
    .context("convert block")
}

fn read_transaction(batch: &RecordBatch, row: usize) -> Result<simple_types::Transaction> {
    simple_types::Transaction::try_from(hypersync_client::arrow_reader::TransactionReader::new(
        batch, row,
    )?)
    .context("convert transaction")
}

/// Block fields the indexer always needs: `number` keys the page's blocks and
/// lets items reference them; the consumer reads `timestamp` and `hash` off
/// every block unconditionally. Force-added to the query and validated for
/// presence regardless of the user's selection.
const REQUIRED_BLOCK_FIELDS: &[EvmBlockField] = &[
    EvmBlockField::Number,
    EvmBlockField::Timestamp,
    EvmBlockField::Hash,
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::address_store::test_support::evm_store;
    use crate::chain_buffer::matching::ContractRegisters;
    use crate::chain_buffer::schedule::BlockHandlerInput;
    use crate::chain_buffer::tables::table::make_key;
    use crate::ecosystems::evm::fields::{EvmBlockField, EvmTransactionField};
    use crate::ecosystems::evm::log_filter::test_support;
    use hypersync_client::simple_types;

    fn empty_matcher() -> EvmMatcher {
        EvmMatcher::new(&[], ContractRegisters::default(), &evm_store(&[])).unwrap()
    }

    // Matches `full_log` (zero topic0, one topic, empty data) to a wildcard
    // registration, so success-path tests keep a log: an unmatched one is
    // dropped.
    fn zero_event_matcher() -> EvmMatcher {
        EvmMatcher::new(
            &[
                crate::ecosystems::evm::registration::OnEventRegistrationInput {
                    index: 0,
                    sighash: Some(format!("0x{}", "00".repeat(32))),
                    topic_count: 1,
                    event_name: "Zero".to_string(),
                    contract_name: "Zero".to_string(),
                    is_wildcard: true,
                    depends_on_addresses: false,
                    start_block: None,
                    joined_row_conditions: Default::default(),
                    referenced_contracts: Default::default(),
                    log_filters: [test_support::topic0(&format!("0x{}", "00".repeat(32)))].into(),
                    block_fields: vec![],
                    transaction_fields: vec![],
                    params: vec![],
                },
            ],
            ContractRegisters::default(),
            &evm_store(&[("Zero", &[])]),
        )
        .unwrap()
    }

    fn logged_blocks(page: &PageData) -> Vec<u64> {
        page.events
            .rows_in_block_range(0, 1 << 30)
            .map(|row| row.block_number())
            .collect()
    }

    fn full_log(block_number: u64) -> simple_types::Log {
        simple_types::Log {
            log_index: Some(0.into()),
            block_number: Some(block_number.into()),
            transaction_index: Some(0u64.into()),
            address: Some(Default::default()),
            data: Some(Default::default()),
            topics: std::iter::once(Some(Default::default())).collect(),
            ..Default::default()
        }
    }

    /// A column for a field some row has, the way the server serves only the
    /// fields a query selects.
    fn u64_column(values: Vec<Option<u64>>) -> Option<arrow::array::ArrayRef> {
        values
            .iter()
            .any(Option::is_some)
            .then(|| Arc::new(UInt64Array::from(values)) as arrow::array::ArrayRef)
    }

    fn bytes_column(values: Vec<Option<&[u8]>>) -> Option<arrow::array::ArrayRef> {
        values
            .iter()
            .any(Option::is_some)
            .then(|| Arc::new(BinaryArray::from(values)) as arrow::array::ArrayRef)
    }

    fn batch(columns: Vec<(&str, Option<arrow::array::ArrayRef>)>) -> RecordBatch {
        RecordBatch::try_from_iter(
            columns
                .into_iter()
                .filter_map(|(name, column)| column.map(|column| (name, column))),
        )
        .unwrap()
    }

    fn blocks_batch(blocks: &[simple_types::Block]) -> RecordBatch {
        batch(vec![
            (
                "number",
                u64_column(blocks.iter().map(|b| b.number).collect()),
            ),
            (
                "hash",
                bytes_column(
                    blocks
                        .iter()
                        .map(|b| b.hash.as_ref().map(|v| v.as_slice()))
                        .collect(),
                ),
            ),
            (
                "timestamp",
                bytes_column(
                    blocks
                        .iter()
                        .map(|b| b.timestamp.as_ref().map(|v| v.as_ref()))
                        .collect(),
                ),
            ),
            (
                "gas_used",
                bytes_column(
                    blocks
                        .iter()
                        .map(|b| b.gas_used.as_ref().map(|v| v.as_ref()))
                        .collect(),
                ),
            ),
        ])
    }

    fn transactions_batch(transactions: &[simple_types::Transaction]) -> RecordBatch {
        batch(vec![
            (
                "block_number",
                u64_column(
                    transactions
                        .iter()
                        .map(|t| t.block_number.map(u64::from))
                        .collect(),
                ),
            ),
            (
                "transaction_index",
                u64_column(
                    transactions
                        .iter()
                        .map(|t| t.transaction_index.map(u64::from))
                        .collect(),
                ),
            ),
            (
                "hash",
                bytes_column(
                    transactions
                        .iter()
                        .map(|t| t.hash.as_ref().map(|v| v.as_slice()))
                        .collect(),
                ),
            ),
        ])
    }

    fn logs_batch(logs: &[simple_types::Log]) -> RecordBatch {
        let topic = |position: usize| {
            bytes_column(
                logs.iter()
                    .map(|log| {
                        log.topics
                            .get(position)
                            .and_then(Option::as_ref)
                            .map(|topic| topic.as_slice())
                    })
                    .collect(),
            )
        };
        batch(vec![
            (
                "log_index",
                u64_column(logs.iter().map(|l| l.log_index.map(u64::from)).collect()),
            ),
            (
                "block_number",
                u64_column(logs.iter().map(|l| l.block_number.map(u64::from)).collect()),
            ),
            (
                "transaction_index",
                u64_column(
                    logs.iter()
                        .map(|l| l.transaction_index.map(u64::from))
                        .collect(),
                ),
            ),
            (
                "address",
                bytes_column(
                    logs.iter()
                        .map(|l| l.address.as_ref().map(|v| v.as_slice()))
                        .collect(),
                ),
            ),
            (
                "data",
                bytes_column(
                    logs.iter()
                        .map(|l| l.data.as_ref().map(|v| v.as_ref()))
                        .collect(),
                ),
            ),
            ("topic0", topic(0)),
            ("topic1", topic(1)),
            ("topic2", topic(2)),
            ("topic3", topic(3)),
        ])
    }

    fn batches<T>(tables: &[Vec<T>], to_batch: fn(&[T]) -> RecordBatch) -> Vec<RecordBatch> {
        tables
            .iter()
            .filter(|rows| !rows.is_empty())
            .map(|rows| to_batch(rows))
            .collect()
    }

    /// `process_response` over rows written as the client's row types, laid
    /// out as the Arrow tables the server would send.
    fn process_rows(
        blocks: Vec<Vec<simple_types::Block>>,
        transactions: Vec<Vec<simple_types::Transaction>>,
        logs: Vec<Vec<simple_types::Log>>,
        matcher: &EvmMatcher,
        transaction_matcher: Option<&TransactionMatcher>,
        validated_block_fields: &[EvmBlockField],
        requested_transaction_fields: &[EvmTransactionField],
        handler_blocks: &[u64],
    ) -> std::result::Result<PageData, ClientError> {
        process_response(
            &batches(&blocks, blocks_batch),
            &batches(&transactions, transactions_batch),
            &batches(&logs, logs_batch),
            matcher,
            transaction_matcher,
            validated_block_fields,
            requested_transaction_fields,
            handler_blocks,
        )
    }

    /// Same shape as `full_log`, but on a topic0 no fixture registration pins,
    /// so it routes nowhere.
    fn unmatched_log(block_number: u64) -> simple_types::Log {
        let mut topic0 = [0u8; 32];
        topic0[31] = 1;
        let topic0 = hypersync_client::format::LogArgument::from(topic0);
        simple_types::Log {
            topics: std::iter::once(Some(topic0)).collect(),
            ..full_log(block_number)
        }
    }

    #[test]
    fn missing_block_field_returns_typed_error() {
        // The server returned no block for the log but the user asked for
        // block.number/hash/timestamp.
        let err = process_rows(
            vec![],
            vec![],
            vec![vec![full_log(1)]],
            &zero_event_matcher(),
            None,
            &[
                EvmBlockField::Number,
                EvmBlockField::Hash,
                EvmBlockField::Timestamp,
            ],
            &[],
            &[],
        )
        .err()
        .expect("expected MissingFields error");

        let ClientError::MissingFields(fields) = err else {
            panic!("unexpected error: {err:?}");
        };
        assert_eq!(fields, vec!["block".to_string()]);
    }

    #[test]
    fn missing_block_field_named_path() {
        // block is present but timestamp is not.
        let block = simple_types::Block {
            number: Some(1),
            hash: Some(Default::default()),
            ..Default::default()
        };
        let err = process_rows(
            vec![vec![block]],
            vec![],
            vec![vec![full_log(1)]],
            &empty_matcher(),
            None,
            &[
                EvmBlockField::Number,
                EvmBlockField::Hash,
                EvmBlockField::Timestamp,
            ],
            &[],
            &[],
        )
        .err()
        .expect("expected MissingFields error");

        let ClientError::MissingFields(fields) = err else {
            panic!("unexpected error: {err:?}");
        };
        assert_eq!(fields, vec!["block.timestamp".to_string()]);
    }

    #[test]
    fn forced_block_fields_validated_even_when_user_requested_none() {
        // get_items force-adds REQUIRED_BLOCK_FIELDS and validates that
        // forced set, so number/timestamp/hash are guaranteed present even when
        // the user's config selected no block fields. Here the user requested
        // nothing yet a missing timestamp is still reported.
        let block = simple_types::Block {
            number: Some(1),
            hash: Some(Default::default()),
            ..Default::default()
        };
        let err = process_rows(
            vec![vec![block]],
            vec![],
            vec![vec![full_log(1)]],
            &empty_matcher(),
            None,
            REQUIRED_BLOCK_FIELDS,
            &[],
            &[],
        )
        .err()
        .expect("expected MissingFields error");

        let ClientError::MissingFields(fields) = err else {
            panic!("unexpected error: {err:?}");
        };
        assert_eq!(fields, vec!["block.timestamp".to_string()]);
    }

    #[test]
    fn nullable_block_field_not_reported() {
        // BaseFeePerGas is inherently nullable: server omitting it must not
        // trigger MissingFields, regardless of whether the user requested it.
        // base_fee_per_gas left None
        let block = simple_types::Block {
            number: Some(1),
            hash: Some(Default::default()),
            timestamp: Some(Default::default()),
            ..Default::default()
        };
        let page = process_rows(
            vec![vec![block]],
            vec![],
            vec![vec![full_log(1)]],
            &zero_event_matcher(),
            None,
            &[
                EvmBlockField::Number,
                EvmBlockField::Hash,
                EvmBlockField::Timestamp,
                EvmBlockField::BaseFeePerGas,
            ],
            &[],
            &[],
        )
        .expect("expected success when only nullable fields are absent");
        assert_eq!(page.events.len(), 1);
    }

    /// Whether or not a log's transaction, which is checked on its own.
    #[test]
    fn a_filtered_field_every_transaction_has_is_reported_when_left_out() {
        let transaction = |hash: Option<[u8; 32]>| simple_types::Transaction {
            block_number: Some(1u64.into()),
            transaction_index: Some(0u64.into()),
            hash: hash.map(Into::into),
            ..Default::default()
        };
        let missing_of = |filter: serde_json::Value, hash: Option<[u8; 32]>| {
            let matcher = TransactionMatcher::new(vec![
                crate::chain_buffer::matching::transactions::test_support::handler_with(filter),
            ]);
            let result = process_rows(
                vec![],
                vec![vec![transaction(hash)]],
                vec![],
                &zero_event_matcher(),
                Some(&matcher),
                &[],
                &[],
                &[],
            );
            match result {
                Ok(_) => vec![],
                Err(ClientError::MissingFields(fields)) => fields,
                Err(error) => panic!("unexpected error: {error:?}"),
            }
        };
        let by_hash = serde_json::json!({"transaction": {"hash": format!("0x{}", "07".repeat(32)), "status": [0, 1]}});
        // A contract creation has none.
        let by_recipient = serde_json::json!({
            "transaction": {"to": SENDER, "status": [0, 1]}
        });
        assert_eq!(
            [
                missing_of(by_hash.clone(), None),
                missing_of(by_hash, Some([8; 32])),
                missing_of(by_recipient, None),
            ],
            [vec!["transaction.hash".to_string()], vec![], vec![]]
        );
    }

    #[test]
    fn missing_transaction_field_with_transaction_present() {
        let block = simple_types::Block {
            number: Some(1),
            hash: Some(Default::default()),
            timestamp: Some(Default::default()),
            ..Default::default()
        };
        // The transaction is keyed to the log by (blockNumber, txIndex) but is
        // missing the requested hash, so transaction.hash is reported missing.
        let tx = simple_types::Transaction {
            block_number: Some(1u64.into()),
            transaction_index: Some(0u64.into()),
            ..Default::default()
        };
        let err = process_rows(
            vec![vec![block]],
            vec![vec![tx]],
            vec![vec![full_log(1)]],
            &zero_event_matcher(),
            None,
            &[
                EvmBlockField::Number,
                EvmBlockField::Hash,
                EvmBlockField::Timestamp,
            ],
            &[EvmTransactionField::Hash],
            &[],
        )
        .err()
        .expect("expected MissingFields error");

        let ClientError::MissingFields(fields) = err else {
            panic!("unexpected error: {err:?}");
        };
        assert_eq!(fields, vec!["transaction.hash".to_string()]);
    }

    #[test]
    fn missing_transaction_when_not_returned() {
        // Transaction fields requested but the source returned no transaction for
        // the log's (blockNumber, txIndex).
        let block = simple_types::Block {
            number: Some(1),
            hash: Some(Default::default()),
            timestamp: Some(Default::default()),
            ..Default::default()
        };
        let err = process_rows(
            vec![vec![block]],
            vec![],
            vec![vec![full_log(1)]],
            &zero_event_matcher(),
            None,
            &[
                EvmBlockField::Number,
                EvmBlockField::Hash,
                EvmBlockField::Timestamp,
            ],
            &[EvmTransactionField::Hash],
            &[],
        )
        .err()
        .expect("expected MissingFields error");

        let ClientError::MissingFields(fields) = err else {
            panic!("unexpected error: {err:?}");
        };
        assert_eq!(fields, vec!["transaction".to_string()]);
    }

    #[test]
    fn full_join_matches_block_and_transaction() {
        // Block and transaction live in separate response arrays; the log is
        // matched to its block by number and the transaction lands in the store
        // keyed by (blockNumber, txIndex). The page carries one deduplicated block.
        let block = simple_types::Block {
            number: Some(7),
            hash: Some(Default::default()),
            timestamp: Some(Default::default()),
            ..Default::default()
        };

        let tx = simple_types::Transaction {
            block_number: Some(7u64.into()),
            transaction_index: Some(0u64.into()),
            ..Default::default()
        };

        let page = process_rows(
            vec![vec![block]],
            vec![vec![tx]],
            vec![vec![full_log(7)]],
            &zero_event_matcher(),
            None,
            &[
                EvmBlockField::Number,
                EvmBlockField::Hash,
                EvmBlockField::Timestamp,
            ],
            &[EvmTransactionField::TransactionIndex],
            &[],
        )
        .expect("expected success when block and transaction join");

        assert_eq!(logged_blocks(&page), vec![7]);
    }

    #[test]
    fn unmatched_logs_keep_a_hash_only_block_and_no_transaction() {
        // Block 1's log matches; block 2's doesn't. Both blocks and both
        // transactions come back from the server. Block 1 is kept in full and
        // its transaction kept; block 2's transaction is dropped, but the block
        // keeps a hash-only row so a fork on it can still be detected.
        let block = |number: u64| simple_types::Block {
            number: Some(number),
            hash: Some(Default::default()),
            timestamp: Some(Default::default()),
            ..Default::default()
        };
        let tx = |block_number: u64| simple_types::Transaction {
            block_number: Some(block_number.into()),
            transaction_index: Some(0u64.into()),
            hash: Some(Default::default()),
            ..Default::default()
        };

        let page = process_rows(
            vec![vec![block(1), block(2)]],
            vec![vec![tx(1), tx(2)]],
            vec![vec![full_log(1), unmatched_log(2)]],
            &zero_event_matcher(),
            None,
            REQUIRED_BLOCK_FIELDS,
            &[EvmTransactionField::Hash],
            &[],
        )
        .expect("expected success");

        let transaction_hash = |block_number: u64| {
            page.transactions
                .find(make_key(block_number, 0), 0)
                .and_then(|row| {
                    row.bytes_at(EvmTransactionField::Hash as usize)
                        .map(<[u8]>::len)
                })
        };
        let block_hash = |block_number: u64| {
            page.blocks
                .find(make_key(block_number, 0), 0)
                .and_then(|row| row.bytes_at(EvmBlockField::Hash as usize).map(<[u8]>::len))
        };
        assert_eq!(
            (
                logged_blocks(&page),
                [transaction_hash(1), transaction_hash(2)],
                [block_hash(1), block_hash(2)],
            ),
            (
                vec![1],
                // Block 2's transaction is dropped (never read)...
                [Some(32), None],
                // ...but its block keeps a hash-only row for reorg detection.
                [Some(32), Some(32)],
            )
        );
    }

    #[test]
    fn unmatched_logs_do_not_demand_their_block_and_transaction() {
        // The mirror of `missing_transaction_when_not_returned`: the source
        // returned neither the block nor the transaction for this log, but it
        // routes nowhere, so nothing will ever read them and the page stands.
        // Without this, filtering the stores would silently diverge from what
        // the coverage check still insists the source deliver.
        let page = process_rows(
            vec![],
            vec![],
            vec![vec![unmatched_log(1)]],
            &zero_event_matcher(),
            None,
            REQUIRED_BLOCK_FIELDS,
            &[EvmTransactionField::Hash],
            &[],
        )
        .expect("an unmatched log's absent block and transaction are not missing fields");

        assert_eq!(page.events.len(), 0);
    }

    #[test]
    fn unreferenced_block_is_judged_only_on_its_required_fields() {
        // Block 2 backs no item, so its absent `gasUsed` can't fail the page:
        // nothing can read it. The required trio is still demanded of every
        // returned block, referenced or not.
        let block = |number: u64| simple_types::Block {
            number: Some(number),
            hash: Some(Default::default()),
            timestamp: Some(Default::default()),
            gas_used: (number == 1).then(Default::default),
            ..Default::default()
        };
        let page = process_rows(
            vec![vec![block(1), block(2)]],
            vec![],
            vec![vec![full_log(1), unmatched_log(2)]],
            &zero_event_matcher(),
            None,
            &[
                EvmBlockField::Number,
                EvmBlockField::Hash,
                EvmBlockField::Timestamp,
                EvmBlockField::GasUsed,
            ],
            &[],
            &[],
        )
        .expect("an unreferenced block's absent selected field is not a missing field");

        assert_eq!(page.events.len(), 1);
    }

    #[test]
    fn keyless_transaction_is_dropped_unjudged() {
        // The source returned a transaction with no (blockNumber, txIndex), so
        // it joins to nothing; its absent `hash` must not fail a page whose
        // matched item got the transaction it asked for.
        let block = simple_types::Block {
            number: Some(1),
            hash: Some(Default::default()),
            timestamp: Some(Default::default()),
            ..Default::default()
        };

        let keyless = simple_types::Transaction {
            hash: None,
            ..Default::default()
        };

        let page = process_rows(
            vec![vec![block]],
            vec![vec![
                simple_types::Transaction {
                    block_number: Some(1u64.into()),
                    transaction_index: Some(0u64.into()),
                    hash: Some(Default::default()),
                    ..Default::default()
                },
                keyless,
            ]],
            vec![vec![full_log(1)]],
            &zero_event_matcher(),
            None,
            REQUIRED_BLOCK_FIELDS,
            &[EvmTransactionField::Hash],
            &[],
        )
        .expect("a keyless transaction's absent field is not a missing field");

        assert_eq!(page.events.len(), 1);
    }

    fn hash_handler_mask() -> u64 {
        (1 << EvmBlockField::Number as u32) | (1 << EvmBlockField::Hash as u32)
    }

    /// A block handler selecting the hash every 10 blocks from 10, beside a
    /// buffer an event query already filled with blocks 10 and 20 and their
    /// hashes.
    async fn blocks_only_queries(ranges: &[(i64, i64)]) -> (Vec<i64>, Vec<Option<i64>>) {
        let server = crate::sources::testing::mock_hypersync_server::MockHyperSyncServer::new(
            Some(1000),
            None,
        )
        .unwrap();
        let blocks: Vec<serde_json::Value> = (0..=1000)
            .map(|number| serde_json::json!({"number": number, "timestamp": number, "hash": format!("0x{number:064x}")}))
            .collect();
        server
            .serve_chain(serde_json::json!({"blocks": blocks, "logs": []}).to_string())
            .unwrap();
        let store = evm_store(&[]);
        let handler = BlockHandlerInput {
            index: 0,
            start_block: Some(10),
            end_block: None,
            interval: 10,
            block_field_mask: Some(hash_handler_mask()),
        };
        let buffer = ChainBuffer::make(
            chain_buffer::ChainBufferConfig {
                registrations: crate::chain_buffer::RegistrationsInput::Evm {
                    registrations: vec![],
                },
                should_checksum: false,
                contract_register_indexes: vec![],
                block_handlers: vec![handler],
                chain_start_block: 0,
                transaction_masks: vec![],
                event_block_masks: vec![],
                transaction_registrations: vec![],
                dispatch: Default::default(),
            },
            &store,
        )
        .unwrap();
        let client = EvmHyperSyncClient::new(
            ClientConfig {
                url: server.url(),
                api_token: "00000000-0000-0000-0000-000000000000".to_string(),
                http_req_timeout_millis: 10_000,
                serialization_format: config::SerializationFormat::Json,
                enable_query_caching: false,
                log_filter: "error".to_string(),
            },
            "test".to_string(),
            &buffer,
        )
        .unwrap();
        let mut fetched = PageData::new(Ecosystem::Evm);
        let mut rows = fetched.blocks.builder();
        for number in [10u8, 20] {
            let block = simple_types::Block {
                number: Some(u64::from(number)),
                hash: Some([number; 32].into()),
                ..Default::default()
            };
            chain_buffer::tables::evm::push_block(&mut rows, &block, hash_handler_mask());
        }
        fetched.add_blocks(rows.finish());
        buffer.merge_page(&Page::from_data(fetched), 0, false);

        let mut next_blocks = Vec::new();
        for (from_block, to_block) in ranges {
            let (response, _page) = client
                .get_items(
                    ItemsQuery {
                        from_block: *from_block,
                        to_block: Some(*to_block),
                        on_event_registration_indexes: vec![],
                        on_block_registration_indexes: vec![0],
                        on_transaction_registration_indexes: vec![],
                        client_filtered_contracts: None,
                        reorgable_from: None,
                    },
                    &store.empty_set(),
                    &buffer,
                )
                .await
                .unwrap();
            next_blocks.push(response.next_block);
        }
        let requested_from = server
            .take_queries()
            .iter()
            .map(|query| {
                serde_json::from_str::<serde_json::Value>(query).unwrap()["from_block"].as_i64()
            })
            .collect();
        (next_blocks, requested_from)
    }

    const TOKEN: &str = "0x1000000000000000000000000000000000000001";
    const SENDER: &str = "0x2000000000000000000000000000000000000002";

    /// A client over a served chain of blocks 0..=100, with an event, a
    /// transaction and a block registration.
    fn served_client() -> (
        crate::sources::testing::mock_hypersync_server::MockHyperSyncServer,
        EvmHyperSyncClient,
        ChainBuffer,
        crate::address_store::AddressStore,
    ) {
        let server = crate::sources::testing::mock_hypersync_server::MockHyperSyncServer::new(
            Some(100),
            None,
        )
        .unwrap();
        let blocks: Vec<serde_json::Value> = (0..=100)
            .map(|number| serde_json::json!({"number": number, "timestamp": number, "hash": format!("0x{number:064x}")}))
            .collect();
        server
            .serve_chain(serde_json::json!({"blocks": blocks, "logs": []}).to_string())
            .unwrap();
        let store = evm_store(&[("Token", &[TOKEN])]);
        let transfer_topic0 = format!("0x{}", "ab".repeat(32));
        let buffer = ChainBuffer::make(
            chain_buffer::ChainBufferConfig {
                registrations: crate::chain_buffer::RegistrationsInput::Evm {
                    registrations: vec![
                        crate::ecosystems::evm::registration::OnEventRegistrationInput {
                            index: 0,
                            sighash: Some(transfer_topic0.clone()),
                            topic_count: 3,
                            event_name: "Transfer".to_string(),
                            contract_name: "Token".to_string(),
                            is_wildcard: false,
                            depends_on_addresses: true,
                            start_block: None,
                            joined_row_conditions: Default::default(),
                            referenced_contracts: Default::default(),
                            log_filters: [test_support::topics([
                                Some(vec![transfer_topic0]),
                                Some(vec![format!("0x{:0>64}", &SENDER[2..])]),
                                Some(vec![]),
                                Some(vec![]),
                            ])]
                            .into(),
                            block_fields: vec![],
                            transaction_fields: vec![],
                            params: vec![],
                        },
                    ],
                },
                should_checksum: false,
                contract_register_indexes: vec![],
                block_handlers: vec![BlockHandlerInput {
                    index: 0,
                    start_block: None,
                    end_block: None,
                    interval: 10,
                    block_field_mask: Some(hash_handler_mask()),
                }],
                chain_start_block: 0,
                transaction_masks: vec![EvmTransactionField::Hash.bit()],
                event_block_masks: vec![0],
                transaction_registrations: vec![
                    crate::chain_buffer::matching::transactions::TransactionHandlerRegistration {
                        transaction_fields_for_handler: EvmTransactionField::Hash.bit(),
                        ..crate::chain_buffer::matching::transactions::test_support::handler_with(
                            serde_json::json!({"transaction": {"from": SENDER}}),
                        )
                    },
                ],
                dispatch: Default::default(),
            },
            &store,
        )
        .unwrap();
        let client = EvmHyperSyncClient::new(
            ClientConfig {
                url: server.url(),
                api_token: "00000000-0000-0000-0000-000000000000".to_string(),
                http_req_timeout_millis: 10_000,
                serialization_format: config::SerializationFormat::Json,
                enable_query_caching: false,
                log_filter: "error".to_string(),
            },
            "test".to_string(),
            &buffer,
        )
        .unwrap();
        (server, client, buffer, store)
    }

    fn sent_queries(
        server: &crate::sources::testing::mock_hypersync_server::MockHyperSyncServer,
    ) -> Vec<serde_json::Value> {
        server
            .take_queries()
            .iter()
            .map(|query| serde_json::from_str(query).unwrap())
            .collect()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_items_query_sends_its_log_transaction_and_block_selections() {
        let (server, client, buffer, store) = served_client();
        client
            .get_items(
                ItemsQuery {
                    from_block: 0,
                    to_block: Some(49),
                    on_event_registration_indexes: vec![0],
                    on_block_registration_indexes: vec![0],
                    on_transaction_registration_indexes: vec![0],
                    client_filtered_contracts: None,
                    reorgable_from: None,
                },
                &crate::address_store::test_support::set_of(&store, &["Token"]),
                &buffer,
            )
            .await
            .unwrap();
        assert_eq!(
            sent_queries(&server),
            vec![serde_json::json!({
                "from_block": 0,
                "to_block": 50,
                "logs": [{
                    "address": [TOKEN],
                    "topics": [
                        [format!("0x{}", "ab".repeat(32))],
                        [format!("0x{:0>64}", &SENDER[2..])],
                        [],
                        [],
                    ],
                }],
                "transactions": [{"from": [SENDER], "status": 1}],
                "include_all_blocks": true,
                "field_selection": {
                    "block": ["hash", "number", "timestamp"],
                    "transaction": ["block_number", "from", "hash", "status", "transaction_index"],
                    "log": [
                        "address",
                        "block_number",
                        "data",
                        "log_index",
                        "topic0",
                        "topic1",
                        "topic2",
                        "topic3",
                        "transaction_index",
                    ],
                },
            })]
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_block_hash_query_selects_every_block_of_its_range() {
        let (server, client, _buffer, _store) = served_client();
        let (result, _stats) = client.get_block_hashes(&[5, 7]).await;
        result.unwrap();
        assert_eq!(
            sent_queries(&server),
            vec![serde_json::json!({
                "from_block": 5,
                "to_block": 8,
                "include_all_blocks": true,
                "field_selection": {"block": ["hash", "number"]},
            })]
        );
    }

    fn hash_of(block_number: u64) -> String {
        format!("0x{block_number:064x}")
    }

    fn items_query(from_block: i64, to_block: i64, reorgable_from: Option<i64>) -> ItemsQuery {
        ItemsQuery {
            from_block,
            to_block: Some(to_block),
            on_event_registration_indexes: vec![0],
            on_block_registration_indexes: vec![],
            on_transaction_registration_indexes: vec![],
            client_filtered_contracts: None,
            reorgable_from,
        }
    }

    // The block the chain has processed up to usually carries no log of its
    // own, and its time is what measures how far behind chain time the
    // indexer is.
    #[tokio::test(flavor = "multi_thread")]
    async fn keeps_the_timestamp_of_a_block_no_log_came_from() {
        let (server, client, buffer, store) = served_client();
        server
            .push_response(
                serde_json::json!({
                    "nextBlock": 13,
                    "blocks": [
                        {"number": 10, "timestamp": 1_700_000_000, "hash": hash_of(10)},
                        {"number": 12, "timestamp": 1_700_000_024, "hash": hash_of(12)},
                    ],
                    "transactions": [{
                        "block_number": 10,
                        "transaction_index": 3,
                        "hash": hash_of(3),
                        "from": SENDER,
                        "status": 1,
                    }],
                    "logs": [{
                        "block_number": 10,
                        "log_index": 7,
                        "transaction_index": 3,
                        "address": TOKEN,
                        "data": "0x",
                        "topic0": format!("0x{}", "ab".repeat(32)),
                        "topic1": format!("0x{:0>64}", &SENDER[2..]),
                        "topic2": format!("0x{:0>64}", &TOKEN[2..]),
                    }],
                })
                .to_string(),
            )
            .unwrap();
        let (_response, page) = client
            .get_items(
                items_query(10, 12, Some(10)),
                &crate::address_store::test_support::set_of(&store, &["Token"]),
                &buffer,
            )
            .await
            .unwrap();
        buffer.merge_page(&page, 0, true);
        assert_eq!(
            [
                buffer.get_block_timestamp(10, false),
                buffer.get_block_timestamp(12, false)
            ],
            [Some(1_700_000_000), Some(1_700_000_024)]
        );
    }

    // The guard's head block and the parent of the range's first block are
    // reorg-detection inputs, so they come back hashed alongside the range.
    #[tokio::test(flavor = "multi_thread")]
    async fn keeps_the_rollback_guards_blocks_in_the_page() {
        let (server, client, buffer, store) = served_client();
        server
            .push_response(
                serde_json::json!({
                    "nextBlock": 12,
                    "blocks": [
                        {"number": 10, "timestamp": 1_700_000_000, "hash": hash_of(10)},
                        {"number": 11, "timestamp": 1_700_000_012, "hash": hash_of(11)},
                    ],
                    "rollbackGuard": {
                        "blockNumber": 20,
                        "timestamp": 1_700_000_100,
                        "hash": hash_of(20),
                        "firstBlockNumber": 10,
                        "firstParentHash": hash_of(9),
                    },
                })
                .to_string(),
            )
            .unwrap();
        let (_response, page) = client
            .get_items(
                items_query(10, 11, None),
                &crate::address_store::test_support::set_of(&store, &["Token"]),
                &buffer,
            )
            .await
            .unwrap();
        assert_eq!(page.missing_hashes(vec![9, 10, 20, 21]), vec![21]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn paginates_the_block_hash_query() {
        let (server, client, _buffer, _store) = served_client();
        server
            .push_response(
                serde_json::json!({
                    "nextBlock": 11,
                    "blocks": [{"number": 10, "hash": hash_of(10)}],
                })
                .to_string(),
            )
            .unwrap();
        server
            .push_response(
                serde_json::json!({
                    "nextBlock": 13,
                    "blocks": [
                        {"number": 10, "hash": hash_of(10)},
                        {"number": 11, "hash": hash_of(11)},
                        {"number": 12, "hash": hash_of(12)},
                    ],
                })
                .to_string(),
            )
            .unwrap();
        let (result, _stats) = client.get_block_hashes(&[10, 12]).await;
        let query = serde_json::json!({
            "from_block": 10,
            "to_block": 13,
            "include_all_blocks": true,
            "field_selection": {"block": ["hash", "number"]},
        });
        assert_eq!(
            (
                sent_queries(&server),
                result.unwrap().missing_hashes(vec![10, 11, 12, 13])
            ),
            (vec![query.clone(), query], vec![13])
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_blocks_only_query_requests_only_the_handler_blocks_the_buffer_lacks() {
        assert_eq!(
            blocks_only_queries(&[(10, 25), (10, 35)]).await,
            (vec![26, 36], vec![Some(30)])
        );
    }
}
