use std::collections::{HashMap, HashSet};

use anyhow::{Context, Result};

use crate::address_store::AddressSet;
use crate::ecosystems::evm::fields::{EvmBlockField, EvmTransactionField};
use crate::ecosystems::evm::log_filter::{LogFilter, LogFilters};

/// One log selection of a built query: the emitters it reaches, and the
/// 4-position topic filter (empty position = match any).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct BuiltLogSelection {
    pub emitters: Emitters,
    pub topics: Vec<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Emitters {
    /// Only these addresses.
    Listed(Vec<String>),
    /// Any address, with the registrations the selection was built from, so
    /// the same logs can be asked for another way.
    Any(AddressFreeOrigin),
    /// The addresses of several listed selections at once, asked with their
    /// topic0s at once. `parts` are those selections, which ask for the same
    /// logs separately when one answer is too large.
    Folded {
        addresses: Vec<String>,
        parts: Vec<BuiltLogSelection>,
    },
}

/// The registrations an address-free selection was built from, by whether a
/// registered address can stand in for them.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct AddressFreeOrigin {
    /// Selected by their topics alone, so only ever asked for address-free.
    pub topic_only_registrations: Vec<i64>,
    /// Address-dependent registrations of client-filtered contracts, whose
    /// registered addresses can be asked for instead.
    pub client_filtered_registrations: Vec<i64>,
}

impl BuiltLogSelection {
    /// The emitter filter as a query sends it: empty for any address.
    pub(crate) fn addresses(&self) -> &[String] {
        match &self.emitters {
            Emitters::Listed(addresses) | Emitters::Folded { addresses, .. } => addresses,
            Emitters::Any(_) => &[],
        }
    }
}

/// Folds the listed selections that constrain topic0 alone into one asking for
/// all their addresses and topic0s, for a source that pays per request. The
/// answer can hold a log of one selection's event from another selection's
/// address; matching drops it, since a registration only matches its own
/// contract's addresses. A selection filtering topic1..3 stays apart: folding
/// it would cross-multiply its filter with the others'. Each fold carries at
/// most `max_addresses` addresses. Address-free selections are left as they
/// are: folding a listed one in would ask for its events from every address.
pub(crate) fn fold_listed_selections(
    selections: Vec<BuiltLogSelection>,
    max_addresses: usize,
) -> Vec<BuiltLogSelection> {
    let (foldable, mut result): (Vec<_>, Vec<_>) = selections.into_iter().partition(|selection| {
        matches!(selection.emitters, Emitters::Listed(_))
            && selection
                .topics
                .first()
                .is_some_and(|topic0| !topic0.is_empty())
            && selection.topics.iter().skip(1).all(Vec::is_empty)
    });
    let mut group: Vec<BuiltLogSelection> = Vec::new();
    let mut group_addresses = 0;
    for selection in foldable {
        let addresses = selection.addresses().len();
        if !group.is_empty() && group_addresses + addresses > max_addresses {
            result.extend(fold_group(std::mem::take(&mut group)));
            group_addresses = 0;
        }
        group_addresses += addresses;
        group.push(selection);
    }
    result.extend(fold_group(group));
    result
}

/// One selection for `group`, or the selection itself when it is alone.
fn fold_group(mut group: Vec<BuiltLogSelection>) -> Option<BuiltLogSelection> {
    if group.len() < 2 {
        return group.pop();
    }
    // One address can be registered for two contracts.
    let mut seen_addresses: HashSet<&str> = HashSet::new();
    let mut addresses: Vec<String> = Vec::new();
    let mut topic0s: Vec<String> = Vec::new();
    for part in &group {
        for address in part.addresses() {
            if seen_addresses.insert(address) {
                addresses.push(address.clone());
            }
        }
        for topic0 in &part.topics[0] {
            if !topic0s.contains(topic0) {
                topic0s.push(topic0.clone());
            }
        }
    }
    Some(BuiltLogSelection {
        emitters: Emitters::Folded {
            addresses,
            parts: group,
        },
        topics: vec![topic0s, Vec::new(), Vec::new(), Vec::new()],
    })
}

/// The same logs as an address-free selection, asked for by the registered
/// addresses of its client-filtered contracts.
pub(crate) struct SelectionByAddress {
    pub contract_names: Vec<String>,
    /// Its topic-only registrations, still address-free.
    pub address_free: Vec<BuiltLogSelection>,
    /// Its client-filtered registrations, per chunk of addresses.
    pub by_address: Vec<BuiltLogSelection>,
}

/// A topic filter's values per position, as a query sends them.
type MaterializedTopics = [Vec<String>; 4];

#[derive(Clone, Copy)]
enum AddressFreeRole {
    TopicOnly,
    ClientFiltered,
}

