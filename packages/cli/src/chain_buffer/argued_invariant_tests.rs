//! Executable check that `Columns::into_arena` writes an `I64` column as an
//! f64 without changing its value, over the values each producer of an `I64`
//! column can hand it. Numbers past 2^53 have no exact f64, so what decides
//! the invariant is the bound on each producer's input:
//!
//! - transaction indexes (EVM and SVM): a `u32`, exact always;
//! - block number, slot, height, timestamps, status, type (`u64_to_js`) and
//!   l1BlockNumber, SVM height, parent slot and transaction counts
//!   (`i64::try_from`): any `u64` the source sends up to `i64::MAX`, exact
//!   only up to 2^53.

use proptest::prelude::*;

use super::{Column, Columns};
use crate::chain_buffer::tables::svm::SvmTxField;
use crate::chain_buffer::tables::{evm, svm};
use crate::ecosystems::evm::fields::EvmBlockField;

/// The single column `columns` lays out, read back as the integers its f64s
/// convert to.
fn written(columns: Columns) -> Vec<Option<i128>> {
    let len = columns.len;
    let (arena, _) = columns.into_arena().unwrap();
    let column = &arena.columns()[0];
    #[expect(
        clippy::cast_possible_truncation,
        reason = "the f64s compared hold integers below 2^64"
    )]
    (0..len)
        .map(|row| (!column.is_null(row)).then(|| column.f64_at(row) as i128))
        .collect()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(5000))]

    /// Every i64 of magnitude at most 2^53 is written exactly.
    #[test]
    fn i64_cells_within_2_pow_53_are_exact(
        cells in prop::collection::vec(prop::option::of(-(1i64 << 53)..=(1i64 << 53)), 1..6),
    ) {
        let expected: Vec<Option<i128>> = cells.iter().map(|cell| cell.map(i128::from)).collect();
        prop_assert_eq!(written(Columns { len: cells.len(), columns: vec![("n", Column::I64(cells))] }), expected);
    }

    /// A transaction index, a u32, is always written exactly.
    #[test]
    fn transaction_indexes_are_exact(indexes in prop::collection::vec(any::<u32>(), 1..6)) {
        let mask = 1u64 << (SvmTxField::TransactionIndex as u32);
        let columns = svm::transaction_columns(&vec![None; indexes.len()], &indexes, &vec![mask; indexes.len()]).unwrap();
        prop_assert_eq!(written(columns), indexes.iter().map(|index| Some(i128::from(*index))).collect::<Vec<_>>());
    }
}

/// The edges of the exact range, and `u32::MAX` for the transaction index.
#[test]
fn the_edges_of_the_exact_range_are_exact() {
    let edges = [
        0,
        1,
        -1,
        i64::from(u32::MAX),
        (1 << 53) - 1,
        1 << 53,
        -(1 << 53),
    ];
    let cells: Vec<Option<i64>> = edges.iter().copied().map(Some).collect();
    assert_eq!(
        written(Columns {
            len: cells.len(),
            columns: vec![("n", Column::I64(cells))]
        }),
        edges
            .iter()
            .map(|edge| Some(i128::from(*edge)))
            .collect::<Vec<_>>()
    );
}

/// A block number past 2^53, which only a source sending one produces: no
/// chain is near it (the highest are around 2^32), but nothing bounds what
/// the server or RPC sends.
#[test]
#[ignore = "counterexample: block number 2^53 + 1 is delivered as 2^53"]
fn block_numbers_past_2_pow_53_are_exact() {
    let number = (1u64 << 53) + 1;
    let mask = 1u64 << (EvmBlockField::Number as u32);
    let columns = evm::block_columns(&[None], &[number], &[mask], false).unwrap();
    assert_eq!(written(columns), vec![Some(i128::from(number))]);
}
