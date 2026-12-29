//! A chain's fetched data, from the moment a source returns it until the
//! caller removes it: logs, instructions or receipts, their transactions and
//! blocks, as sorted tables. The buffer keeps no processing state; a build
//! reads a range of it, matching and decoding as it walks. Must not import
//! sources.

pub(crate) mod decode;
pub(crate) mod decoded;
pub(crate) mod deliver;
pub(crate) mod matching;
pub(crate) mod merge;
pub(crate) mod page;
pub(crate) mod schedule;
pub(crate) mod selection;
pub(crate) mod simulate_evm;
pub(crate) mod tables;
pub(crate) mod walk;

use parking_lot::{Mutex, MutexGuard};
use std::sync::{Arc, OnceLock};

use anyhow::Result;
use napi::Env;
use napi::bindgen_prelude::ArrayBuffer;
use napi_derive::napi;

use crate::address_store::AddressStore;
use crate::ecosystems::evm::registration::OnEventRegistrationInput;
use crate::ecosystems::simulated_value::PlaceholderAddresses;
use crate::js_number::{count_to_js, field_mask_from_js, u64_to_js};
use decoded::DecodedEvents;
use deliver::{BuiltItems, Columns};
use matching::transactions::{OnTransactionRegistrationInput, TransactionMatcher};
use merge::{HashMismatch, LostLog};
use page::{ObservedBlock, Page, PageData};
use schedule::{BlockHandlerInput, Schedule};
use selection::evm as evm_selection;
use selection::fuel as fuel_selection;
use selection::fuel::FuelOnEventRegistrationInput;
use selection::svm as svm_selection;
use selection::svm::SvmProgramInput;
use table::{ChunkBuilder, LAST_BLOCK, RowRef, Schema, Table, make_key};
use tables::{evm, fuel, svm, table};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Ecosystem {
    Evm,
    Svm,
    Fuel,
}

impl Ecosystem {
    pub(crate) fn parse(name: &str) -> Result<Self> {
        Ok(match name {
            "evm" => Ecosystem::Evm,
            "svm" => Ecosystem::Svm,
            "fuel" => Ecosystem::Fuel,
            other => anyhow::bail!("Unknown ecosystem {other}"),
        })
    }

    /// The name `parse` reads.
    pub(crate) fn name(self) -> &'static str {
        match self {
            Ecosystem::Evm => "evm",
            Ecosystem::Svm => "svm",
            Ecosystem::Fuel => "fuel",
        }
    }

    /// The events, transactions and blocks tables.
    pub(crate) fn schemas(self) -> [Schema; 3] {
        match self {
            Ecosystem::Evm => [
                evm::logs_schema(),
                evm::transactions_schema(),
                evm::blocks_schema(),
            ],
            Ecosystem::Svm => [
                svm::instructions_schema(),
                svm::transactions_schema(),
                svm::blocks_schema(),
            ],
            Ecosystem::Fuel => [
                fuel::receipts_schema(),
                evm::transactions_schema(),
                fuel::blocks_schema(),
            ],
        }
    }

    pub(crate) fn hash_column(self) -> usize {
        match self {
            Ecosystem::Svm => svm::BLOCK_HASH_COLUMN,
            Ecosystem::Fuel => fuel::BLOCK_HASH_COLUMN,
            Ecosystem::Evm => evm::BLOCK_HASH_COLUMN,
        }
    }

    /// What was read at the row's block number, unless its hash wasn't.
    pub(crate) fn seen_block<'r>(self, row: &RowRef<'r>) -> Option<SeenBlock<'r>> {
        match row.bytes_at(self.hash_column()) {
            Some(hash) => Some(SeenBlock::Hash(hash)),
            None => self.is_skipped_slot(row).then_some(SeenBlock::Skipped),
        }
    }

    /// Whether the row stands for a slot the chain skipped, not for a block.
    pub(crate) fn is_skipped_slot(self, row: &RowRef) -> bool {
        self == Ecosystem::Svm && svm::is_skipped_slot(row)
    }

    pub(crate) fn hash_text(self, bytes: &[u8]) -> String {
        match self {
            Ecosystem::Svm => svm::hash_text(bytes),
            Ecosystem::Evm | Ecosystem::Fuel => evm::hash_text(bytes),
        }
    }

    pub(crate) fn parse_hash(self, text: &str) -> Result<Vec<u8>> {
        match self {
            Ecosystem::Svm => Ok(svm::hash_bytes(text)),
            Ecosystem::Fuel => fuel::hash_bytes(text),
            Ecosystem::Evm => evm::hash_bytes(text),
        }
    }

    pub(crate) fn push_observed_block(
        self,
        builder: &mut ChunkBuilder,
        number: u64,
        hash: Option<&[u8]>,
        timestamp: Option<u64>,
    ) {
        match self {
            Ecosystem::Svm => svm::push_observed_block(builder, number, hash, timestamp),
            Ecosystem::Fuel => fuel::push_block(builder, number, hash, timestamp),
            Ecosystem::Evm => evm::push_observed_block(builder, number, hash, timestamp),
        }
    }

    fn block_timestamp(self, row: &RowRef) -> Option<i64> {
        match self {
            Ecosystem::Svm => svm::block_timestamp(row),
            Ecosystem::Fuel => fuel::block_timestamp(row),
            Ecosystem::Evm => evm::block_timestamp(row),
        }
    }
}

/// What a read found at a block number.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum SeenBlock<'r> {
    Hash(&'r [u8]),
    /// SVM: the chain skipped the slot.
    Skipped,
}

pub(crate) struct EvmRegistrations {
    pub(crate) inputs: Vec<OnEventRegistrationInput>,
    pub(crate) selection: evm_selection::SelectionBuilder,
    pub(crate) matcher: matching::EvmMatcher,
    pub(crate) decoder: decode::evm::EvmDecoder,
}

pub(crate) struct SvmRegistrations {
    pub(crate) selection: svm_selection::SelectionBuilder,
    pub(crate) matcher: matching::svm::SvmMatcher,
}

pub(crate) struct FuelRegistrations {
    pub(crate) selection: fuel_selection::SelectionBuilder,
    pub(crate) matcher: matching::fuel::FuelMatcher,
}

pub(crate) enum Registrations {
    Evm(Arc<EvmRegistrations>),
    Svm(Arc<SvmRegistrations>),
    Fuel(Arc<FuelRegistrations>),
}