fn address_free_origin(registrations: Vec<(AddressFreeRole, i64)>) -> AddressFreeOrigin {
    let mut origin = AddressFreeOrigin::default();
    for (role, index) in registrations {
        let indexes = match role {
            AddressFreeRole::TopicOnly => &mut origin.topic_only_registrations,
            AddressFreeRole::ClientFiltered => &mut origin.client_filtered_registrations,
        };
        if !indexes.contains(&index) {
            indexes.push(index);
        }
    }
    origin
}

fn address_free_selections(
    selections: Vec<(MaterializedTopics, (AddressFreeRole, i64))>,
) -> Vec<BuiltLogSelection> {
    compress(selections)
        .into_iter()
        .map(|(topics, registrations)| BuiltLogSelection {
            emitters: Emitters::Any(address_free_origin(registrations)),
            topics: topics.into(),
        })
        .collect()
}

struct RegistrationSelection {
    contract_name: String,
    is_wildcard: bool,
    depends_on_addresses: bool,
    log_filters: LogFilters,
    block_fields: Vec<EvmBlockField>,
    transaction_fields: Vec<EvmTransactionField>,
}

/// Fold selections constraining topic0 alone into one selection combining
/// their topic0s, keeping the common case at a single log selection/request.
/// Any other selection stays on its own: folding one that leaves topic0
/// unconstrained would widen the fold to every log. Repeated topic0s and
/// identical selections are deduplicated: several registrations may select
/// the same signature now that matching fans one log out to all of them. Each
/// selection keeps the tags of everything folded into it.
fn compress<Tag>(
    selections: Vec<(MaterializedTopics, Tag)>,
) -> Vec<(MaterializedTopics, Vec<Tag>)> {
    let mut folded_topic0s: Vec<String> = Vec::new();
    let mut folded_tags: Vec<Tag> = Vec::new();
    let mut separate: Vec<(MaterializedTopics, Vec<Tag>)> = Vec::new();
    for (selection, tag) in selections {
        let [topic0, topic1, topic2, topic3] = &selection;
        if !topic0.is_empty() && topic1.is_empty() && topic2.is_empty() && topic3.is_empty() {
            for value in topic0 {
                if !folded_topic0s.contains(value) {
                    folded_topic0s.push(value.clone());
                }
            }
            folded_tags.push(tag);
        } else {
            match separate.iter_mut().find(|(kept, _)| *kept == selection) {
                Some((_, tags)) => tags.push(tag),
                None => separate.push((selection, vec![tag])),
            }
        }
    }
    let mut result = Vec::with_capacity(separate.len() + 1);
    if !folded_topic0s.is_empty() {
        result.push((
            [folded_topic0s, Vec::new(), Vec::new(), Vec::new()],
            folded_tags,
        ));
    }
    result.extend(separate);
    result
}

/// Everything a source query needs that depends on the partition's selection
/// and current addresses.
pub(crate) struct BuiltSelection {
    pub log_selections: Vec<BuiltLogSelection>,
    /// Union over the selection's registrations; unsorted, deduplicated.
    pub block_fields: Vec<EvmBlockField>,
    /// Union over the selection's registrations; `TransactionIndex` excluded:
    /// it's read off the log (the store key), and requesting it alone would
    /// pull the whole transaction table for nothing.
    pub transaction_fields: Vec<EvmTransactionField>,
}

/// Builds per-query log selections from the registrations passed at client
/// construction. Registrations are keyed by their chain-scoped sequential
/// index; a query names the indexes of its partition's selection plus the
/// partition's current addresses per contract.
pub(crate) struct SelectionBuilder {
    registrations: HashMap<i64, RegistrationSelection>,
}

impl SelectionBuilder {
    pub(crate) fn from_registrations(
        registrations: &[crate::ecosystems::evm::registration::OnEventRegistrationInput],
    ) -> Result<Self> {
        let mut map = HashMap::new();
        for reg in registrations {
            // Without a signature (an anonymous event) an unconstrained topic0
            // would fetch every log of the address (or of the chain, for a
            // wildcard).
            anyhow::ensure!(
                reg.sighash.is_some()
                    || reg
                        .log_filters
                        .iter()
                        .all(|filter| filter.topics[0].listed().is_some()),
                "Registration {} of the anonymous event {} must filter topic0 by values in every \
                 alternative",
                reg.index,
                reg.event_name,
            );
            let parsed = RegistrationSelection {
                contract_name: reg.contract_name.clone(),
                is_wildcard: reg.is_wildcard,
                depends_on_addresses: reg.depends_on_addresses,
                log_filters: reg.log_filters.clone(),
                block_fields: reg.block_fields.clone(),
                transaction_fields: reg.transaction_fields.clone(),
            };
            anyhow::ensure!(
                map.insert(reg.index, parsed).is_none(),
                "Duplicate registration index {} for event {}",
                reg.index,
                reg.event_name,
            );
        }
        Ok(Self { registrations: map })
    }

