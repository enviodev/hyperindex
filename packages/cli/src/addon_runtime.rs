//! The tokio runtime the addon's I/O runs on.

use tokio::runtime::Handle;

/// The runtime the caller is in, else the addon's, which is where a call from
/// JavaScript lands.
///
/// napi lends its runtime under a lock that every JavaScript thread takes to
/// write as it loads the addon. Whatever runs under a second lending waits for
/// that thread, which waits for the first: so only this asks napi, and nothing
/// runs under the lock.
pub(crate) fn handle() -> Handle {
    Handle::try_current()
        .unwrap_or_else(|_| napi::bindgen_prelude::within_runtime_if_available(Handle::current))
}
