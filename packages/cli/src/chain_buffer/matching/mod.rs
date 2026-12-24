//! A chain's event registrations compiled once, and which of them a fetched
//! row belongs to. Matching reads the address store and nothing else: which
//! partition fetched a row plays no part, so every copy of a row matches the
//! same registrations. EVM log matching lives here, the other ecosystems and
//! transactions in the submodules. Must not import sources.

pub(crate) mod fuel;
pub(crate) mod svm;
pub(crate) mod transactions;

use parking_lot::{RwLock, RwLockReadGuard};
use std::sync::Arc;

use anyhow::{Context, Result};

use super::tables::evm::LogView;
use super::tables::table::{RowCursor, make_key};
use crate::address_store::{AddressStore, StoreInner};
use crate::ecosystems::evm::fields::EvmTransactionField;
use crate::ecosystems::evm::filterable_fields::EvmJoinedRowConditions;
use crate::ecosystems::evm::log_filter::{LogFilter, LogFilters};
use crate::ecosystems::evm::registration::OnEventRegistrationInput;
use crate::js_number::u64_to_js;
use crate::registration_start_block::has_started;

pub(crate) struct EvmRegistration {
    pub(crate) index: u32,
    topic_count: usize,
    filters: LogFilters,
    joined_row_conditions: EvmJoinedRowConditions,
    /// In the order of its `where`'s `ReferencedContracts`.
    referenced_contracts: Vec<u32>,
    contract: u32,
    is_wildcard: bool,
    start_block: Option<i64>,
}

impl EvmRegistration {
    /// Whether the log belongs to the registration, or may once its joined rows
    /// and the addresses of referenced contracts are known.
    fn may_match(&self, log: &LogView, store: &StoreInner) -> bool {
        let block_number = u64_to_js(log.block_number);
        log.topic_count() == self.topic_count
            && has_started(self.start_block, block_number)
            && self
                .filters
                .iter()
                .any(|filter| self.alternative_may_match(filter, log, store))
            && (self.is_wildcard || store.is_indexed_at(log.address, self.contract, block_number))
    }

    fn alternative_may_match(&self, filter: &LogFilter, log: &LogView, store: &StoreInner) -> bool {
        filter.may_match(&log.content, |address| {
            store.is_indexed_at(address, self.contract, u64_to_js(log.block_number))
        })
    }

    /// What `may_match` leaves open, decided as the log's block is built: by
    /// then every contract registered up to it is in the store.
    pub(crate) fn matches_rest(
        &self,
        log: &LogView,
        transaction_index: u32,
        store: &StoreInner,
        transactions: &mut RowCursor,
        blocks: &mut RowCursor,
    ) -> bool {
        let block_number = u64_to_js(log.block_number);
        let is_address_of = |position: usize, address: &[u8]| {
            store.is_registered_at(address, self.referenced_contracts[position], block_number)
        };
        let names_no_address_param = || self.filters.iter().all(|it| it.address_params.is_empty());
        (names_no_address_param()
            || self.filters.iter().any(|filter| {
                self.alternative_may_match(filter, log, store)
                    && filter.address_params_match(&log.content, is_address_of)
            }))
            && self
                .joined_row_conditions
                .transaction
                .all_hold(|field, allowed| {
                    // The log has it itself, so no transaction is fetched for it.
                    if field == EvmTransactionField::TransactionIndex {
                        return allowed
                            .allow_bytes(&transaction_index.to_be_bytes(), is_address_of);
                    }
                    transactions
                        .seek(make_key(log.block_number, u64::from(transaction_index)))
                        .is_some_and(|row| row.matches(field as usize, allowed, is_address_of))
                })
            && self.joined_row_conditions.block.all_hold(|field, allowed| {
                blocks
                    .seek(make_key(log.block_number, 0))
                    .is_some_and(|row| row.matches(field as usize, allowed, is_address_of))
            })
    }
}

/// The registrations a topic0 can match, looked up by the topic's first eight
/// bytes and confirmed on the whole topic.
struct Topic0Index {
    prefixes: Vec<u64>,
    topics: Vec<[u8; 32]>,
    /// `ids[offsets[i]..offsets[i + 1]]` are the registrations of `topics[i]`.
    offsets: Vec<usize>,
    ids: Vec<u32>,
    /// Registrations some alternative of which leaves topic0 open.
    unindexed: Vec<u32>,
}

