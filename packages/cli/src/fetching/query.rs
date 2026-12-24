//! A chain's queries and new-block waits, run against its sources, and what
//! their answers change of the fetch state the engine lends. Keeps no state:
//! the engine says what is stale, and reacts to what was applied.

use serde_json::json;

use super::chain::{Chain, FetchCounters, items_query};
use super::fetch_state::{FetchState, Query};
use super::source_manager::{BlockRangeFetchResponse, Fatal};
use crate::js_number::u64_to_js;
use crate::logger::Level;

/// Waits for a block above `known_height`. `None` when a later wait took it
/// over (`fetch_epoch` is the wait's).
pub(crate) async fn wait_for_new_block(
    chain: &Chain,
    known_height: i64,
    fetch_epoch: u64,
    is_realtime: bool,
) -> Option<i64> {
    chain
        .source_manager
        .wait_for_new_block_of_state(
            u64::try_from(known_height).unwrap_or(0),
            fetch_epoch,
            is_realtime,
        )
        .await
        .map(u64_to_js)
}

/// A page for `query` from the chain's best source that answers it, built for
/// a chain at `known_height`. `None` once `is_stale`. `is_head_fetching` is
/// read for each attempt: the chain can enter head fetching between them.
pub(crate) async fn execute_query(
    chain: &Chain,
    query: &Query,
    known_height: i64,
    reorgable_from: Option<i64>,
    is_realtime: bool,
    is_head_fetching: impl Fn() -> bool,
    is_stale: impl Fn() -> bool,
) -> Result<Option<BlockRangeFetchResponse>, Fatal> {
    chain
        .source_manager
        .execute_query(
            u64::try_from(query.from_block).unwrap_or(0),
            query
                .to_block
                .map(|to_block| u64::try_from(to_block).unwrap_or(0)),
            query.partition_id,
            &query.addresses,
            |to_block, retry| {
                items_query(
                    query,
                    to_block.map(u64_to_js),
                    retry,
                    reorgable_from,
                    known_height,
                    is_head_fetching(),
                )
            },
            u64::try_from(known_height).unwrap_or(0),
            is_realtime,
            is_stale,
        )
        .await
}

/// What a response changed.
pub(crate) enum Applied {
    /// Its block hashes differ from the stored ones at `block_number` on a
    /// chain that rolls back: nothing of it merged, for the engine to roll
    /// back.
    Reorg { block_number: i64 },
    /// Merged. `reorg_block_number` is a mismatch on a chain that only
    /// reports reorgs.
    Merged {
        reorg_block_number: Option<i64>,
        /// It brought blocks holding an event a contractRegister runs on.
        has_registering_blocks: bool,
    },
}

/// Merges a response into the chain's buffer and fetch state. An error is
/// one nothing can retry.
pub(crate) fn apply_query_response(
    chain: &Chain,
    fetch_state: &mut FetchState,
    counters: &mut FetchCounters,
    response: &BlockRangeFetchResponse,
    query: &Query,
    exit_after_first_event_block: bool,
) -> Result<Applied, String> {
    // Before anything reads the response: its reorg threshold is measured
    // from this height.
    let known_height = chain.stored_height(u64_to_js(response.known_height))?;
    let first_event_block_number = if exit_after_first_event_block {
        response.page.first_row_block_number()
    } else {
        None
    };
    let latest_fetched_block_number = u64_to_js(response.latest_fetched_block_number);
    let merged = chain.merge_page(response);
    let rows_kept = i64::from(merged.rows_kept);

    counters.record_block_range_fetch(
        response.total_time_elapsed,
        rows_kept,
        latest_fetched_block_number - query.from_block + 1,
    );
    chain.logger.log(
        Level::TRACE,
        "Finished querying",
        &json!({
            "partitionId": query.partition_id,
            "fromBlock": query.from_block,
            "toBlock": latest_fetched_block_number,
            "numEvents": rows_kept,
            "numContractRegisterBlocks": merged.registering_block_numbers.len(),
        }),
    );

    let mut reorg_block_number = None;
    if let Some(reorg) = &merged.mismatch {
        let rollback = chain.config.should_rollback_on_reorg;
        chain.logger.log(
            Level::INFO,
            &format!(
                "Blockchain reorg detected. {}.",
                if rollback {
                    "Initiating indexer rollback"
                } else {
                    "NOT initiating indexer rollback due to configuration"
                }
            ),
            &json!({
                "blockNumber": reorg.block_number,
                "indexedBlockHash": reorg.stored_hash,
                "receivedBlockHash": reorg.received_hash,
            }),
        );
        if rollback {
            return Ok(Applied::Reorg {
                block_number: reorg.block_number,
            });
        }
        reorg_block_number = Some(reorg.block_number);
    }

    if let Some(lost) = &merged.first_lost_log {
        chain.logger.log(
            Level::ERROR,
            "Lost an event: the source returned two different logs with the same block, transactionIndex and logIndex, and only the first is indexed. Other blocks of this chain can be affected too, and this is reported once. Try another source for the chain in config.yaml, and report it at https://github.com/enviodev/hyperindex/issues",
            &json!({
                "blockNumber": lost.block_number,
                "transactionIndex": lost.transaction_index,
                "logIndex": lost.log_index,
            }),
        );
    }

    chain.handle_query_result(
        fetch_state,
        query,
        rows_kept,
        &merged.registering_block_numbers,
        latest_fetched_block_number,
        known_height,
    )?;
    if let Some(block_number) = first_event_block_number {
        fetch_state.set_end_block_to_first_event(block_number);
    }
    Ok(Applied::Merged {
        reorg_block_number,
        has_registering_blocks: !merged.registering_block_numbers.is_empty(),
    })
}

/// A new height a wait brought, checked before the chain uses it.
pub(crate) fn apply_new_height(
    chain: &Chain,
    fetch_state: &mut FetchState,
    known_height: i64,
) -> Result<(), String> {
    let known_height = chain.stored_height(known_height)?;
    chain.update_known_height(fetch_state, known_height);
    Ok(())
}
