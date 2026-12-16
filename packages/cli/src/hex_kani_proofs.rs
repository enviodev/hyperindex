//! Kani proofs of the `hex` round trip. How to run: see
//! `js_number_kani_proofs.rs`.
//!
//! `faster_hex` picks an SSE4.1 or AVX2 path by `cpuid`, an instruction Kani
//! can't model, so each harness answers `cpuid` with no features: what is
//! proven is the scalar path a CPU without SSE4.1 takes, and this module's
//! own code around it. The vector paths stay covered by the property tests.
//! The error path's message formatting and backtrace are stubbed too: the
//! proof shows that path is never taken for these inputs, and its text is not
//! under proof.

use std::arch::x86_64::CpuidResult;

use super::{decode_fixed, decode_optionally_prefixed, decode_prefixed, encode, to_hex};

fn cpuid_without_features(_leaf: u32, _sub_leaf: u32) -> CpuidResult {
    CpuidResult {
        eax: 0,
        ebx: 0,
        ecx: 0,
        edx: 0,
    }
}

/// H1 for every byte array of exactly `N` bytes: `to_hex` writes `0x` and two
/// lowercase digits a byte, and `decode_fixed` inverts it.
///
/// One harness per length and decoder: with a symbolic length Kani meets a
/// dangling pointer of a zero-length allocation it can't reason about
/// ("pointer to unallocated memory"), and all decoders in one harness ran the
/// solver out of memory at one byte.
fn to_hex_round_trips<const N: usize>() {
    let bytes: [u8; N] = kani::any();
    let prefixed = to_hex(&bytes);
    assert!(prefixed.len() == 2 + 2 * N);
    assert!(prefixed.starts_with("0x"));
    assert!(
        prefixed[2..]
            .bytes()
            .all(|digit| digit.is_ascii_digit() || (b'a'..=b'f').contains(&digit))
    );
    assert!(decode_fixed(&prefixed, N).as_deref() == Some(&bytes[..]));
}

/// H1: `decode_prefixed` inverts `to_hex` for every byte array of exactly `N`
/// bytes.
fn decode_prefixed_round_trips<const N: usize>() {
    let bytes: [u8; N] = kani::any();
    let decoded = ok_forgetting_error(decode_prefixed(&to_hex(&bytes), "v"));
    assert!(decoded.as_deref() == Some(&bytes[..]));
}

/// H1: `decode_optionally_prefixed` inverts `encode`, the unprefixed form,
/// for every byte array of exactly `N` bytes. (The prefixed form goes through
/// the same `decode_digits` as `decode_prefixed`.)
fn decode_optionally_prefixed_round_trips<const N: usize>() {
    let bytes: [u8; N] = kani::any();
    let decoded = ok_forgetting_error(decode_optionally_prefixed(&encode(&bytes), "v"));
    assert!(decoded.as_deref() == Some(&bytes[..]));
}

/// The value, or `None` with the error leaked rather than dropped: dropping an
/// `anyhow::Error` walks its backtrace's frames, a loop Kani can't bound.
fn ok_forgetting_error<T>(result: anyhow::Result<T>) -> Option<T> {
    match result {
        Ok(value) => Some(value),
        Err(error) => {
            std::mem::forget(error);
            None
        }
    }
}

/// The error messages, which format the symbolic input: a cost the solver
/// need not pay on a path the proof shows is never taken.
fn format_without_formatting(_args: std::fmt::Arguments<'_>) -> String {
    String::new()
}

fn format_err_without_formatting(_args: std::fmt::Arguments<'_>) -> anyhow::Error {
    anyhow::Error::msg("refused")
}

/// `anyhow` captures a backtrace when `RUST_BACKTRACE` asks for one, reading
/// an environment Kani leaves unbounded. Only the error path, not under
/// proof, builds one.
fn no_backtrace() -> std::backtrace::Backtrace {
    std::backtrace::Backtrace::disabled()
}

/// A harness for each check and length.
macro_rules! round_trip_harnesses {
    ($($name:ident: $check:ident, $length:literal;)*) => {$(
        #[kani::proof]
        #[kani::unwind(20)]
        #[kani::stub(core::arch::x86_64::__cpuid_count, cpuid_without_features)]
        #[kani::stub(std::backtrace::Backtrace::capture, no_backtrace)]
        #[kani::stub(std::fmt::format, format_without_formatting)]
        #[kani::stub(anyhow::__private::format_err, format_err_without_formatting)]
        fn $name() {
            $check::<$length>();
        }
    )*};
}

round_trip_harnesses! {
    to_hex_round_trips_0_bytes: to_hex_round_trips, 0;
    to_hex_round_trips_1_byte: to_hex_round_trips, 1;
    to_hex_round_trips_2_bytes: to_hex_round_trips, 2;
    to_hex_round_trips_4_bytes: to_hex_round_trips, 4;
    decode_prefixed_round_trips_0_bytes: decode_prefixed_round_trips, 0;
    decode_prefixed_round_trips_1_byte: decode_prefixed_round_trips, 1;
    decode_prefixed_round_trips_2_bytes: decode_prefixed_round_trips, 2;
    decode_optionally_prefixed_round_trips_0_bytes: decode_optionally_prefixed_round_trips, 0;
    decode_optionally_prefixed_round_trips_1_byte: decode_optionally_prefixed_round_trips, 1;
    decode_optionally_prefixed_round_trips_2_bytes: decode_optionally_prefixed_round_trips, 2;
}
