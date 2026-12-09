//! Test doubles for the data sources: the mock source JS drives, local
//! HyperSync and JSON-RPC servers, the HTTP framing the crate's mock servers
//! share, and a chain's sources built against them.
//! Must not be imported by chain_buffer, address_store, evm, fuel or svm.

#[cfg(test)]
pub(crate) mod chain_sources;
pub(crate) mod mock_http;
pub(crate) mod mock_hypersync_server;
#[cfg(test)]
pub(crate) mod mock_rpc_server;
pub(crate) mod mock_source;
