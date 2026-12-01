//! Which of a response's rows a page keeps, for every ecosystem alike. Each
//! row is matched where it sits in the response; only the rows some
//! registration matches now are copied into the buffer, a column at a time, so
//! a row the page drops costs no allocation.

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
use super::matching::EvmMatcher;
use super::page::PageData;
use super::tables::evm::{log_column, LogRow, LogView, BLOCK_NUMBER_BIT, TRANSACTION_INDEX_BIT};
use super::tables::svm::{encode_path, encode_strings, InstructionView};
use super::tables::table::ChunkBuilder;
use super::tables::table::ColumnKind;
use super::tables::table::{make_key, MAX_POSITION};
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

/// A row some registration matches now, to be kept.
#[must_use]
pub(crate) struct Kept {
    block: u64,
    /// A contract register runs on its block.
    registers: bool,
}

/// The rows a page keeps and the blocks a contract register runs on.
struct KeptRows {
    rows: ChunkBuilder,
    registering_blocks: Vec<u64>,
}

impl KeptRows {
    fn new(page: &PageData) -> Self {
        KeptRows {
            rows: page.events.builder(),
            registering_blocks: Vec::new(),
        }
    }

    fn finish(self, page: &mut PageData) {
        page.add_events(self.rows.finish());
        page.add_registering_blocks(self.registering_blocks);
    }
}

/// The columns of a HyperSync response's log table a page reads.
pub(crate) struct LogColumns<'a> {
    rows: usize,
    block_number: Option<&'a UInt64Array>,
    log_index: Option<&'a UInt64Array>,
    transaction_index: Option<&'a UInt64Array>,
    address: Option<&'a BinaryArray>,
    data: Option<&'a BinaryArray>,
    topics: [Option<&'a BinaryArray>; 4],
}

impl<'a> LogColumns<'a> {
    pub(crate) fn of(batch: &'a RecordBatch) -> Result<Self> {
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
    pub(crate) fn offer(&self, log: &LogView, mut on_match: impl FnMut(u32)) -> Option<Kept> {
        let mut kept = false;
        let mut registers = false;
        let matcher = self.matcher;
        matcher.for_each_match(log, &self.store, |registration| {
            kept = true;
            registers |= matcher.contract_registers.has(registration.index);
            on_match(registration.index);
        });
        kept.then_some(Kept {
            block: log.block_number,
            registers,
        })
    }

    /// Keeps the logs of `columns` a registration matches now: each row is
    /// matched where it sits, and the kept ones are copied one column at a
    /// time. `on_kept` hears each kept log's block and transaction index.
    pub(crate) fn keep_columns(
        &mut self,
        columns: &LogColumns,
        mut on_kept: impl FnMut(u64, u64),
    ) -> Result<()> {
        let matcher = self.matcher;
        let mut kept_rows = Vec::new();
        let mut keys = Vec::new();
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
            let mut kept = false;
            let mut registers = false;
            matcher.for_each_match(&view, &self.store, |registration| {
                kept = true;
                registers |= matcher.contract_registers.has(registration.index);
            });
            if !kept {
                continue;
            }
            let log_index = u64_at(columns.log_index, row).context("log.logIndex missing")?;
            anyhow::ensure!(
                log_index <= MAX_POSITION,
                "log.logIndex {log_index} is past what the buffer keys hold"
            );
            if registers {
                self.rows.registering_blocks.push(block_number);
            }
            on_kept(block_number, transaction_index);
            kept_rows.push(row);
            keys.push(make_key(block_number, log_index));
        }
        let builder = &mut self.rows.rows;
        let rows = builder.append_rows(&keys, &[], &[]);
        builder.fill_u64(
            log_column::TRANSACTION_INDEX,
            rows.clone(),
            kept_rows
                .iter()
                .map(|&row| u64_at(columns.transaction_index, row)),
        );
        let fill = |builder: &mut ChunkBuilder, column, values: &BinaryArray| {
            builder
                .fill_bytes(
                    column,
                    rows.clone(),
                    kept_rows.iter().map(|&row| bytes_at(Some(values), row)),
                )
                .expect("widths were checked when matching")
        };
        if let Some(address) = columns.address {
            fill(builder, log_column::ADDRESS, address);
        }
        for (position, topic) in columns.topics.iter().enumerate() {
            if let Some(topic) = topic {
                fill(builder, log_column::TOPIC0 + position, topic);
            }
        }
        builder
            .fill_bytes(
                log_column::DATA,
                rows.clone(),
                kept_rows
                    .iter()
                    .map(|&row| Some(bytes_at(columns.data, row).unwrap_or(&[]))),
            )
            .expect("a variable-width column takes any value");
        Ok(())
    }

