//! A source's height: polled, or pushed by a stream while one is connected.
//! `feed` decides which and answers waits, `stream` keeps a stream connected,
//! and `hypersync_sse` and `rpc_ws` are the streams. The source manager holds a
//! feed per source and waits on it directly.

pub(crate) mod feed;
pub(crate) mod hypersync_sse;
pub(crate) mod rpc_ws;
pub(crate) mod stream;
