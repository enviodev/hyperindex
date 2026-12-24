//! The data-source clients: HyperSync for EVM, Fuel and SVM, and JSON-RPC for
//! EVM and SVM.
//! May import chain_buffer, address_store, the ecosystem modules (evm, fuel,
//! svm), clock and logger; none of those may import sources.

pub(crate) mod block_hash_pagination;
#[cfg(test)]
mod block_hashes_live_tests;
pub(crate) mod data_source;
pub(crate) mod evm_hypersync;
pub(crate) mod evm_rpc;
pub(crate) mod failure;
pub(crate) mod fuel_hypersync;
pub(crate) mod heights;
pub(crate) mod inflight;
pub(crate) mod json_rpc;
pub(crate) mod request_pacer;
pub(crate) mod request_stats;
pub(crate) mod simulate;
pub(crate) mod source;
pub(crate) mod svm_hypersync;
pub(crate) mod svm_page;
pub(crate) mod svm_rpc;
pub(crate) mod testing;
