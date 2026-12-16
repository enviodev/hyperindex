//! I1: a generated index name fits Postgres' 63-byte identifier limit and
//! keeps its whole 10-character hash.
//!
//! Proof, for ASCII table and column names (GraphQL names are ASCII):
//! 1. `to_base36(v, n)` writes `digits(v)` digits padded to `n`, where
//!    `digits(v)` is 1 for v < 36 and `digits(v / 36) + 1` otherwise, so it is
//!    nondecreasing in `v`. Its length is therefore `n` for every `v < 36^n`
//!    exactly when it is `n` at `v = 36^n - 1`; the first test checks that
//!    boundary for every `n` the hash can reach, and the step at `36^n`.
//! 2. `identity_hash` takes `low = u32 >> 2 < 2^30 < 36^6` and
//!    `high = u32 >> 12 < 2^20 < 36^4`, so it is exactly 6 + 4 = 10 ASCII
//!    digits (second test, at the largest `low` and `high`).
//! 3. `name` keeps at most `MAX_PREFIX_LENGTH = 63 - 10 - 1 = 52` characters
//!    of the prefix, one byte each in ASCII, then `_` and the hash:
//!    at most 52 + 1 + 10 = 63 bytes, and the hash is the whole suffix.

use super::*;

#[test]
fn base36_length_is_the_padding_exactly_below_the_next_power() {
    let lengths = (1..=6_u32)
        .map(|n| {
            let below = 36_u32.pow(n) - 1;
            (
                n,
                to_base36(below, n as usize).len(),
                to_base36(below + 1, n as usize).len(),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(
        lengths,
        (1..=6)
            .map(|n| (n, n as usize, n as usize + 1))
            .collect::<Vec<_>>()
    );
}

#[test]
fn the_hash_halves_are_always_six_and_four_digits() {
    let largest_low = u32::MAX >> 2;
    let largest_high = u32::MAX >> 12;
    assert_eq!(
        (
            largest_low < 36_u32.pow(6),
            largest_high < 36_u32.pow(4),
            to_base36(largest_low, 6).len(),
            to_base36(largest_high, 4).len(),
            to_base36(0, 6).len(),
            to_base36(0, 4).len(),
            MAX_PREFIX_LENGTH + 1 + HASH_LENGTH,
        ),
        (true, true, 6, 4, 6, 4, PG_MAX_IDENTIFIER_LENGTH)
    );
}
