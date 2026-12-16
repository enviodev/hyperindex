//! Invariants of the two-store write's handshake and of the instance id
//! that pairs the stores, checked without a database. Indexed from
//! `crate::final_c_invariant_tests`.

use std::collections::BTreeSet;
use std::sync::atomic::Ordering;
use std::time::Duration;

use super::{new_instance, waited_on};

/// W1: a store's gate opens only on the other store's explicit yes: a no and
/// a dropped sender (the other store failed before it could say) both read as
/// no (`service.rs` waited_on: "No word, its sender dropped, is a no").
/// Exhaustive over the three words. The time spent waiting is recorded once
/// the word arrives, and is what it took.
/// Real time: the gate measures with `Instant`, not tokio's clock.
#[tokio::test]
async fn w1_a_gate_opens_only_on_an_explicit_yes() {
    let mut outcomes = Vec::new();
    for word in [Some(true), Some(false), None] {
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let (gate, waited) = waited_on(receiver);
        let answer = async move {
            tokio::time::sleep(Duration::from_millis(5)).await;
            match word {
                Some(word) => drop(sender.send(word)),
                None => drop(sender),
            }
        };
        let (go, ()) = tokio::join!(gate, answer);
        outcomes.push((go, waited.load(Ordering::Relaxed) >= 5_000_000));
    }
    assert_eq!(outcomes, vec![(true, true), (false, true), (false, true)]);
}

/// W2: the instance id pairing a ClickHouse database with its Postgres is 16
/// lowercase hex digits, and ids made in a row differ (`service.rs`
/// new_instance: "Unique to it with overwhelming odds"). The randomly keyed
/// hasher makes a collision in 1000 draws a 2^-44 event.
#[test]
fn w2_instance_ids_are_sixteen_hex_digits_and_distinct() {
    let ids: Vec<String> = (0..1_000).map(|_| new_instance()).collect();
    let malformed: Vec<&String> = ids
        .iter()
        .filter(|id| {
            id.len() != 16
                || !id
                    .chars()
                    .all(|digit| digit.is_ascii_digit() || ('a'..='f').contains(&digit))
        })
        .collect();
    let distinct = ids.iter().collect::<BTreeSet<_>>().len();
    assert_eq!((malformed, distinct), (Vec::<&String>::new(), 1_000));
}