impl Registrations {
    fn compile(
        input: RegistrationsInput,
        contract_registers: &matching::ContractRegisters,
        should_checksum: bool,
        address_store: &AddressStore,
    ) -> Result<Self> {
        Ok(match input {
            RegistrationsInput::Evm { registrations } => {
                Registrations::Evm(Arc::new(EvmRegistrations {
                    selection: evm_selection::SelectionBuilder::from_registrations(&registrations)?,
                    matcher: matching::EvmMatcher::new(
                        &registrations,
                        contract_registers.clone(),
                        address_store,
                    )?,
                    decoder: decode::evm::EvmDecoder::new(&registrations, should_checksum)?,
                    inputs: registrations,
                }))
            }
            RegistrationsInput::Svm { programs } => {
                let selection = svm_selection::SelectionBuilder::from_programs(
                    &programs,
                    &address_store.handle().read(),
                )?;
                Registrations::Svm(Arc::new(SvmRegistrations {
                    matcher: matching::svm::SvmMatcher::new(
                        &selection,
                        contract_registers.clone(),
                        address_store,
                    )?,
                    selection,
                }))
            }
            RegistrationsInput::Fuel { registrations } => {
                Registrations::Fuel(Arc::new(FuelRegistrations {
                    selection: fuel_selection::SelectionBuilder::from_registrations(
                        &registrations,
                        &address_store.handle().read(),
                    )?,
                    matcher: matching::fuel::FuelMatcher::new(
                        &registrations,
                        contract_registers.clone(),
                        address_store,
                    )?,
                }))
            }
        })
    }

    fn ecosystem(&self) -> Ecosystem {
        match self {
            Registrations::Evm(_) => Ecosystem::Evm,
            Registrations::Svm(_) => Ecosystem::Svm,
            Registrations::Fuel(_) => Ecosystem::Fuel,
        }
    }
}

/// A chain's registrations compiled once, for its buffer's builds and for
/// every source querying the chain.
pub(crate) struct Shared {
    pub(crate) ecosystem: Ecosystem,
    pub(crate) should_checksum: bool,
    pub(crate) registrations: Registrations,
    pub(crate) schedule: Schedule,
    pub(crate) transaction_matcher: TransactionMatcher,
    /// By event registration index.
    transaction_masks: Vec<u64>,
    event_block_masks: Vec<u64>,
    contract_registers: matching::ContractRegisters,
    dispatch: Dispatch,
    /// The placeholder addresses a `simulate` test wrote, turned back from
    /// their stand-ins in every item built.
    placeholders: OnceLock<PlaceholderAddresses>,
}

impl Shared {
    pub(crate) fn evm(&self) -> Result<Arc<EvmRegistrations>> {
        let Registrations::Evm(evm) = &self.registrations else {
            anyhow::bail!("the chain buffer holds no EVM registrations")
        };
        Ok(evm.clone())
    }

    pub(crate) fn svm(&self) -> Result<Arc<SvmRegistrations>> {
        let Registrations::Svm(svm) = &self.registrations else {
            anyhow::bail!("the chain buffer holds no SVM registrations")
        };
        Ok(svm.clone())
    }

    pub(crate) fn fuel(&self) -> Result<Arc<FuelRegistrations>> {
        let Registrations::Fuel(fuel) = &self.registrations else {
            anyhow::bail!("the chain buffer holds no Fuel registrations")
        };
        Ok(fuel.clone())
    }

    pub(crate) fn has_contract_register(&self, registration: u32) -> bool {
        self.contract_registers.has(registration)
    }

    pub(crate) fn transaction_mask(&self, registration: u32) -> u64 {
        self.transaction_masks
            .get(registration as usize)
            .copied()
            .unwrap_or(0)
    }

    pub(crate) fn event_block_mask(&self, registration: u32) -> u64 {
        self.event_block_masks
            .get(registration as usize)
            .copied()
            .unwrap_or(0)
    }

    /// The transaction and block fields a transaction registration reads.
    pub(crate) fn on_transaction_masks(&self, registration: u32) -> (u64, u64) {
        self.transaction_matcher
            .registration(registration)
            .map_or((0, 0), |registration| {
                (registration.transaction_mask, registration.block_mask)
            })
    }

    pub(crate) fn block_handler_mask(&self, registration: u32) -> Option<u64> {
        self.schedule
            .handler(registration)
            .and_then(|handler| handler.block_field_mask)
    }

    pub(crate) fn transaction_columns(
        &self,
        rows: &[Option<RowRef>],
        indexes: &[u32],
        masks: &[u64],
    ) -> Result<Columns> {
        match self.ecosystem {
            Ecosystem::Svm => svm::transaction_columns(rows, indexes, masks),
            Ecosystem::Evm | Ecosystem::Fuel => {
                evm::transaction_columns(rows, indexes, masks, self.should_checksum)
            }
        }
    }

    pub(crate) fn block_columns(
        &self,
        rows: &[Option<RowRef>],
        numbers: &[u64],
        masks: &[u64],
    ) -> Result<Columns> {
        match self.ecosystem {
            Ecosystem::Svm => svm::block_columns(rows, numbers, masks),
            Ecosystem::Fuel => fuel::block_columns(rows, numbers, masks),
            Ecosystem::Evm => evm::block_columns(rows, numbers, masks, self.should_checksum),
        }
    }
}

pub(crate) struct Tables {
    pub(crate) events: Table,
    pub(crate) transactions: Table,
    pub(crate) blocks: Table,
    pub(crate) decoded: DecodedEvents,
    /// Whether a page has reported a lost log, which the chain does once.
    pub(crate) has_lost_log: bool,
}

/// A chain's event registrations, tagged by its ecosystem.
pub enum RegistrationsInput {
    Evm {
        registrations: Vec<OnEventRegistrationInput>,
    },
    /// The programs with their instructions and registrations.
    Svm { programs: Vec<SvmProgramInput> },
    Fuel {
        registrations: Vec<FuelOnEventRegistrationInput>,
    },
}

pub struct ChainBufferConfig {
    pub registrations: RegistrationsInput,
    pub should_checksum: bool,
    pub contract_register_indexes: Vec<i64>,
    pub block_handlers: Vec<BlockHandlerInput>,
    /// Where a block handler without its own start counts its interval from.
    pub chain_start_block: i64,
    /// By event registration index: the transaction fields each selects.
    pub transaction_masks: Vec<f64>,
    /// By event registration index: the block fields each selects.
    pub event_block_masks: Vec<f64>,
    /// EVM only.
    pub transaction_registrations: Vec<OnTransactionRegistrationInput>,
    pub dispatch: Dispatch,
}

/// What JavaScript runs each of a chain's items with, by registration index:
/// the items carry it, so JavaScript keeps no registrations of its own.
#[derive(Clone, Debug, Default)]
pub struct Dispatch {
    pub events: Vec<EventDispatch>,
    /// By block registration index: the handler's callback slot.
    pub block_slots: Vec<u32>,
    /// By transaction registration index: the handler's callback slot.
    pub transaction_slots: Vec<u32>,
}

