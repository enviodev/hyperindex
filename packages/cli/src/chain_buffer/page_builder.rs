//! Which of a response's rows a page keeps, for every ecosystem alike. Each
//! row is matched where it sits in the response; only the rows some
//! registration matches now are copied into the buffer, a column at a time, so
//! a row the page drops costs no allocation.

use std::ops::Range;
use std::sync::RwLockReadGuard;

use anyhow::{Context, Result};
use arrow::array::{
    Array, ArrayRef, BinaryArray, BooleanArray, ListArray, RecordBatch, StringArray, UInt32Array,
    UInt64Array, UInt8Array,
};
use hypersync_client::arrow_reader::TransactionReader;

use super::matching::fuel::{FuelMatcher, FuelRegistration, ReceiptMatchFields};
use super::matching::svm::SvmMatcher;
use super::matching::transactions::{TransactionMatcher, TransactionView};
use super::matching::{EvmMatcher, RowMatch};
use super::page::PageData;
use super::tables::evm::{
    canonical_quantity, is_canonical_quantity, log_column, LogRow, LogView, BLOCK_NUMBER_BIT,
    TRANSACTION_INDEX_BIT,
};
use super::tables::svm::{encode_path, encode_strings, InstructionView};
use super::tables::table::{make_key, position_key, ChunkBuilder, WrongWidth};
use crate::address_store::StoreInner;
use crate::arrow_columns::{bytes_at, fixed_bytes_at, typed_column, u64_at};
use crate::ecosystems::evm::fields::{
    required_block_field_name, required_transaction_field_name, BlockField, EvmBlockField,
    EvmTxField, TransactionField,
};
use crate::ecosystems::evm::format::map_i64;
use crate::ecosystems::evm::rpc_fields::tx_field_column;
use strum::VariantArray;

fn downcast<'a, T: Array + 'static>(column: &'a ArrayRef, name: &str) -> Result<&'a T> {
    column.as_any().downcast_ref::<T>().with_context(|| {
        format!(
            "column {name}: expected {}, found {}",
            std::any::type_name::<T>(),
            column.data_type()
        )
    })
}

/// `name` noted missing once, however many rows lack it.
fn note_missing(missing: &mut Vec<String>, name: String) {
    if !missing.contains(&name) {
        missing.push(name);
    }
}

/// The rows a page keeps of one table and the blocks a contract register runs
/// on. The rows of the batch being matched are noted as they are kept, then
/// appended together so each column is copied in one pass.
struct KeptRows {
    builder: ChunkBuilder,
    registering_blocks: Vec<u64>,
    batch_rows: Vec<usize>,
    keys: Vec<u64>,
    tiebreaks: Vec<u64>,
}

impl KeptRows {
    fn new(page: &PageData) -> Self {
        KeptRows {
            builder: page.events.builder(),
            registering_blocks: Vec::new(),
            batch_rows: Vec::new(),
            keys: Vec::new(),
            tiebreaks: Vec::new(),
        }
    }

    /// Keeps `row` of the batch being matched, at `position` in `block`.
    /// `position_name` names the position in the error when it is past what
    /// a key holds.
    fn keep(
        &mut self,
        row: usize,
        block: u64,
        position: u64,
        position_name: &str,
        tiebreak: u64,
        found: RowMatch,
    ) -> Result<()> {
        let key = position_key(block, position, position_name)?;
        if found.registers {
            self.registering_blocks.push(block);
        }
        self.batch_rows.push(row);
        self.keys.push(key);
        self.tiebreaks.push(tiebreak);
        Ok(())
    }

    /// Appends the batch's kept rows: their range in the chunk, for the
    /// columns to be filled across, and the batch rows they came from.
    fn append(&mut self) -> (Range<usize>, Vec<usize>) {
        let rows = self.builder.append_rows(&self.keys, &self.tiebreaks, &[]);
        self.keys.clear();
        self.tiebreaks.clear();
        (rows, std::mem::take(&mut self.batch_rows))
    }

    fn finish(self, page: &mut PageData) {
        page.add_events(self.builder.finish());
        page.add_registering_blocks(self.registering_blocks);
    }
}

/// The columns of a HyperSync response's log table a page reads.
struct LogColumns<'a> {
    rows: usize,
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
            rows: batch.num_rows(),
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

pub(crate) struct EvmLogKeeper<'a> {
    matcher: &'a EvmMatcher,
    store: RwLockReadGuard<'a, StoreInner>,
    rows: KeptRows,
}

