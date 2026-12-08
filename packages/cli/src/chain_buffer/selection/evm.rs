use std::collections::{HashMap, HashSet};

use anyhow::{Context, Result};

use crate::address_store::AddressSet;
use crate::ecosystems::evm::fields::{BlockField, TransactionField};
use crate::ecosystems::evm::topic_filter::{TopicFilter, TopicFilters};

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

/// How a backfill page reads the logs of one selection, or of a group of
/// listed selections whose filters one request can serve: the merged filter is
/// a superset of every member's, so the answer holds each member's own logs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ListedRangeRead {
    /// One selection, read alone.
    Own(usize),
    /// Two or more listed selections, read with one merged filter.
    Merged {
        /// Indexes into the page's selections.
        selections: Vec<usize>,
        filter: BuiltLogSelection,
    },
}

/// The filter range group members must share: whether topic0 is constrained,
/// and the value at each position past it, trailing match-any positions
/// ignored.
struct RangeGroupKey {
    topic0_constrained: bool,
    /// Topics at positions 1..=3, match-any positions empty.
    topics: [Vec<String>; 3],
}

impl RangeGroupKey {
    fn new(selection: &BuiltLogSelection) -> Self {
        let topics = |position: usize| {
            selection
                .topics
                .get(position)
                .filter(|values| !values.is_empty())
                .cloned()
                .unwrap_or_default()
        };
        RangeGroupKey {
            topic0_constrained: selection
                .topics
                .first()
                .is_some_and(|topic0| !topic0.is_empty()),
            topics: [topics(1), topics(2), topics(3)],
        }
    }
}

/// The addresses of a merged group's members, deduplicated by decoded bytes so
/// a casing alias is one address, in the order the selections named them.
fn merged_addresses(members: &[&BuiltLogSelection]) -> Vec<String> {
    let mut seen_bytes: HashSet<Vec<u8>> = HashSet::new();
    let mut seen_values: HashSet<&str> = HashSet::new();
    let mut addresses: Vec<String> = Vec::new();
    for member in members {
        for address in member.addresses() {
            let newly_seen = match alloy_primitives::hex::decode(address) {
                Ok(bytes) => seen_bytes.insert(bytes),
                Err(_) => seen_values.insert(address),
            };
            if !newly_seen {
                continue;
            }
            addresses.push(address.clone());
        }
    }
    addresses
}

/// One merged read of `members`: the address union, the topic0 union, and the
/// topic1..=3 values the group key says every member filters on.
fn merged_filter(members: &[&BuiltLogSelection], key: &RangeGroupKey) -> BuiltLogSelection {
    let mut topic0: Vec<String> = Vec::new();
    for member in members {
        if let Some(values) = member.topics.first() {
            for value in values {
                if !topic0.contains(value) {
                    topic0.push(value.clone());
                }
            }
        }
    }
    BuiltLogSelection {
        emitters: Emitters::Listed(merged_addresses(members)),
        topics: vec![
            topic0,
            key.topics[0].clone(),
            key.topics[1].clone(),
            key.topics[2].clone(),
        ],
    }
}

/// How many addresses `member` would add to the addresses already in `seen`:
/// deduplicated by decoded bytes, so a casing alias is one address, and by
/// spelling for a value that will not decode.
fn unseen_addresses(
    member: &BuiltLogSelection,
    seen_bytes: &HashSet<Vec<u8>>,
    seen_values: &HashSet<&str>,
) -> usize {
    let mut unseen = 0;
    for address in member.addresses() {
        let seen = match alloy_primitives::hex::decode(address) {
            Ok(bytes) => seen_bytes.contains(&bytes),
            Err(_) => seen_values.contains(address.as_str()),
        };
        if !seen {
            unseen += 1;
        }
    }
    unseen
}