    pub(crate) fn build(
        &self,
        registration_indexes: &[i64],
        address_set: &AddressSet,
        client_filtered: &crate::address_store::client_filtered_contracts::ClientFilteredContracts,
    ) -> Result<BuiltSelection> {
        // Buckets: address-free selections pool together; address-bound ones
        // group per contract so one contract's query can't fetch a sibling's
        // logs (matching never re-applies the sibling's filter). Wildcard
        // events that filter an indexed param by registered addresses fold
        // the addresses into topics, so their query stays address-unbound.
        let mut no_address: Vec<(MaterializedTopics, (AddressFreeRole, i64))> = Vec::new();
        let mut by_contract: HashMap<&str, Vec<(&LogFilter, i64)>> = HashMap::new();
        let mut wildcard_by_contract: HashMap<&str, Vec<(&LogFilter, i64)>> = HashMap::new();
        // First-appearance order of address-bound contracts, so the built
        // query is byte-stable across calls (query caching keys on it).
        let mut ordered_contracts: Vec<&str> = Vec::new();
        let mut block_fields: Vec<EvmBlockField> = Vec::new();
        let mut transaction_fields: Vec<EvmTransactionField> = Vec::new();

        for &id in registration_indexes {
            let reg = self.registration(id)?;
            for &field in &reg.block_fields {
                if !block_fields.contains(&field) {
                    block_fields.push(field);
                }
            }
            for &field in &reg.transaction_fields {
                if field != EvmTransactionField::TransactionIndex
                    && !transaction_fields.contains(&field)
                {
                    transaction_fields.push(field);
                }
            }
            let alternatives = &reg.log_filters;
            if reg.depends_on_addresses && !client_filtered.applies(&reg.contract_name) {
                if !ordered_contracts.contains(&reg.contract_name.as_str()) {
                    ordered_contracts.push(reg.contract_name.as_str());
                }
                if reg.is_wildcard {
                    wildcard_by_contract
                        .entry(reg.contract_name.as_str())
                        .or_default()
                        .extend(alternatives.iter().map(|filter| (filter, id)));
                } else {
                    by_contract
                        .entry(reg.contract_name.as_str())
                        .or_default()
                        .extend(alternatives.iter().map(|filter| (filter, id)));
                }
            } else {
                // Address-free: genuine wildcards, plus client-filtered contracts
                // whose ContractAddresses markers materialize to match-any (empty
                // address topics). Matching re-applies the address gate on the
                // returned items, against the store alone.
                let role = if reg.depends_on_addresses {
                    AddressFreeRole::ClientFiltered
                } else {
                    AddressFreeRole::TopicOnly
                };
                no_address.extend(
                    alternatives
                        .iter()
                        .map(|filter| (filter.query_topics(&[]), (role, id))),
                );
            }
        }

        let mut log_selections = address_free_selections(no_address);

        let rendered = address_set.render();
        for contract_name in ordered_contracts {
            let slice = match rendered.slice(contract_name) {
                Some(slice) if !slice.addresses.is_empty() => slice,
                _ => continue,
            };
            // Split across partitions, a filter pairing the contract's
            // addresses can't ask for this partition's alone in every
            // position: the other end of a log may sit in another partition.
            // Only a filter that pairs them needs the check: a listed one
            // with any address position (the emitter is the other end), a
            // wildcard one with two or more.
            let pairs_addresses = by_contract.get(contract_name).is_some_and(|filters| {
                filters
                    .iter()
                    .any(|(filter, _)| filter.contract_address_positions() >= 1)
            }) || wildcard_by_contract.get(contract_name).is_some_and(
                |filters| {
                    filters
                        .iter()
                        .any(|(filter, _)| filter.contract_address_positions() >= 2)
                },
            );
            let holds_every_address =
                !pairs_addresses || address_set.holds_every_address_of(contract_name);
            let keyed_by_each_contract_address = |filter: &LogFilter| {
                if holds_every_address {
                    Vec::new()
                } else {
                    filter.topics_keyed_by_each_contract_address(&slice.topics)
                }
            };
            if let Some(filters) = by_contract.get(contract_name) {
                for (topics, _) in compress(
                    filters
                        .iter()
                        .map(|&(filter, _)| {
                            let topics = if holds_every_address {
                                filter.query_topics(&slice.topics)
                            } else {
                                filter.topics_with_contract_addresses_open()
                            };
                            (topics, ())
                        })
                        .collect(),
                ) {
                    log_selections.push(BuiltLogSelection {
                        emitters: Emitters::Listed(slice.addresses.clone()),
                        topics: topics.into(),
                    });
                }
                // The logs another partition's addresses emit naming one of
                // this partition's in a param.
                log_selections.extend(address_free_selections(
                    filters
                        .iter()
                        .flat_map(|&(filter, id)| {
                            keyed_by_each_contract_address(filter)
                                .into_iter()
                                .map(move |topics| (topics, (AddressFreeRole::TopicOnly, id)))
                        })
                        .collect(),
                ));
            }
            if let Some(filters) = wildcard_by_contract.get(contract_name) {
                log_selections.extend(address_free_selections(
                    filters
                        .iter()
                        .flat_map(|&(filter, id)| {
                            let keyed = keyed_by_each_contract_address(filter);
                            let alternatives = if keyed.is_empty() {
                                vec![filter.query_topics(&slice.topics)]
                            } else {
                                keyed
                            };
                            alternatives
                                .into_iter()
                                .map(move |topics| (topics, (AddressFreeRole::TopicOnly, id)))
                        })
                        .collect(),
                ));
            }
        }

        Ok(BuiltSelection {
            log_selections,
            block_fields,
            transaction_fields,
        })
    }