impl<'a> EvmLogKeeper<'a> {
    pub(crate) fn new(matcher: &'a EvmMatcher, page: &PageData) -> Self {
        EvmLogKeeper {
            matcher,
            store: matcher.read_store(),
            rows: KeptRows::new(page),
        }
    }

    /// Whether a registration matches the log now, calling `on_match` with
    /// each one it matches, in index order.
    pub(crate) fn offer(&self, log: &LogView, mut on_match: impl FnMut(u32)) -> RowMatch {
        let mut found = RowMatch::default();
        let matcher = self.matcher;
        matcher.for_each_match(log, &self.store, |registration| {
            found.kept = true;
            found.registers |= matcher.contract_registers.has(registration.index);
            on_match(registration.index);
        });
        found
    }

    /// Keeps the logs of a HyperSync log batch a registration matches now:
    /// each row is matched where it sits, and the kept ones are copied one
    /// column at a time. `on_kept` hears each kept log's block and
    /// transaction index.
    pub(crate) fn keep_columns(
        &mut self,
        batch: &RecordBatch,
        mut on_kept: impl FnMut(u64, u32),
    ) -> Result<()> {
        let columns = LogColumns::of(batch)?;
        for row in 0..columns.rows {
            let block_number =
                u64_at(columns.block_number, row).context("log.blockNumber missing")?;
            let transaction_index =
                u64_at(columns.transaction_index, row).context("log.transactionIndex missing")?;
            let address = fixed_bytes_at(columns.address, row, 20, "log.address")?
                .context("log.address missing")?;
            let mut topics = [None; 4];
            for (position, topic) in topics.iter_mut().enumerate() {
                *topic = fixed_bytes_at(columns.topics[position], row, 32, "log.topic")?;
            }
            let view = LogView {
                block_number,
                address,
                topics,
            };
            let found = self.offer(&view, |_| ());
            if !found.kept {
                continue;
            }
            let log_index = u64_at(columns.log_index, row).context("log.logIndex missing")?;
            self.rows
                .keep(row, block_number, log_index, "log.logIndex", 0, found)?;
            on_kept(block_number, log_transaction_index(transaction_index)?);
        }
        let (rows, kept_rows) = self.rows.append();
        let builder = &mut self.rows.builder;
        builder.fill_u64(
            log_column::TRANSACTION_INDEX,
            rows.clone(),
            kept_rows
                .iter()
                .map(|&row| u64_at(columns.transaction_index, row)),
        );
        let fill_checked = |builder: &mut ChunkBuilder, column, values: Option<&BinaryArray>| {
            if let Some(values) = values {
                builder
                    .fill_bytes(
                        column,
                        rows.clone(),
                        kept_rows.iter().map(|&row| bytes_at(Some(values), row)),
                    )
                    .expect("widths were checked when matching");
            }
        };
        fill_checked(builder, log_column::ADDRESS, columns.address);
        for (position, topic) in columns.topics.iter().enumerate() {
            fill_checked(builder, log_column::TOPIC0 + position, *topic);
        }
        builder.fill_var_bytes(
            log_column::DATA,
            rows,
            kept_rows
                .iter()
                .map(|&row| Some(bytes_at(columns.data, row).unwrap_or(&[]))),
        );
        Ok(())
    }

    /// Keeps logs decoded out of a response (an RPC one) that `offer`
    /// matched, copied one column at a time. A log kept twice, as two
    /// selections can both return it, is stored once: the chunk folds rows of
    /// one key together.
    pub(crate) fn keep_rows(&mut self, logs: &[(RowMatch, LogRow)]) -> Result<()> {
        for (index, (found, log)) in logs.iter().enumerate() {
            self.rows.keep(
                index,
                log.block_number,
                log.log_index,
                "log.logIndex",
                0,
                *found,
            )?;
        }
        let (rows, _) = self.rows.append();
        let builder = &mut self.rows.builder;
        builder.fill_u64(
            log_column::TRANSACTION_INDEX,
            rows.clone(),
            logs.iter().map(|(_, log)| Some(log.transaction_index)),
        );
        let wrong_width = |wrong: WrongWidth| {
            anyhow::anyhow!(
                "log {} has a value of {} bytes where {} belong",
                rows.start.abs_diff(wrong.row),
                wrong.got,
                wrong.width
            )
        };
        builder
            .fill_bytes(
                log_column::ADDRESS,
                rows.clone(),
                logs.iter().map(|(_, log)| Some(log.address)),
            )
            .map_err(wrong_width)?;
        for position in 0..4 {
            builder
                .fill_bytes(
                    log_column::TOPIC0 + position,
                    rows.clone(),
                    logs.iter().map(|(_, log)| log.topics[position]),
                )
                .map_err(wrong_width)?;
        }
        builder.fill_var_bytes(
            log_column::DATA,
            rows,
            logs.iter().map(|(_, log)| Some(log.data)),
        );
        Ok(())
    }