/// Groups the listed selections one merged `eth_getLogs` can serve over a
/// backfill range, for a source that pays per request: the selections that
/// constrain topic0 in the same way and filter topics 1..=3 identically merge
/// into one request carrying the union of their addresses and topic0s. A
/// selection filtering topic1..=3 differently stays apart: a merged filter
/// would have to drop its constraint. Address-free and folded selections
/// stay out of every group: the first would come back with every address's
/// logs, the second is already several selections in one. Each merged filter
/// carries at most `max_addresses` distinct addresses, counted after the
/// deduplication the filter does; a member that would cross it closes the
/// chunk, and one that crosses it alone keeps a single request of its own,
/// the way its own read carries all of them today.
pub(crate) fn merge_listed_selections(
    selections: &[BuiltLogSelection],
    max_addresses: usize,
) -> Vec<ListedRangeRead> {
    // Groups of selection indexes, in first-appearance order, with the key
    // every member shares. Non-groupable selections go straight to their own
    // reads, so a group's members keep their relative order.
    let mut groups: Vec<(RangeGroupKey, Vec<usize>)> = Vec::new();
    let mut reads: Vec<ListedRangeRead> = Vec::new();
    for (index, selection) in selections.iter().enumerate() {
        let groupable = matches!(&selection.emitters, Emitters::Listed(a) if !a.is_empty());
        if !groupable {
            reads.push(ListedRangeRead::Own(index));
            continue;
        }
        let key = RangeGroupKey::new(selection);
        match groups.iter_mut().find(|(kept, _)| {
            kept.topic0_constrained == key.topic0_constrained && kept.topics == key.topics
        }) {
            Some((_, members)) => members.push(index),
            None => groups.push((key, vec![index])),
        }
    }
    for (key, members) in &groups {
        // The chunk being built: its members, the addresses its merged filter
        // would carry — which the cap counts — and how many it holds so far.
        let mut chunk: Vec<usize> = Vec::new();
        let mut seen_bytes: HashSet<Vec<u8>> = HashSet::new();
        let mut seen_values: HashSet<&str> = HashSet::new();
        let mut addresses_of_chunk = 0usize;
        let flush = |chunk: &mut Vec<usize>, reads: &mut Vec<ListedRangeRead>| {
            match chunk[..] {
                [] => {}
                [index] => reads.push(ListedRangeRead::Own(index)),
                _ => {
                    let members: Vec<&BuiltLogSelection> =
                        chunk.iter().map(|&index| &selections[index]).collect();
                    reads.push(ListedRangeRead::Merged {
                        selections: chunk.to_vec(),
                        filter: merged_filter(&members, key),
                    });
                }
            }
            chunk.clear();
        };
        for &index in members {
            let member = &selections[index];
            // Against the chunk so far, and against nothing: a member can be
            // over the cap on its own, in which case only a request of its own
            // carries all its addresses.
            let unseen_for_chunk = unseen_addresses(member, &seen_bytes, &seen_values);
            let unseen_alone = unseen_addresses(member, &HashSet::new(), &HashSet::new());
            if unseen_alone > max_addresses {
                flush(&mut chunk, &mut reads);
                seen_bytes.clear();
                seen_values.clear();
                addresses_of_chunk = 0;
                reads.push(ListedRangeRead::Own(index));
                continue;
            }
            if !chunk.is_empty() && addresses_of_chunk + unseen_for_chunk > max_addresses {
                flush(&mut chunk, &mut reads);
                seen_bytes.clear();
                seen_values.clear();
                addresses_of_chunk = 0;
            }
            for address in member.addresses() {
                match alloy_primitives::hex::decode(address) {
                    Ok(bytes) => {
                        if seen_bytes.insert(bytes) {
                            addresses_of_chunk += 1;
                        }
                    }
                    Err(_) => {
                        if seen_values.insert(address.as_str()) {
                            addresses_of_chunk += 1;
                        }
                    }
                }
            }
            chunk.push(index);
        }
        flush(&mut chunk, &mut reads);
    }
    reads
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
    topic_filters: TopicFilters,
    block_fields: Vec<BlockField>,
    transaction_fields: Vec<TransactionField>,
}

