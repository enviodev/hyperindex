//! Kani proofs of `fetch_state`'s helpers. How to run: see
//! `js_number_kani_proofs.rs`.

use super::merge_sorted_unique;

/// X8's base for strictly increasing lists of exactly `L` and `R` arbitrary
/// i64s: `merge_sorted_unique` is strictly increasing and holds exactly the
/// values of either side.
///
/// One harness per pair of lengths: a length the solver sees as symbolic
/// (even a loop counter it merged paths over) makes every `Vec` symbolic in
/// size, which ran it out of memory at three elements a side.
fn check_lengths<const L: usize, const R: usize>() {
    let left: [i64; L] = kani::any();
    let right: [i64; R] = kani::any();
    kani::assume(left.windows(2).all(|pair| pair[0] < pair[1]));
    kani::assume(right.windows(2).all(|pair| pair[0] < pair[1]));
    let merged = merge_sorted_unique(&left, &right);
    assert!(merged.windows(2).all(|pair| pair[0] < pair[1]));
    assert!(
        merged
            .iter()
            .all(|value| left.contains(value) || right.contains(value))
    );
    assert!(
        left.iter()
            .chain(&right)
            .all(|value| merged.contains(value))
    );
}

/// A harness for each pair of lengths up to 3.
macro_rules! sorted_union_harnesses {
    ($($name:ident: $left:literal, $right:literal;)*) => {$(
        #[kani::proof]
        #[kani::unwind(8)]
        fn $name() {
            check_lengths::<$left, $right>();
        }
    )*};
}

sorted_union_harnesses! {
    merge_sorted_unique_is_the_sorted_union_0_0: 0, 0;
    merge_sorted_unique_is_the_sorted_union_0_1: 0, 1;
    merge_sorted_unique_is_the_sorted_union_0_2: 0, 2;
    merge_sorted_unique_is_the_sorted_union_0_3: 0, 3;
    merge_sorted_unique_is_the_sorted_union_1_0: 1, 0;
    merge_sorted_unique_is_the_sorted_union_1_1: 1, 1;
    merge_sorted_unique_is_the_sorted_union_1_2: 1, 2;
    merge_sorted_unique_is_the_sorted_union_1_3: 1, 3;
    merge_sorted_unique_is_the_sorted_union_2_0: 2, 0;
    merge_sorted_unique_is_the_sorted_union_2_1: 2, 1;
    merge_sorted_unique_is_the_sorted_union_2_2: 2, 2;
    merge_sorted_unique_is_the_sorted_union_2_3: 2, 3;
    merge_sorted_unique_is_the_sorted_union_3_0: 3, 0;
    merge_sorted_unique_is_the_sorted_union_3_1: 3, 1;
    merge_sorted_unique_is_the_sorted_union_3_2: 3, 2;
    merge_sorted_unique_is_the_sorted_union_3_3: 3, 3;
}
