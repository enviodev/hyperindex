//! Kani proofs of the `js_number` conversions over every input.
//!
//! # Running the Kani proofs
//!
//! The `*_kani_proofs.rs` modules hold `#[kani::proof]` harnesses for the Kani
//! model checker (<https://model-checking.github.io/kani/>). Each is
//! registered under `#[cfg(kani)]`, which only `cargo kani` sets, so `cargo
//! build`, `cargo test` and clippy never compile them. From `packages/cli`:
//!
//! ```sh
//! RUSTFLAGS="--cap-lints=warn" cargo kani --lib -Z stubbing \
//!     --harness <path::to::harness> --exact
//! ```
//!
//! `--cap-lints=warn`: Kani swaps in its own `assert!` and `unreachable!`,
//! which trip lints the crate denies (a `const _: () = assert!(..)`, a format
//! argument only the std macro reads). `-Z stubbing`: some harnesses replace a
//! function Kani can't model (`cpuid`, a buffer's reader, an error message's
//! formatting) with a stub named in their `#[kani::stub]`. The non-finite
//! harnesses below also need `--no-overflow-checks`, see their doc.
//!
//! Each invocation recompiles the crate for its harness (Kani's harness
//! filter is a compiler flag), about two minutes, and the first compiles
//! every dependency. Run them one at a time: the larger ones (the 3x3
//! `merge_sorted_unique`, the 2-byte hex decoders) take minutes and the
//! first up to 12 GB.

use super::{exact_integer, field_mask_from_js, u64_to_js};

/// 2^53, the bound below which JavaScript holds every integer exactly.
const TWO_POW_53: f64 = 9_007_199_254_740_992.0;

/// `anyhow` captures a backtrace when `RUST_BACKTRACE` asks for one, reading
/// an environment Kani leaves unbounded.
fn no_backtrace() -> std::backtrace::Backtrace {
    std::backtrace::Backtrace::disabled()
}

/// The refusal's message, which formats an arbitrary f64: a cost the solver
/// need not pay, since the proofs are about which masks are accepted.
fn format_err_without_formatting(_args: std::fmt::Arguments<'_>) -> anyhow::Error {
    anyhow::Error::msg("refused")
}

/// J1 for every finite f64: `Some(i)` exactly when the number is whole and
/// below 2^53 in magnitude, and then `i` is the number.
#[kani::proof]
fn exact_integer_is_exact_for_every_finite_f64() {
    let number: f64 = kani::any();
    kani::assume(number.is_finite());
    let whole_and_safe = number.trunc() == number && number.abs() < TWO_POW_53;
    match exact_integer(number) {
        Some(integer) => {
            assert!(whole_and_safe);
            assert!(integer.unsigned_abs() < 1 << 53);
            #[expect(clippy::cast_precision_loss, reason = "below 2^53, so exact")]
            let back = integer as f64;
            assert!(back == number);
        }
        None => {
            assert!(!whole_and_safe);
        }
    }
}

/// J1 for the non-finite f64s (both infinities and every NaN): refused.
///
/// Needs `--no-overflow-checks`: `fract` of an infinity is `inf - inf`, a NaN,
/// which Kani's default NaN check reports (a counterexample to that check,
/// not to J1: the NaN then fails `== 0.0`, so the number is refused, as
/// meant). Kani's NaN checks are part of its overflow checks.
#[kani::proof]
fn exact_integer_refuses_every_non_finite_f64() {
    let number: f64 = kani::any();
    kani::assume(!number.is_finite());
    assert!(exact_integer(number).is_none());
}

/// J2 for every u64: the identity below 2^63, `i64::MAX` from there.
#[kani::proof]
fn u64_to_js_saturates_for_every_u64() {
    let value: u64 = kani::any();
    let result = u64_to_js(value);
    if value <= i64::MAX.unsigned_abs() {
        assert!(result.unsigned_abs() == value && result >= 0);
    } else {
        assert!(result == i64::MAX);
    }
}

/// J3 for every finite f64: a mask is accepted exactly when it is a whole
/// number in [0, 2^53), and then it is that number. The refusal's text is not
/// checked.
#[kani::proof]
#[kani::stub(anyhow::__private::format_err, format_err_without_formatting)]
#[kani::stub(std::backtrace::Backtrace::capture, no_backtrace)]
fn field_mask_from_js_accepts_exactly_the_safe_naturals() {
    let mask: f64 = kani::any();
    kani::assume(mask.is_finite());
    let accepted = mask.trunc() == mask && mask >= 0.0 && mask < TWO_POW_53;
    match field_mask_from_js(mask) {
        Ok(bits) => {
            assert!(accepted);
            #[expect(clippy::cast_precision_loss, reason = "below 2^53, so exact")]
            let back = bits as f64;
            assert!(back == mask && bits < 1 << 53);
        }
        Err(refusal) => {
            assert!(!accepted);
            // Dropping an `anyhow::Error` walks its backtrace's frames, a loop
            // Kani can't bound.
            std::mem::forget(refusal);
        }
    }
}

/// J3 for the non-finite f64s: refused. Needs `--no-overflow-checks`, for the
/// reason `exact_integer_refuses_every_non_finite_f64` gives.
#[kani::proof]
#[kani::stub(anyhow::__private::format_err, format_err_without_formatting)]
#[kani::stub(std::backtrace::Backtrace::capture, no_backtrace)]
fn field_mask_from_js_refuses_every_non_finite_f64() {
    let mask: f64 = kani::any();
    kani::assume(!mask.is_finite());
    let refusal = field_mask_from_js(mask);
    assert!(refusal.is_err());
    std::mem::forget(refusal);
}
