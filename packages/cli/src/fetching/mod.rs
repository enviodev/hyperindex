//! The fetch loop: what a chain fetches next and how far it has fetched
//! (`fetch_state`, `optimized_partitions`), which source each request goes to
//! (`source_manager`), and what a response changes. May import every layer
//! below it; none of them may import fetching. Must not read the environment.

#![allow(
    dead_code,
    reason = "being ported: the loop that uses these lands in the same pull request"
)]

pub(crate) mod fetch_state;
mod js;
pub(crate) mod optimized_partitions;
pub(crate) mod source_manager;
mod source_manager_js;
