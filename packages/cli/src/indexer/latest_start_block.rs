//! Resolves a chain's `start_block: latest` to the chain's head, the one time
//! a chain's row is written: when storage is built, or when an
//! `envio start --chain` adds the chain. Every later resume reads
//! `envio_chains.start_block` back verbatim, so a resolved `latest` stays fixed
//! across downtime, and any gap gets backfilled rather than skipped. `-r`
//! wipes the storage and resolves again, as any fresh deploy does.

use std::collections::HashMap;
use std::sync::Arc;

use napi_derive::napi;
use serde_json::json;
use tokio::sync::oneshot;

use super::config::Chain;
use super::startup::Heads;
use crate::address_store::AddressStore;
use crate::chain_buffer::{ChainBuffer, ChainBufferConfig, Ecosystem};
use crate::clock::Clock;
use crate::fetching::source_manager::{SourceManager, Timing};
use crate::logger::{BoundLogger, Level};
use crate::sources::data_source::DataSource;
use crate::sources::source::{ChainSourcesConfig, SourceFor, make_chain_sources};

/// How long to keep asking a chain that won't answer.
#[napi(string_enum)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum HeadRetry {
    /// The indexer. A chain it can't reach is the operator's to fix, and the
    /// process staying up is what gives them the chance to: the same thing it
    /// does for a chain that goes unreachable while it runs.
    UntilItAnswers,
    /// `envio local db-migrate up/setup`. A one-shot command has nobody
    /// waiting to watch it recover, so every source gets one attempt and then
    /// it reports what each of them said.
    Once,
}

/// The condition `SourceManager::new` rejects on the retrying path. Sharing
/// its wording keeps one misconfiguration from having two explanations, and
/// "no source answered" would be untrue here, since none was asked.
const NO_HISTORICAL_SOURCE: &str =
    "Invalid configuration, no data-source for historical sync provided";

/// The heads of the chains whose sources it was given. A chain's Rust sources
/// are made only when its head is asked for: a resume reads none, and the
/// config may lack what they need, such as an API token.
pub(crate) struct SourceHeads {
    pub sources_configs_by_chain: HashMap<i64, ChainSourcesConfig>,
    /// A test's scripted sources, in place of config.yaml's.
    pub scripted_sources_by_chain: HashMap<i64, Vec<Arc<dyn DataSource>>>,
    pub ecosystem: Ecosystem,
    pub should_checksum: bool,
    pub retry: HeadRetry,
    pub logger: BoundLogger,
    pub timing: Timing,
    pub clock: Arc<dyn Clock>,
}

impl SourceHeads {
    fn sources(
        &self,
        chain_id: i64,
        logger: &BoundLogger,
    ) -> Result<Vec<Arc<dyn DataSource>>, String> {
        let mut sources = self
            .scripted_sources_by_chain
            .get(&chain_id)
            .cloned()
            .unwrap_or_default();
        if let Some(config) = self.sources_configs_by_chain.get(&chain_id) {
            let to_message = |error: napi::Error| error.reason.clone();
            let address_store =
                AddressStore::with_ecosystem(self.ecosystem, vec![]).map_err(to_message)?;
            let buffer = ChainBuffer::make(
                ChainBufferConfig::without_handlers(self.ecosystem, self.should_checksum),
                &address_store,
            )
            .map_err(to_message)?;
            sources.extend(
                make_chain_sources(config.clone(), &buffer, logger, &self.clock)
                    .map_err(|error| format!("{error:#}"))?
                    .into_iter()
                    .map(|source| Arc::new(source) as Arc<dyn DataSource>),
            );
        }
        Ok(sources)
    }
}

impl Heads for SourceHeads {
    async fn head(&self, chain: &Chain) -> Result<i64, String> {
        let chain_id = chain.id;
        let logger = self.logger.with_fields(&json!({ "chainId": chain_id }));
        let sources = self.sources(chain_id, &logger)?;
        let head = match self.retry {
            HeadRetry::Once => read_head_once(chain_id, sources, &self.clock).await?,
            // Waiting for a height above 0 is the same question as "what is
            // the head", and it comes with the runtime's own answer to a
            // source that won't say: retry with backoff, a bound on how long
            // any one request is waited for, and failover to `for: fallback`
            // sources once the primary has been quiet for a stall window. It
            // never gives up.
            HeadRetry::UntilItAnswers => {
                SourceManager::new(sources, logger.clone(), self.timing, self.clock.clone())?
                    .wait_for_new_block(0, false, false)
                    .await
            }
        };
        let head = i64::try_from(head).map_err(|_| {
            format!("Chain {chain_id}: the head the chain reported, {head}, is not a block number.")
        })?;
        if let Some(end_block) = chain.end_block.filter(|&end_block| head > end_block) {
            return Err(format!(
                "Chain {chain_id}: the \"latest\" start block resolved to {head}, which is past \
                 the configured end_block ({end_block}). There is nothing to index - remove \
                 end_block, raise it above the chain's current head, or pin start_block to a \
                 fixed value instead of \"latest\"."
            ));
        }
        logger.log(
            Level::INFO,
            &format!("Resolved the \"latest\" start block for chain {chain_id} to block {head}."),
            &json!({ "startBlock": head }),
        );
        Ok(head)
    }
}

/// One attempt per source that can serve historical sync, sync sources before
/// fallbacks: the order a backfill would use. Trying the next source is not a
/// retry, it's the failover the config asked for, but no source is asked
/// twice. A realtime-only source is left out: it isn't what this chain reads
/// its history from.
async fn read_head_once(
    chain_id: i64,
    sources: Vec<Arc<dyn DataSource>>,
    clock: &Arc<dyn Clock>,
) -> Result<u64, String> {
    let candidates: Vec<_> = [SourceFor::Sync, SourceFor::Fallback]
        .into_iter()
        .flat_map(|source_for| {
            sources
                .iter()
                .filter(move |source| source.source_for() == source_for)
        })
        .collect();
    if candidates.is_empty() {
        return Err(NO_HISTORICAL_SOURCE.to_string());
    }
    let mut failures = String::new();
    for source in candidates {
        let (answer, answered) = oneshot::channel();
        source.height_source().request_height(
            clock,
            Box::new(move |outcome| {
                let _ = answer.send(outcome);
            }),
        );
        let failure = match answered.await {
            Ok(Ok(outcome)) => match outcome.result {
                Ok(height) => return Ok(height),
                Err(failure) => failure.message(),
            },
            Ok(Err(thrown)) => thrown,
            Err(_) => "unknown error".to_string(),
        };
        failures.push_str(&format!("\n  {}: {failure}", source.name()));
    }
    Err(format!(
        "Chain {chain_id}: couldn't resolve the \"latest\" start block - no source answered a \
         height request.{failures}"
    ))
}

#[cfg(test)]
#[path = "latest_start_block_final_invariant_tests.rs"]
mod final_invariant_tests;