#[derive(Clone, Debug)]
pub struct EventDispatch {
    pub handler_slot: Option<u32>,
    pub contract_register_slot: Option<u32>,
    pub event: EventPosition,
    /// SVM: the instruction and log fields the handler reads, as
    /// `deliver::svm_field_bits` packs them.
    pub svm_fields: u32,
}

/// An event as `Config.chain` holds it: its contract's position among the
/// chain's contracts, and its own among that contract's events, both in the
/// order config.yaml lists them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EventPosition {
    pub contract: u32,
    pub event: u32,
}

/// What a chain's handlers match and decode, as the registrations compiled them:
/// a `ChainBufferConfig` short of what the indexer decides.
pub(crate) struct ChainHandlers {
    pub registrations: RegistrationsInput,
    pub contract_register_indexes: Vec<i64>,
    pub block_handlers: Vec<BlockHandlerInput>,
    /// By event registration index: the transaction fields each selects.
    pub transaction_masks: Vec<f64>,
    /// By event registration index: the block fields each selects.
    pub event_block_masks: Vec<f64>,
    /// EVM only.
    pub transaction_registrations: Vec<OnTransactionRegistrationInput>,
    pub dispatch: Dispatch,
}

impl ChainHandlers {
    pub(crate) fn into_config(
        self,
        should_checksum: bool,
        chain_start_block: i64,
    ) -> ChainBufferConfig {
        ChainBufferConfig {
            registrations: self.registrations,
            should_checksum,
            contract_register_indexes: self.contract_register_indexes,
            block_handlers: self.block_handlers,
            chain_start_block,
            transaction_masks: self.transaction_masks,
            event_block_masks: self.event_block_masks,
            transaction_registrations: self.transaction_registrations,
            dispatch: self.dispatch,
        }
    }
}

impl ChainBufferConfig {
    /// A buffer no handler reads, for sources asked only for the head.
    pub(crate) fn without_handlers(ecosystem: Ecosystem, should_checksum: bool) -> Self {
        ChainBufferConfig {
            registrations: match ecosystem {
                Ecosystem::Evm => RegistrationsInput::Evm {
                    registrations: vec![],
                },
                Ecosystem::Svm => RegistrationsInput::Svm { programs: vec![] },
                Ecosystem::Fuel => RegistrationsInput::Fuel {
                    registrations: vec![],
                },
            },
            should_checksum,
            contract_register_indexes: vec![],
            block_handlers: vec![],
            chain_start_block: 0,
            transaction_masks: vec![],
            event_block_masks: vec![],
            transaction_registrations: vec![],
            dispatch: Dispatch::default(),
        }
    }
}

pub(crate) struct MergedPage {
    /// The block whose received hash differs from the stored one. Unless the
    /// merge only reports, nothing was merged.
    pub mismatch: Option<HashMismatch>,
    pub rows_kept: u32,
    pub first_lost_log: Option<LostLog>,
    /// Blocks holding an event a `contractRegister` runs on, ascending.
    pub registering_block_numbers: Vec<i64>,
}

pub(crate) struct HashedBlocks {
    pub(crate) block_numbers: Vec<i64>,
    pub(crate) hashes: Vec<String>,
}

/// Built items with what processing reads of each in Rust. Frees the rows on
/// drop unless handed over to JavaScript, which then frees them on reading.
pub(crate) struct HeldItems {
    items: Option<BuiltItems>,
    pub(crate) meta: Vec<walk::ItemMeta>,
}

impl HeldItems {
    /// What Rust keeps of items already handed over.
    pub(crate) fn meta_only(meta: Vec<walk::ItemMeta>) -> HeldItems {
        HeldItems { items: None, meta }
    }

    pub(crate) fn last_block(&self) -> Option<i64> {
        self.items.as_ref().and_then(|items| items.last_block)
    }

    pub(crate) fn hand_over(mut self) -> BuiltItems {
        self.items.take().expect("held items are handed over once")
    }
}

impl Drop for HeldItems {
    fn drop(&mut self) {
        if let Some(items) = &self.items {
            deliver::discard(items.handle);
        }
    }
}

/// Cloning shares the buffer: the fetch loop and processing read and write
/// the same tables.
#[napi]
#[derive(Clone)]
pub struct ChainBuffer {
    shared: Arc<Shared>,
    tables: Arc<Mutex<Tables>>,
}

pub(crate) fn to_napi(error: anyhow::Error) -> napi::Error {
    napi::Error::from_reason(format!("{error:#}"))
}

fn block(number: i64) -> u64 {
    u64::try_from(number).unwrap_or(0)
}

fn field_masks_from_js(masks: &[f64]) -> napi::Result<Vec<u64>> {
    masks
        .iter()
        .map(|mask| field_mask_from_js(*mask))
        .collect::<Result<_>>()
        .map_err(to_napi)
}

impl ChainBuffer {
    /// The chain's compiled registrations, for a source querying the chain.
    pub(crate) fn shared(&self) -> Arc<Shared> {
        self.shared.clone()
    }

    /// Hands built items the placeholder addresses `placeholders` stood in
    /// for. A chain is simulated once, so the first call is the only one.
    pub(crate) fn restore_placeholders(&self, placeholders: PlaceholderAddresses) {
        if !placeholders.is_empty() {
            let _ = self.shared.placeholders.set(placeholders);
        }
    }