    /// Keeps logs `offer` accepted, copied one column at a time. A log
    /// kept twice, as two selections can both return it, is stored once: the
    /// chunk folds rows of one key together.
    pub(crate) fn keep_rows<'r>(
        &mut self,
        kept_rows: impl IntoIterator<Item = (Kept, LogRow<'r>)>,
    ) -> Result<()> {
        let mut logs = Vec::new();
        let mut keys = Vec::new();
        for (kept, log) in kept_rows {
            let log_index = log.log_index.context("log.logIndex missing")?;
            anyhow::ensure!(
                log_index <= MAX_POSITION,
                "log.logIndex {log_index} is past what the buffer keys hold"
            );
            if kept.registers {
                self.rows.registering_blocks.push(kept.block);
            }
            keys.push(make_key(log.block_number, log_index));
            logs.push(log);
        }
        let builder = &mut self.rows.rows;
        let rows = builder.append_rows(&keys, &[], &[]);
        builder.fill_u64(
            log_column::TRANSACTION_INDEX,
            rows.clone(),
            logs.iter().map(|log| Some(log.transaction_index)),
        );
        let mut fill = |column, values: &mut dyn Iterator<Item = Option<&'r [u8]>>| {
            builder
                .fill_bytes(column, rows.clone(), values)
                .map_err(|row| {
                    anyhow::anyhow!(
                        "log {} has a value of the wrong width",
                        keys[row - rows.start]
                    )
                })
        };
        fill(
            log_column::ADDRESS,
            &mut logs.iter().map(|log| Some(log.address)),
        )?;
        for position in 0..4 {
            fill(
                log_column::TOPIC0 + position,
                &mut logs.iter().map(|log| log.topics[position]),
            )?;
        }
        fill(log_column::DATA, &mut logs.iter().map(|log| Some(log.data)))?;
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
    /// The rows of the batch being offered that the page keeps, and their
    /// keys.
    batch_rows: Vec<usize>,
    batch_keys: Vec<u64>,
}

impl<'a> FuelReceiptKeeper<'a> {
    pub(crate) fn new(matcher: &'a FuelMatcher, store: &'a StoreInner, page: &PageData) -> Self {
        FuelReceiptKeeper {
            matcher,
            store,
            rows: KeptRows::new(page),
            batch_rows: Vec::new(),
            batch_keys: Vec::new(),
        }
    }

    /// Whether a registration matches the receipt now, calling `on_match`
    /// with each one it matches.
    pub(crate) fn offer(
        &self,
        receipt: &ReceiptMatchFields,
        mut on_match: impl FnMut(&FuelRegistration),
    ) -> Option<Kept> {
        let mut kept = false;
        let mut registers = false;
        let matcher = self.matcher;
        matcher.for_each_match_of_fields(receipt, self.store, |registration| {
            kept = true;
            registers |= matcher.contract_registers.has(registration.index());
            on_match(registration);
        });
        kept.then_some(Kept {
            block: receipt.block_height,
            registers,
        })
    }

    /// Keeps the receipt at `row` of the batch being offered; its columns are
    /// copied when the batch is finished.
    pub(crate) fn keep_row(
        &mut self,
        kept: Kept,
        row: usize,
        block_height: u64,
        receipt_index: u64,
    ) -> Result<()> {
        anyhow::ensure!(
            receipt_index <= MAX_POSITION,
            "receipt.receiptIndex {receipt_index} is past what the buffer keys hold"
        );
        if kept.registers {
            self.rows.registering_blocks.push(kept.block);
        }
        self.batch_rows.push(row);
        self.batch_keys.push(make_key(block_height, receipt_index));
        Ok(())
    }