fn topic_prefix(topic: &[u8]) -> u64 {
    u64::from_be_bytes(topic[..8].try_into().expect("a topic has 32 bytes"))
}

impl Topic0Index {
    fn build(registrations: &[EvmRegistration]) -> Self {
        let mut pairs: Vec<([u8; 32], u32)> = Vec::new();
        let mut unindexed = Vec::new();
        for (position, registration) in (0u32..).zip(registrations) {
            let mut topics = Vec::new();
            let mut open = false;
            for filter in registration.filters.iter() {
                match filter.topics[0].listed() {
                    Some(listed) => topics.extend_from_slice(listed),
                    None => open = true,
                }
            }
            if open {
                unindexed.push(position);
                continue;
            }
            topics.sort_unstable();
            topics.dedup();
            pairs.extend(topics.into_iter().map(|topic| (topic, position)));
        }
        pairs.sort_unstable();
        let mut index = Topic0Index {
            prefixes: Vec::new(),
            topics: Vec::new(),
            offsets: vec![0],
            ids: Vec::new(),
            unindexed,
        };
        for (topic, position) in pairs {
            if index.topics.last() != Some(&topic) {
                if !index.topics.is_empty() {
                    index.offsets.push(index.ids.len());
                }
                index.prefixes.push(topic_prefix(&topic));
                index.topics.push(topic);
            }
            index.ids.push(position);
        }
        index.offsets.push(index.ids.len());
        if index.topics.is_empty() {
            index.offsets = vec![0, 0];
        }
        index
    }

    fn candidates(&self, topic0: Option<&[u8]>) -> &[u32] {
        let Some(topic0) = topic0.filter(|topic| topic.len() == 32) else {
            return &[];
        };
        let prefix = topic_prefix(topic0);
        let mut at = self
            .prefixes
            .partition_point(|candidate| *candidate < prefix);
        while at < self.prefixes.len() && self.prefixes[at] == prefix {
            if self.topics[at].as_slice() == topic0 {
                return &self.ids[self.offsets[at]..self.offsets[at + 1]];
            }
            at += 1;
        }
        &[]
    }
}

/// A chain's EVM event registrations and the address store they read.
pub(crate) struct EvmMatcher {
    /// In registration index order.
    registrations: Vec<EvmRegistration>,
    topic0: Topic0Index,
    pub(crate) contract_registers: ContractRegisters,
    store: Arc<RwLock<StoreInner>>,
}

impl EvmMatcher {
    pub(crate) fn new(
        inputs: &[OnEventRegistrationInput],
        contract_registers: ContractRegisters,
        address_store: &AddressStore,
    ) -> Result<Self> {
        let store = address_store.handle();
        let mut registrations = {
            let inner = store.read();
            inputs
                .iter()
                .map(|input| compile(input, &inner))
                .collect::<Result<Vec<_>>>()?
        };
        registrations.sort_unstable_by_key(|registration| registration.index);
        anyhow::ensure!(
            registrations
                .windows(2)
                .all(|pair| pair[0].index != pair[1].index),
            "Duplicate event registration index"
        );
        Ok(EvmMatcher {
            topic0: Topic0Index::build(&registrations),
            contract_registers,
            registrations,
            store,
        })
    }

