//! What the fetch loop asks of a chain's source, whichever side implements
//! it: the addon's clients (`Source`), or a source written in JavaScript, which
//! tests and `simulate` use (`JsSource`).

use std::sync::Arc;

use futures_util::future::BoxFuture;

use super::heights::feed::HeightSource;
use super::source::{BlockHashesAnswer, ItemsAnswer, ItemsQuery, SourceFor};
use crate::address_store::AddressSet;

/// A source call that threw rather than answering: a bug in the source, which
/// stops the indexer.
pub(crate) type SourceBug = String;

pub(crate) trait DataSource: Send + Sync {
    fn name(&self) -> &str;
    fn source_for(&self) -> SourceFor;
    /// How often its height is polled while nothing pushes one.
    fn polling_interval(&self) -> u32;
    fn powered_by_hyper_sync(&self) -> bool;
    fn can_read_block_hashes(&self) -> bool;
    /// Local state may point at an orphaned chain: forget what was cached.
    fn on_reorg(&self);
    /// The indexer stopped: nothing more is asked of the source.
    fn stop(&self) {}
    fn get_items(
        &self,
        query: ItemsQuery,
        address_set: AddressSet,
    ) -> BoxFuture<'static, Result<ItemsAnswer, SourceBug>>;
    fn get_block_hashes(
        &self,
        block_numbers: Vec<u32>,
    ) -> BoxFuture<'static, Result<BlockHashesAnswer, SourceBug>>;
    /// What the source's height feed polls and streams from.
    fn height_source(&self) -> Arc<dyn HeightSource>;
}