    pub(crate) fn tables(&self) -> MutexGuard<'_, Tables> {
        self.tables.lock()
    }

    fn snapshots(&self, from_block: u64, to_block: u64) -> walk::Snapshots {
        let tables = self.tables();
        walk::Snapshots {
            events: tables.events.snapshot(),
            transactions: tables.transactions.snapshot(),
            blocks: tables.blocks.snapshot(),
            decoded: tables.decoded.copy_range(from_block, to_block),
        }
    }

    /// The items of blocks `[from_block, to_block]` and what they join,
    /// built on this thread.
    #[cfg(test)]
    pub(crate) fn build_for_test(&self, from_block: u64, to_block: u64) -> walk::Built {
        let snapshots = self.snapshots(from_block, to_block);
        walk::build(
            &self.shared,
            &snapshots,
            walk::Range::Handlers {
                from_block,
                max_block: to_block,
            },
            usize::MAX,
        )
        .unwrap()
    }

    /// The items of blocks `[from_block, to_block]`, built on this thread.
    #[cfg(test)]
    pub(crate) fn build_items_for_test(&self, from_block: u64, to_block: u64) -> Vec<walk::Item> {
        self.build_for_test(from_block, to_block).items
    }

    async fn build(
        &self,
        range: walk::Range,
        from_block: u64,
        to_block: u64,
        target_items: u32,
    ) -> Result<HeldItems> {
        let snapshots = self.snapshots(from_block, to_block);
        let shared = self.shared.clone();
        tokio::task::spawn_blocking(move || {
            let mut built = walk::build(&shared, &snapshots, range, target_items as usize)?;
            if let Some(placeholders) = shared.placeholders.get() {
                built.restore_placeholders(placeholders);
            }
            let meta = built.items.iter().map(walk::Item::meta).collect();
            Ok(HeldItems {
                items: Some(deliver::lay_out(built, &shared.dispatch)?),
                meta,
            })
        })
        .await
        .map_err(|error| anyhow::anyhow!("build failed: {error}"))?
    }

    /// Builds the items of blocks `[from_block, max_block]`, stopping at the
    /// first block boundary at or past `target_items`.
    pub(crate) async fn build_handlers(
        &self,
        from_block: i64,
        max_block: i64,
        target_items: u32,
    ) -> Result<HeldItems> {
        let (from_block, max_block) = (block(from_block), block(max_block));
        self.build(
            walk::Range::Handlers {
                from_block,
                max_block,
            },
            from_block,
            max_block,
            target_items,
        )
        .await
    }

    /// Builds the items of exactly these blocks for the registrations with a
    /// `contractRegister`, stopping at the first block boundary at or past
    /// `target_items`.
    pub(crate) async fn build_contract_registers(
        &self,
        block_numbers: &[i64],
        target_items: u32,
    ) -> Result<HeldItems> {
        let mut blocks: Vec<u64> = block_numbers.iter().copied().map(block).collect();
        blocks.sort_unstable();
        blocks.dedup();
        let (from, to) = match (blocks.first(), blocks.last()) {
            (Some(from), Some(to)) => (*from, *to),
            _ => (1, 0),
        };
        self.build(
            walk::Range::ContractRegister { blocks },
            from,
            to,
            target_items,
        )
        .await
    }

    /// Whether transaction rows count as rows a build makes items from: with
    /// transaction handlers they do, matched or only joined to a log.
    fn counts_transaction_rows(&self) -> bool {
        !self.shared.transaction_matcher.is_empty()
    }

    /// The rows of blocks `[from, to]` a build makes items from.
    fn count_rows_in_block_range(&self, tables: &Tables, from: u64, to: u64) -> usize {
        let transactions = if self.counts_transaction_rows() {
            tables.transactions.count_in_block_range(from, to)
        } else {
            0
        };
        tables.events.count_in_block_range(from, to)
            + tables.decoded.count_range(from, to)
            + transactions
    }

    /// Whether the stored transaction holds every field of `mask`.
    pub(crate) fn has_transaction_fields(&self, block_number: u64, index: u32, mask: u64) -> bool {
        mask == 0
            || self
                .tables()
                .transactions
                .find(make_key(block_number, index as u64), 0)
                .is_some_and(|row| row.fetched() & mask == mask)
    }

    /// Whether the stored block holds every field of `mask`.
    pub(crate) fn has_block_fields(&self, block_number: u64, mask: u64) -> bool {
        mask == 0
            || self
                .tables()
                .blocks
                .find(make_key(block_number, 0), 0)
                .is_some_and(|row| row.fetched() & mask == mask)
    }

    /// Every stored hash of blocks `[from_block, below_block)`, ascending.
    pub(crate) fn get_block_hashes(&self, from_block: i64, below_block: i64) -> HashedBlocks {
        let mut hashed = HashedBlocks {
            block_numbers: Vec::new(),
            hashes: Vec::new(),
        };
        if below_block <= from_block.max(0) {
            return hashed;
        }
        let ecosystem = self.shared.ecosystem;
        let tables = self.tables();
        for row in tables
            .blocks
            .rows_in_block_range(block(from_block), block(below_block - 1).min(LAST_BLOCK))
        {
            if let Some(hash) = row.bytes_at(ecosystem.hash_column()) {
                hashed.block_numbers.push(u64_to_js(row.block_number()));
                hashed.hashes.push(ecosystem.hash_text(hash));
            }
        }
        hashed
    }
}

#[napi]
impl ChainBuffer {
    pub fn make(config: ChainBufferConfig, address_store: &AddressStore) -> napi::Result<Self> {
        let contract_registers =
            matching::ContractRegisters::from_indexes(&config.contract_register_indexes)
                .map_err(to_napi)?;
        let registrations = Registrations::compile(
            config.registrations,
            &contract_registers,
            config.should_checksum,
            address_store,
        )
        .map_err(to_napi)?;
        let ecosystem = registrations.ecosystem();
        if ecosystem != Ecosystem::Evm && !config.transaction_registrations.is_empty() {
            return Err(napi::Error::from_reason(
                "transaction handlers are supported on EVM chains only",
            ));
        }
        let [events, transactions, blocks] = ecosystem.schemas();
        Ok(ChainBuffer {
            shared: Arc::new(Shared {
                ecosystem,
                should_checksum: config.should_checksum,
                registrations,
                schedule: Schedule::new(&config.block_handlers, config.chain_start_block)
                    .map_err(to_napi)?,
                transaction_matcher: TransactionMatcher::new(&config.transaction_registrations)
                    .map_err(to_napi)?,
                transaction_masks: field_masks_from_js(&config.transaction_masks)?,
                event_block_masks: field_masks_from_js(&config.event_block_masks)?,
                contract_registers,
                dispatch: config.dispatch,
                placeholders: OnceLock::new(),
            }),
            tables: Arc::new(Mutex::new(Tables {
                events: Table::new(events),
                transactions: Table::new(transactions),
                blocks: Table::new(blocks),
                decoded: DecodedEvents::default(),
                has_lost_log: false,
            })),
        })
    }

    /// Compares the page's block hashes at or above `reorg_threshold` with
    /// the stored ones, and merges the page unless one differs; with
    /// `report_only` it merges either way. The page is left empty.
    pub(crate) fn merge_page(
        &self,
        page: &Page,
        reorg_threshold: i64,
        report_only: bool,
    ) -> MergedPage {
        let data = page.take();
        let merged = merge::merge_page(
            &self.shared,
            &mut self.tables(),
            data,
            block(reorg_threshold),
            report_only,
        );
        MergedPage {
            mismatch: merged.mismatch,
            rows_kept: count_to_js(merged.rows_kept),
            first_lost_log: merged.first_lost_log,
            registering_block_numbers: merged
                .registering_blocks
                .into_iter()
                .map(u64_to_js)
                .collect(),
        }
    }

    /// Holds the block hashes scanned before a restart, so reorg detection
    /// resumes against them. A chain that rolls back on a reorg, as every SVM
    /// one does, stores the hash of each block it read, so every slot between
    /// the last of them and `progress_block` was read without a block.
    pub(crate) fn seed_block_hashes(
        &self,
        blocks: &[ObservedBlock],
        progress_block: i64,
    ) -> napi::Result<()> {
        let Some(last_block) = blocks.iter().map(|seen| seen.block_number).max() else {
            return Ok(());
        };
        let mut data = PageData::of_observed_blocks(self.shared.ecosystem, blocks)?;
        if self.shared.ecosystem == Ecosystem::Svm {
            data.add_skipped_slots(block(last_block) + 1..block(progress_block) + 1);
        }
        merge::merge_page(&self.shared, &mut self.tables(), data, block(0), false);
        Ok(())
    }

