//! Kani proof that `sort_for_batch` returns a permutation (X6). How to run:
//! see `js_number_kani_proofs.rs`.
//!
//! `has_full_batch` reads the chain's buffer, whose construction Kani can't
//! afford; it is stubbed with "the ready range reaches past progress", a
//! function of the input like the real one, so the sort's keys stay a function
//! of each chain. The buffer reference is then never read.

use std::mem::MaybeUninit;

use super::{ChainOrderInput, sort_for_batch};
use crate::chain_buffer::ChainBuffer;

fn full_when_ready_past_progress(chain: &ChainOrderInput, _target_items: u32) -> bool {
    chain.buffer_block_number > chain.progress_block_number
}

/// X6 for every list of exactly `N` chains with any progress percentage (NaN
/// and infinities included) and either fullness: the result holds each index
/// of the input once, and when no percentage is NaN, full chains come first
/// and percentages ascend within each group.
fn sorted_permutation<const N: usize>() {
    let never_read = MaybeUninit::<ChainBuffer>::uninit();
    // SAFETY: the stub replaces the buffer's only reader, so the reference
    // is never dereferenced.
    let buffer = unsafe { &*never_read.as_ptr() };
    let fullness: [bool; N] = kani::any();
    let progress: [f64; N] = kani::any();
    let chains: Vec<ChainOrderInput> = (0..N)
        .map(|index| ChainOrderInput {
            buffer,
            buffer_block_number: i64::from(fullness[index]),
            progress_percentage: progress[index],
            progress_block_number: 0,
        })
        .collect();
    let order = sort_for_batch(&chains, 1);
    assert!(order.len() == N);
    for index in 0..N {
        assert!(order.iter().filter(|&&position| position == index).count() == 1);
    }
    if progress.iter().all(|percentage| !percentage.is_nan()) {
        for pair in order.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            // Through `u8`: Kani 0.68 evaluates `>=` between two symbolic
            // bools wrongly (`false >= false` fails), while `Ord::cmp`, which
            // the code under proof uses, is right.
            let (a_full, b_full) = (u8::from(fullness[a]), u8::from(fullness[b]));
            assert!(a_full >= b_full);
            assert!(a_full != b_full || progress[a] <= progress[b]);
        }
    }
}

/// A harness for each chain count. One per count: a symbolic count makes
/// every buffer symbolic in size, which the solver can't afford.
macro_rules! sorted_permutation_harnesses {
    ($($name:ident: $chains:literal;)*) => {$(
        #[kani::proof]
        #[kani::unwind(6)]
        #[kani::stub(super::has_full_batch, full_when_ready_past_progress)]
        fn $name() {
            sorted_permutation::<$chains>();
        }
    )*};
}

sorted_permutation_harnesses! {
    sort_for_batch_is_a_sorted_permutation_of_0_chains: 0;
    sort_for_batch_is_a_sorted_permutation_of_1_chain: 1;
    sort_for_batch_is_a_sorted_permutation_of_2_chains: 2;
    sort_for_batch_is_a_sorted_permutation_of_3_chains: 3;
    sort_for_batch_is_a_sorted_permutation_of_4_chains: 4;
}
