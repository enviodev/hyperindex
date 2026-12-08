//! Reads the raw logs one log selection matches over a block range, or in one
//! block named by its hash. Matching them to registrations is the caller's next
//! step: everything here stays in the provider's own terms, `blockHash`
//! included.

use std::borrow::Cow;

use serde_json::{json, Value};

use super::classify::is_result_cap_message;
use super::client::{JsonRpcClient, RpcError};
use super::RawLog;
use crate::chain_buffer::selection::evm::{
    AddressFreeOrigin, BuiltLogSelection, Emitters, SelectionByAddress,
};
use crate::logger::{BoundLogger, Level};

/// What one `eth_getLogs` asked for and the logs it got. A load-balanced
/// provider serves each request from its own node, so the head checks judge
/// every answer on its own: one request's logs say nothing of a block's logs
/// another request left out.
pub(super) struct LogsAnswer<'a> {
    pub(super) selection: Cow<'a, BuiltLogSelection>,
    pub(super) logs: Vec<RawLog>,
}

pub(super) fn answered_logs(answers: Vec<LogsAnswer<'_>>) -> Vec<RawLog> {
    answers.into_iter().flat_map(|answer| answer.logs).collect()
}

/// The blocks one `eth_getLogs` asks about.
#[derive(Clone, Copy, Debug)]
pub(super) enum LogBlocks<'a> {
    Range {
        from_block: u64,
        to_block: u64,
    },
    /// One block by its hash (EIP-234). A node that doesn't have that block
    /// answers with an error rather than with no logs, which is the point of
    /// asking this way.
    Hash {
        block_number: u64,
        hash: &'a str,
    },
    /// One block asked again by its number, for a provider that refuses
    /// reads by hash.
    RecheckByNumber {
        block_number: u64,
    },
}

impl LogBlocks<'_> {
    fn bounds(&self) -> (u64, u64) {
        match *self {
            LogBlocks::Range {
                from_block,
                to_block,
            } => (from_block, to_block),
            LogBlocks::Hash { block_number, .. } | LogBlocks::RecheckByNumber { block_number } => {
                (block_number, block_number)
            }
        }
    }

    /// What the read is reported as, so the source's request metrics count a
    /// head block asked again apart from the range reads.
    fn stat_method(&self) -> &'static str {
        match self {
            LogBlocks::Range { .. } => "eth_getLogs",
            LogBlocks::Hash { .. } | LogBlocks::RecheckByNumber { .. } => {
                "eth_getLogs (head block recheck)"
            }
        }
    }
}

/// The `eth_getLogs` filter: `null` matches any value at a topic position,
/// trailing match-any positions are trimmed, and no addresses means any
/// emitter. An all-match-any filter carries neither key, which is the
/// unfiltered read of a whole block.
fn log_filter(blocks: LogBlocks, topics: &[Vec<String>], addresses: &[String]) -> Value {
    let mut topics: Vec<Option<&Vec<String>>> = topics
        .iter()
        .map(|values| (!values.is_empty()).then_some(values))
        .collect();
    while matches!(topics.last(), Some(None)) {
        topics.pop();
    }
    let mut filter = match blocks {
        LogBlocks::Range { .. } | LogBlocks::RecheckByNumber { .. } => {
            let (from_block, to_block) = blocks.bounds();
            json!({
                "fromBlock": format!("0x{from_block:x}"),
                "toBlock": format!("0x{to_block:x}"),
            })
        }
        LogBlocks::Hash { hash, .. } => json!({
            "blockHash": hash,
        }),
    };
    if !topics.is_empty() {
        filter["topics"] = json!(topics);
    }
    if !addresses.is_empty() {
        filter["address"] = json!(addresses);
    }
    filter
}

/// Whether a request failed for the size of what it asked for, which the same
/// logs asked for another way can avoid. Throttling and an unreachable
/// provider aren't: more requests would only make them worse.
pub(super) fn is_answer_too_large(error: &RpcError) -> bool {
    match error {
        RpcError::JsonRpc { message, .. } => is_result_cap_message(message),
        RpcError::Timeout(_) | RpcError::MalformedResponse(_) => true,
        RpcError::RateLimited { .. } | RpcError::Other(_) => false,
    }
}

/// Every request is awaited even once one has failed, so each is made and
/// billed; the first failure then decides.
async fn request_all<'a>(
    client: &JsonRpcClient,
    blocks: LogBlocks<'_>,
    selections: Vec<Cow<'a, BuiltLogSelection>>,
) -> Result<Vec<LogsAnswer<'a>>, RpcError> {
    let results = futures_util::future::join_all(
        selections
            .iter()
            .map(|selection| request(client, blocks, selection)),
    )
    .await;
    selections
        .into_iter()
        .zip(results)
        .map(|(selection, logs)| {
            Ok(LogsAnswer {
                selection,
                logs: logs?,
            })
        })
        .collect()
}

async fn request(
    client: &JsonRpcClient,
    blocks: LogBlocks<'_>,
    selection: &BuiltLogSelection,
) -> Result<Vec<RawLog>, RpcError> {
    client
        .request_recorded_as(
            blocks.stat_method(),
            "eth_getLogs",
            json!([log_filter(blocks, &selection.topics, selection.addresses())]),
        )
        .await
}

/// Reads `blocks` with a filter already merged from several selections. The
/// answer covers each of their own filters as a superset; matching keeps each
/// contract's logs to itself, and the page's head checks judge the answer as
/// the one request it is.
pub(super) async fn request_range_logs(
    client: &JsonRpcClient,
    blocks: LogBlocks<'_>,
    filter: &BuiltLogSelection,
) -> Result<Vec<RawLog>, RpcError> {
    request(client, blocks, filter).await
}

