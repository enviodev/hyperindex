//! Integers crossing to and from JavaScript, whose numbers hold an integer
//! exactly only below 2^53 in magnitude.

const SAFE_INTEGER_BOUND: f64 = 9_007_199_254_740_992.0;

/// `number` as an integer, when JavaScript holds it exactly: no fraction and
/// below 2^53 in magnitude.
pub(crate) fn exact_integer(number: f64) -> Option<i64> {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "a whole number below 2^53 in magnitude fits an i64 exactly"
    )]
    let integer = number as i64;
    (number.fract() == 0.0 && number.abs() < SAFE_INTEGER_BOUND).then_some(integer)
}

/// A field mask JavaScript passes as a number of bit flags.
pub(crate) fn field_mask_from_js(mask: f64) -> anyhow::Result<u64> {
    exact_integer(mask)
        .and_then(|mask| u64::try_from(mask).ok())
        .ok_or_else(|| anyhow::anyhow!("field mask {mask} is not an integer from 0 to 2^53"))
}

/// A block number, slot, timestamp or count, as the i64 a napi call returns,
/// saturating at `i64::MAX`.
pub(crate) fn u64_to_js(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

/// A count of rows or items, as the u32 a napi call returns, saturating at
/// `u32::MAX`.
pub(crate) fn count_to_js(count: impl TryInto<u32>) -> u32 {
    count.try_into().unwrap_or(u32::MAX)
}

/// A chain id JavaScript hands back, as Rust keys chains by.
pub(crate) fn chain_id_from_js(chain_id: i64) -> napi::Result<u64> {
    u64::try_from(chain_id)
        .map_err(|_| napi::Error::from_reason(format!("Chain id {chain_id} is negative")))
}

/// A checkpoint id, which JavaScript holds as a bigint: ids outgrow the
/// integers a number holds exactly.
pub(crate) fn checkpoint_id_from_js(id: &napi::bindgen_prelude::BigInt) -> napi::Result<i64> {
    match id.get_i64() {
        (id, true) => Ok(id),
        (_, false) => Err(napi::Error::from_reason(
            "A checkpoint id is out of the 64-bit range",
        )),
    }
}

#[cfg(kani)]
#[path = "js_number_kani_proofs.rs"]
mod kani_proofs;