/// Fold selections constraining topic0 alone into one selection combining
/// their topic0s, keeping the common case at a single log selection/request.
/// Any other selection stays on its own: folding one that leaves topic0
/// unconstrained would widen the fold to every log. Repeated topic0s and
/// identical selections are deduplicated — several registrations may select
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
    pub block_fields: Vec<BlockField>,
    /// Union over the selection's registrations; `TransactionIndex` excluded —
    /// it's read off the log (the store key), and requesting it alone would
    /// pull the whole transaction table for nothing.
    pub transaction_fields: Vec<TransactionField>,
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
            let parsed = RegistrationSelection {
                contract_name: reg.contract_name.clone(),
                is_wildcard: reg.is_wildcard,
                depends_on_addresses: reg.depends_on_addresses,
                topic_filters: TopicFilters::parse(reg)?,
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
        let mut by_contract: HashMap<&str, Vec<&TopicFilter>> = HashMap::new();
        let mut wildcard_by_contract: HashMap<&str, Vec<(&TopicFilter, i64)>> = HashMap::new();
        // First-appearance order of address-bound contracts, so the built
        // query is byte-stable across calls (query caching keys on it).
        let mut ordered_contracts: Vec<&str> = Vec::new();
        let mut block_fields: Vec<BlockField> = Vec::new();
        let mut transaction_fields: Vec<TransactionField> = Vec::new();

        for &id in registration_indexes {
            let reg = self.registration(id)?;
            for &field in &reg.block_fields {
                if !block_fields.contains(&field) {
                    block_fields.push(field);
                }
            }
            for &field in &reg.transaction_fields {
                if field != TransactionField::TransactionIndex
                    && !transaction_fields.contains(&field)
                {
                    transaction_fields.push(field);
                }
            }
            let alternatives = reg.topic_filters.alternatives();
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
                        .extend(alternatives.iter());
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
                        .map(|filter| (filter.materialize(&[]), (role, id))),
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
            if let Some(filters) = by_contract.get(contract_name) {
                for (topics, _) in compress(
                    filters
                        .iter()
                        .map(|filter| (filter.materialize(&slice.topics), ()))
                        .collect(),
                ) {
                    log_selections.push(BuiltLogSelection {
                        emitters: Emitters::Listed(slice.addresses.clone()),
                        topics: topics.into(),
                    });
                }
            }
            if let Some(filters) = wildcard_by_contract.get(contract_name) {
                log_selections.extend(address_free_selections(
                    filters
                        .iter()
                        .map(|&(filter, id)| {
                            (
                                filter.materialize(&slice.topics),
                                (AddressFreeRole::TopicOnly, id),
                            )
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
    use crate::ecosystems::evm::registration::OnEventRegistrationInput;
    use crate::ecosystems::evm::topic_filter::TopicFilterInput;

    const SIGHASH_A: &str = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const SIGHASH_B: &str = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const ADDR: &str = "0x1234567890abcdef1234567890abcdef12345678";
    const ADDR_TOPIC: &str = "0x0000000000000000000000001234567890abcdef1234567890abcdef12345678";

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
            topic_filters: vec![TopicFilterInput {
                topic0: Some(vec![sighash.to_string()]),
                topic1,
                topic2: Some(vec![]),
                topic3: Some(vec![]),
            }],
            block_fields: vec![],
            transaction_fields: vec![],
        }
    }

    /// A store over `entries` plus a set spanning all of them — the pair a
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
        const ADDR_2: &str = "0x2222222222222222222222222222222222222222";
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
        topic1_only.topic_filters = vec![TopicFilterInput {
            topic0: Some(vec![]),
            topic1: Some(vec![ADDR_TOPIC.to_string()]),
            topic2: Some(vec![]),
            topic3: Some(vec![]),
        }];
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
        anonymous.topic_filters = vec![
            TopicFilterInput {
                topic0: Some(vec![SIGHASH_A.to_string()]),
                topic1: Some(vec![]),
                topic2: Some(vec![]),
                topic3: Some(vec![]),
            },
            TopicFilterInput {
                topic0: Some(vec![]),
                topic1: Some(vec![ADDR_TOPIC.to_string()]),
                topic2: Some(vec![]),
                topic3: Some(vec![]),
            },
        ];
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
        a.block_fields = vec![BlockField::Hash, BlockField::Number];
        a.transaction_fields = vec![TransactionField::TransactionIndex, TransactionField::Hash];
        let mut b = reg(1, SIGHASH_B, "D", true, false, Some(vec![]));
        b.block_fields = vec![BlockField::Number, BlockField::Nonce];
        b.transaction_fields = vec![TransactionField::GasPrice];
        let builder = SelectionBuilder::from_registrations(&[a, b]).unwrap();
        let built = builder
            .build(&[0, 1], &no_addresses().1, &Default::default())
            .unwrap();
        assert_eq!(
            built.block_fields,
            vec![BlockField::Hash, BlockField::Number, BlockField::Nonce]
        );
        // TransactionIndex is read off the log (the store key), so it's never
        // requested as a transaction column.
        assert_eq!(
            built.transaction_fields,
            vec![TransactionField::Hash, TransactionField::GasPrice]
        );
    }

    #[test]
    fn listed_selections_with_equal_filters_past_topic0_share_one_range_read() {
        const ADDR_2: &str = "0x2222222222222222222222222222222222222222";
        const ADDR_3: &str = "0x3333333333333333333333333333333333333333";
        const SIGHASH_C: &str =
            "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
        let only_topic0 = |emitters: Emitters| BuiltLogSelection {
            emitters,
            topics: vec![vec![SIGHASH_A.to_string()], vec![], vec![], vec![]],
        };
        let selections = vec![
            // Trailing match-any positions, implicit and explicit, name the same
            // filter and so land in one group.
            only_topic0(listed(&[ADDR])),
            BuiltLogSelection {
                emitters: listed(&[ADDR_2]),
                topics: vec![vec![SIGHASH_A.to_string()], vec![], vec![], vec![]],
            },
            // A shared constraint past topic0 groups two selections on its own.
            BuiltLogSelection {
                emitters: listed(&[ADDR_3]),
                topics: vec![
                    vec![SIGHASH_B.to_string()],
                    vec![],
                    vec![ADDR_TOPIC.to_string()],
                    vec![],
                ],
            },
            BuiltLogSelection {
                emitters: listed(&[ADDR_2]),
                topics: vec![
                    vec![SIGHASH_B.to_string(), SIGHASH_C.to_string()],
                    vec![],
                    vec![ADDR_TOPIC.to_string()],
                ],
            },
            // A different value past topic0 stays apart: a merged filter must
            // not drop the constraint.
            BuiltLogSelection {
                emitters: listed(&[ADDR_3]),
                topics: vec![
                    vec![SIGHASH_A.to_string()],
                    vec![ADDR_TOPIC.to_string()],
                    vec![],
                    vec![],
                ],
            },
        ];
        let merged = |selections: Vec<usize>, addresses: &[&str], topics: Vec<Vec<String>>| {
            ListedRangeRead::Merged {
                selections,
                filter: BuiltLogSelection {
                    emitters: listed(addresses),
                    topics,
                },
            }
        };
        assert_eq!(
            merge_listed_selections(&selections, 10),
            vec![
                merged(
                    vec![0, 1],
                    &[ADDR, ADDR_2],
                    vec![vec![SIGHASH_A.to_string()], vec![], vec![], vec![],],
                ),
                merged(
                    vec![2, 3],
                    &[ADDR_3, ADDR_2],
                    vec![
                        vec![SIGHASH_B.to_string(), SIGHASH_C.to_string()],
                        vec![],
                        vec![ADDR_TOPIC.to_string()],
                        vec![],
                    ],
                ),
                ListedRangeRead::Own(4),
            ],
        );
        // Two members and one over the address cap: the group splits into a
        // merged read of the first two and an own read of the third.
        assert_eq!(
            merge_listed_selections(&selections, 1),
            vec![
                ListedRangeRead::Own(0),
                ListedRangeRead::Own(1),
                ListedRangeRead::Own(2),
                ListedRangeRead::Own(3),
                ListedRangeRead::Own(4),
            ],
        );
    }

    #[test]
    fn address_free_unconstrained_and_folded_selections_stay_out_of_range_groups() {
        const ADDR_2: &str = "0x2222222222222222222222222222222222222222";
        const SIGHASH_C: &str =
            "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
        let constrained = BuiltLogSelection {
            emitters: listed(&[ADDR]),
            topics: vec![vec![SIGHASH_A.to_string()], vec![], vec![], vec![]],
        };
        let constrain_topic1_alone = BuiltLogSelection {
            emitters: listed(&[ADDR_2]),
            topics: vec![vec![], vec![ADDR_TOPIC.to_string()], vec![], vec![]],
        };
        let selections = vec![
            // Address-free: a merged read would return every address's logs.
            BuiltLogSelection {
                emitters: any(&[0], &[]),
                topics: vec![vec![SIGHASH_A.to_string()], vec![], vec![], vec![]],
            },
            // Already several selections folded into one.
            BuiltLogSelection {
                emitters: Emitters::Folded {
                    addresses: vec![ADDR.to_string()],
                    parts: vec![constrained.clone()],
                },
                topics: vec![
                    vec![SIGHASH_A.to_string(), SIGHASH_B.to_string()],
                    vec![],
                    vec![],
                    vec![],
                ],
            },
            // A topic0-constrained selection cannot merge with one that leaves
            // topic0 unconstrained: the union would narrow the free member.
            constrain_topic1_alone.clone(),
            constrained,
            // A different constraint at topic2 keeps a selection apart too.
            BuiltLogSelection {
                emitters: listed(&[ADDR]),
                topics: vec![
                    vec![],
                    vec![ADDR_TOPIC.to_string()],
                    vec![SIGHASH_C.to_string()],
                ],
            },
            constrain_topic1_alone,
        ];
        assert_eq!(
            merge_listed_selections(&selections, 10),
            vec![
                ListedRangeRead::Own(0),
                ListedRangeRead::Own(1),
                // The two selections that leave topic0 unconstrained and filter
                // topic1 equally share one read; the filter keeps the shared
                // constraint and the deduplicated address union.
                ListedRangeRead::Merged {
                    selections: vec![2, 5],
                    filter: BuiltLogSelection {
                        emitters: listed(&[ADDR_2]),
                        topics: vec![vec![], vec![ADDR_TOPIC.to_string()], vec![], vec![],],
                    },
                },
                ListedRangeRead::Own(3),
                ListedRangeRead::Own(4),
            ],
        );
    }

    #[test]
    fn a_merged_filter_dedupes_address_aliases_by_decoded_bytes_in_first_seen_order() {
        let lower = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
        let upper = "0xABCDEFABCDEFABCDEFABCDEFABCDEFABCDEFABCD";
        let other = "0x0000000000000000000000000000000000000003";
        let stranger = "0x9999999999999999999999999999999999999999";
        let only_topic0 = |addresses: &[&str]| BuiltLogSelection {
            emitters: listed(addresses),
            topics: vec![vec![SIGHASH_A.to_string()], vec![], vec![], vec![]],
        };
        assert_eq!(
            merge_listed_selections(
                &[
                    only_topic0(&[lower, other]),
                    only_topic0(&[upper, stranger])
                ],
                3,
            ),
            vec![ListedRangeRead::Merged {
                // The second selection's first address is the first one's, in
                // another casing: one address in the filter, in the order the
                // selections named them.
                selections: vec![0, 1],
                filter: only_topic0(&[lower, other, stranger]),
            }],
        );
        // A single selection with more distinct addresses than the cap is left
        // alone, the way one request carries them today.
        assert_eq!(
            merge_listed_selections(
                &[
                    only_topic0(&[lower, other, stranger]),
                    only_topic0(&[upper])
                ],
                2,
            ),
            vec![ListedRangeRead::Own(0), ListedRangeRead::Own(1)],
        );
        // The cap counts distinct addresses, not members: two selections whose
        // addresses alias one another still merge under a cap of one address.
        assert_eq!(
            merge_listed_selections(&[only_topic0(&[lower]), only_topic0(&[upper])], 1),
            vec![ListedRangeRead::Merged {
                selections: vec![0, 1],
                filter: only_topic0(&[lower]),
            }],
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