    /// Copies the kept receipts of `batch`, a column at a time.
    pub(crate) fn finish_batch(&mut self, batch: &RecordBatch) -> Result<()> {
        use super::tables::fuel::receipt_column::*;
        let kept_rows = std::mem::take(&mut self.batch_rows);
        let keys = std::mem::take(&mut self.batch_keys);
        let builder = &mut self.rows.rows;
        let rows = builder.append_rows(&keys, &[], &[]);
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
            builder
                .fill_bytes(
                    column,
                    rows.clone(),
                    kept_rows.iter().map(|&row| bytes_at(values, row)),
                )
                .expect("a variable-width column takes any value");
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
        let list_range = |lists: &ListArray, row: usize| {
            let offsets = lists.value_offsets();
            offsets[row] as usize..offsets[row + 1] as usize
        };

        let mut accounts: Vec<&str> = Vec::new();
        let mut kept_rows = Vec::new();
        let mut keys = Vec::new();
        let mut tiebreaks = Vec::new();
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
            if let (Some(lists), Some(values)) = (account_lists, accounts_of) {
                if lists.is_valid(row) {
                    accounts.extend(list_range(lists, row).map(|index| values.value(index)));
                }
            }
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
            anyhow::ensure!(
                u64::from(transaction_index) <= MAX_POSITION,
                "transaction index {transaction_index} is past what the buffer keys hold"
            );
            for account in &accounts {
                account
                    .parse::<hypersync_client_solana::simple_types::Address>()
                    .map_err(|error| anyhow::anyhow!("instruction.account_arguments: {error}"))?;
            }
            if found.registers {
                self.rows.registering_blocks.push(slot);
            }
            on_kept(slot, transaction_index);
            kept_rows.push(row);
            keys.push(make_key(slot, u64::from(transaction_index)));
            tiebreaks.push(encode_path(&path_steps.values()[list_range(paths, row)])?);
        }