    pub(crate) fn finish(self, page: &mut PageData) {
        self.rows.finish(page);
    }
}

pub(crate) struct FuelReceiptKeeper<'a> {
    matcher: &'a FuelMatcher,
    store: &'a StoreInner,
    rows: KeptRows,
}

impl<'a> FuelReceiptKeeper<'a> {
    pub(crate) fn new(matcher: &'a FuelMatcher, store: &'a StoreInner, page: &PageData) -> Self {
        FuelReceiptKeeper {
            matcher,
            store,
            rows: KeptRows::new(page),
        }
    }

    /// Whether a registration matches the receipt now, calling `on_match`
    /// with each one it matches.
    pub(crate) fn offer(
        &self,
        receipt: &ReceiptMatchFields,
        mut on_match: impl FnMut(&FuelRegistration),
    ) -> RowMatch {
        let mut found = RowMatch::default();
        let matcher = self.matcher;
        matcher.for_each_match_of_fields(receipt, self.store, |registration| {
            found.kept = true;
            found.registers |= matcher.contract_registers.has(registration.index());
            on_match(registration);
        });
        found
    }

    /// Keeps the receipt at `row` of the batch being offered, which `offer`
    /// matched; its columns are copied when the batch is finished.
    pub(crate) fn keep(
        &mut self,
        row: usize,
        block_height: u64,
        receipt_index: u64,
        found: RowMatch,
    ) -> Result<()> {
        self.rows.keep(
            row,
            block_height,
            receipt_index,
            "receipt.receiptIndex",
            0,
            found,
        )
    }

    /// Copies the kept receipts of `batch`, a column at a time.
    pub(crate) fn finish_batch(&mut self, batch: &RecordBatch) -> Result<()> {
        use super::tables::fuel::receipt_column::*;
        let (rows, kept_rows) = self.rows.append();
        let builder = &mut self.rows.builder;
        let receipt_types: Option<&UInt8Array> = typed_column(batch, "receipt_type")?;
        builder.fill_u64(
            RECEIPT_TYPE,
            rows.clone(),
            kept_rows.iter().map(|&row| {
                receipt_types
                    .filter(|types| types.is_valid(row))
                    .map(|types| u64::from(types.value(row)))
            }),
        );
        for (column, name) in [(RB, "rb"), (VAL, "val"), (AMOUNT, "amount")] {
            let values: Option<&UInt64Array> = typed_column(batch, name)?;
            builder.fill_u64(
                column,
                rows.clone(),
                kept_rows.iter().map(|&row| u64_at(values, row)),
            );
        }
        for (column, name) in [
            (ROOT_CONTRACT_ID, "root_contract_id"),
            (TX_ID, "tx_id"),
            (DATA, "data"),
            (SUB_ID, "sub_id"),
            (ASSET_ID, "asset_id"),
            (TO, "to"),
            (TO_ADDRESS, "to_address"),
        ] {
            let values: Option<&BinaryArray> = typed_column(batch, name)?;
            builder.fill_var_bytes(
                column,
                rows.clone(),
                kept_rows.iter().map(|&row| bytes_at(values, row)),
            );
        }
        Ok(())
    }

    pub(crate) fn finish(self, page: &mut PageData) {
        self.rows.finish(page);
    }
}

pub(crate) struct SvmInstructionKeeper<'a> {
    matcher: &'a SvmMatcher,
    store: RwLockReadGuard<'a, StoreInner>,
    rows: KeptRows,
}

