//! A simulated block or transaction holds the fields the test named and no
//! other. Indexed from `crate::final_c_invariant_tests`.

use proptest::prelude::*;
use serde_json::{Map, Value};
use strum::VariantArray;

use super::named_mask;
use crate::ecosystems::evm::fields::{BlockField, EvmBlockField, EvmTxField};
use crate::ecosystems::evm::rpc_fields::{tx_field_column, tx_fields_in};

/// M1: `named_mask` sets a field's bit at its position in `VARIANTS`, while
/// the masks it feeds (`BlockField::in_store_mask`, `tx_fields_in`) read a
/// bit as the field whose discriminant it is: the two agree only if every
/// field's position is its discriminant. And each named field comes back as
/// exactly itself through those masks, so a field the test gives is decoded,
/// and nothing else is (`simulate_evm.rs` push_simulated_block,
/// push_simulated_transaction). Exhaustive over both enums.
#[test]
fn m1_each_named_field_comes_back_as_exactly_itself() {
    let mut problems = Vec::new();
    for (position, field) in EvmBlockField::VARIANTS.iter().enumerate() {
        let object = Map::from_iter([(field.name().to_string(), Value::Null)]);
        let mask = named_mask(
            &object,
            EvmBlockField::VARIANTS,
            EvmBlockField::name,
            &[],
            "block",
        )
        .unwrap();
        let back: Vec<Option<EvmBlockField>> = BlockField::in_store_mask(mask)
            .into_iter()
            .map(BlockField::store_column)
            .collect();
        if position != *field as usize || back != vec![Some(*field)] {
            problems.push(format!(
                "block {field:?} at {position} comes back as {back:?}"
            ));
        }
    }
    for (position, field) in EvmTxField::VARIANTS.iter().enumerate() {
        let object = Map::from_iter([(field.name().to_string(), Value::Null)]);
        let mask = named_mask(
            &object,
            EvmTxField::VARIANTS,
            EvmTxField::name,
            &["blockNumber"],
            "transaction",
        )
        .unwrap();
        let back: Vec<Option<EvmTxField>> = tx_fields_in(mask)
            .into_iter()
            .map(tx_field_column)
            .collect();
        if position != *field as usize || back != vec![Some(*field)] {
            problems.push(format!(
                "transaction {field:?} at {position} comes back as {back:?}"
            ));
        }
    }
    let widths = (EvmBlockField::VARIANTS.len(), EvmTxField::VARIANTS.len());
    assert_eq!(
        (problems, widths.0 <= 64 && widths.1 <= 64),
        (Vec::<String>::new(), true)
    );
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1_000))]

    /// M2: the mask is the union of the named fields' bits, keys the caller
    /// reads itself are skipped, and any other key is refused by name.
    #[test]
    fn m2_the_mask_is_the_union_of_the_named_fields(
        named in prop::collection::btree_set(0..EvmTxField::VARIANTS.len(), 0..10),
        with_block_number: bool,
        typo in prop::option::of("[a-z]{1,8}Zz"),
    ) {
        let mut object = Map::new();
        for &position in &named {
            object.insert(EvmTxField::VARIANTS[position].name().to_string(), Value::Null);
        }
        if with_block_number {
            object.insert("blockNumber".to_string(), Value::Null);
        }
        if let Some(typo) = &typo {
            object.insert(typo.clone(), Value::Null);
        }
        let result = named_mask(
            &object,
            EvmTxField::VARIANTS,
            EvmTxField::name,
            &["blockNumber"],
            "transaction",
        )
        .map_err(|error| error.to_string());
        let expected = match &typo {
            Some(typo) => Err(format!("unknown transaction field \"{typo}\"")),
            None => Ok(named.iter().fold(0u64, |mask, &position| mask | 1 << position)),
        };
        prop_assert_eq!(result, expected);
    }
}