    /// Removes transactions and everything inside them in blocks
    /// `[from_block, to_block]`: logs, instructions, receipts and decoded
    /// events.
    pub(crate) fn remove_transaction_data_in_block_range(&self, from_block: i64, to_block: i64) {
        let (from, to) = (block(from_block), block(to_block).min(LAST_BLOCK));
        let mut tables = self.tables();
        tables.transactions.remove_block_range(from, to);
        tables.events.remove_block_range(from, to);
        tables.decoded.remove_block_range(from, to);
    }

    /// Removes block rows of `[from_block, to_block]`, hashes included.
    pub(crate) fn remove_blocks_in_block_range(&self, from_block: i64, to_block: i64) {
        let (from, to) = (block(from_block), block(to_block).min(LAST_BLOCK));
        self.tables().blocks.remove_block_range(from, to);
    }

    /// Rows and block handler runs of blocks `[from_block, to_block]`: what a
    /// build of the range produces at most.
    pub(crate) fn count_items_in_block_range(&self, from_block: i64, to_block: i64) -> u32 {
        if to_block < from_block {
            return 0;
        }
        let (from, to) = (block(from_block), block(to_block).min(LAST_BLOCK));
        let rows = self.count_rows_in_block_range(&self.tables(), from, to);
        let runs = self.shared.schedule.count_runs(from, to, |_| true);
        count_to_js(rows).saturating_add(count_to_js(runs))
    }

    /// Runs of the block handlers `registration_indexes` names on blocks
    /// `[from_block, to_block]`.
    pub(crate) fn count_block_handler_runs_in_block_range(
        &self,
        from_block: i64,
        to_block: i64,
        registration_indexes: Vec<u32>,
    ) -> u32 {
        if to_block < from_block {
            return 0;
        }
        count_to_js(self.shared.schedule.count_runs(
            block(from_block),
            block(to_block).min(LAST_BLOCK),
            |index| registration_indexes.contains(&index),
        ))
    }

    /// The block of the row `row_offset` rows past the first one at or above
    /// `from_block`, counting the rows `count_items_in_block_range` counts.
    pub(crate) fn get_block_number_of_row_at(
        &self,
        from_block: i64,
        row_offset: u32,
    ) -> Option<i64> {
        let from = block(from_block);
        let tables = self.tables();
        if tables.decoded.len() == 0 && !self.counts_transaction_rows() {
            return tables
                .events
                .block_number_of_row_at(from, row_offset as usize)
                .map(u64_to_js);
        }
        let mut events = tables
            .events
            .rows_in_block_range(from, LAST_BLOCK)
            .map(|row| row.block_number())
            .peekable();
        let decoded = tables.decoded.copy_range(from, LAST_BLOCK);
        let mut decoded = decoded.iter().map(|event| event.block_number).peekable();
        let mut transactions = self
            .counts_transaction_rows()
            .then(|| tables.transactions.rows_in_block_range(from, LAST_BLOCK))
            .into_iter()
            .flatten()
            .map(|row| row.block_number())
            .peekable();
        let mut remaining = row_offset;
        loop {
            let next = [events.peek(), decoded.peek(), transactions.peek()]
                .into_iter()
                .enumerate()
                .filter_map(|(stream, block)| block.map(|block| (*block, stream)))
                .min()
                .and_then(|(_, stream)| match stream {
                    0 => events.next(),
                    1 => decoded.next(),
                    _ => transactions.next(),
                });
            match next {
                None => return None,
                Some(block) if remaining == 0 => return Some(u64_to_js(block)),
                Some(_) => remaining -= 1,
            }
        }
    }

    /// Every stored row a build makes items from.
    pub(crate) fn row_count(&self) -> u32 {
        let tables = self.tables();
        let transactions = if self.counts_transaction_rows() {
            tables.transactions.len()
        } else {
            0
        };
        count_to_js(tables.events.len() + tables.decoded.len() + transactions)
    }

    /// The highest of `block_numbers`, taken in ascending order, up to which
    /// the page's hashes all match the stored ones.
    pub(crate) fn find_latest_block_with_matching_hash(
        &self,
        page: &Page,
        block_numbers: Vec<i64>,
    ) -> Option<i64> {
        let mut requested = block_numbers;
        requested.sort_unstable();
        requested.dedup();
        let tables = self.tables();
        let page = page.data.lock();
        let column = self.shared.ecosystem.hash_column();
        let mut latest = None;
        for block_number in requested {
            let Ok(number) = u64::try_from(block_number) else {
                return latest;
            };
            let stored = tables
                .blocks
                .find(make_key(number, 0), 0)
                .and_then(|row| row.bytes_at(column).map(<[u8]>::to_vec));
            match (stored, page.hash(number)) {
                (Some(stored), Some(received)) if stored == received => latest = Some(block_number),
                _ => return latest,
            }
        }
        latest
    }

    /// The time of a stored block. With `allow_skipped_slot`, an SVM slot
    /// with no block reads the time of the last slot below it that has one.
    pub(crate) fn get_block_timestamp(
        &self,
        block_number: i64,
        allow_skipped_slot: bool,
    ) -> Option<i64> {
        let number = u64::try_from(block_number).ok()?;
        let ecosystem = self.shared.ecosystem;
        let tables = self.tables();
        if let Some(row) = tables.blocks.find(make_key(number, 0), 0)
            && !ecosystem.is_skipped_slot(&row)
        {
            return ecosystem.block_timestamp(&row);
        }
        if ecosystem != Ecosystem::Svm || !allow_skipped_slot {
            return None;
        }

        tables
            .blocks
            .rows_down_from_block(number)
            .find_map(|row| ecosystem.block_timestamp(&row))
    }

    #[napi]
    pub fn lend_rows<'env>(env: &'env Env, handle: u32) -> napi::Result<Vec<ArrayBuffer<'env>>> {
        deliver::lend_rows(env, handle)
    }

    #[napi]
    pub fn release_rows(handle: u32, buffers: Vec<ArrayBuffer>) -> napi::Result<()> {
        deliver::release_rows(handle, buffers)
    }
}

#[cfg(test)]
mod tests {
    use hypersync_client::format::{Address, Hex};
    use hypersync_client::simple_types::Transaction;

    use super::*;
    use crate::address_store::test_support::{evm_store, fuel_store, svm_store};
    use crate::ecosystems::evm::fields::{EvmBlockField, EvmTxField};
    use crate::js_value::JsTape;
    use decoded::DecodedEvent;
    use deliver::Column;
    use page::{ObservedBlock, PageData};

