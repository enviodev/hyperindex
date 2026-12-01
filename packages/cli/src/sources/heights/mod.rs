//! A source's height: polled, or pushed by a stream while one is connected.
//! `feed` decides which and answers waits, `stream` keeps a stream connected,
//! and `hypersync_sse` and `rpc_ws` are the streams. `js` is the napi surface.

pub(crate) mod feed;
pub(crate) mod hypersync_sse;
pub(crate) mod js;
pub(crate) mod rpc_ws;
pub(crate) mod stream;