    /// The logs of an address-free selection, asked for another way: its
    /// topic-only registrations still address-free, and its client-filtered
    /// ones the way a server-side partition would, once per address chunk.
    /// `address_chunks` receives the client-filtered contracts' names.
    pub(crate) fn build_by_address(
        &self,
        origin: &AddressFreeOrigin,
        address_set: &AddressSet,
        address_chunks: impl FnOnce(&[String]) -> Vec<AddressSet>,
    ) -> Result<SelectionByAddress> {
        let mut contract_names: Vec<String> = Vec::new();
        for &id in &origin.client_filtered_registrations {
            let contract_name = &self.registration(id)?.contract_name;
            if !contract_names.contains(contract_name) {
                contract_names.push(contract_name.clone());
            }
        }
        let server_side = Default::default();
        let address_free = if origin.topic_only_registrations.is_empty() {
            Vec::new()
        } else {
            self.build(&origin.topic_only_registrations, address_set, &server_side)?
                .log_selections
        };
        let mut by_address = Vec::new();
        for chunk in address_chunks(&contract_names) {
            by_address.extend(
                self.build(&origin.client_filtered_registrations, &chunk, &server_side)?
                    .log_selections,
            );
        }
        Ok(SelectionByAddress {
            contract_names,
            address_free,
            by_address,
        })
    }