    const SCANNED: [(i64, &str); 4] =
        [(1, "0x123"), (50, "0x456"), (300, "0x789"), (500, "0x5432")];

    // SVM keeps a hash as its text, so a short mock hash reads back as written.
    fn page_of(blocks: &[(i64, &str)]) -> Page {
        let blocks: Vec<ObservedBlock> = blocks
            .iter()
            .map(|(block_number, hash)| ObservedBlock {
                block_number: *block_number,
                block_hash: Some(hash.to_string()),
                block_timestamp: None,
            })
            .collect();
        Page::from_data(PageData::of_observed_blocks(Ecosystem::Svm, &blocks).unwrap())
    }

    fn svm_buffer() -> ChainBuffer {
        ChainBuffer::make(
            ChainBufferConfig {
                registrations: RegistrationsInput::Svm { programs: vec![] },
                should_checksum: false,
                contract_register_indexes: vec![],
                block_handlers: vec![],
                chain_start_block: 0,
                transaction_masks: vec![],
                event_block_masks: vec![],
                transaction_registrations: vec![],
                dispatch: Default::default(),
            },
            &svm_store(&[]),
        )
        .unwrap()
    }

    fn merge(
        buffer: &ChainBuffer,
        blocks: &[(i64, &str)],
        reorg_threshold: i64,
        report_only: bool,
    ) -> Option<HashMismatch> {
        buffer
            .merge_page(&page_of(blocks), reorg_threshold, report_only)
            .mismatch
    }

    fn buffer_of(blocks: &[(i64, &str)]) -> ChainBuffer {
        let buffer = svm_buffer();
        assert_eq!(merge(&buffer, blocks, 0, false), None);
        buffer
    }

    fn hashed(buffer: &ChainBuffer, from_block: i64, below_block: i64) -> Vec<i64> {
        buffer
            .get_block_hashes(from_block, below_block)
            .block_numbers
    }

    fn hash_at(buffer: &ChainBuffer, block_number: i64) -> Option<String> {
        buffer
            .get_block_hashes(block_number, block_number + 1)
            .hashes
            .pop()
    }

    fn mismatch(block_number: i64, stored_hash: &str, received_hash: &str) -> HashMismatch {
        HashMismatch {
            block_number,
            stored_hash: Some(stored_hash.to_string()),
            received_hash: Some(received_hash.to_string()),
        }
    }

    #[test]
    fn reads_the_hashes_of_a_range_whatever_order_they_merged_in() {
        let buffer = buffer_of(&SCANNED);
        let reordered = buffer_of(&[(300, "0x789"), (50, "0x456"), (500, "0x5432"), (1, "0x123")]);
        assert_eq!(
            (
                hashed(&buffer, 300, 501),
                hashed(&buffer, 301, 501),
                hashed(&buffer, 299, 500),
                hashed(&reordered, 300, 501),
                hashed(&buffer, 50, 501),
            ),
            (
                vec![300, 500],
                vec![500],
                vec![300],
                vec![300, 500],
                vec![50, 300, 500]
            )
        );
    }

    #[test]
    fn merging_pages_accumulates_their_hashes() {
        let buffer = svm_buffer();
        let merged: Vec<_> = [
            &[(1, "0x123")][..],
            &[(1, "0x123"), (50, "0x456")],
            &[(50, "0x456"), (300, "0x789")],
            &[(300, "0x789"), (500, "0x5432")],
        ]
        .into_iter()
        .map(|blocks| merge(&buffer, blocks, 0, false))
        .collect();
        assert_eq!(
            (merged, hashed(&buffer, 0, 501), hash_at(&buffer, 300)),
            (
                vec![None; 4],
                vec![1, 50, 300, 500],
                Some("0x789".to_string())
            )
        );
    }

    #[test]
    fn a_mismatch_below_the_reorg_threshold_merges_unreported() {
        let buffer = buffer_of(&SCANNED);
        let reported = merge(
            &buffer,
            &[(50, "0x50-different"), (400, "0x400")],
            300,
            false,
        );
        assert_eq!(
            (reported, hash_at(&buffer, 50), hash_at(&buffer, 400)),
            (
                None,
                Some("0x50-different".to_string()),
                Some("0x400".to_string())
            )
        );
    }

    #[test]
    fn a_mismatch_discards_the_page_unless_the_merge_only_reports() {
        let discarding = buffer_of(&[(10, "0x10-invalid")]);
        let reporting = buffer_of(&[(10, "0x10-invalid")]);
        assert_eq!(
            (
                merge(&discarding, &[(10, "0x10")], 0, false),
                hash_at(&discarding, 10),
                merge(&reporting, &[(10, "0x10")], 0, true),
                hash_at(&reporting, 10),
                merge(&reporting, &[(10, "0x10")], 0, true),
            ),
            (
                Some(mismatch(10, "0x10-invalid", "0x10")),
                Some("0x10-invalid".to_string()),
                Some(mismatch(10, "0x10-invalid", "0x10")),
                Some("0x10".to_string()),
                None,
            )
        );
    }

    #[test]
    fn reports_the_lowest_mismatching_block_of_a_page() {
        let buffer = buffer_of(&[(10, "0x10"), (11, "0x11"), (12, "0x12")]);
        assert_eq!(
            merge(
                &buffer,
                &[(12, "0x12-different"), (11, "0x11-different")],
                0,
                false
            ),
            Some(mismatch(11, "0x11", "0x11-different"))
        );
    }

    /// Slots `[10, 15)` read, holding `blocks`.
    fn read_page(blocks: &[(i64, &str)]) -> Page {
        let page = page_of(blocks);
        page.data.lock().add_skipped_slots(10..15);
        page
    }

    #[test]
    fn a_slot_two_reads_disagree_on_having_a_block_mismatches_from_the_threshold_on() {
        let first_mismatch = |reorg_threshold| {
            let buffer = svm_buffer();
            buffer.merge_page(
                &read_page(&[(10, "0x10"), (11, "0x11"), (14, "0x14")]),
                0,
                false,
            );
            buffer
                .merge_page(
                    &read_page(&[(10, "0x10"), (13, "0x13"), (14, "0x14-other")]),
                    reorg_threshold,
                    false,
                )
                .mismatch
        };
        assert_eq!(
            [0, 12, 14, 15].map(first_mismatch),
            [
                Some(HashMismatch {
                    received_hash: None,
                    ..mismatch(11, "0x11", "")
                }),
                Some(HashMismatch {
                    stored_hash: None,
                    ..mismatch(13, "", "0x13")
                }),
                Some(mismatch(14, "0x14", "0x14-other")),
                None,
            ]
        );
    }

