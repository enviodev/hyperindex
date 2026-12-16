//! Final-wave invariants of waiting on Hasura in `envio dev`: the URL it
//! asks, and how long it waits before giving up.

use std::time::Duration;

use super::{BACKOFF_INCREMENT, HASURA_ENDPOINT, MAXIMUM_BACKOFF};

/// H1 (counterexample): the endpoint ends in `/` and the path is joined with
/// another, so the request goes to `//hasura/healthz`, while
/// `docker_env::is_hasura_reachable` asks `/hasura/healthz`. The format
/// string is the one in `fetch_hasura_healthz`.
#[test]
#[ignore = "counterexample: envio dev asks http://localhost:8080//hasura/healthz"]
fn health_url_path_has_one_slash() {
    let url = reqwest::Url::parse(&format!("{}/hasura/healthz?strict=true", HASURA_ENDPOINT))
        .expect("a valid URL");
    assert_eq!(url.path(), "/hasura/healthz");
}

/// H2: each attempt's timeout and the sleep after it grow by the increment
/// from the increment up to the maximum, the attempt at the maximum is the
/// last, and the whole wait before giving up is the sum of those delays:
/// 120 attempts and about two hours, not the two minutes the maximum names.
#[test]
fn backoff_ends_at_the_maximum_after_the_sum_of_its_delays() {
    let mut delay = BACKOFF_INCREMENT;
    let mut attempts = 0u32;
    let mut waited = Duration::ZERO;
    loop {
        attempts += 1;
        // An attempt that times out takes its whole delay.
        waited += delay;
        if delay >= MAXIMUM_BACKOFF {
            break;
        }
        waited += delay;
        delay += BACKOFF_INCREMENT;
    }
    assert_eq!(
        (attempts, delay, waited),
        (120, MAXIMUM_BACKOFF, Duration::from_secs(2 * 7260 - 120))
    );
}
