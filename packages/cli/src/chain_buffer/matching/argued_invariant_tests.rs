//! Executable checks that SVM and Fuel matching hand a fetched row's
//! registrations over in index order, and that no two registrations of a
//! chain share an index. `SM3` names the invariants in the audit report.

use std::collections::BTreeSet;

use proptest::prelude::*;

use super::super::ContractRegisters;
use super::SvmMatcher;
use crate::address_store::test_support::{fuel_store, svm_store};
use crate::chain_buffer::matching::fuel::{FuelMatcher, ReceiptMatchFields};
use crate::chain_buffer::selection::fuel::{
    FuelEventKind, FuelOnEventRegistrationInput, parse_registrations,
};
use crate::chain_buffer::selection::svm::{
    SelectionBuilder, SvmInstructionInput, SvmOnEventRegistrationInput, SvmProgramInput,
};
use crate::chain_buffer::tables::svm::InstructionView;

const PROGRAM: &str = "11111111111111111111111111111111";
/// Instruction prefixes the call `[1, 2, 3]` all starts with, so every
/// instruction holds it.
const PREFIXES: [&str; 3] = ["", "01", "0102"];

fn svm_registration(index: i64) -> SvmOnEventRegistrationInput {
    SvmOnEventRegistrationInput {
        index,
        is_wildcard: true,
        start_block: None,
        is_inner: None,
        account_filters: vec![],
        transaction_fields: vec![],
        block_fields: vec![],
        account_activity_fields: vec![],
        log_fields: vec![],
        instruction_fields: vec![],
    }
}

/// One program whose instruction `i` (prefix `PREFIXES[i % 3]`) holds the
/// registrations `indexes[i]`.
fn svm_program(indexes: &[Vec<i64>]) -> SvmProgramInput {
    SvmProgramInput {
        name: "P".to_string(),
        program_id: PROGRAM.to_string(),
        defined_types_json: None,
        instructions: indexes
            .iter()
            .enumerate()
            .map(|(position, held)| SvmInstructionInput {
                name: format!("I{position}"),
                discriminator: Some(PREFIXES[position % PREFIXES.len()].to_string()),
                args_json: None,
                registrations: held.iter().copied().map(svm_registration).collect(),
            })
            .collect(),
    }
}

fn has_duplicates(indexes: &[i64]) -> bool {
    indexes.iter().collect::<BTreeSet<_>>().len() != indexes.len()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// SM3 (SVM): a chain's registrations parse only when their indexes are
    /// unique, and a call every instruction holds is handed every
    /// registration once, in ascending index order, however they are spread
    /// over the instructions.
    #[test]
    fn svm_matches_come_in_index_order(
        indexes in prop::collection::vec(prop::collection::vec(0i64..8, 0..4), 1..5),
    ) {
        let store = svm_store(&[("P", &[])]);
        let flat: Vec<i64> = indexes.iter().flatten().copied().collect();
        let built = SelectionBuilder::from_programs(&[svm_program(&indexes)], &store.handle().read());
        prop_assert_eq!(built.is_err(), has_duplicates(&flat));
        let Ok(selection) = built else { return Ok(()) };
        let matcher = SvmMatcher::new(&selection, ContractRegisters::from_indexes(&[]).unwrap(), &store).unwrap();
        let data = [1u8, 2, 3];
        let call = InstructionView {
            slot: 0,
            transaction_index: 0,
            path: 0,
            program_id: PROGRAM,
            accounts: vec![],
            data: &data,
            is_inner: false,
            logs: None,
        };
        let read = matcher.read_store();
        let matched: Vec<u32> = matcher
            .matches(&call, &read)
            .into_iter()
            .map(|(_, registration)| registration.index)
            .collect();
        let mut expected: Vec<u32> = flat.iter().map(|index| u32::try_from(*index).unwrap()).collect();
        expected.sort_unstable();
        prop_assert_eq!(matched, expected);
    }

    /// SM3 (Fuel): registrations parse only when their indexes are unique,
    /// and a receipt they all match is handed them in ascending index order,
    /// whatever order the config lists them in.
    #[test]
    fn fuel_matches_come_in_index_order(indexes in prop::collection::vec(0i64..8, 0..6)) {
        let store = fuel_store(&[("C1", &[])]);
        let inputs: Vec<FuelOnEventRegistrationInput> = indexes
            .iter()
            .map(|index| FuelOnEventRegistrationInput {
                index: *index,
                event_name: format!("E{index}"),
                contract_name: "C1".to_string(),
                is_wildcard: true,
                start_block: None,
                kind: FuelEventKind::Mint,
                log_id: None,
                abi: None,
            })
            .collect();
        let parsed = parse_registrations(&inputs, &store.handle().read());
        prop_assert_eq!(parsed.is_err(), has_duplicates(&indexes));
        let Ok(parsed) = parsed else { return Ok(()) };
        let receipt_type = parsed.first().map_or(0, |registration| registration.kind.receipt_type());
        let matcher = FuelMatcher::new(&inputs, ContractRegisters::from_indexes(&[]).unwrap(), &store).unwrap();
        let mut matched = Vec::new();
        matcher.for_each_match_of_fields(
            &ReceiptMatchFields { receipt_type, rb: None, root_contract_id: &[0; 32], block_height: 0 },
            &matcher.read_store(),
            |registration| matched.push(registration.index()),
        );
        let mut expected: Vec<u32> = indexes.iter().map(|index| u32::try_from(*index).unwrap()).collect();
        expected.sort_unstable();
        prop_assert_eq!(matched, expected);
    }
}
