//! The fetch loop: what a chain fetches next and how far it has fetched
//! (`fetch_state`, `optimized_partitions`), which source each request goes to
//! (`source_manager`), what a response changes (`chain`), and the cross-chain
//! budget each tick hands out (`fetcher`). May import every layer below it;
//! none of them may import fetching, and fetching may not import processing,
//! which drives it. Must not read the environment.

pub(crate) mod chain;
pub(crate) mod fetch_state;
pub(crate) mod fetch_state_js;
pub(crate) mod fetcher;
pub(crate) mod latest_start_block;
pub(crate) mod optimized_partitions;
pub(crate) mod source_manager;
pub(crate) mod source_manager_js;