impl<'a> SvmInstructionKeeper<'a> {
    pub(crate) fn new(matcher: &'a SvmMatcher, page: &PageData) -> Self {
        SvmInstructionKeeper {
            matcher,
            store: matcher.read_store(),
            rows: KeptRows::new(page),
        }
    }

    /// Keeps the instructions of a HyperSync `instruction_calls` batch some
    /// registration matches now: each row is matched on the batch's columns
    /// where it sits, and the kept ones are copied one column at a time.
    /// `logs_of` gives a kept instruction's logs when the query reads them;
    /// `on_kept` hears each kept instruction's slot and transaction index.
    pub(crate) fn keep_columns<'l>(
        &mut self,
        batch: &RecordBatch,
        logs_of: impl Fn(u64, u32, &[u32]) -> Option<&'l [(String, String)]>,
        mut on_kept: impl FnMut(u64, u32),
    ) -> Result<()> {
        use super::tables::svm::instruction_column::*;
        let required = |name: &str| -> Result<&ArrayRef> {
            batch
                .column_by_name(name)
                .with_context(|| format!("instruction.{name} missing from the response"))
        };
        let slots: &UInt64Array = downcast(required("slot")?, "slot")?;
        let transaction_indexes: &UInt32Array =
            downcast(required("transaction_index")?, "transaction_index")?;
        let paths: &ListArray = downcast(required("instruction_address")?, "instruction_address")?;
        let path_steps: &UInt32Array = downcast(paths.values(), "instruction_address")?;
        let programs: &StringArray = downcast(required("executing_account")?, "executing_account")?;
        let datas: &BinaryArray = downcast(required("data")?, "data")?;
        let is_inners: &BooleanArray = downcast(required("is_inner")?, "is_inner")?;
        let successes: &BooleanArray = downcast(required("tx_success")?, "tx_success")?;
        let account_lists: Option<&ListArray> = typed_column(batch, "account_arguments")?;
        let accounts_of: Option<&StringArray> = account_lists
            .map(|lists| downcast(lists.values(), "account_arguments"))
            .transpose()?;
        let present = |array: &dyn Array, row: usize, name: &str| -> Result<()> {
            anyhow::ensure!(
                array.is_valid(row),
                "instruction.{name} missing from the response"
            );
            Ok(())
        };
        let path_of = |row: usize| &path_steps.values()[list_range(paths, row)];
        let checked_path_of = |row: usize| -> Result<&[u32]> {
            let steps = list_range(paths, row);
            if let Some(position) = steps.clone().position(|step| path_steps.is_null(step)) {
                anyhow::bail!(
                    "instruction.instruction_address has a null step at position {position}"
                );
            }
            Ok(&path_steps.values()[steps])
        };
        let accounts_at = |row: usize, accounts: &mut Vec<_>| {
            push_accounts(account_lists, accounts_of, row, accounts)
        };

        let mut accounts: Vec<&str> = Vec::new();
        for row in 0..batch.num_rows() {
            present(slots, row, "slot")?;
            present(transaction_indexes, row, "transaction_index")?;
            present(paths, row, "instruction_address")?;
            present(programs, row, "executing_account")?;
            present(datas, row, "data")?;
            present(is_inners, row, "is_inner")?;
            present(successes, row, "tx_success")?;
            // The query filters on `tx_success`, so a failed transaction's
            // instructions shouldn't arrive at all; the guard keeps a store
            // that ignores the predicate from leaking rolled-back state
            // changes into a handler.
            if !successes.value(row) {
                continue;
            }
            accounts.clear();
            accounts_at(row, &mut accounts)?;
            let slot = slots.value(row);
            let transaction_index = transaction_indexes.value(row);
            let view = InstructionView {
                slot,
                transaction_index,
                path: 0,
                program_id: programs.value(row),
                accounts: std::mem::take(&mut accounts),
                data: datas.value(row),
                is_inner: is_inners.value(row),
                logs: None,
            };
            let found = self.matcher.classify(&view, &self.store);
            accounts = view.accounts;
            if !found.kept {
                continue;
            }
            for account in &accounts {
                account
                    .parse::<hypersync_client_solana::simple_types::Address>()
                    .map_err(|error| anyhow::anyhow!("instruction.account_arguments: {error}"))?;
            }
            self.rows.keep(
                row,
                slot,
                u64::from(transaction_index),
                "instruction.transaction_index",
                encode_path(checked_path_of(row)?)?,
                found,
            )?;
            on_kept(slot, transaction_index);
        }

        let (rows, kept_rows) = self.rows.append();
        let builder = &mut self.rows.builder;
        builder.fill_var_bytes(
            PROGRAM_ID,
            rows.clone(),
            kept_rows
                .iter()
                .map(|&row| Some(programs.value(row).as_bytes())),
        );
        let encoded_accounts: Vec<Option<Vec<u8>>> = kept_rows
            .iter()
            .map(|&row| {
                account_lists
                    .is_some_and(|lists| lists.is_valid(row))
                    .then(|| {
                        accounts.clear();
                        accounts_at(row, &mut accounts)
                            .expect("every kept instruction's accounts were checked when matched");
                        encode_strings(&accounts)
                    })
            })
            .collect();
        builder.fill_var_bytes(
            ACCOUNTS,
            rows.clone(),
            encoded_accounts.iter().map(Option::as_deref),
        );
        builder.fill_var_bytes(
            DATA,
            rows.clone(),
            kept_rows.iter().map(|&row| Some(datas.value(row))),
        );
        builder.fill_u64(
            IS_INNER,
            rows.clone(),
            kept_rows
                .iter()
                .map(|&row| Some(u64::from(is_inners.value(row)))),
        );
        let encoded_logs: Vec<Option<Vec<u8>>> = kept_rows
            .iter()
            .map(|&row| {
                logs_of(
                    slots.value(row),
                    transaction_indexes.value(row),
                    path_of(row),
                )
                .map(|logs| {
                    let flat: Vec<&str> = logs
                        .iter()
                        .flat_map(|(kind, message)| [kind.as_str(), message.as_str()])
                        .collect();
                    encode_strings(&flat)
                })
            })
            .collect();
        builder.fill_var_bytes(LOGS, rows, encoded_logs.iter().map(Option::as_deref));
        Ok(())
    }

    pub(crate) fn finish(self, page: &mut PageData) {
        self.rows.finish(page);
    }
}