        let builder = &mut self.rows.rows;
        let rows = builder.append_rows(&keys, &tiebreaks, &[]);
        builder
            .fill_bytes(
                PROGRAM_ID,
                rows.clone(),
                kept_rows
                    .iter()
                    .map(|&row| Some(programs.value(row).as_bytes())),
            )
            .expect("a variable-width column takes any value");
        let encoded_accounts: Vec<Option<Vec<u8>>> = kept_rows
            .iter()
            .map(|&row| {
                let (lists, values) = (account_lists?, accounts_of?);
                lists.is_valid(row).then(|| {
                    let accounts: Vec<&str> = list_range(lists, row)
                        .map(|index| values.value(index))
                        .collect();
                    encode_strings(&accounts)
                })
            })
            .collect();
        builder
            .fill_bytes(
                ACCOUNTS,
                rows.clone(),
                encoded_accounts.iter().map(Option::as_deref),
            )
            .expect("a variable-width column takes any value");
        builder
            .fill_bytes(
                DATA,
                rows.clone(),
                kept_rows.iter().map(|&row| Some(datas.value(row))),
            )
            .expect("a variable-width column takes any value");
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
                let path = &path_steps.values()[list_range(paths, row)];
                logs_of(slots.value(row), transaction_indexes.value(row), path).map(|logs| {
                    let flat: Vec<&str> = logs
                        .iter()
                        .flat_map(|(kind, message)| [kind.as_str(), message.as_str()])
                        .collect();
                    encode_strings(&flat)
                })
            })
            .collect();
        builder
            .fill_bytes(LOGS, rows, encoded_logs.iter().map(Option::as_deref))
            .expect("a variable-width column takes any value");
        Ok(())
    }

    pub(crate) fn finish(self, page: &mut PageData) {
        self.rows.finish(page);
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
    let mut push_missing = |name: &str| {
        let name = format!("transaction.{name}");
        if !missing.contains(&name) {
            missing.push(name);
        }
    };
    let fetched_with = |field: EvmTxField| fetched & (1 << field as u32) != 0;
    let stored: Vec<(TransactionField, EvmTxField)> = TransactionField::VARIANTS
        .iter()
        .filter_map(|&field| tx_field_column(field).map(|column| (field, column)))
        // The index is read off the row's key.
        .filter(|&(_, column)| column != EvmTxField::TransactionIndex)
        .collect();
    let required: Vec<(String, &'static str)> = requested
        .iter()
        .filter_map(|&field| {
            required_transaction_field_name(field).map(|name| (column_name(field), name))
        })
        .collect();
    let mut builder = page.transactions.builder();
    let mut kept = Vec::new();
    let mut handled = Vec::new();
    for batch in batches {
        let block_numbers: Option<&UInt64Array> =
            typed_column(batch, &column_name(TransactionField::BlockNumber))?;
        let transaction_indexes: Option<&UInt64Array> =
            typed_column(batch, &column_name(TransactionField::TransactionIndex))?;
        let from: Option<&BinaryArray> = typed_column(batch, &column_name(TransactionField::From))?;
        let to: Option<&BinaryArray> = typed_column(batch, &column_name(TransactionField::To))?;
        let status: Option<&UInt8Array> =
            typed_column(batch, &column_name(TransactionField::Status))?;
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
                    push_missing(if u64_at(block_numbers, row).is_none() {
                        "blockNumber"
                    } else {
                        "transactionIndex"
                    });
                }
                continue;
            };
            let key = (block_number, transaction_index as u32);
            let is_handled = matcher.is_some_and(|matcher| {
                matcher.matches_any(&TransactionView {
                    from: bytes_at(from, row).filter(|_| fetched_with(EvmTxField::From)),
                    to: bytes_at(to, row).filter(|_| fetched_with(EvmTxField::To)),
                    status: status
                        .filter(|status| status.is_valid(row))
                        .map(|status| u64::from(status.value(row)))
                        .filter(|_| fetched_with(EvmTxField::Status)),
                })
            });
            if is_handled {
                handled.push(key);
            } else if referenced.binary_search(&key).is_err() {
                continue;
            }
            for (column, name) in &required_columns {
                if column.is_none_or(|column| column.is_null(row)) {
                    push_missing(name);
                }
            }
            kept.push(key);
            rows_kept.push(row);
            keys.push(make_key(block_number, transaction_index));
        }
        let rows = builder.append_rows(
            &keys,
            &[],
            &vec![fetched | TRANSACTION_INDEX_BIT; keys.len()],
        );
        for &(field, column) in &stored {
            copy_transaction_column(
                &mut builder,
                batch,
                &column_name(field),
                column,
                &rows_kept,
                rows.clone(),
            )?;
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
    rows: std::ops::Range<usize>,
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
                let value = values
                    .filter(|values| values.is_valid(row))
                    .map(|values| values.value(row));
                if column == Status && value.is_some_and(|status| status > 1) {
                    anyhow::bail!("transaction.status must be 0 or 1");
                }
                cells.push(value.map(u64::from));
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
            builder
                .fill_bytes(column as usize, rows, cells.iter().map(Option::as_deref))
                .map_err(|_| anyhow::anyhow!("transaction.{field} is not variable-width"))?;
        }
        _ => {
            let values: Option<&BinaryArray> = typed_column(batch, name)?;
            let mut cells = Vec::with_capacity(rows_kept.len());
            for &row in rows_kept {
                let value = bytes_at(values, row);
                if let Some(value) = value {
                    if is_transaction_quantity(column) && !is_quantity(value) {
                        anyhow::bail!("transaction.{field} is not a quantity");
                    }
                    if column == BlobVersionedHashes && value.len() % 32 != 0 {
                        anyhow::bail!("transaction.{field} must be a list of 32-byte hashes");
                    }
                }
                cells.push(value);
            }
            if let Err(row) = builder.fill_bytes(column as usize, rows.clone(), cells) {
                let ColumnKind::Fixed(width) = column.column_kind() else {
                    unreachable!("only a fixed-width column refuses a value");
                };
                let got = bytes_at(values, rows_kept[row - rows.start]).map_or(0, <[u8]>::len);
                anyhow::bail!("transaction.{field} must be {width} bytes, got {got}");
            }
        }
    }
    Ok(())
}

fn is_transaction_quantity(field: EvmTxField) -> bool {
    use EvmTxField::*;
    !matches!(
        field,
        TransactionIndex
            | Hash
            | From
            | To
            | Input
            | ContractAddress
            | LogsBloom
            | Root
            | Status
            | BlobVersionedHashes
            | Type
            | L1FeeScalar
            | AccessList
            | AuthorizationList
    )
}