/// Reads every log of `blocks` unfiltered, for a head block whose logs several
/// answers must be checked against at once. Matching routes them, once, to
/// whichever registration they are for.
pub(super) async fn request_block_logs(
    client: &JsonRpcClient,
    blocks: LogBlocks<'_>,
) -> Result<Vec<RawLog>, RpcError> {
    client
        .request_recorded_as(
            blocks.stat_method(),
            "eth_getLogs",
            json!([log_filter(blocks, &[], &[])]),
        )
        .await
}

/// Reads `selection` over `blocks`. When one block is too large for the
/// provider, a selection that can be asked in smaller requests is read again
/// that way: an address-free one holding client-filtered registrations the
/// way `by_address` rebuilds it, a folded one as its parts. A wider range goes
/// back to the caller, whose retry shrinks it first. Nothing is remembered:
/// the next range is asked the same way again.
pub(super) async fn request_selection_logs<'a>(
    client: &JsonRpcClient,
    logger: &BoundLogger,
    blocks: LogBlocks<'_>,
    selection: &'a BuiltLogSelection,
    by_address: impl FnOnce(&AddressFreeOrigin) -> anyhow::Result<SelectionByAddress>,
) -> Result<Vec<LogsAnswer<'a>>, RpcError> {
    let error = match request(client, blocks, selection).await {
        Ok(logs) => {
            return Ok(vec![LogsAnswer {
                selection: Cow::Borrowed(selection),
                logs,
            }])
        }
        Err(error) => error,
    };
    let (from_block, to_block) = blocks.bounds();
    if from_block != to_block || !is_answer_too_large(&error) {
        return Err(error);
    }
    let origin = match &selection.emitters {
        Emitters::Any(origin) if !origin.client_filtered_registrations.is_empty() => origin,
        Emitters::Folded { parts, .. } => {
            let answers =
                request_all(client, blocks, parts.iter().map(Cow::Borrowed).collect()).await?;
            logger.log(
                Level::TRACE,
                "The RPC provider couldn't answer the contracts' logs in one query, so the block was read again one query per contract.",
                &json!({
                    "blockNumber": from_block,
                    "requests": parts.len(),
                    "reason": error.to_string(),
                }),
            );
            return Ok(answers);
        }
        Emitters::Any(_) | Emitters::Listed(_) => return Err(error),
    };
    let SelectionByAddress {
        contract_names,
        address_free,
        by_address,
    } = by_address(origin).map_err(RpcError::Other)?;
    let requests = address_free.len() + by_address.len();
    // The topic-only part first: when it is what's too large, no address
    // request is spent on a read that fails anyway.
    let mut answers = request_all(
        client,
        blocks,
        address_free.into_iter().map(Cow::Owned).collect(),
    )
    .await?;
    answers.extend(
        request_all(
            client,
            blocks,
            by_address.into_iter().map(Cow::Owned).collect(),
        )
        .await?,
    );
    logger.log(
        Level::TRACE,
        "The RPC provider couldn't answer an address-free query, so its range was read again by the contracts' registered addresses.",
        &json!({
            "fromBlock": from_block,
            "toBlock": to_block,
            "contractNames": contract_names,
            "requests": requests,
            "reason": error.to_string(),
        }),
    );
    Ok(answers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_trims_trailing_match_any_topics_and_omits_absent_addresses() {
        let topics = vec![vec!["0xaa".to_string()], vec![], vec![], vec![]];
        assert_eq!(
            (
                log_filter(
                    LogBlocks::Range {
                        from_block: 16,
                        to_block: 17
                    },
                    &topics,
                    &[]
                ),
                log_filter(
                    LogBlocks::Range {
                        from_block: 16,
                        to_block: 16
                    },
                    &topics,
                    &["0x01".to_string()]
                ),
                log_filter(
                    LogBlocks::Hash {
                        block_number: 16,
                        hash: "0xbb"
                    },
                    &topics,
                    &["0x01".to_string()]
                ),
                // An unfiltered block read carries neither key.
                log_filter(
                    LogBlocks::Hash {
                        block_number: 16,
                        hash: "0xbb"
                    },
                    &[],
                    &[]
                ),
            ),
            (
                json!({"fromBlock": "0x10", "toBlock": "0x11", "topics": [["0xaa"]]}),
                json!({
                    "fromBlock": "0x10",
                    "toBlock": "0x10",
                    "topics": [["0xaa"]],
                    "address": ["0x01"],
                }),
                json!({
                    "blockHash": "0xbb",
                    "topics": [["0xaa"]],
                    "address": ["0x01"],
                }),
                json!({"blockHash": "0xbb"}),
            )
        );
    }

    #[test]
    fn only_answers_too_large_to_get_call_for_addresses() {
        let errors = [
            RpcError::JsonRpc {
                code: -32005,
                message: "query returned more than 10000 results".to_string(),
            },
            RpcError::RateLimited {
                code: Some(-32005),
                message: "project ID request rate exceeded".to_string(),
                retry_after_millis: None,
            },
            RpcError::Timeout(anyhow::anyhow!("eth_getLogs took longer than 20000ms")),
            RpcError::MalformedResponse(anyhow::anyhow!("parse eth_getLogs result")),
            RpcError::Other(anyhow::anyhow!("send eth_getLogs request")),
        ];
        assert_eq!(
            errors.each_ref().map(is_answer_too_large),
            [true, false, true, true, false]
        );
    }
}