/// The rows of a list column's values that `row`'s list holds.
fn list_range(lists: &ListArray, row: usize) -> Range<usize> {
    let offsets = lists.value_offsets();
    offsets[row] as usize..offsets[row + 1] as usize
}

/// An instruction's accounts, borrowed from the batch, pushed onto `accounts`;
/// none when the query didn't read them. A null entry fails the page: the
/// bytes under it could otherwise match a filter as a real address.
fn push_accounts<'a>(
    lists: Option<&ListArray>,
    values: Option<&'a StringArray>,
    row: usize,
    accounts: &mut Vec<&'a str>,
) -> Result<()> {
    if let (Some(lists), Some(values)) = (lists, values) {
        if lists.is_valid(row) {
            for (position, index) in list_range(lists, row).enumerate() {
                anyhow::ensure!(
                    values.is_valid(index),
                    "instruction.account_arguments has a null account at position {position}"
                );
                accounts.push(values.value(index));
            }
        }
    }
    Ok(())
}

/// A log's transaction index, which the buffer holds as a u32.
fn log_transaction_index(transaction_index: u64) -> Result<u32> {
    u32::try_from(transaction_index).map_err(|_| {
        anyhow::anyhow!(
            "log.transactionIndex {transaction_index} is past what a transaction index holds"
        )
    })
}

/// A transaction's 20-byte address field at `row`, if set.
fn address_at<'a>(
    values: Option<&'a BinaryArray>,
    row: usize,
    field: &str,
) -> Result<Option<&'a [u8]>> {
    match bytes_at(values, row) {
        Some(value) if value.len() != 20 => {
            anyhow::bail!("transaction.{field} must be 20 bytes, got {}", value.len())
        }
        value => Ok(value),
    }
}

/// A transaction's status at `row`, if set; only 0 and 1 are statuses.
fn status_at(values: Option<&UInt8Array>, row: usize) -> Result<Option<u64>> {
    let status = values
        .filter(|values| values.is_valid(row))
        .map(|values| values.value(row));
    match status {
        Some(status) if status > 1 => {
            anyhow::bail!("transaction.status must be 0 or 1, got {status}")
        }
        status => Ok(status.map(u64::from)),
    }
}

/// (block number, transaction index).
type TransactionKey = (u64, u32);

