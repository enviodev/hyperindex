//! Executable checks of what `process_end` relies on without a type to
//! enforce it. `finish_all` and `end_on` need a live napi `Env` (they borrow
//! JavaScript functions back and call `process.*`), so a Rust test can't run
//! them; what runs here is everything of theirs that doesn't.

use super::EndingSignal;

/// I15: a signal's exit code is 128 plus the number the kernel gives that
/// signal, and its name is the one Node listens under. Exhaustive over every
/// ending signal.
#[test]
fn signal_exit_codes_are_128_plus_the_signal_number() {
    // Compared without the `SIG` prefix: a quoted signal name anywhere but
    // `process_end.rs` is what `only_this_module_listens_for_the_process_ending`
    // reports.
    let observed: Vec<(Option<&str>, i32)> = EndingSignal::ALL
        .iter()
        .map(|signal| (signal.name().strip_prefix("SIG"), signal.exit_code()))
        .collect();
    assert_eq!(
        observed,
        vec![
            (Some("HUP"), 128 + libc::SIGHUP),
            (Some("INT"), 128 + libc::SIGINT),
            (Some("TERM"), 128 + libc::SIGTERM),
        ]
    );
}

/// I14, the part that runs without Node: `finish_all` combines its
/// finishers' results with `.map(call).fold(Ok(()), Result::and)`. This is
/// that expression verbatim over a model finisher that logs its call, so
/// what it shows is that the fold drives every `map` (calls each finisher
/// once, in order, even after one fails) and keeps the first error.
/// Exhaustive over every sequence of up to 5 finishers, each `Ok` or `Err`.
///
/// Not executed: `FINISHERS`' take (it holds `FunctionRef`s, which only an
/// `Env` makes) and `borrow_back`/`call` themselves. The take is
/// `Option::as_mut().map(mem::take)`, which leaves `Some(vec![])`, so a
/// finisher asked for during the run lands in the fresh list, isn't run by
/// this call, and `finish_on_process_end` sees `listening` and doesn't
/// subscribe twice; the `exit` that follows a signal runs it.
#[test]
fn every_finisher_runs_once_and_the_first_error_wins() {
    for len in 0..=5u32 {
        for outcomes in 0..(1u32 << len) {
            let fails = |index: u32| outcomes & (1 << index) != 0;
            let mut calls = Vec::new();
            let result: Result<(), u32> = (0..len)
                .map(|index| {
                    calls.push(index);
                    if fails(index) { Err(index) } else { Ok(()) }
                })
                .fold(Ok(()), Result::and);
            assert_eq!(
                (calls, result),
                (
                    (0..len).collect::<Vec<_>>(),
                    (0..len).find(|index| fails(*index)).map_or(Ok(()), Err)
                ),
                "{len} finishers, failing {outcomes:b}"
            );
        }
    }
}