    #[test]
    fn a_skipped_slot_has_the_time_of_the_block_below_it_when_asked() {
        let buffer = svm_buffer();
        let page = PageData::of_observed_blocks(
            Ecosystem::Svm,
            &[ObservedBlock {
                block_number: 11,
                block_hash: Some("0x11".to_string()),
                block_timestamp: Some(1_700_000_011),
            }],
        )
        .unwrap();
        let page = Page::from_data(page);
        page.data.lock().add_skipped_slots(10..15);
        buffer.merge_page(&page, 0, false);
        assert_eq!(
            [true, false].map(|allow| buffer.get_block_timestamp(14, allow)),
            [Some(1_700_000_011), None]
        );
    }

    #[test]
    fn a_slot_nobody_has_read_yet_does_not_mismatch() {
        let unread = svm_buffer();
        unread.merge_page(&page_of(&[(10, "0x10")]), 0, false);
        let forgotten = svm_buffer();
        forgotten.merge_page(&read_page(&[(10, "0x10")]), 0, false);
        forgotten.remove_blocks_in_block_range(11, i64::MAX);
        assert_eq!(
            [unread, forgotten].map(|buffer| buffer
                .merge_page(&read_page(&[(10, "0x10"), (13, "0x13")]), 0, false)
                .mismatch),
            [None, None]
        );
    }

    #[test]
    fn a_response_with_two_hashes_for_one_block_conflicts() {
        assert_eq!(
            (
                page_of(&[(10, "0x10"), (10, "0x10-different")]).response_conflict(),
                page_of(&[(10, "0x10"), (10, "0x10")]).response_conflict(),
            ),
            (Some(mismatch(10, "0x10", "0x10-different")), None)
        );
    }

    #[test]
    fn a_rollback_drops_every_hash_above_its_target() {
        let buffer = buffer_of(&SCANNED);
        buffer.remove_blocks_in_block_range(500, i64::MAX);
        let after_first = hashed(&buffer, 0, 1000);
        buffer.remove_blocks_in_block_range(300, i64::MAX);
        assert_eq!(
            (after_first, hashed(&buffer, 0, 1000), hash_at(&buffer, 300)),
            (vec![1, 50, 300], vec![1, 50], None)
        );
    }

    #[test]
    fn removing_processed_blocks_keeps_the_reorg_windows() {
        let buffer = buffer_of(&SCANNED);
        buffer.remove_blocks_in_block_range(0, 299);
        assert_eq!(
            (
                hashed(&buffer, 0, 1000),
                hash_at(&buffer, 50),
                hash_at(&buffer, 300)
            ),
            (vec![300, 500], None, Some("0x789".to_string()))
        );
    }

    #[test]
    fn finds_the_latest_block_before_the_first_mismatch() {
        let buffer = buffer_of(&SCANNED);
        let latest_matching = |blocks: &[(i64, &str)]| {
            buffer.find_latest_block_with_matching_hash(
                &page_of(blocks),
                blocks
                    .iter()
                    .map(|(block_number, _)| *block_number)
                    .collect(),
            )
        };
        assert_eq!(
            [
                latest_matching(&[
                    (1, "0x123"),
                    (50, "0x456"),
                    (300, "0x789-different"),
                    (500, "0x5432-different"),
                ]),
                latest_matching(&[(300, "0x789-different"), (500, "0x5432-different")]),
                // A higher block matching again doesn't count past the mismatch.
                latest_matching(&[
                    (1, "0x123"),
                    (50, "0x456"),
                    (300, "0x789-different"),
                    (500, "0x5432"),
                ]),
                latest_matching(&[(500, "0x5432-different")]),
                // A block the buffer no longer holds counts as a mismatch.
                latest_matching(&[(1, "0x123"), (99, "0x99")]),
            ],
            [Some(50), None, Some(50), None, Some(1)]
        );
    }

    const SENDER: &str = "0x1111111111111111111111111111111111111111";

    /// What sizes a buffer holding transactions in blocks 5, 5 and 9: the
    /// items of blocks 0 to 10, the blocks of its first four rows, and its
    /// rows.
    fn transaction_row_sizes(
        transaction_registrations: Vec<OnTransactionRegistrationInput>,
    ) -> (u32, Vec<Option<i64>>, u32) {
        let buffer = ChainBuffer::make(
            ChainBufferConfig {
                registrations: RegistrationsInput::Evm {
                    registrations: vec![],
                },
                should_checksum: false,
                contract_register_indexes: vec![],
                block_handlers: vec![],
                chain_start_block: 0,
                transaction_masks: vec![],
                event_block_masks: vec![],
                transaction_registrations,
                dispatch: Default::default(),
            },
            &evm_store(&[]),
        )
        .unwrap();
        let mut page = PageData::new(Ecosystem::Evm);
        let mut rows = page.transactions.builder();
        for (block_number, transaction_index) in [(5u64, 0u64), (5, 3), (9, 1)] {
            let transaction = Transaction {
                block_number: Some(block_number.into()),
                transaction_index: Some(transaction_index.into()),
                from: Some(Address::decode_hex(SENDER).unwrap()),
                ..Default::default()
            };
            evm::push_transaction(&mut rows, &transaction, 1 << EvmTxField::From as u64).unwrap();
        }
        page.add_transactions(rows.finish());
        buffer.merge_page(&Page::from_data(page), 0, false);
        (
            buffer.count_items_in_block_range(0, 10),
            (0..4)
                .map(|row_offset| buffer.get_block_number_of_row_at(0, row_offset))
                .collect(),
            buffer.row_count(),
        )
    }

    /// A page holding one block, and one log in it.
    fn page_of_log(block_number: u64, hash: u8, data: u8) -> Page {
        let block = ObservedBlock {
            block_number: u64_to_js(block_number),
            block_hash: Some(format!("0x{}", format!("{hash:02x}").repeat(32))),
            block_timestamp: None,
        };
        let mut page = PageData::of_observed_blocks(Ecosystem::Evm, &[block]).unwrap();
        let mut rows = page.events.builder();
        evm::push_log_row(
            &mut rows,
            &evm::LogRow {
                block_number,
                log_index: 0,
                transaction_index: 0,
                address: &[1; 20],
                topics: [None; 4],
                data: &[data],
            },
        );
        page.add_events(rows.finish());
        Page::from_data(page)
    }

    #[test]
    fn a_reorg_that_is_only_reported_does_not_hide_a_later_lost_log() {
        let buffer = ChainBuffer::make(
            ChainBufferConfig {
                registrations: RegistrationsInput::Evm {
                    registrations: vec![],
                },
                should_checksum: false,
                contract_register_indexes: vec![],
                block_handlers: vec![],
                chain_start_block: 0,
                transaction_masks: vec![],
                event_block_masks: vec![],
                transaction_registrations: vec![],
                dispatch: Default::default(),
            },
            &evm_store(&[]),
        )
        .unwrap();
        let lost: Vec<Option<u64>> = [
            (5, 0xaa, 1),
            // Block 5 on another fork.
            (5, 0xbb, 2),
            (6, 0xcc, 1),
            // The same block with another log at the same place, twice.
            (6, 0xcc, 2),
            (6, 0xcc, 3),
        ]
        .into_iter()
        .map(|(block_number, hash, data)| {
            buffer
                .merge_page(&page_of_log(block_number, hash, data), 0, true)
                .first_lost_log
                .map(|lost| lost.block_number)
        })
        .collect();
        assert_eq!(lost, [None, None, None, Some(6), None]);
    }

