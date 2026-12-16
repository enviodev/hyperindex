//! Kani proofs of the block-number conversions `fetching::chain` relies on.
//! How to run: see `js_number_kani_proofs.rs`.

use super::{MAX_STORED_BLOCK, block_u32};

/// `block_u32` for every i64: negatives become 0, values past `u32::MAX`
/// saturate, and everything between is kept.
#[kani::proof]
fn block_u32_clamps_every_i64() {
    let block: i64 = kani::any();
    let converted = i64::from(block_u32(block));
    let expected = block.clamp(0, i64::from(u32::MAX));
    assert!(converted == expected);
}

/// X7 for every i64 height: one `stored_height` accepts (`known_height <=
/// MAX_STORED_BLOCK`, its whole guard) bounds every block from 0 up to it,
/// and each such block converts to `i32` (`drain_registered_addresses`) and to
/// `u32` (`last_known_valid_block`, `block_u32`) without saturating.
///
/// `stored_height` itself is a method of a `ChainFetch`, whose construction
/// (arrow buffers, a source manager, hash maps seeded from the OS) Kani can't
/// model in reasonable time, so the harness states its guard rather than
/// calling it; the guard is the function's only branch.
#[kani::proof]
fn every_block_below_an_accepted_height_converts_exactly() {
    let known_height: i64 = kani::any();
    let block: i64 = kani::any();
    kani::assume(known_height <= MAX_STORED_BLOCK);
    kani::assume(0 <= block && block <= known_height);
    assert!(i32::try_from(block).is_ok_and(|narrow| i64::from(narrow) == block));
    assert!(u32::try_from(block).is_ok_and(|narrow| i64::from(narrow) == block));
    assert!(i64::from(block_u32(block)) == block);
}
