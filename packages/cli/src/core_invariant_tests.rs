//! Executable proofs of the invariants `js_number` and `hex` rely on.

use proptest::prelude::*;

use crate::hex;
use crate::js_number::{exact_integer, field_mask_from_js, u64_to_js};

const TWO_POW_53: f64 = 9_007_199_254_740_992.0;

proptest! {
    #![proptest_config(ProptestConfig::with_cases(20_000))]

    /// J1: `exact_integer` returns `Some(i)` exactly when `x` is a whole number
    /// below 2^53 in magnitude, and then `i` converts back to `x` exactly.
    #[test]
    fn exact_integer_is_exact(x in any::<f64>()) {
        let expected = x.is_finite() && x.trunc() == x && x.abs() < TWO_POW_53;
        #[expect(clippy::cast_precision_loss, reason = "the result is below 2^53, so exact")]
        let observed = exact_integer(x).map(|i| (i as f64 == x, i.unsigned_abs() < (1u64 << 53)));
        prop_assert_eq!(observed, expected.then_some((true, true)));
    }

    /// J1 over the integers near the bound, where an f64 sample rarely lands.
    #[test]
    fn exact_integer_near_bound(i in -(1i64 << 54)..(1i64 << 54)) {
        #[expect(clippy::cast_precision_loss, reason = "rounding is what this checks")]
        let x = i as f64;
        #[expect(clippy::cast_possible_truncation, reason = "x is within i64 range")]
        let representable = x as i64 == i;
        prop_assert_eq!(exact_integer(x).is_some(), representable && i.unsigned_abs() < (1u64 << 53));
    }

    /// J2: `u64_to_js` is the identity below 2^63 and saturates above.
    #[test]
    fn u64_to_js_saturates(v in any::<u64>()) {
        let expected = i64::try_from(v).unwrap_or(i64::MAX);
        prop_assert_eq!(u64_to_js(v), expected);
    }

    /// H1: `decode_prefixed` inverts `to_hex`, and `decode_fixed` agrees.
    #[test]
    fn hex_round_trips(bytes in proptest::collection::vec(any::<u8>(), 0..64)) {
        let text = hex::to_hex(&bytes);
        prop_assert_eq!(
            (
                hex::decode_prefixed(&text, "v").ok(),
                hex::decode_optionally_prefixed(&text, "v").ok(),
                hex::decode_optionally_prefixed(&hex::encode(&bytes), "v").ok(),
                hex::decode_fixed(&text, bytes.len()),
                hex::decode_prefixed(&text.to_uppercase().replacen("0X", "0x", 1), "v").ok(),
            ),
            (Some(bytes.clone()), Some(bytes.clone()), Some(bytes.clone()), Some(bytes.clone()), Some(bytes))
        );
    }

    /// H2: `write_hex` into a reused buffer equals a fresh `to_hex`, whatever
    /// the buffer held.
    #[test]
    fn write_hex_ignores_previous_contents(prev in ".*", bytes in proptest::collection::vec(any::<u8>(), 0..64)) {
        let mut buffer = prev;
        hex::write_hex(&mut buffer, &bytes);
        prop_assert_eq!(buffer, hex::to_hex(&bytes));
    }

    /// H3: a string decodes only when it is (optionally `0x`/`0X`) followed by
    /// an even number of hex digits.
    #[test]
    fn hex_decode_accepts_exactly_hex(s in "(0[xX])?[0-9a-fA-Fg-zG-Z_ é]{0,9}") {
        let digits = hex::strip_prefix(&s).unwrap_or(&s);
        let well_formed = digits.len().is_multiple_of(2) && digits.bytes().all(|b| b.is_ascii_hexdigit());
        prop_assert_eq!(hex::decode_optionally_prefixed(&s, "v").is_ok(), well_formed);
        prop_assert_eq!(hex::decode_prefixed(&s, "v").is_ok(), well_formed && hex::strip_prefix(&s).is_some());
    }
}

