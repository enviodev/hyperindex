//! What a chain fetches next, and how far it has fetched: the partitions of its
//! address index, their in-flight queries, and the frontier they hold. Pure and
//! synchronous: sources answer the queries it plans, and the chain applies the
//! responses here. Must not read the environment.

pub(crate) mod fetch_state;
mod js;
pub(crate) mod optimized_partitions;
