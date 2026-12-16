//! K1, the request ids `Host::ask` hands out. How to run: see
//! `js_number_kani_proofs.rs`.
//!
//! `ask` takes `id = next_request` and then sets `next_request =
//! next_request.wrapping_add(1)`, inline under the lock, so the counter can't
//! be called on its own: a `Host` needs a JavaScript thread. These harnesses
//! prove the counter's arithmetic on the same expression; the remaining link,
//! that `ask` is the only writer of `next_request` and it starts at 0
//! (`Pending::default`), is read off `host.rs`.

/// The id the n-th ask (from 0) receives, by running `ask`'s update n times.
fn id_after_asks(start: u32, asks: u32) -> u32 {
    let mut next_request = start;
    for _ in 0..asks {
        next_request = next_request.wrapping_add(1);
    }
    next_request
}

/// The most asks the unrolled update is run for.
const MAX_STEPS: u32 = 8;

/// The closed form of `ask`'s counter agrees with the update it runs, for
/// every start and up to `MAX_STEPS` asks.
#[kani::proof]
#[kani::unwind(10)]
fn the_counter_after_n_asks_is_start_plus_n_mod_2_pow_32() {
    let start: u32 = kani::any();
    let asks: u32 = kani::any();
    kani::assume(asks <= MAX_STEPS);
    assert!(id_after_asks(start, asks) == start.wrapping_add(asks));
}

/// The induction step behind the closed form, for every counter value and
/// every ask count: one more ask adds one, mod 2^32. With the base case
/// (`id_after_asks(start, 0) == start`), the id of ask n is
/// `start + n mod 2^32` for every n.
#[kani::proof]
fn one_more_ask_adds_one_mod_2_pow_32() {
    let start: u32 = kani::any();
    let asks: u64 = kani::any();
    #[expect(clippy::cast_possible_truncation, reason = "mod 2^32 is the point")]
    let (before, after) = (
        start.wrapping_add(asks as u32),
        start.wrapping_add(asks.wrapping_add(1) as u32),
    );
    assert!(before.wrapping_add(1) == after);
}

/// K1: for every start and every two asks i < j (as u64 counts), their ids
/// coincide only when j - i is a nonzero multiple of 2^32, so at least 2^32
/// asks came between: with fewer than 2^32 asks while one waits, no two
/// waiting requests share an id.
#[kani::proof]
fn two_waiting_ids_coincide_only_after_2_pow_32_asks() {
    let start: u32 = kani::any();
    let earlier: u64 = kani::any();
    let later: u64 = kani::any();
    kani::assume(earlier < later);
    #[expect(clippy::cast_possible_truncation, reason = "mod 2^32 is the point")]
    let (earlier_id, later_id) = (
        start.wrapping_add(earlier as u32),
        start.wrapping_add(later as u32),
    );
    if earlier_id == later_id {
        assert!((later - earlier).is_multiple_of(1 << 32));
        assert!(later - earlier >= 1 << 32);
    }
}