    pub(crate) fn read_store(&self) -> RwLockReadGuard<'_, StoreInner> {
        self.store.read()
    }

    /// Calls `f` with every registration the log may belong to, in index order.
    pub(crate) fn for_each_match(
        &self,
        log: &LogView,
        store: &StoreInner,
        mut f: impl FnMut(&EvmRegistration),
    ) {
        let indexed = self.topic0.candidates(log.content.topics[0]);
        let unindexed = &self.topic0.unindexed;
        // Both lists hold positions in index order; walking them together
        // keeps the matches in that order.
        let (mut i, mut u) = (0, 0);
        while i < indexed.len() || u < unindexed.len() {
            let position = match (indexed.get(i), unindexed.get(u)) {
                (Some(a), Some(b)) if a <= b => {
                    i += 1;
                    *a
                }
                (Some(_), Some(b)) => {
                    u += 1;
                    *b
                }
                (Some(a), None) => {
                    i += 1;
                    *a
                }
                (None, Some(b)) => {
                    u += 1;
                    *b
                }
                (None, None) => unreachable!(),
            };
            let registration = &self.registrations[position as usize];
            if registration.may_match(log, store) {
                f(registration);
            }
        }
    }

    /// What a page needs to know of a fetched log: whether any registration
    /// keeps it, and whether one of those registers contracts.
    pub(crate) fn classify(&self, log: &LogView, store: &StoreInner) -> RowMatch {
        let mut found = RowMatch::default();
        self.for_each_match(log, store, |registration| {
            found.kept = true;
            found.registers |= self.contract_registers.has(registration.index);
        });
        found
    }
}

/// Which registrations run a contractRegister, by registration index: one
/// table a chain's buffer and every matcher share.
#[derive(Clone, Default)]
pub(crate) struct ContractRegisters(Arc<[bool]>);

impl ContractRegisters {
    pub(crate) fn from_indexes(indexes: &[i64]) -> Result<Self> {
        let mut registers = Vec::new();
        for &index in indexes {
            let index = usize::try_from(index).context("registration index is negative")?;
            if registers.len() <= index {
                registers.resize(index + 1, false);
            }
            registers[index] = true;
        }
        Ok(ContractRegisters(registers.into()))
    }

    pub(crate) fn has(&self, registration: u32) -> bool {
        self.0.get(registration as usize).copied().unwrap_or(false)
    }
}

#[derive(Default, Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct RowMatch {
    pub(crate) kept: bool,
    pub(crate) registers: bool,
}