/// Whether `bytes` is a quantity as HyperSync encodes one: big-endian, with
/// no leading zero byte unless it is the only one.
fn is_quantity(bytes: &[u8]) -> bool {
    !bytes.is_empty() && (bytes.len() == 1 || bytes[0] != 0)
}

fn is_quantity_field(field: EvmBlockField) -> bool {
    use EvmBlockField::*;
    matches!(
        field,
        Timestamp
            | Difficulty
            | TotalDifficulty
            | Size
            | GasLimit
            | GasUsed
            | BaseFeePerGas
            | BlobGasUsed
            | ExcessBlobGas
            | SendCount
    )
}

/// The canonical quantity encoding of `value`, in place.
fn quantity_of(value: u64, out: &mut [u8; 8]) -> &[u8] {
    *out = value.to_be_bytes();
    let first = out.iter().position(|byte| *byte != 0).unwrap_or(7);
    &out[first..]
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
    let mut push_missing = |name: &str| {
        let name = format!("block.{name}");
        if !missing.contains(&name) {
            missing.push(name);
        }
    };
    let fetched = BlockField::store_mask(validated) | BLOCK_NUMBER_BIT;
    let mut builder = page.blocks.builder();
    let mut numbers = Vec::new();
    for batch in batches {
        let number_column: Option<&UInt64Array> = typed_column(batch, "number")?;
        let mut rows_kept = Vec::new();
        let mut is_read = Vec::new();
        for row in 0..batch.num_rows() {
            let Some(number) = u64_at(number_column, row) else {
                if validated.contains(&BlockField::Number) {
                    push_missing("number");
                }
                continue;
            };
            numbers.push(number);
            rows_kept.push(row);
            is_read.push(reads(number));
        }
        let keys: Vec<u64> = rows_kept
            .iter()
            .map(|&row| make_key(u64_at(number_column, row).unwrap_or_default(), 0))
            .collect();
        let fetched_masks: Vec<u64> = is_read
            .iter()
            .map(|&read| if read { fetched } else { BLOCK_NUMBER_BIT })
            .collect();
        let rows = builder.append_rows(&keys, &[], &fetched_masks);
        for &field in BlockField::VARIANTS {
            let Some(column) = field.store_column() else {
                continue;
            };
            if column == EvmBlockField::Number {
                continue;
            }
            // A block nothing reads keeps its hash and time.
            let observed = matches!(column, EvmBlockField::Hash | EvmBlockField::Timestamp);
            let kept_here = |read: bool| read || observed;
            let name = column_name(field);
            let name = name.as_str();
            let required = validated
                .contains(&field)
                .then(|| required_block_field_name(field))
                .flatten();
            if column.column_kind() == ColumnKind::U64 {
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
            let values: Option<&BinaryArray> = typed_column(batch, name)?;
            let mut timestamps = vec![[0u8; 8]; rows_kept.len()];
            let mut cells: Vec<Option<&[u8]>> = Vec::with_capacity(rows_kept.len());
            for ((&row, &read), scratch) in rows_kept.iter().zip(&is_read).zip(&mut timestamps) {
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
                        push_missing(name);
                    }
                    cells.push(None);
                    continue;
                };
                if !read && column == EvmBlockField::Timestamp {
                    // A time read in place is kept as its value, which a
                    // quantity HyperSync didn't encode canonically still has.
                    let time = map_i64(&Some(value)).ok().flatten();
                    cells.push(time.map(|time| quantity_of(time as u64, scratch)));
                    continue;
                }
                if is_quantity_field(column) && !is_quantity(value) {
                    anyhow::bail!("block.{name} is not a quantity");
                }
                if column == EvmBlockField::Uncles && value.len() % 32 != 0 {
                    anyhow::bail!("block.uncles must be a list of 32-byte hashes");
                }
                cells.push(Some(value));
            }
            if let Err(row) = builder.fill_bytes(column as usize, rows.clone(), cells) {
                let ColumnKind::Fixed(width) = column.column_kind() else {
                    unreachable!("only a fixed-width column refuses a value");
                };
                let got = bytes_at(values, rows_kept[row - rows.start]).map_or(0, <[u8]>::len);
                anyhow::bail!("block.{name} must be {width} bytes, got {got}");
            }
        }
    }
    page.add_blocks(builder.finish());
    Ok(numbers)
}