/// J3: the field-mask error message promises "0 to 2^53"; 2^53 itself is
/// refused, so the upper bound it names is exclusive.
#[test]
fn field_mask_bound_is_exclusive() {
    assert_eq!(
        (
            field_mask_from_js(TWO_POW_53 - 1.0).ok(),
            field_mask_from_js(TWO_POW_53)
                .map_err(|error| error.to_string())
                .err(),
            field_mask_from_js(-0.0).ok(),
            field_mask_from_js(f64::NAN).is_err(),
        ),
        (
            Some((1u64 << 53) - 1),
            Some("field mask 9007199254740992 is not an integer from 0 to 2^53".to_owned()),
            Some(0),
            true,
        )
    );
}

mod block_hash_pagination {
    use std::cell::RefCell;

    use proptest::prelude::*;

    use crate::chain_buffer::Ecosystem;
    use crate::chain_buffer::page::{Page, PageData};
    use crate::sources::block_hash_pagination::{HashPage, paginate_block_hashes};
    use crate::sources::failure::ClientError;

    /// A backend that, asked from `r`, stops at `r + step` (possibly not
    /// advancing) and reports `last_returned` somewhere in what it covered,
    /// or nothing. `honest` keeps `last_returned < next`, as the contract of
    /// `HashPage` reads; otherwise it may name a block at or past `next`.
    fn drive(
        span: (u32, u32),
        steps: &[(u8, Option<u8>)],
        honest: bool,
    ) -> (Result<(), ClientError>, Vec<(u64, u64)>) {
        let (from, last) = (span.0.min(span.1), span.0.max(span.1));
        let aggregate = Page::from_data(PageData::new(Ecosystem::Evm));
        let calls = RefCell::new(Vec::<(u64, u64)>::new());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let result = runtime
            .block_on(paginate_block_hashes(
                &[from, last],
                &aggregate,
                |request_from, _| {
                    let index = calls.borrow().len();
                    assert!(
                        index < 4 * (usize::try_from(last - from).unwrap() + 2),
                        "no termination"
                    );
                    let (step, returned) = steps.get(index).copied().unwrap_or((1, None));
                    let next = request_from + u64::from(step);
                    let last_returned = returned.and_then(|offset| {
                        let block = request_from + u64::from(offset);
                        (!honest || block < next).then_some(block)
                    });
                    calls.borrow_mut().push((request_from, next));
                    async move {
                        Ok(HashPage {
                            next,
                            last_returned,
                            page: PageData::new(Ecosystem::Evm),
                        })
                    }
                },
            ))
            .0;
        (result, calls.into_inner())
    }

    /// The blocks in `[from, to)` no request covered.
    fn gaps(calls: &[(u64, u64)], from: u64, to: u64) -> Vec<u64> {
        (from..to)
            .filter(|block| {
                !calls
                    .iter()
                    .any(|(start, next)| start <= block && block < next)
            })
            .collect()
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(5_000))]

        /// P1 (termination) and P2 (an `Ok` covers every block of the range)
        /// for a backend that keeps `last_returned < next`.
        #[test]
        fn terminates_and_covers_the_range(
            a in 0u32..40, b in 0u32..40,
            steps in proptest::collection::vec((0u8..6, proptest::option::of(0u8..6)), 0..40),
        ) {
            let (from, to) = (u64::from(a.min(b)), u64::from(a.max(b)) + 1);
            let (result, calls) = drive((a, b), &steps, true);
            if result.is_ok() {
                prop_assert_eq!(gaps(&calls, from, to), Vec::<u64>::new());
            }
        }
    }

    /// P2 breaks once `last_returned` names a block at or past `next`: the
    /// follow-up request starts above the cursor and the blocks between are
    /// never asked for, yet the query reports success.
    #[test]
    #[ignore = "counterexample: last_returned >= next skips blocks between next and last_returned"]
    fn a_last_returned_past_next_leaves_a_gap() {
        let (result, calls) = drive((0, 9), &[(2, Some(5))], false);
        assert_eq!(
            (result.is_ok(), gaps(&calls, 0, 10)),
            (true, Vec::<u64>::new())
        );
    }
}