/// What the page kept of the response's transactions.
pub(crate) struct KeptTransactions {
    /// The transactions a handler runs on.
    pub(crate) handled: Vec<TransactionKey>,
    /// A kept log's transaction wasn't in the response.
    pub(crate) misses_a_referenced_one: bool,
}

/// Keeps the transactions of HyperSync's transaction batches that a kept log
/// belongs to (`referenced`, sorted) or a transaction handler matches, a
/// column at a time, with `requested` checked present on each. `column_name`
/// names a field's column in the batches.
#[allow(clippy::too_many_arguments)]
pub(crate) fn keep_evm_transactions(
    page: &mut PageData,
    batches: &[RecordBatch],
    column_name: impl Fn(TransactionField) -> String,
    referenced: &[TransactionKey],
    matcher: Option<&TransactionMatcher>,
    requested: &[TransactionField],
    fetched: u64,
    missing: &mut Vec<String>,
) -> Result<KeptTransactions> {
    let fetched_with = |field: EvmTxField| fetched & (1 << field as u32) != 0;
    let stored: Vec<(String, EvmTxField)> = TransactionField::VARIANTS
        .iter()
        .filter_map(|&field| tx_field_column(field).map(|column| (column_name(field), column)))
        // The index is read off the row's key.
        .filter(|&(_, column)| column != EvmTxField::TransactionIndex)
        .collect();
    let required: Vec<(String, &'static str)> = requested
        .iter()
        .filter_map(|&field| {
            required_transaction_field_name(field).map(|name| (column_name(field), name))
        })
        .collect();
    let [block_number_name, transaction_index_name, from_name, to_name, status_name] = [
        TransactionField::BlockNumber,
        TransactionField::TransactionIndex,
        TransactionField::From,
        TransactionField::To,
        TransactionField::Status,
    ]
    .map(&column_name);
    let mut builder = page.transactions.builder();
    let mut kept = Vec::new();
    let mut handled = Vec::new();
    for batch in batches {
        let block_numbers: Option<&UInt64Array> = typed_column(batch, &block_number_name)?;
        let transaction_indexes: Option<&UInt64Array> =
            typed_column(batch, &transaction_index_name)?;
        let from: Option<&BinaryArray> = typed_column(batch, &from_name)?;
        let to: Option<&BinaryArray> = typed_column(batch, &to_name)?;
        let status: Option<&UInt8Array> = typed_column(batch, &status_name)?;
        let required_columns: Vec<(Option<&ArrayRef>, &'static str)> = required
            .iter()
            .map(|(column, name)| (batch.column_by_name(column), *name))
            .collect();
        let mut rows_kept = Vec::new();
        let mut keys = Vec::new();
        for row in 0..batch.num_rows() {
            // A row without its key backs no log; if a kept log wanted it, the
            // coverage check below reports the transaction missing. A
            // transaction selection returned it as one the handlers may run
            // on, and nothing later would notice it dropped.
            let (Some(block_number), Some(transaction_index)) =
                (u64_at(block_numbers, row), u64_at(transaction_indexes, row))
            else {
                if matcher.is_some() {
                    let name = if u64_at(block_numbers, row).is_none() {
                        "blockNumber"
                    } else {
                        "transactionIndex"
                    };
                    note_missing(missing, format!("transaction.{name}"));
                }
                continue;
            };
            let key = (block_number, transaction_index as u32);
            let is_handled = match matcher {
                None => false,
                // A malformed field matching reads fails the page, whether or
                // not the transaction would have matched.
                Some(matcher) => matcher.matches_any(&TransactionView {
                    from: address_at(from, row, "from")?.filter(|_| fetched_with(EvmTxField::From)),
                    to: address_at(to, row, "to")?.filter(|_| fetched_with(EvmTxField::To)),
                    status: status_at(status, row)?.filter(|_| fetched_with(EvmTxField::Status)),
                }),
            };
            if is_handled {
                handled.push(key);
            } else if referenced.binary_search(&key).is_err() {
                continue;
            }
            for (column, name) in &required_columns {
                if column.is_none_or(|column| column.is_null(row)) {
                    note_missing(missing, format!("transaction.{name}"));
                }
            }
            kept.push(key);
            rows_kept.push(row);
            keys.push(position_key(
                block_number,
                transaction_index,
                "transaction.transactionIndex",
            )?);
        }
        let rows = builder.append_rows(
            &keys,
            &[],
            &vec![fetched | TRANSACTION_INDEX_BIT; keys.len()],
        );
        for (name, column) in &stored {
            copy_transaction_column(&mut builder, batch, name, *column, &rows_kept, rows.clone())?;
        }
    }
    page.add_transactions(builder.finish());
    kept.sort_unstable();
    kept.dedup();
    Ok(KeptTransactions {
        handled,
        misses_a_referenced_one: referenced
            .iter()
            .any(|key| kept.binary_search(key).is_err()),
    })
}

/// Copies one transaction column's kept rows into the page, in the buffer's
/// encoding.
fn copy_transaction_column(
    builder: &mut ChunkBuilder,
    batch: &RecordBatch,
    name: &str,
    column: EvmTxField,
    rows_kept: &[usize],
    rows: Range<usize>,
) -> Result<()> {
    use EvmTxField::*;
    if batch.column_by_name(name).is_none() {
        return Ok(());
    }
    let field = column.name();
    match column {
        TransactionIndex => unreachable!("the index is read off the row's key"),
        Status | Type => {
            let values: Option<&UInt8Array> = typed_column(batch, name)?;
            let mut cells = Vec::with_capacity(rows_kept.len());
            for &row in rows_kept {
                let value = if column == Status {
                    status_at(values, row)?
                } else {
                    values
                        .filter(|values| values.is_valid(row))
                        .map(|values| u64::from(values.value(row)))
                };
                cells.push(value);
            }
            builder.fill_u64(column as usize, rows, cells);
        }
        L1FeeScalar => {
            // HyperSync serves the scalar as the text of a decimal number.
            let values: Option<&BinaryArray> = typed_column(batch, name)?;
            let mut cells = Vec::with_capacity(rows_kept.len());
            for &row in rows_kept {
                cells.push(match bytes_at(values, row) {
                    None => None,
                    Some(text) => Some(
                        std::str::from_utf8(text)
                            .ok()
                            .and_then(|text| text.parse::<f64>().ok())
                            .with_context(|| format!("transaction.{field} is not a number"))?
                            .to_bits(),
                    ),
                });
            }
            builder.fill_u64(column as usize, rows, cells);
        }
        AccessList | AuthorizationList => {
            // Served as bincode, kept as the JSON handlers are given.
            let mut cells: Vec<Option<Vec<u8>>> = Vec::with_capacity(rows_kept.len());
            for &row in rows_kept {
                let reader = TransactionReader::new(batch, row)?;
                let json = if column == AccessList {
                    reader
                        .access_list()?
                        .map(|list| serde_json::to_vec(&list))
                        .transpose()
                } else {
                    reader
                        .authorization_list()?
                        .map(|list| serde_json::to_vec(&list))
                        .transpose()
                };
                cells.push(json.with_context(|| format!("encode transaction.{field}"))?);
            }
            builder.fill_var_bytes(column as usize, rows, cells.iter().map(Option::as_deref));
        }
        _ => {
            let values: Option<&BinaryArray> = typed_column(batch, name)?;
            let mut cells = Vec::with_capacity(rows_kept.len());
            for &row in rows_kept {
                let value = bytes_at(values, row);
                if let Some(value) = value {
                    if column.is_quantity() && !is_canonical_quantity(value) {
                        anyhow::bail!("transaction.{field} is not a quantity");
                    }
                    if column == BlobVersionedHashes && value.len() % 32 != 0 {
                        anyhow::bail!("transaction.{field} must be a list of 32-byte hashes");
                    }
                }
                cells.push(value);
            }
            builder
                .fill_bytes(column as usize, rows, cells)
                .map_err(|wrong| wrong_width_error(&format!("transaction.{field}"), wrong))?;
        }
    }
    Ok(())
}

fn wrong_width_error(field: &str, wrong: WrongWidth) -> anyhow::Error {
    anyhow::anyhow!("{field} must be {} bytes, got {}", wrong.width, wrong.got)
}

/// Keeps the blocks of HyperSync's block batches, a column at a time. A
/// block `reads` names is kept whole, with `validated` checked present; any
/// other keeps only its number, hash and time, for reorg detection and
/// progress. `column_name` names a field's column in the batches. Returns the
/// numbers of the blocks the response held, in order.
pub(crate) fn keep_evm_blocks(
    page: &mut PageData,
    batches: &[RecordBatch],
    column_name: impl Fn(BlockField) -> String,
    reads: impl Fn(u64) -> bool,
    validated: &[BlockField],
    missing: &mut Vec<String>,
) -> Result<Vec<u64>> {
    let fetched = BlockField::store_mask(validated) | BLOCK_NUMBER_BIT;
    let stored: Vec<(BlockField, EvmBlockField, String)> = BlockField::VARIANTS
        .iter()
        .filter_map(|&field| {
            field
                .store_column()
                .filter(|&column| column != EvmBlockField::Number)
                .map(|column| (field, column, column_name(field)))
        })
        .collect();
    let mut builder = page.blocks.builder();
    let mut numbers = Vec::new();
    for batch in batches {
        let number_column: Option<&UInt64Array> = typed_column(batch, "number")?;
        let mut rows_kept = Vec::new();
        let mut is_read = Vec::new();
        let mut keys = Vec::new();
        for row in 0..batch.num_rows() {
            let Some(number) = u64_at(number_column, row) else {
                if validated.contains(&BlockField::Number) {
                    note_missing(missing, "block.number".to_string());
                }
                continue;
            };
            numbers.push(number);
            rows_kept.push(row);
            is_read.push(reads(number));
            keys.push(make_key(number, 0));
        }
        let fetched_masks: Vec<u64> = is_read
            .iter()
            .map(|&read| if read { fetched } else { BLOCK_NUMBER_BIT })
            .collect();
        let rows = builder.append_rows(&keys, &[], &fetched_masks);
        for (field, column, name) in &stored {
            let (field, column, name) = (*field, *column, name.as_str());
            let observed = matches!(column, EvmBlockField::Hash | EvmBlockField::Timestamp);
            let kept_here = |read: bool| read || observed;
            if column.column_kind() == super::tables::table::ColumnKind::U64 {
                let values: Option<&UInt64Array> = typed_column(batch, name)?;
                builder.fill_u64(
                    column as usize,
                    rows.clone(),
                    rows_kept
                        .iter()
                        .zip(&is_read)
                        .map(|(&row, &read)| u64_at(values, row).filter(|_| kept_here(read))),
                );
                continue;
            }
            let required = validated
                .contains(&field)
                .then(|| required_block_field_name(field))
                .flatten();
            let values: Option<&BinaryArray> = typed_column(batch, name)?;
            let mut timestamps = if column == EvmBlockField::Timestamp {
                vec![[0u8; 8]; rows_kept.len()]
            } else {
                Vec::new()
            };
            let mut timestamps = timestamps.iter_mut();
            let mut cells: Vec<Option<&[u8]>> = Vec::with_capacity(rows_kept.len());
            for (&row, &read) in rows_kept.iter().zip(&is_read) {
                let scratch = timestamps.next();
                if !kept_here(read) {
                    cells.push(None);
                    continue;
                }
                let value = bytes_at(values, row);
                // Of a block nothing reads, only what reorg detection and
                // progress need is demanded.
                let demanded = if read {
                    required
                } else {
                    validated
                        .contains(&field)
                        .then_some(if column == EvmBlockField::Hash {
                            "hash"
                        } else {
                            "timestamp"
                        })
                };
                let Some(value) = value else {
                    if let Some(name) = demanded {
                        note_missing(missing, format!("block.{name}"));
                    }
                    cells.push(None);
                    continue;
                };
                if let (false, Some(scratch)) = (read, scratch) {
                    // A time read in place is kept as its value, which a
                    // quantity HyperSync didn't encode canonically still has.
                    let time = map_i64(&Some(value)).ok().flatten();
                    cells.push(time.map(|time| canonical_quantity(time as u64, scratch)));
                    continue;
                }
                if column.is_quantity() && !is_canonical_quantity(value) {
                    anyhow::bail!("block.{name} is not a quantity");
                }
                if column == EvmBlockField::Uncles && value.len() % 32 != 0 {
                    anyhow::bail!("block.uncles must be a list of 32-byte hashes");
                }
                cells.push(Some(value));
            }
            builder
                .fill_bytes(column as usize, rows.clone(), cells)
                .map_err(|wrong| wrong_width_error(&format!("block.{name}"), wrong))?;
        }
    }
    page.add_blocks(builder.finish());
    Ok(numbers)
}
