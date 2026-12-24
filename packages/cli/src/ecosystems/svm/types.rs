use anyhow::{Context, Result};
use napi::bindgen_prelude::BigInt;

pub(crate) fn bigint_u64(v: u64) -> BigInt {
    BigInt {
        sign_bit: false,
        words: vec![v],
    }
}

pub(crate) fn required<T>(value: Option<T>, field: &str) -> Result<T> {
    value.with_context(|| format!("{field} missing from the response"))
}

/// The data prefix a config instruction claims. Empty claims every instruction
/// of the program.
pub(crate) fn discriminator_bytes(discriminator: Option<&str>) -> Result<Vec<u8>> {
    match discriminator {
        Some(hex) if !hex.is_empty() => crate::hex::decode_optionally_prefixed(hex, "hex string")
            .context("decode discriminator hex"),
        _ => Ok(Vec::new()),
    }
}
