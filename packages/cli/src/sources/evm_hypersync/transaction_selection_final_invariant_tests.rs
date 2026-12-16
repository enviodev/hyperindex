//! The HyperSync transaction selections a query's transaction registrations
//! become. Indexed from `crate::final_c_invariant_tests`.
#![expect(
    clippy::cast_precision_loss,
    reason = "test masks are below 2^53, so the f64 a JavaScript caller passes is exact"
)]

use std::collections::BTreeSet;

use hypersync_client::{
    format::{Address, Hex},
    net_types,
};
use proptest::prelude::*;

use super::build;
use crate::chain_buffer::matching::transactions::{
    OnTransactionRegistrationInput, TransactionMatcher,
};
use crate::ecosystems::evm::fields::{BlockField, EvmTxField};
use crate::ecosystems::evm::rpc_fields::tx_fields_in;

const ADDRESSES: [&str; 3] = [
    "0x00000000000000000000000000000000000000aa",
    "0x00000000000000000000000000000000000000bb",
    "0x00000000000000000000000000000000000000cc",
];

fn addresses() -> impl Strategy<Value = Option<Vec<String>>> {
    prop::option::of(
        prop::collection::vec(prop::sample::select(ADDRESSES.to_vec()), 1..4)
            .prop_map(|values| values.into_iter().map(str::to_string).collect()),
    )
}

/// A registration's `from`, `to`, `status`, transaction mask and block mask.
type Registration = (
    Option<Vec<String>>,
    Option<Vec<String>>,
    Option<i64>,
    u64,
    u64,
);

fn registration() -> impl Strategy<Value = Registration> {
    (
        addresses(),
        addresses(),
        prop::option::of(0i64..2),
        0u64..(1 << 20),
        0u64..(1 << 27),
    )
}

/// What HyperSync matches on, per its documentation: an empty address list
/// matches any address, a status only that status.
type ServerFilter = (BTreeSet<String>, BTreeSet<String>, Option<u8>);

fn server_filter(filter: &net_types::TransactionFilter) -> ServerFilter {
    let set = |values: &[Address]| values.iter().map(Hex::encode_hex).collect();
    (set(&filter.from), set(&filter.to), filter.status)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(500))]

    /// Y1: one server filter per distinct registration filter, none dropped,
    /// none repeated, in first-registration order; the fields asked for are
    /// what every handler reads plus what matching compares (`from`, `to`,
    /// `status` when filtered on), and the block fields every handler reads
    /// (`transaction_selection.rs` build).
    #[test]
    fn y1_one_server_filter_per_distinct_registration_and_every_field_read(
        registrations in prop::collection::vec(registration(), 0..6),
    ) {
        let inputs: Vec<OnTransactionRegistrationInput> = registrations
            .iter()
            .enumerate()
            .map(|(index, (from, to, status, transaction_mask, block_mask))| {
                OnTransactionRegistrationInput {
                    index: i64::try_from(index).unwrap(),
                    from: from.clone(),
                    to: to.clone(),
                    status: *status,
                    transaction_field_mask: *transaction_mask as f64,
                    block_field_mask: *block_mask as f64,
                }
            })
            .collect();
        let matcher = TransactionMatcher::new(&inputs).unwrap();
        let built = build(&matcher.registrations());
        let wanted = |values: &Option<Vec<String>>| -> BTreeSet<String> {
            values
                .iter()
                .flatten()
                .map(|value| Address::try_from(value.as_str()).unwrap().encode_hex())
                .collect()
        };
        let mut expected_filters: Vec<ServerFilter> = Vec::new();
        let (mut transaction_mask, mut block_mask) = (0u64, 0u64);
        for (from, to, status, registration_mask, registration_block_mask) in &registrations {
            let filter = (wanted(from), wanted(to), status.map(|status| u8::try_from(status).unwrap()));
            if !expected_filters.contains(&filter) {
                expected_filters.push(filter);
            }
            let bit = |field: EvmTxField| 1u64 << (field as u64);
            transaction_mask |= registration_mask
                | if from.is_some() { bit(EvmTxField::From) } else { 0 }
                | if to.is_some() { bit(EvmTxField::To) } else { 0 }
                | if status.is_some() { bit(EvmTxField::Status) } else { 0 };
            block_mask |= registration_block_mask;
        }
        let selections = built.selections();
        prop_assert_eq!(
            (
                built.filters.iter().map(server_filter).collect::<Vec<_>>(),
                selections.len(),
                built.transaction_fields,
                built.block_fields,
            ),
            (
                expected_filters,
                built.filters.len(),
                tx_fields_in(transaction_mask),
                BlockField::in_store_mask(block_mask),
            )
        );
    }
}
