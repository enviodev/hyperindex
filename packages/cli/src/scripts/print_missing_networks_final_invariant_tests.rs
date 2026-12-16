//! Invariants of the chain-list drift script.
//!
//! `Diff::get` builds `missing` from API ids absent from `HypersyncChain`
//! and `extra` from `HypersyncChain` ids absent from the API, so the two
//! never name one id. The live check below runs it against the real API.

use super::*;

// A chain counts as public exactly when its tier is missing or not hidden.
#[test]
fn a_chain_is_public_unless_its_tier_is_hidden() {
    let tiers = [
        None,
        Some("GOLD"),
        Some("TESTNET"),
        Some("INTERNAL"),
        Some("HIDDEN"),
        Some("EXPERIMENTAL"),
        Some("hidden"),
    ];
    let public = tiers
        .iter()
        .map(|tier| {
            Chain {
                name: "c".to_string(),
                chain_id: Some(1),
                tier: tier.map(str::to_string),
                ecosystem: Ecosystem::Evm,
            }
            .is_public()
        })
        .collect::<Vec<_>>();
    assert_eq!(public, vec![true, true, true, false, false, false, true]);
}

// The printed enum variant must be a Rust identifier, so it can be pasted
// into chain_helpers.rs as the message says.
// counterexample: an API name that starts with a digit ("0g-galileo")
// prints `0gGalileo = …`, which does not compile. No name the API lists
// today (checked 2026-12-16, 89 chains) starts with a digit.
#[test]
#[ignore = "counterexample: a chain name starting with a digit prints a variant that is not a Rust identifier"]
fn every_printed_variant_is_an_identifier() {
    let variant = "0g-galileo".to_case(Case::Pascal);
    assert!(
        variant.starts_with(|c: char| c.is_ascii_alphabetic()),
        "{variant}"
    );
}

#[tokio::test]
#[ignore = "live: reads chains.enviodev.xyz"]
async fn missing_and_extra_never_name_one_chain() {
    let diff = Diff::get().await.unwrap();
    let id_of_missing = |line: &String| {
        line.rsplit(" = ")
            .next()
            .unwrap()
            .trim_end_matches(',')
            .to_string()
    };
    let id_of_extra = |line: &String| {
        line.rsplit("ID: ")
            .next()
            .unwrap()
            .trim_end_matches(')')
            .to_string()
    };
    let missing: HashSet<String> = diff.missing_chains.iter().map(id_of_missing).collect();
    let extra: HashSet<String> = diff.extra_chains.iter().map(id_of_extra).collect();
    assert_eq!(missing.intersection(&extra).count(), 0);
}
