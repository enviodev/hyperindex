//! A transaction page over RPC. No provider filters transactions, so every
//! block of the page is read in full and matched here. A receipt is read only
//! for a transaction its call already matched, and only when a `status`
//! filter or a field only the receipt carries asks for one.

use std::collections::HashMap;
use std::sync::Arc;

use futures_util::future::join_all;
use hypersync_client::format::{self, Hex};
use hypersync_client::simple_types::Transaction;
use serde_json::Value as Json;

use super::enrich::{EnrichError, FetchKey, Fetches, collect_worst, require};
use crate::chain_buffer::matching::transactions::{
    TransactionHandlerRegistration, transaction_field_matches,
};
use crate::chain_buffer::page::PageData;
use crate::chain_buffer::tables::evm::{blocks_schema, push_block, push_transaction};
use crate::chain_buffer::tables::table::{Chunk, ChunkBuilder, RowRef, Schema};
use crate::ecosystems::evm::fields::{EvmBlockField, EvmTransactionField, fields_in_mask};
use crate::ecosystems::evm::rpc_fields::{Carrier, parse_hex_u64, tx_carrier, tx_mask_of};
use crate::ecosystems::evm::rpc_responses as responses;
use crate::sources::json_rpc::JsonRpcClient;

/// The transaction registrations a page reads for.
pub(crate) struct TransactionRead<'a> {
    registrations: &'a [TransactionHandlerRegistration],
    transaction_mask: u64,
    pub(crate) block_mask: u64,
}

impl<'a> TransactionRead<'a> {
    pub(crate) fn new(registrations: &'a [TransactionHandlerRegistration]) -> Option<Self> {
        if registrations.is_empty() {
            return None;
        }
        let (transaction_mask, block_mask) =
            registrations
                .iter()
                .fold((0, 0), |(transactions, blocks), registration| {
                    (
                        transactions | registration.transaction_fields_to_fetch(),
                        blocks | registration.block_fields_to_fetch(),
                    )
                });
        Some(TransactionRead {
            registrations,
            transaction_mask,
            block_mask,
        })
    }

    /// The needed fields the transaction's own response fills.
    fn transaction_fields(&self) -> u64 {
        self.transaction_mask & !tx_mask_of(Carrier::Receipt)
    }

    /// The registrations that run on the block.
    fn registrations_on(
        &self,
        block_number: u64,
        response: &Json,
    ) -> Result<Vec<&'a TransactionHandlerRegistration>, EnrichError> {
        let compared = EvmBlockField::mask_of(
            self.registrations
                .iter()
                .flat_map(|registration| registration.conditions.block.fields()),
        );
        if compared == 0 {
            return Ok(self.registrations.iter().collect());
        }
        let fields = fields_in_mask::<EvmBlockField>(compared);
        let block = responses::build_block(response, block_number, &fields, &fields)
            .map_err(|error| EnrichError::from_response(block_number, error))?;
        let mut row = ChunkBuilder::new(Arc::new(blocks_schema()));
        push_block(&mut row, &block, compared);
        let chunk = row.finish();
        Ok(self
            .registrations
            .iter()
            .filter(|registration| {
                registration.matches_block(|| {
                    Some(RowRef {
                        chunk: &chunk,
                        row: 0,
                    })
                })
            })
            .collect())
    }

    /// The `registrations` whose conditions the transaction's own response
    /// meets, before its receipt is read.
    fn matched_before_receipt(
        registrations: &[&'a TransactionHandlerRegistration],
        row: &RowRef,
    ) -> Vec<&'a TransactionHandlerRegistration> {
        registrations
            .iter()
            .copied()
            .filter(|registration| {
                registration
                    .conditions
                    .transaction
                    .all_hold(|field, allowed| {
                        tx_carrier(field) == Carrier::Receipt
                            || transaction_field_matches(row, field, allowed)
                    })
            })
            .collect()
    }

    /// The needed fields a receipt fills, when one of `matched` needs any:
    /// `status` to filter on, or a field only the receipt carries.
    fn receipt_fields(&self, matched: &[&TransactionHandlerRegistration]) -> Option<u64> {
        let receipt = tx_mask_of(Carrier::Receipt);
        matched
            .iter()
            .any(|registration| registration.transaction_fields_to_fetch() & receipt != 0)
            .then_some(self.transaction_mask & receipt)
    }
}

