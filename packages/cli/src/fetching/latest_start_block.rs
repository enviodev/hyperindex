//! Resolves a chain's `start_block: latest` to the chain's head, once, right
//! before the indexer's first-ever persisted state is written (see
//! `Persistence.prepare`). Never runs on a normal resume (crash recovery, a
//! plain restarted process): `envio_chains.start_block` is written once and
//! read back verbatim from then on, so a resolved "latest" stays fixed across
//! downtime instead of jumping to a new head, and any gap gets backfilled
//! rather than skipped. The CLI's `-r` (`--restart`) flag is the exception: it
//! wipes the DB and runs this again, the same as any other fresh deploy.

use std::sync::Arc;

use napi_derive::napi;
use serde_json::json;
use tokio::sync::oneshot;

use super::source_manager::{SourceManager, Timing};
use crate::clock::Clock;
use crate::logger::{BoundLogger, Level};
use crate::sources::data_source::DataSource;
use crate::sources::source::SourceFor;

/// How long to keep asking a chain that won't answer.
#[napi(string_enum)]
#[derive(Clone, Copy, PartialEq, Eq)]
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

/// The chain's head as `sources` report it, checked against `end_block`.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn resolve(
    chain_id: &str,
    end_block: Option<u64>,
    sources: Vec<Arc<dyn DataSource>>,
    retry: HeadRetry,
    logger: BoundLogger,
    timing: Timing,
    clock: Arc<dyn Clock>,
) -> Result<u64, String> {
    let head = match retry {
        HeadRetry::Once => read_head_once(chain_id, sources, &clock).await?,
        // Waiting for a height above 0 is the same question as "what is the
        // head", and it comes with the runtime's own answer to a source that
        // won't say: retry with backoff, a bound on how long any one request
        // is waited for, and failover to `for: fallback` sources once the
        // primary has been quiet for a stall window. It never gives up.
        HeadRetry::UntilItAnswers => {
            SourceManager::new(sources, logger.clone(), false, timing, clock)?
                .wait_for_new_block(0, false, false)
                .await
        }
    };
    if let Some(end_block) = end_block.filter(|&end_block| head > end_block) {
        return Err(format!(
            "Chain {chain_id}: the \"latest\" start block resolved to {head}, which is past the \
             configured end_block ({end_block}). There is nothing to index - remove end_block, \
             raise it above the chain's current head, or pin start_block to a fixed value \
             instead of \"latest\"."
        ));
    }
    logger.log(
        Level::INFO,
        &format!("Resolved the \"latest\" start block for chain {chain_id} to block {head}."),
        &json!({ "startBlock": head }),
    );
    Ok(head)
}

/// One attempt per source that can serve historical sync, sync sources before
/// fallbacks: the order a backfill would use. Trying the next source is not a
/// retry, it's the failover the config asked for, but no source is asked
/// twice. A realtime-only source is left out: it isn't what this chain reads
/// its history from.
async fn read_head_once(
    chain_id: &str,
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