    /// Events decoded in JS at `blocks`, none carrying its block, for one
    /// registration selecting `block_mask`: each event's block row and those
    /// rows' fields.
    fn decoded_event_blocks(
        ecosystem: Ecosystem,
        block_mask: u64,
        blocks: &[i64],
    ) -> (Vec<Option<f64>>, Vec<(&'static str, String)>) {
        let (registrations, store, ecosystem) = match ecosystem {
            Ecosystem::Evm => (
                RegistrationsInput::Evm {
                    registrations: vec![],
                },
                evm_store(&[]),
                "evm",
            ),
            Ecosystem::Svm => (
                RegistrationsInput::Svm { programs: vec![] },
                svm_store(&[]),
                "svm",
            ),
            Ecosystem::Fuel => (
                RegistrationsInput::Fuel {
                    registrations: vec![],
                },
                fuel_store(&[]),
                "fuel",
            ),
        };
        let buffer = ChainBuffer::make(
            ChainBufferConfig {
                registrations,
                should_checksum: false,
                contract_register_indexes: vec![],
                block_handlers: vec![],
                chain_start_block: 0,
                transaction_masks: vec![],
                event_block_masks: vec![block_mask as f64],
                transaction_registrations: vec![],
                dispatch: Default::default(),
            },
            &store,
        )
        .unwrap();
        let events = blocks.iter().zip(0..).map(|(block_number, log_index)| {
            let mut tape = JsTape::new();
            tape.obj(0);
            DecodedEvent {
                block_number: u64::try_from(*block_number).unwrap(),
                is_block: false,
                log_index,
                registration: 0,
                tape,
                transaction_index: None,
                block_from_store: true,
            }
        });
        let mut page = PageData::new(Ecosystem::parse(ecosystem).unwrap());
        for event in events {
            page.decoded.insert(event);
        }
        buffer.merge_page(&Page::from_data(page), 0, false);
        let built = buffer.build_for_test(0, 100);
        let columns = built
            .blocks
            .expect("the registration selects block fields")
            .columns
            .into_iter()
            .map(|(name, column)| {
                let described = if let Column::I64(values) = column {
                    format!("{values:?}")
                } else if let Column::Str(values) = column {
                    format!("{values:?}")
                } else {
                    "other".to_string()
                };
                (name, described)
            })
            .collect();
        (
            built.links.iter().map(|links| links.block).collect(),
            columns,
        )
    }

    #[test]
    fn an_event_reads_its_block_number_even_when_the_block_is_not_stored() {
        let mask = (1 << EvmBlockField::Number as u64)
            | (1 << EvmBlockField::Timestamp as u64)
            | (1 << EvmBlockField::Hash as u64);
        assert_eq!(
            decoded_event_blocks(Ecosystem::Evm, mask, &[2, 2, 3]),
            (
                vec![Some(0.0), Some(0.0), Some(1.0)],
                vec![
                    ("number", "[Some(2), Some(3)]".to_string()),
                    ("timestamp", "[None, None]".to_string()),
                    ("hash", "[None, None]".to_string()),
                ]
            )
        );
    }

    #[test]
    fn an_svm_event_reads_its_slot_even_when_the_block_is_not_stored() {
        let mask = (1 << svm::SvmBlockField::Slot as u64)
            | (1 << svm::SvmBlockField::Time as u64)
            | (1 << svm::SvmBlockField::Hash as u64);
        assert_eq!(
            decoded_event_blocks(Ecosystem::Svm, mask, &[5]),
            (
                vec![Some(0.0)],
                vec![
                    ("slot", "[Some(5)]".to_string()),
                    ("time", "[None]".to_string()),
                    ("hash", "[None]".to_string()),
                ]
            )
        );
    }

    #[test]
    fn transaction_rows_count_as_rows_only_on_a_chain_with_transaction_handlers() {
        let sends = OnTransactionRegistrationInput {
            index: 0,
            from: Some(vec![SENDER.to_string()]),
            to: None,
            status: None,
            transaction_field_mask: 0.0,
            block_field_mask: 0.0,
        };
        assert_eq!(
            (
                transaction_row_sizes(vec![sends]),
                transaction_row_sizes(vec![])
            ),
            (
                (3, vec![Some(5), Some(5), Some(9), None], 3),
                (0, vec![None, None, None, None], 0)
            )
        );
    }

    /// The rows a merge reports kept price the next queries. A page bringing
    /// a transaction the buffer already runs a handler on keeps it no
    /// second time, while one completing a row a log joined does keep it.
    /// No outside test reaches the second fetch of one transaction: a query
    /// brings a block's logs and transactions together.
    #[test]
    fn a_transaction_row_is_kept_once_however_many_pages_bring_it() {
        let sends = OnTransactionRegistrationInput {
            index: 0,
            from: Some(vec![SENDER.to_string()]),
            to: None,
            status: None,
            transaction_field_mask: 0.0,
            block_field_mask: 0.0,
        };
        let buffer = ChainBuffer::make(
            ChainBufferConfig {
                registrations: RegistrationsInput::Evm {
                    registrations: vec![],
                },
                should_checksum: false,
                contract_register_indexes: vec![],
                block_handlers: vec![],
                chain_start_block: 0,
                transaction_masks: vec![],
                event_block_masks: vec![],
                transaction_registrations: vec![sends],
                dispatch: Default::default(),
            },
            &evm_store(&[]),
        )
        .unwrap();
        // A log joins a transaction with the fields its handler selects: here
        // none the filter compares.
        let merge = |block_number: u64, field_mask: u64| {
            let mut page = PageData::new(Ecosystem::Evm);
            let mut rows = page.transactions.builder();
            let transaction = Transaction {
                block_number: Some(block_number.into()),
                transaction_index: Some(0u64.into()),
                from: Some(Address::decode_hex(SENDER).unwrap()),
                ..Default::default()
            };
            evm::push_transaction(&mut rows, &transaction, field_mask).unwrap();
            page.add_transactions(rows.finish());
            buffer
                .merge_page(&Page::from_data(page), 0, false)
                .rows_kept
        };
        let with_from = 1 << EvmTxField::From as u64;
        assert_eq!(
            [
                merge(5, with_from),
                merge(5, with_from),
                merge(7, 0),
                merge(7, with_from)
            ],
            [1, 0, 0, 1]
        );
    }
}
