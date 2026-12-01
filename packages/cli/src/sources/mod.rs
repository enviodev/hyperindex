//! The data-source clients: HyperSync for EVM, Fuel and SVM, and EVM JSON-RPC.
//! May import chain_buffer, address_store, the ecosystem modules (evm, fuel,
//! svm), clock and logger; none of those may import sources.

pub(crate) mod block_hash_pagination;
pub(crate) mod evm_hypersync;
pub(crate) mod evm_rpc;
pub(crate) mod failure;
pub(crate) mod fuel_hypersync;
pub(crate) mod request_stats;
pub(crate) mod source;
pub(crate) mod svm_hypersync;
pub(crate) mod testing;

/// How many blocks behind the chain's height a range still counts as at the
/// head, whatever the chain's block time: there a chain fetches block by block,
/// so the number of requests is what costs. The planner switches a chain to
/// head fetching within it, and the RPC source folds a page's contracts into
/// one request within it.
pub(crate) const HEAD_FETCHING_DISTANCE: u64 = 200;