fn compile(input: &OnEventRegistrationInput, store: &StoreInner) -> Result<EvmRegistration> {
    let topic_count = usize::try_from(input.topic_count).context("topic_count is negative")?;
    anyhow::ensure!(
        (1..=4).contains(&topic_count),
        "topic_count must be 1..=4, got {topic_count}"
    );
    let contract_index = |name: &str| {
        store
            .contract_idx(name)
            .with_context(|| format!("Contract {name} is missing from the chain's address store"))
    };
    Ok(EvmRegistration {
        index: u32::try_from(input.index).context("registration index is negative")?,
        topic_count,
        filters: input.log_filters.clone(),
        joined_row_conditions: input.joined_row_conditions.clone(),
        referenced_contracts: input
            .referenced_contracts
            .names()
            .iter()
            .map(|name| contract_index(name))
            .collect::<Result<_>>()?,
        contract: contract_index(&input.contract_name)?,
        is_wildcard: input.is_wildcard,
        start_block: input.start_block,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::address_store::test_support::evm_store;
    use crate::chain_buffer::decode::evm::EvmDecoder;
    use crate::ecosystems::evm::log_filter::{LogContent, LogFilter, test_support::topics};
    use crate::ecosystems::evm::registration::ParamMeta;
    use crate::js_value::test_value::JsValue;
    use alloy_dyn_abi::DynSolValue;
    use alloy_primitives::{U256, hex};

    const TRANSFER: &str = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const TOKEN: &str = "0x00000000000000000000000000000000000000aa";
    const OTHER: &str = "0x00000000000000000000000000000000000000bb";
    const SENDER: &str = "0x00000000000000000000000000000000000000cc";

    fn param(name: &str, abi_type: &str, indexed: bool) -> ParamMeta {
        ParamMeta {
            name: name.into(),
            abi_type: abi_type.into(),
            indexed,
            components: None,
        }
    }

    fn word(address: &str) -> String {
        format!("0x{}{}", "0".repeat(24), &address[2..])
    }

    fn filter(topic1: Option<Vec<String>>) -> LogFilter {
        topics([
            Some(vec![TRANSFER.into()]),
            topic1,
            Some(vec![]),
            Some(vec![]),
        ])
    }

    fn registration(
        index: i64,
        contract: &str,
        is_wildcard: bool,
        start_block: Option<i64>,
        filters: Vec<LogFilter>,
    ) -> OnEventRegistrationInput {
        OnEventRegistrationInput {
            index,
            sighash: Some(TRANSFER.into()),
            topic_count: 3,
            event_name: "Transfer".into(),
            contract_name: contract.into(),
            is_wildcard,
            depends_on_addresses: !is_wildcard,
            start_block,
            params: vec![
                param("from", "address", true),
                param("to", "address", true),
                param("value", "uint256", false),
            ],
            joined_row_conditions: Default::default(),
            referenced_contracts: Default::default(),
            log_filters: filters.into(),
            block_fields: vec![],
            transaction_fields: vec![],
        }
    }

    fn registrations() -> Vec<OnEventRegistrationInput> {
        vec![
            registration(0, "Token", false, None, vec![filter(Some(vec![]))]),
            registration(
                1,
                "Wild",
                true,
                None,
                vec![filter(Some(vec![word(SENDER)]))],
            ),
            registration(2, "Token", true, None, vec![filter(None)]),
            registration(3, "Token", false, Some(100), vec![filter(Some(vec![]))]),
            registration(4, "Wild", true, None, vec![]),
        ]
    }

    struct TestLog {
        address: &'static str,
        topics: Vec<Vec<u8>>,
        block_number: u64,
        data: Vec<u8>,
    }

    fn log(address: &'static str, from: &str, block_number: u64, data: Option<Vec<u8>>) -> TestLog {
        let data = data.unwrap_or_else(|| {
            DynSolValue::Tuple(vec![DynSolValue::Uint(U256::from(7u64), 256)]).abi_encode()
        });
        TestLog {
            address,
            topics: vec![bytes(TRANSFER), bytes(&word(from)), bytes(&word(OTHER))],
            block_number,
            data,
        }
    }

    fn bytes(text: &str) -> Vec<u8> {
        hex::decode(&text[2..]).unwrap()
    }

    /// Which registrations each log matches and decodes under, and what one
    /// of them decodes to.
    #[test]
    fn matches_on_topics_start_block_and_the_store_alone() {
        let store = evm_store(&[("Token", &[TOKEN]), ("Wild", &[])]);
        let inputs = registrations();
        let matcher = EvmMatcher::new(&inputs, ContractRegisters::default(), &store).unwrap();
        let decoder = EvmDecoder::new(&inputs, false).unwrap();

        let logs = [
            log(TOKEN, SENDER, 5, None),
            log(TOKEN, TOKEN, 5, None),
            log(TOKEN, OTHER, 150, None),
            log(OTHER, SENDER, 5, None),
            log(OTHER, TOKEN, 5, None),
            log(TOKEN, SENDER, 5, Some(vec![1, 2, 3])),
        ];
        let matched: Vec<Vec<(u32, JsValue)>> = logs
            .iter()
            .map(|log| {
                let address = bytes(log.address);
                let view = LogView {
                    block_number: log.block_number,
                    address: &address,
                    content: LogContent {
                        topics: [
                            Some(log.topics[0].as_slice()),
                            Some(log.topics[1].as_slice()),
                            Some(log.topics[2].as_slice()),
                            None,
                        ],
                        data: &log.data,
                    },
                };
                let mut matched = Vec::new();
                let guard = matcher.read_store();
                matcher.for_each_match(&view, &guard, |registration| {
                    if let Some(params) = decoder.decode(registration.index, &view.content) {
                        matched.push((registration.index, JsValue::of(&params.to_tape())));
                    }
                });
                matched
            })
            .collect();
        assert_eq!(
            (
                matched
                    .iter()
                    .map(|matched| matched.iter().map(|(index, _)| *index).collect::<Vec<_>>())
                    .collect::<Vec<_>>(),
                matched[0][0].1.clone(),
            ),
            (
                vec![vec![0, 1], vec![0, 2], vec![0, 3], vec![1], vec![2], vec![]],
                JsValue::obj([
                    ("from", JsValue::str(SENDER)),
                    ("to", JsValue::str(OTHER)),
                    ("value", JsValue::uint(7u64)),
                ]),
            )
        );
    }
}
