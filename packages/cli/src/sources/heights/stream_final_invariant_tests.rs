//! Invariants of the height stream driver's retry schedule and failure
//! detail. Indexed from `crate::final_c_invariant_tests`.

use proptest::prelude::*;

use super::{
    BASE_RETRY_MILLIS, DownReason, MAX_DETAIL_CHARS, MAX_RETRY_MILLIS, retry_delay_for,
    truncate_detail,
};

/// T1: the retry wait is 0 before any failure, starts at the base, doubles,
/// and never passes the cap, so the backoff is non-decreasing in the failure
/// count and the `proven` bar derived from it (`stream.rs` drive) only
/// rises. Exhaustive over the counts below where the shift saturates, and
/// the boundary of the `min(20)` shift clamp past it.
#[test]
fn t1_the_retry_wait_doubles_from_the_base_to_the_cap() {
    let counts: Vec<u32> = (0..=64).chain([u32::MAX - 1, u32::MAX]).collect();
    let mismatches: Vec<(u32, u64, u64)> = counts
        .iter()
        .map(|&count| {
            let expected = match count {
                0 => 0,
                count => {
                    let mut wait = BASE_RETRY_MILLIS;
                    for _ in 1..count.min(64) {
                        wait = (wait * 2).min(MAX_RETRY_MILLIS);
                    }
                    wait
                }
            };
            (count, retry_delay_for(count), expected)
        })
        .filter(|(_, actual, expected)| actual != expected)
        .collect();
    let monotone = counts
        .windows(2)
        .all(|pair| retry_delay_for(pair[0]) <= retry_delay_for(pair[1]));
    assert_eq!((mismatches, monotone), (Vec::new(), true));
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1_000))]

    /// T2: a failure's detail is cut to its first `MAX_DETAIL_CHARS` chars
    /// plus an ellipsis, on a char boundary whatever the text, left whole when
    /// it fits, and cutting it again changes nothing: the driver truncates an
    /// unreadable frame as it keeps it and again as it reports it
    /// (`stream.rs` drive, `detail.map(truncate_detail)`).
    #[test]
    fn t2_a_detail_is_cut_once_on_a_char_boundary(
        detail in prop_oneof![
            "\\PC{0,250}",
            prop::collection::vec(prop_oneof![Just('a'), Just('é'), Just('😀')], 195..210)
                .prop_map(|chars| chars.into_iter().collect::<String>()),
        ],
    ) {
        let cut = truncate_detail(detail.clone());
        let chars = detail.chars().count();
        let expected = if chars > MAX_DETAIL_CHARS {
            format!("{}...", detail.chars().take(MAX_DETAIL_CHARS).collect::<String>())
        } else {
            detail
        };
        prop_assert_eq!((&cut, truncate_detail(cut.clone())), (&expected, expected.clone()));
    }
}

/// T3: a failure's metric label reads back as the same reason, and no two
/// reasons share one. Exhaustive: every reason, every HTTP status.
#[test]
fn t3_every_down_reason_label_reads_back_as_itself() {
    let reasons: Vec<DownReason> = [
        DownReason::Rotated,
        DownReason::Closed,
        DownReason::Stale,
        DownReason::Unreadable,
        DownReason::ConnectFailed,
        DownReason::SubscribeRejected,
        DownReason::TransportError,
        DownReason::Unsubscribed,
    ]
    .into_iter()
    .chain((0..=u16::MAX).map(DownReason::Http))
    .collect();
    let mismatches: Vec<(DownReason, String)> = reasons
        .iter()
        .map(|&reason| (reason, reason.label()))
        .filter(|(reason, label)| DownReason::from_label(label) != Some(*reason))
        .collect();
    let distinct = reasons
        .iter()
        .map(|reason| reason.label())
        .collect::<std::collections::BTreeSet<_>>()
        .len();
    assert_eq!((mismatches, distinct), (Vec::new(), reasons.len()));
}

/// T3's converse: `from_label` also reads labels no reason writes. A label
/// `http-007` names `Http(7)`, which writes `http-7`. Harmless: labels are
/// only read back from what `label` wrote.
#[test]
fn t3_from_label_reads_a_zero_padded_status() {
    assert_eq!(
        DownReason::from_label("http-007").map(DownReason::label),
        Some("http-7".to_string())
    );
}
