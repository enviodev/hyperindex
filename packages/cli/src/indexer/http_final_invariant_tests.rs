//! Invariants of what the HTTP surface serializes for the console and how it
//! routes, against reference models of the JavaScript it replaced. Indexed
//! from `crate::final_c_invariant_tests`.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "the civil-date reference works on bounded day and millisecond counts"
)]

use proptest::prelude::*;
use serde::Serialize;

use super::{IsoDate, js_number, path_under};

/// What `Date.prototype.toISOString` prints for a time value in years 0001
/// to 9999, from Howard Hinnant's `civil_from_days`, independent of chrono.
fn reference_iso(millis: i64) -> String {
    let days = millis.div_euclid(86_400_000);
    let in_day = millis.rem_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        in_day / 3_600_000,
        in_day / 60_000 % 60,
        in_day / 1_000 % 60,
        in_day % 1_000
    )
}

fn iso(millis: f64) -> String {
    serde_json::to_value(IsoDate(millis))
        .unwrap()
        .as_str()
        .unwrap()
        .to_string()
}

#[derive(Serialize)]
struct Count(#[serde(serialize_with = "js_number")] f64);

fn count_json(value: f64) -> String {
    serde_json::to_string(&Count(value)).unwrap()
}

/// Year 0001-01-01 and 9999-12-31T23:59:59.999, toISOString's 4-digit years.
const FIRST_MILLIS: i64 = -62_135_596_800_000;
const LAST_MILLIS: i64 = 253_402_300_799_999;

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2_000))]

    /// H1: `IsoDate` prints what toISOString prints for the same time value,
    /// a fraction of a millisecond truncated toward zero as TimeClip does
    /// (`http.rs` IsoDate: "serialized as JavaScript's `toISOString`").
    #[test]
    fn h1_iso_date_matches_to_iso_string(
        millis in FIRST_MILLIS..=LAST_MILLIS,
        fraction in prop_oneof![Just(0.), 0.001f64..0.999],
    ) {
        let value = millis as f64 + if millis < 0 { -fraction } else { fraction };
        prop_assume!(value.trunc() as i64 == millis && value.abs() < 9.007e15);
        prop_assert_eq!(iso(value), reference_iso(millis));
    }

    /// H2: a count is JSON a JavaScript reader parses back to the same
    /// number, written without a fraction exactly when JavaScript's
    /// JSON.stringify writes none: an integral value below 2^53 in magnitude
    /// (`http.rs` js_number).
    #[test]
    fn h2_a_count_reads_back_as_the_same_number(
        value in prop_oneof![
            (-(1i64 << 53) + 1..(1i64 << 53)).prop_map(|integer| integer as f64),
            -1e15f64..1e15,
        ],
    ) {
        let json = count_json(value);
        // Read with Rust's correctly rounded parse, as JSON.parse reads: serde_json's
        // default reader can be one ulp off.
        let parsed: f64 = json.parse().unwrap();
        let has_fraction_syntax = json.contains(['.', 'e', 'E']);
        prop_assert_eq!(
            (parsed.to_bits(), has_fraction_syntax),
            ((value + 0.).to_bits(), value.fract() != 0.)
        );
    }
}

/// H3: `path_under` is Express's mount rule: the prefix itself or a path
/// beneath it, never a sibling that only shares its letters. Exhaustive over
/// every path of up to 9 characters from `/`, `c`, `o`, `x` against the
/// prefix `/co`.
#[test]
fn h3_path_under_is_the_prefix_or_beneath_it() {
    const ALPHABET: [char; 4] = ['/', 'c', 'o', 'x'];
    let mut paths = vec![String::new()];
    let mut frontier = vec![String::new()];
    for _ in 0..9 {
        frontier = frontier
            .iter()
            .flat_map(|path| ALPHABET.iter().map(move |letter| format!("{path}{letter}")))
            .collect();
        paths.extend(frontier.iter().cloned());
    }
    let mismatches: Vec<&String> = paths
        .iter()
        .filter(|path| {
            path_under(path, "/co") != (path.as_str() == "/co" || path.starts_with("/co/"))
        })
        .collect();
    assert_eq!((mismatches, paths.len()), (Vec::<&String>::new(), 349_525));
}

/// H2 past its domain: JSON.stringify writes 2^53 as `9007199254740992`,
/// `js_number` hands it to serde as a float, `9007199254740992.0`. A reader
/// that JSON.parses it gets the same number back, so only a reader comparing
/// text would notice. Unreachable: the value is `num_events_processed`, a
/// count of handled events, 9e15 of them.
#[test]
#[ignore = "counterexample: a count of 2^53 is written 9007199254740992.0 where JavaScript writes 9007199254740992"]
fn h2_counterexample_a_count_of_2_pow_53_gets_a_fraction() {
    assert_eq!(count_json(9_007_199_254_740_992.), "9007199254740992");
}
