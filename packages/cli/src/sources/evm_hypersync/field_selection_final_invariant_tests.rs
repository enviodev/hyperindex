//! The HyperSync field selection a query asks for. Indexed from
//! `crate::final_c_invariant_tests`.

use std::collections::BTreeSet;

use hypersync_client::net_types;
use proptest::prelude::*;
use strum::VariantArray;

use super::field_selection;
use crate::ecosystems::evm::fields::{BlockField, TransactionField};

proptest! {
    #![proptest_config(ProptestConfig::with_cases(500))]

    /// Q1: the selection asks for exactly the fields given, each as the wire
    /// field of the same name, duplicates once, and no trace field: the
    /// columns a page is read from are the ones its builder asked for
    /// (`field_selection.rs` field_selection; the per-variant mapping is
    /// `sources/hypersync_invariant_tests.rs` E1).
    #[test]
    fn q1_the_selection_holds_exactly_the_fields_given(
        block in prop::collection::vec(prop::sample::select(BlockField::VARIANTS), 0..40),
        transaction in prop::collection::vec(prop::sample::select(TransactionField::VARIANTS), 0..60),
        log in prop::collection::vec(
            prop::sample::select(vec![
                net_types::LogField::Address,
                net_types::LogField::Data,
                net_types::LogField::LogIndex,
                net_types::LogField::Topic0,
                net_types::LogField::Topic3,
                net_types::LogField::BlockNumber,
            ]),
            0..10,
        ),
    ) {
        let selection = field_selection(&block, &transaction, &log);
        let names = |fields: Vec<String>| fields.into_iter().collect::<BTreeSet<_>>();
        prop_assert_eq!(
            (
                names(selection.block.iter().map(|field| format!("{field:?}")).collect()),
                names(selection.transaction.iter().map(|field| format!("{field:?}")).collect()),
                selection.log,
                selection.trace.len(),
            ),
            (
                names(block.iter().map(|field| format!("{field:?}")).collect()),
                names(transaction.iter().map(|field| format!("{field:?}")).collect()),
                log.into_iter().collect::<BTreeSet<_>>(),
                0,
            )
        );
    }
}