/// A transaction of a full block, as the block's response spells it.
struct Call<'r> {
    response: &'r Json,
    index: u32,
    hash: format::Hash,
}

fn malformed(block_number: u64, message: impl std::fmt::Display) -> EnrichError {
    EnrichError::Transient(format!(
        "The RPC gave an unusable answer while reading the transactions of block \
         {block_number}: {message}. Indexing continues once the query is retried."
    ))
}

fn calls_of(block_number: u64, block: &Json) -> Result<Vec<Call<'_>>, EnrichError> {
    let transactions = block
        .get("transactions")
        .and_then(Json::as_array)
        .ok_or_else(|| malformed(block_number, "the block carries no transactions list"))?;
    transactions
        .iter()
        .map(|response| {
            if !response.is_object() {
                return Err(malformed(
                    block_number,
                    "a transaction came back as a hash rather than in full",
                ));
            }
            let index = response
                .get("transactionIndex")
                .and_then(Json::as_str)
                .and_then(|index| parse_hex_u64(index).ok())
                .and_then(|index| u32::try_from(index).ok())
                .ok_or_else(|| malformed(block_number, "a transaction has no transactionIndex"))?;
            let hash = response
                .get("hash")
                .and_then(Json::as_str)
                .and_then(|hash| format::Hash::decode_hex(hash).ok())
                .ok_or_else(|| malformed(block_number, "a transaction has no hash"))?;
            // Without one no filter on it matches, which would silently drop the
            // transaction.
            if response.get("from").is_none_or(Json::is_null) {
                return Err(malformed(block_number, "a transaction has no sender"));
            }
            Ok(Call {
                response,
                index,
                hash,
            })
        })
        .collect()
}

/// The transaction as the only row of a chunk, where matching reads it.
fn one_row_chunk(
    schema: &Arc<Schema>,
    transaction: &Transaction,
    fetched: u64,
) -> Result<Chunk, EnrichError> {
    let mut row = ChunkBuilder::new(schema.clone());
    push_transaction(&mut row, transaction, fetched)
        .map_err(|error| EnrichError::Transient(format!("{error:#}")))?;
    Ok(row.finish())
}

