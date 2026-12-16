//! The contractRegister backlog is kept sorted and unique
//! (`fetch_state.rs` handle_query_response merges each response's blocks in
//! with `merge_sorted_unique`), which `processing/indexer.rs`
//! run_contract_register relies on to take a prefix of it (X8 in
//! `crate::final_c_invariant_tests`).

use std::collections::BTreeSet;

use proptest::prelude::*;

use super::merge_sorted_unique;

fn subset(bits: u32, width: u32) -> Vec<i64> {
    (0..width)
        .filter(|block| bits & (1 << block) != 0)
        .map(i64::from)
        .collect()
}

fn union(a: &[i64], b: &[i64]) -> Vec<i64> {
    a.iter()
        .chain(b)
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

/// Merging two sorted, unique block lists gives their sorted union.
/// Exhaustive over every pair of subsets of seven blocks.
#[test]
fn merge_sorted_unique_is_the_sorted_union_of_sorted_unique_inputs() {
    const WIDTH: u32 = 7;
    let mut mismatches = Vec::new();
    for a_bits in 0..(1 << WIDTH) {
        for b_bits in 0..(1 << WIDTH) {
            let (a, b) = (subset(a_bits, WIDTH), subset(b_bits, WIDTH));
            let merged = merge_sorted_unique(&a, &b);
            if merged != union(&a, &b) {
                mismatches.push((a, b, merged));
            }
        }
    }
    assert_eq!(mismatches, Vec::new());
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    /// The same over any block numbers, and the backlog stays sorted and
    /// unique across any sequence of merges, as consecutive responses add to
    /// it.
    #[test]
    fn a_backlog_built_by_merges_stays_the_sorted_union(
        responses in prop::collection::vec(prop::collection::btree_set(any::<i64>(), 0..8), 0..6),
    ) {
        let mut backlog: Vec<i64> = Vec::new();
        let mut expected: BTreeSet<i64> = BTreeSet::new();
        for response in responses {
            let response: Vec<i64> = response.into_iter().collect();
            backlog = merge_sorted_unique(&backlog, &response);
            expected.extend(response);
        }
        prop_assert_eq!(backlog, expected.into_iter().collect::<Vec<_>>());
    }
}
