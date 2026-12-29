//! A query's transaction registrations as HyperSync transaction selections,
//! which the server filters on.

use hypersync_client::{format::Address, net_types};

use super::push_unique;
use crate::chain_buffer::matching::transactions::TransactionHandlerRegistration;
use crate::ecosystems::evm::fields::{EvmBlockField, EvmTransactionField, fields_in_mask};
use crate::ecosystems::field_conditions::FieldConditions;

#[derive(Debug, PartialEq)]
pub(crate) struct BuiltTransactionSelection {
    /// One per distinct filter.
    pub filters: Vec<net_types::TransactionFilter>,
    /// What the handlers read, and what matching the returned rows reads.
    pub transaction_fields: Vec<EvmTransactionField>,
    pub block_fields: Vec<EvmBlockField>,
}

impl BuiltTransactionSelection {
    pub(crate) fn selections(&self) -> Vec<net_types::TransactionSelection> {
        self.filters
            .iter()
            .cloned()
            .map(net_types::TransactionSelection::new)
            .collect()
    }
}

/// The numbers a filter lists for a field whose column holds a byte.
fn listed_bytes(
    conditions: &FieldConditions<EvmTransactionField>,
    field: EvmTransactionField,
) -> Vec<u8> {
    let words = conditions.listed_words(field);
    let bytes: Vec<u8> = words
        .iter()
        .filter(|word| word[..31].iter().all(|byte| *byte == 0))
        .map(|word| word[31])
        .collect();
    // A number past a byte matches no transaction, and left out it would leave
    // a filter naming nothing else open.
    if bytes.len() == words.len() {
        bytes
    } else {
        Vec::new()
    }
}

/// What HyperSync can filter by. Matching checks every condition again, so
/// anything left out here only fetches more.
fn filter_of(conditions: &FieldConditions<EvmTransactionField>) -> net_types::TransactionFilter {
    use EvmTransactionField::*;
    let addresses = |field| {
        conditions
            .listed_words(field)
            .iter()
            .map(|word| Address::from(std::array::from_fn(|index| word[12 + index])))
            .collect()
    };
    net_types::TransactionFilter {
        from: addresses(From),
        to: addresses(To),
        contract_address: addresses(ContractAddress),
        hash: conditions
            .listed_words(Hash)
            .iter()
            .map(|word| hypersync_client::format::Hash::from(*word))
            .collect(),
        type_: listed_bytes(conditions, Type),
        // It takes one status, so a filter allowing both leaves it open.
        status: match listed_bytes(conditions, Status)[..] {
            [status] => Some(status),
            _ => None,
        },
        ..Default::default()
    }
}

pub(crate) fn build(registrations: &[TransactionHandlerRegistration]) -> BuiltTransactionSelection {
    let mut filters: Vec<net_types::TransactionFilter> = Vec::new();
    let (mut transaction_mask, mut block_mask) = (0, 0);
    for registration in registrations {
        transaction_mask |= registration.transaction_fields_to_fetch();
        block_mask |= registration.block_fields_to_fetch();
        push_unique(
            &mut filters,
            filter_of(&registration.conditions.transaction),
        );
    }
    BuiltTransactionSelection {
        filters,
        transaction_fields: fields_in_mask(transaction_mask),
        block_fields: fields_in_mask(block_mask),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chain_buffer::matching::transactions::test_support::handler_with;
    use serde_json::json;

    const A: &str = "0x00000000000000000000000000000000000000aa";
    const HASH: &str = "0x00000000000000000000000000000000000000000000000000000000000000bb";

    #[test]
    fn a_query_narrows_by_what_the_source_filters_and_reads_what_matching_does() {
        let from_a = || TransactionHandlerRegistration {
            transaction_fields_for_handler: EvmTransactionField::Gas.bit(),
            ..handler_with(json!({"transaction": {"from": A, "value": {"_gte": 1}}}))
        };
        let built = build(&[
            from_a(),
            // The same query, so it adds no filter.
            from_a(),
            handler_with(json!({
                "transaction": {"to": [A], "status": [0, 1], "type": [2, 3], "hash": HASH},
                "block": {"timestamp": 1},
            })),
            // No transaction has such a type. The query can't say so, and
            // matching drops what it fetches.
            handler_with(json!({"transaction": {"type": 300}})),
        ]);
        let address = || vec![Address::try_from(A).unwrap()];
        assert_eq!(
            built,
            BuiltTransactionSelection {
                filters: vec![
                    net_types::TransactionFilter {
                        from: address(),
                        status: Some(1),
                        ..Default::default()
                    },
                    net_types::TransactionFilter {
                        to: address(),
                        type_: vec![2, 3],
                        hash: vec![hypersync_client::format::Hash::try_from(HASH).unwrap()],
                        ..Default::default()
                    },
                    net_types::TransactionFilter {
                        status: Some(1),
                        ..Default::default()
                    },
                ],
                transaction_fields: vec![
                    EvmTransactionField::Hash,
                    EvmTransactionField::From,
                    EvmTransactionField::To,
                    EvmTransactionField::Gas,
                    EvmTransactionField::Value,
                    EvmTransactionField::Status,
                    EvmTransactionField::Type,
                ],
                block_fields: vec![EvmBlockField::Timestamp],
            }
        );
    }
}