/// Reads the transactions of `blocks` the registrations run on into `page`,
/// and returns the blocks holding one.
pub(crate) async fn read(
    client: &Arc<JsonRpcClient>,
    fetches: &Fetches,
    read: &TransactionRead<'_>,
    blocks: &HashMap<u64, Arc<Json>>,
    page: &mut PageData,
) -> Result<Vec<u64>, EnrichError> {
    let schema = &page.transactions.schema().clone();
    let mut candidates = Vec::new();
    let conditions_mask = EvmTransactionField::mask_of(
        read.registrations
            .iter()
            .flat_map(|registration| registration.conditions.transaction.fields()),
    );
    let call_mask = conditions_mask & !tx_mask_of(Carrier::Receipt);
    let call_fields = fields_in_mask::<EvmTransactionField>(call_mask);
    #[expect(clippy::disallowed_methods, reason = "sorted on the next line")]
    let mut block_numbers: Vec<&u64> = blocks.keys().collect();
    block_numbers.sort_unstable();
    for &block_number in block_numbers {
        let registrations = read.registrations_on(block_number, &blocks[&block_number])?;
        for call in calls_of(block_number, &blocks[&block_number])? {
            let transaction = responses::build_transaction(
                block_number,
                call.index,
                &call.hash,
                Some(call.response),
                None,
                &call_fields,
            )
            .map_err(|error| EnrichError::from_response(block_number, error))?;
            // A field left out would match no filter on it, which would silently
            // drop the transaction.
            responses::check_transaction(&transaction, &call_fields)
                .map_err(|error| EnrichError::from_response(block_number, error))?;
            let chunk = one_row_chunk(schema, &transaction, call_mask)?;
            let matched = TransactionRead::matched_before_receipt(
                &registrations,
                &RowRef {
                    chunk: &chunk,
                    row: 0,
                },
            );
            if !matched.is_empty() {
                let receipt_fields = read.receipt_fields(&matched);
                candidates.push((block_number, call, matched, receipt_fields));
            }
        }
    }

    let read_transactions = join_all(candidates.into_iter().map(
        |(block_number, call, matched, receipt_fields)| async move {
            let receipt = match receipt_fields {
                Some(_) => {
                    let receipt = require(
                        client,
                        fetches,
                        FetchKey::Receipt(**call.hash),
                        block_number,
                    )
                    .await?;
                    // Read after the block, so the chain may have moved: a
                    // receipt from another block would decide a status filter
                    // on another fork's outcome.
                    let hash_at = |response: &Json, key: &str| {
                        response
                            .get(key)
                            .and_then(Json::as_str)
                            .map(str::to_ascii_lowercase)
                    };
                    if hash_at(&receipt, "blockHash") != hash_at(&blocks[&block_number], "hash") {
                        return Err(malformed(
                            block_number,
                            format!(
                                "the receipt of transaction {} names another block than the one it was read from",
                                call.hash.encode_hex()
                            ),
                        ));
                    }
                    Some(receipt)
                }
                None => None,
            };
            let fetched = read.transaction_fields() | receipt_fields.unwrap_or(0);
            let fields = fields_in_mask::<EvmTransactionField>(fetched);
            let mut transaction = responses::build_transaction(
                block_number,
                call.index,
                &call.hash,
                Some(call.response),
                receipt.as_deref(),
                &fields,
            )
            .map_err(|error| EnrichError::from_response(block_number, error))?;
            if responses::needs_effective_gas_price(&transaction, &fields) {
                responses::fill_effective_gas_price(&mut transaction, call.response)
                    .map_err(|error| EnrichError::from_response(block_number, error))?;
            }
            responses::check_transaction(&transaction, &fields)
                .map_err(|error| EnrichError::from_response(block_number, error))?;
            // A node serves pre-Byzantium receipts with `root` and no `status`.
            // Matching none would silently skip every transaction of those
            // blocks, and asking again gets the same receipt.
            let filters_by_status = |registration: &&TransactionHandlerRegistration| {
                registration
                    .conditions
                    .transaction
                    .fields()
                    .any(|field| field == EvmTransactionField::Status)
            };
            if transaction.status.is_none() && matched.iter().any(filters_by_status) {
                return Err(EnrichError::FieldSelection {
                    block_number,
                    error: anyhow::anyhow!(
                        "the RPC receipt of transaction {} in block {block_number} has no \
                         status (blocks before Byzantium have none), so an onTransaction \
                         `status` filter can't be decided over RPC. Index these blocks \
                         with HyperSync, or list `status: [0, 1]` to run on every transaction.",
                        call.hash.encode_hex()
                    ),
                });
            }
            let chunk = one_row_chunk(schema, &transaction, fetched)?;
            let row = RowRef {
                chunk: &chunk,
                row: 0,
            };
            let runs = matched
                .iter()
                .any(|registration| registration.matches_transaction(&row));
            Ok(runs.then_some((block_number, transaction, fetched)))
        },
    ))
    .await;

    let kept: Vec<(u64, Transaction, u64)> = collect_worst(read_transactions)?
        .into_iter()
        .flatten()
        .collect();
    let mut rows = page.transactions.builder();
    let mut kept_blocks = Vec::with_capacity(kept.len());
    for (block_number, transaction, fetched) in &kept {
        push_transaction(&mut rows, transaction, *fetched)
            .map_err(|error| EnrichError::Transient(format!("{error:#}")))?;
        kept_blocks.push(*block_number);
    }
    page.add_transactions(rows.finish());
    kept_blocks.dedup();
    Ok(kept_blocks)
}