    fn registration(&self, id: i64) -> Result<&RegistrationSelection> {
        self.registrations
            .get(&id)
            .with_context(|| format!("Unknown registration index {id} in query selection"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::address_store::client_filtered_contracts::ClientFilteredContracts;
    use crate::address_store::test_support::{evm_store, set_of};
    use crate::ecosystems::evm::log_filter::test_support::{topic0, topics as topic_filter};
    use crate::ecosystems::evm::registration::OnEventRegistrationInput;

    const SIGHASH_A: &str = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const SIGHASH_B: &str = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const ADDR: &str = "0x1234567890abcdef1234567890abcdef12345678";
    const ADDR_TOPIC: &str = "0x0000000000000000000000001234567890abcdef1234567890abcdef12345678";
    const ADDR_2: &str = "0x2222222222222222222222222222222222222222";
    const ADDR_2_TOPIC: &str = "0x0000000000000000000000002222222222222222222222222222222222222222";

    fn reg(
        id: i64,
        sighash: &str,
        contract_name: &str,
        is_wildcard: bool,
        depends_on_addresses: bool,
        topic1: Option<Vec<String>>,
    ) -> OnEventRegistrationInput {
        OnEventRegistrationInput {
            index: id,
            sighash: Some(sighash.to_string()),
            topic_count: 1,
            event_name: "E".to_string(),
            contract_name: contract_name.to_string(),
            is_wildcard,
            depends_on_addresses,
            start_block: None,
            params: vec![],
            joined_row_conditions: Default::default(),
            referenced_contracts: Default::default(),
            log_filters: [topic_filter([
                Some(vec![sighash.to_string()]),
                topic1,
                Some(vec![]),
                Some(vec![]),
            ])]
            .into(),
            block_fields: vec![],
            transaction_fields: vec![],
        }
    }

    /// A store over `entries` plus a set spanning all of them: the pair a
    /// query is built from.
    fn addresses(entries: &[(&str, &[&str])]) -> (crate::address_store::AddressStore, AddressSet) {
        let store = evm_store(entries);
        let names: Vec<&str> = entries.iter().map(|(name, _)| *name).collect();
        let set = set_of(&store, &names);
        (store, set)
    }

    /// A wildcard partition's set: no addresses, but still a real one.
    fn no_addresses() -> (crate::address_store::AddressStore, AddressSet) {
        addresses(&[])
    }

    fn listed(addresses: &[&str]) -> Emitters {
        Emitters::Listed(
            addresses
                .iter()
                .map(|address| address.to_string())
                .collect(),
        )
    }

    fn any(topic_only: &[i64], client_filtered: &[i64]) -> Emitters {
        Emitters::Any(AddressFreeOrigin {
            topic_only_registrations: topic_only.to_vec(),
            client_filtered_registrations: client_filtered.to_vec(),
        })
    }

    fn client_filtered(contract_names: &[&str]) -> ClientFilteredContracts {
        ClientFilteredContracts::from_vec(
            contract_names.iter().map(|name| name.to_string()).collect(),
        )
    }

    #[test]
    fn listed_selections_filtering_topic0_alone_fold_up_to_the_address_cap() {
        const ADDR_3: &str = "0x3333333333333333333333333333333333333333";
        let only_topic0 = |sighash: &str, emitters: Emitters| BuiltLogSelection {
            emitters,
            topics: vec![vec![sighash.to_string()], vec![], vec![], vec![]],
        };
        let pool = only_topic0(SIGHASH_A, listed(&[ADDR]));
        let minter = only_topic0(SIGHASH_B, listed(&[ADDR_2]));
        let burner = only_topic0(SIGHASH_A, listed(&[ADDR_3]));
        let address_free = only_topic0(SIGHASH_B, any(&[0], &[]));
        let filtering_topic1 = BuiltLogSelection {
            emitters: listed(&[ADDR_2]),
            topics: vec![
                vec![SIGHASH_A.to_string()],
                vec![ADDR_TOPIC.to_string()],
                vec![],
                vec![],
            ],
        };
        let folded = |parts: Vec<BuiltLogSelection>, addresses: &[&str]| BuiltLogSelection {
            emitters: Emitters::Folded {
                addresses: addresses
                    .iter()
                    .map(|address| address.to_string())
                    .collect(),
                parts,
            },
            topics: vec![
                vec![SIGHASH_A.to_string(), SIGHASH_B.to_string()],
                vec![],
                vec![],
                vec![],
            ],
        };
        let selections = vec![
            address_free.clone(),
            pool.clone(),
            filtering_topic1.clone(),
            minter.clone(),
            burner.clone(),
        ];
        assert_eq!(
            (
                fold_listed_selections(selections.clone(), 3),
                fold_listed_selections(selections, 2),
            ),
            (
                vec![
                    address_free.clone(),
                    filtering_topic1.clone(),
                    folded(
                        vec![pool.clone(), minter.clone(), burner.clone()],
                        &[ADDR, ADDR_2, ADDR_3]
                    ),
                ],
                // A third address is over the cap: the burner goes alone.
                vec![
                    address_free,
                    filtering_topic1,
                    folded(vec![pool, minter], &[ADDR, ADDR_2]),
                    burner,
                ],
            )
        );
    }

    #[test]
    fn filterless_events_compress_into_one_selection() {
        let builder = SelectionBuilder::from_registrations(&[
            reg(0, SIGHASH_A, "C", false, true, Some(vec![])),
            reg(1, SIGHASH_B, "C", false, true, Some(vec![])),
        ])
        .unwrap();
        let (_store, set) = addresses(&[("C", &[ADDR])]);
        let built = builder.build(&[0, 1], &set, &Default::default()).unwrap();
        assert_eq!(
            built.log_selections,
            vec![BuiltLogSelection {
                emitters: listed(&[ADDR]),
                topics: vec![
                    vec![SIGHASH_A.to_string(), SIGHASH_B.to_string()],
                    vec![],
                    vec![],
                    vec![],
                ],
            }]
        );
    }

    #[test]
    fn wildcard_selection_stays_address_free() {
        let builder = SelectionBuilder::from_registrations(&[reg(
            0,
            SIGHASH_A,
            "C",
            true,
            false,
            Some(vec![]),
        )])
        .unwrap();
        let built = builder
            .build(&[0], &no_addresses().1, &Default::default())
            .unwrap();
        assert_eq!(
            built.log_selections,
            vec![BuiltLogSelection {
                emitters: any(&[0], &[]),
                topics: vec![vec![SIGHASH_A.to_string()], vec![], vec![], vec![]],
            }]
        );
    }

    #[test]
    fn contract_addresses_marker_expands_to_padded_topics() {
        // Wildcard event filtering an indexed param by the contract's own
        // addresses: the query stays address-unbound, the addresses fold into
        // topic1.
        let builder =
            SelectionBuilder::from_registrations(&[reg(0, SIGHASH_A, "C", true, true, None)])
                .unwrap();
        let built = builder
            .build(&[0], &addresses(&[("C", &[ADDR])]).1, &Default::default())
            .unwrap();
        assert_eq!(
            built.log_selections,
            vec![BuiltLogSelection {
                emitters: any(&[0], &[]),
                topics: vec![
                    vec![SIGHASH_A.to_string()],
                    vec![ADDR_TOPIC.to_string()],
                    vec![],
                    vec![],
                ],
            }]
        );
    }

    /// `C`'s event filtering topic1 and topic2 both by `C`'s addresses, and
    /// a set holding all of `C`'s two addresses beside one holding the first.
    fn pairing_contract_addresses(is_wildcard: bool) -> (SelectionBuilder, AddressSet, AddressSet) {
        let mut registration = reg(0, SIGHASH_A, "C", is_wildcard, true, None);
        registration.log_filters = [topic_filter([
            Some(vec![SIGHASH_A.to_string()]),
            None,
            None,
            Some(vec![]),
        ])]
        .into();
        let builder = SelectionBuilder::from_registrations(&[registration]).unwrap();
        let every_address = addresses(&[("C", &[ADDR, ADDR_2])]).1;
        let first_address = every_address.slice(0, Some(1));
        (builder, every_address, first_address)
    }

    fn topics(topic1: &[&str], topic2: &[&str]) -> Vec<Vec<String>> {
        let strings = |topics: &[&str]| topics.iter().map(|topic| topic.to_string()).collect();
        vec![
            vec![SIGHASH_A.to_string()],
            strings(topic1),
            strings(topic2),
            vec![],
        ]
    }

    // A log between two partitions' addresses must match one partition's
    // query.
    #[test]
    fn wildcard_pairing_contract_addresses_opens_the_other_position_once_split() {
        let (builder, every_address, first_address) = pairing_contract_addresses(true);
        let build = |set: &AddressSet| builder.build(&[0], set, &Default::default()).unwrap();
        assert_eq!(
            (
                build(&every_address).log_selections,
                build(&first_address).log_selections,
            ),
            (
                vec![BuiltLogSelection {
                    emitters: any(&[0], &[]),
                    topics: topics(&[ADDR_TOPIC, ADDR_2_TOPIC], &[ADDR_TOPIC, ADDR_2_TOPIC]),
                }],
                vec![
                    BuiltLogSelection {
                        emitters: any(&[0], &[]),
                        topics: topics(&[ADDR_TOPIC], &[]),
                    },
                    BuiltLogSelection {
                        emitters: any(&[0], &[]),
                        topics: topics(&[], &[ADDR_TOPIC]),
                    },
                ],
            )
        );
    }

    #[test]
    fn listed_selection_naming_contract_addresses_asks_other_emitters_once_split() {
        let (builder, every_address, first_address) = pairing_contract_addresses(false);
        let build = |set: &AddressSet| builder.build(&[0], set, &Default::default()).unwrap();
        assert_eq!(
            (
                build(&every_address).log_selections,
                build(&first_address).log_selections,
            ),
            (
                vec![BuiltLogSelection {
                    emitters: listed(&[ADDR, ADDR_2]),
                    topics: topics(&[ADDR_TOPIC, ADDR_2_TOPIC], &[ADDR_TOPIC, ADDR_2_TOPIC]),
                }],
                vec![
                    BuiltLogSelection {
                        emitters: listed(&[ADDR]),
                        topics: topics(&[], &[]),
                    },
                    BuiltLogSelection {
                        emitters: any(&[0], &[]),
                        topics: topics(&[ADDR_TOPIC], &[]),
                    },
                    BuiltLogSelection {
                        emitters: any(&[0], &[]),
                        topics: topics(&[], &[ADDR_TOPIC]),
                    },
                ],
            )
        );
    }

    #[test]
    fn compress_dedupes_repeated_topic0s_and_identical_filtered_selections() {
        let builder = SelectionBuilder::from_registrations(&[
            // Two registrations selecting the same signature with no filters,
            // plus two with an identical topic1 filter.
            reg(0, SIGHASH_A, "C", true, false, Some(vec![])),
            reg(1, SIGHASH_A, "D", true, false, Some(vec![])),
            reg(
                2,
                SIGHASH_B,
                "C",
                true,
                false,
                Some(vec![ADDR_TOPIC.to_string()]),
            ),
            reg(
                3,
                SIGHASH_B,
                "D",
                true,
                false,
                Some(vec![ADDR_TOPIC.to_string()]),
            ),
        ])
        .unwrap();
        let built = builder
            .build(&[0, 1, 2, 3], &no_addresses().1, &Default::default())
            .unwrap();
        assert_eq!(
            built.log_selections,
            vec![
                BuiltLogSelection {
                    emitters: any(&[0, 1], &[]),
                    topics: vec![vec![SIGHASH_A.to_string()], vec![], vec![], vec![]],
                },
                BuiltLogSelection {
                    emitters: any(&[2, 3], &[]),
                    topics: vec![
                        vec![SIGHASH_B.to_string()],
                        vec![ADDR_TOPIC.to_string()],
                        vec![],
                        vec![],
                    ],
                },
            ]
        );
    }

    #[test]
    fn compress_keeps_an_unconstrained_topic0_selection_separate() {
        // An alternative filtering only topic1 must not fold into the topic0
        // list of its siblings: folded, it would either vanish or narrow to
        // their signatures.
        let mut topic1_only = reg(1, SIGHASH_B, "C", true, false, None);
        topic1_only.log_filters = [topic_filter([
            Some(vec![]),
            Some(vec![ADDR_TOPIC.to_string()]),
            Some(vec![]),
            Some(vec![]),
        ])]
        .into();
        let builder = SelectionBuilder::from_registrations(&[
            reg(0, SIGHASH_A, "C", true, false, Some(vec![])),
            topic1_only,
        ])
        .unwrap();
        let built = builder
            .build(&[0, 1], &no_addresses().1, &Default::default())
            .unwrap();
        assert_eq!(
            built.log_selections,
            vec![
                BuiltLogSelection {
                    emitters: any(&[0], &[]),
                    topics: vec![vec![SIGHASH_A.to_string()], vec![], vec![], vec![]],
                },
                BuiltLogSelection {
                    emitters: any(&[1], &[]),
                    topics: vec![vec![], vec![ADDR_TOPIC.to_string()], vec![], vec![]],
                },
            ]
        );
    }

    #[test]
    fn anonymous_registration_without_topic0_values_is_rejected() {
        let mut anonymous = reg(0, SIGHASH_A, "C", false, true, Some(vec![]));
        anonymous.sighash = None;
        anonymous.log_filters = [
            topic0(SIGHASH_A),
            topic_filter([
                Some(vec![]),
                Some(vec![ADDR_TOPIC.to_string()]),
                Some(vec![]),
                Some(vec![]),
            ]),
        ]
        .into();
        let err = SelectionBuilder::from_registrations(&[anonymous])
            .err()
            .unwrap();
        assert_eq!(
            format!("{err:#}"),
            "Registration 0 of the anonymous event E must filter topic0 by values in every \
             alternative"
        );
    }

    #[test]
    fn contract_without_addresses_is_skipped() {
        let builder = SelectionBuilder::from_registrations(&[reg(
            0,
            SIGHASH_A,
            "C",
            false,
            true,
            Some(vec![]),
        )])
        .unwrap();
        let built = builder
            .build(&[0], &addresses(&[("C", &[])]).1, &Default::default())
            .unwrap();
        assert_eq!(built.log_selections, vec![]);
    }

    #[test]
    fn client_filtered_contract_builds_address_free_selection() {
        // A non-wildcard, address-dependent registration whose contract is
        // client-filtered is queried address-free (topic0 only), even though
        // the query carries no addresses for it.
        let builder = SelectionBuilder::from_registrations(&[reg(
            0,
            SIGHASH_A,
            "C",
            false,
            true,
            Some(vec![]),
        )])
        .unwrap();
        let built = builder
            .build(&[0], &no_addresses().1, &client_filtered(&["C"]))
            .unwrap();
        assert_eq!(
            built.log_selections,
            vec![BuiltLogSelection {
                emitters: any(&[], &[0]),
                topics: vec![vec![SIGHASH_A.to_string()], vec![], vec![], vec![]],
            }]
        );
    }

    /// Two client-filtered contracts and a wildcard event, all selecting by
    /// topic0 alone: one selection, keeping which registration could be asked
    /// for by address.
    fn pooled_builder() -> SelectionBuilder {
        SelectionBuilder::from_registrations(&[
            reg(0, SIGHASH_A, "C", false, true, Some(vec![])),
            reg(1, SIGHASH_B, "D", false, true, Some(vec![])),
            reg(2, SIGHASH_B, "W", true, false, Some(vec![])),
        ])
        .unwrap()
    }

    #[test]
    fn client_filtered_contracts_pool_with_wildcards_and_keep_their_origin() {
        let built = pooled_builder()
            .build(&[0, 1, 2], &no_addresses().1, &client_filtered(&["C", "D"]))
            .unwrap();
        assert_eq!(
            built.log_selections,
            vec![BuiltLogSelection {
                emitters: any(&[2], &[0, 1]),
                topics: vec![
                    vec![SIGHASH_A.to_string(), SIGHASH_B.to_string()],
                    vec![],
                    vec![],
                    vec![],
                ],
            }]
        );
    }

    #[test]
    fn by_address_keeps_wildcards_address_free_and_splits_the_rest_per_chunk() {
        // C's two addresses take a one-address chunk each, then D's.
        const ADDR_2: &str = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
        const ADDR_3: &str = "0x0000000000000000000000000000000000000003";
        let (_store, set) = addresses(&[("C", &[ADDR, ADDR_2]), ("D", &[ADDR_3])]);
        let origin = AddressFreeOrigin {
            topic_only_registrations: vec![2],
            client_filtered_registrations: vec![0, 1],
        };
        let by_address = pooled_builder()
            .build_by_address(&origin, &no_addresses().1, |contract_names| {
                set.contract_chunks(contract_names, 1)
            })
            .unwrap();
        let topic0 = |sighash: &str| vec![vec![sighash.to_string()], vec![], vec![], vec![]];
        assert_eq!(
            (
                by_address.contract_names,
                by_address.address_free,
                by_address.by_address
            ),
            (
                vec!["C".to_string(), "D".to_string()],
                vec![BuiltLogSelection {
                    emitters: any(&[2], &[]),
                    topics: topic0(SIGHASH_B),
                }],
                vec![
                    BuiltLogSelection {
                        emitters: listed(&[ADDR]),
                        topics: topic0(SIGHASH_A),
                    },
                    BuiltLogSelection {
                        emitters: listed(&[ADDR_2]),
                        topics: topic0(SIGHASH_A),
                    },
                    BuiltLogSelection {
                        emitters: listed(&[ADDR_3]),
                        topics: topic0(SIGHASH_B),
                    },
                ],
            )
        );
    }

    #[test]
    fn by_address_puts_a_contract_addresses_marker_back_into_topics() {
        // A wildcard event filtering an indexed param by its client-filtered
        // contract's own addresses goes out match-any; by address, those
        // addresses go back into the topic position instead. A contract with
        // no addresses left yields nothing to ask for.
        let builder =
            SelectionBuilder::from_registrations(&[reg(0, SIGHASH_A, "C", true, true, None)])
                .unwrap();
        let origin = AddressFreeOrigin {
            topic_only_registrations: vec![],
            client_filtered_registrations: vec![0],
        };
        let by_address_with = |entries: &[(&str, &[&str])]| {
            let (_store, set) = addresses(entries);
            builder
                .build_by_address(&origin, &no_addresses().1, |contract_names| {
                    set.contract_chunks(contract_names, 10)
                })
                .unwrap()
                .by_address
        };
        assert_eq!(
            (
                by_address_with(&[("C", &[ADDR])]),
                by_address_with(&[("C", &[])])
            ),
            (
                vec![BuiltLogSelection {
                    emitters: any(&[0], &[]),
                    topics: vec![
                        vec![SIGHASH_A.to_string()],
                        vec![ADDR_TOPIC.to_string()],
                        vec![],
                        vec![],
                    ],
                }],
                vec![],
            )
        );
    }

    #[test]
    fn client_filtered_contract_addresses_marker_becomes_match_any() {
        // A wildcard event filtering an indexed param by the contract's own
        // addresses: when the contract is client-filtered the marker resolves to
        // match-any (empty topic position) instead of the address topics.
        let builder =
            SelectionBuilder::from_registrations(&[reg(0, SIGHASH_A, "C", true, true, None)])
                .unwrap();
        let built = builder
            .build(
                &[0],
                &addresses(&[("C", &[ADDR])]).1,
                &client_filtered(&["C"]),
            )
            .unwrap();
        assert_eq!(
            built.log_selections,
            vec![BuiltLogSelection {
                emitters: any(&[], &[0]),
                topics: vec![vec![SIGHASH_A.to_string()], vec![], vec![], vec![]],
            }]
        );
    }

    #[test]
    fn selection_subset_excludes_other_registrations() {
        // A partition's query only includes its own selection's registrations
        // even though the builder holds the whole chain's.
        let builder = SelectionBuilder::from_registrations(&[
            reg(0, SIGHASH_A, "C", false, true, Some(vec![])),
            reg(1, SIGHASH_B, "C", false, true, Some(vec![])),
        ])
        .unwrap();
        let built = builder
            .build(&[1], &addresses(&[("C", &[ADDR])]).1, &Default::default())
            .unwrap();
        assert_eq!(
            built.log_selections,
            vec![BuiltLogSelection {
                emitters: listed(&[ADDR]),
                topics: vec![vec![SIGHASH_B.to_string()], vec![], vec![], vec![]],
            }]
        );
    }

    #[test]
    fn field_selection_unions_and_excludes_transaction_index() {
        let mut a = reg(0, SIGHASH_A, "C", true, false, Some(vec![]));
        a.block_fields = vec![EvmBlockField::Hash, EvmBlockField::Number];
        a.transaction_fields = vec![
            EvmTransactionField::TransactionIndex,
            EvmTransactionField::Hash,
        ];
        let mut b = reg(1, SIGHASH_B, "D", true, false, Some(vec![]));
        b.block_fields = vec![EvmBlockField::Number, EvmBlockField::Nonce];
        b.transaction_fields = vec![EvmTransactionField::GasPrice];
        let builder = SelectionBuilder::from_registrations(&[a, b]).unwrap();
        let built = builder
            .build(&[0, 1], &no_addresses().1, &Default::default())
            .unwrap();
        assert_eq!(
            built.block_fields,
            vec![
                EvmBlockField::Hash,
                EvmBlockField::Number,
                EvmBlockField::Nonce
            ]
        );
        // TransactionIndex is read off the log (the store key), so it's never
        // requested as a transaction column.
        assert_eq!(
            built.transaction_fields,
            vec![EvmTransactionField::Hash, EvmTransactionField::GasPrice]
        );
    }

    #[test]
    fn unknown_registration_id_errors() {
        let builder = SelectionBuilder::from_registrations(&[]).unwrap();
        let err = builder
            .build(&[7], &no_addresses().1, &Default::default())
            .err()
            .unwrap();
        assert!(format!("{err:#}").contains("Unknown registration index 7"));
    }
}
