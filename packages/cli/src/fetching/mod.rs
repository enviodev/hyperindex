//! Fetching: what a chain fetches next and how far it has fetched
//! (`fetch_state`, `optimized_partitions`), which source each request goes to
//! (`source_manager`), the cross-chain budget each tick hands out (`tick`),
//! and running a query and applying its answer (`query`, `chain`). Keeps no
//! state of its own: the engine owns every fetch state and lends it to plan,
//! execute and apply. May import every layer below it; none of them may
//! import fetching, and fetching may not import the engine, which drives it.
//! Must not read the environment.

pub(crate) mod chain;
pub(crate) mod chain_parts;
pub(crate) mod fetch_state;
pub(crate) mod optimized_partitions;
pub(crate) mod query;
pub(crate) mod source_manager;
pub(crate) mod source_manager_js;
pub(crate) mod tick;
