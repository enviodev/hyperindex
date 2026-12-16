//! Executable checks of what RPC enrichment relies on without a type to
//! enforce it: when a block's timestamp is taken from its logs, and which
//! responses a transaction's fields are read from. `R11` names the
//! invariants in the audit report.

use proptest::prelude::*;
use strum::VariantArray;

use super::{LogTimestamp, ResponsesToRead};
use crate::ecosystems::evm::fields::EvmTxField;
use crate::ecosystems::evm::rpc_fields::{Carrier, tx_carrier, tx_mask_of};

/// R11: folding a block's logs' timestamps from `NoLogs` gives `Agreed(t)`
/// exactly when there is at least one log and every log carried `t`,
/// `NoLogs` for no logs, and `Unknown` otherwise. Exhaustive over every
/// sequence of up to 6 logs, each carrying nothing or one of 3 timestamps.
#[test]
fn a_block_takes_its_logs_timestamp_only_when_every_log_agrees() {
    let alphabet = [None, Some(0u64), Some(1), Some(u64::MAX)];
    let sequences = (0..=6u32).flat_map(|len| {
        (0..alphabet.len().pow(len)).map(move |mut digits| {
            (0..len)
                .map(|_| {
                    let carried = alphabet[digits % alphabet.len()];
                    digits /= alphabet.len();
                    carried
                })
                .collect::<Vec<_>>()
        })
    });
    for carried in sequences {
        let folded = carried
            .iter()
            .fold(LogTimestamp::NoLogs, |folded, timestamp| {
                folded.with(*timestamp)
            });
        let expected = match carried.first() {
            None => LogTimestamp::NoLogs,
            Some(Some(first)) if carried.iter().all(|t| *t == Some(*first)) => {
                LogTimestamp::Agreed(*first)
            }
            Some(_) => LogTimestamp::Unknown,
        };
        assert_eq!(folded, expected, "{carried:?}");
    }
}

/// The mask of every transaction field.
fn all_fields() -> u64 {
    EvmTxField::VARIANTS
        .iter()
        .fold(0, |mask, field| mask | 1u64 << (*field as u32))
}

/// Checks R11 for one mask: the responses read carry every wanted field a
/// response carries at all (a `Log` field costs no request), read a receipt
/// only for a receipt-only field, the transaction only for a
/// transaction-only field or a shared one no receipt is read for, and
/// nothing for a selection of log fields alone.
fn check_reads(mask: u64) -> Result<(), TestCaseError> {
    let wants = |carrier| mask & tx_mask_of(carrier) != 0;
    let reads = ResponsesToRead::for_mask(mask);
    let fetched = mask & !tx_mask_of(Carrier::Log);
    prop_assert_eq!(
        reads.carries() & fetched,
        fetched,
        "{:b} reads {:?}",
        mask,
        reads
    );
    prop_assert_eq!(
        reads,
        ResponsesToRead {
            transaction: wants(Carrier::Transaction)
                || (wants(Carrier::Either) && !wants(Carrier::Receipt)),
            receipt: wants(Carrier::Receipt),
        }
    );
    prop_assert_eq!(reads.is_empty(), fetched == 0);
    Ok(())
}

/// R11 exhaustively over the carriers: `for_mask` reads a mask only through
/// which carriers it touches, so every subset of carriers, each represented
/// by all of its fields or by its first one, is every case.
#[test]
fn responses_cover_every_carrier_subset() {
    let carriers = [
        Carrier::Log,
        Carrier::Transaction,
        Carrier::Receipt,
        Carrier::Either,
    ];
    let first_field = |carrier: Carrier| {
        EvmTxField::VARIANTS
            .iter()
            .find(|field| tx_carrier(**field) == carrier)
            .map_or(0, |field| 1u64 << (*field as u32))
    };
    for subset in 0..1u32 << carriers.len() {
        for whole in [true, false] {
            let mask = carriers
                .iter()
                .enumerate()
                .filter(|(index, _)| subset & (1 << index) != 0)
                .fold(0, |mask, (_, carrier)| {
                    mask | if whole {
                        tx_mask_of(*carrier)
                    } else {
                        first_field(*carrier)
                    }
                });
            check_reads(mask).unwrap();
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(5000))]

    /// R11 over arbitrary selections of transaction fields.
    #[test]
    fn responses_cover_every_selection(mask in any::<u64>()) {
        check_reads(mask & all_fields())?;
    }
}
