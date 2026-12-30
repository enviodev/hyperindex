//! A fetch tick: the cross-chain budget one shared pool of buffered items
//! hands out as queries. Pure over the chains and the fetch states the
//! engine lends it: what it decides each chain does is carried out by the
//! engine (`engine/fetch_executor.rs`).

use serde_json::{Map, Value, json};

use super::chain::{Chain, ProcessingFacts, TickView, block_at_progress, next_query};
use super::fetch_state::{FetchState, NextQuery, Query};
use crate::logger::Level;

/// How far past the alignment anchor's frontier progress a follower may
/// fetch, as a fraction of its own alignable range.
const ALIGNMENT_MARGIN: f64 = 0.2;

/// What a fetch tick decided a chain does. A chain with nothing to query gets
/// no action.
pub(crate) enum Action {
    /// For a block above `known_height`.
    WaitingForNewBlock {
        known_height: i64,
    },
    Ready(Vec<Query>),
}

/// A chain as a tick plans it: its handles, its fetch state, and what
/// processing says of it.
pub(crate) struct TickChain<'a> {
    pub(crate) chain: &'a Chain,
    pub(crate) fetch_state: &'a mut FetchState,
    pub(crate) facts: ProcessingFacts,
}

fn waiting_for_new_block(fetch_state: &FetchState) -> Action {
    Action::WaitingForNewBlock {
        known_height: fetch_state.known_height,
    }
}

/// Action for a chain that was handed budget but emitted no query. A chain is
/// genuinely idle, and correctly left undispatched, when it is caught up to
/// its head/end block, still draining in-flight queries, or holding ready
/// items that batch processing will drain and re-schedule from. Any other
/// chain must keep polling for new blocks instead of going silent.
fn idle_or_wait_action(fetch_state: &FetchState, view: &TickView) -> Option<Action> {
    let is_idle =
        fetch_state.is_fetching_at_head() || view.pending_budget > 0. || view.ready_count > 0;
    (!is_idle).then_some(waiting_for_new_block(fetch_state))
}

/// A fetch tick across the whole indexer from one shared pool of about
/// `target_buffer_size` ready events, as a waterfall: visit chains
/// furthest-behind first, hand each the budget remaining at that point (plus
/// its own already-reserved share), let it turn that into queries sized
/// against its own target block, then subtract what it actually used before
/// moving to the next chain. Starting a new query requires at least 10% of the
/// target pool to be free. Every other chain is additionally capped at the
/// lowest-frontier-progress chain's progress mapped onto its own range, until
/// the whole indexer is realtime.
///
/// Returns each chain's action by its index in `chains`, its queries already
/// marked in flight. An error is a query its partition refused, which nothing
/// can retry.
pub(crate) fn plan_tick(
    chains: &mut [TickChain],
    target_buffer_size: f64,
    is_realtime: bool,
) -> Result<Vec<(usize, Action)>, String> {
    let target_budget = target_buffer_size;
    let views: Vec<TickView> = chains
        .iter()
        .map(|tick_chain| {
            tick_chain
                .chain
                .tick_view(tick_chain.fetch_state, &tick_chain.facts)
        })
        .collect();
    // Ready-to-process items across every chain: the live draw against
    // `target_buffer_size`.
    let total_ready_count: f64 = views.iter().map(|view| view.ready_count as f64).sum();
    let total_pending_budget: f64 = views.iter().map(|view| view.pending_budget).sum();
    let mut remaining = 0f64.max(target_budget - total_ready_count - total_pending_budget);

    // New fetch work is admitted in units of 10% of the target pool.
    let minimum_admission_budget = target_budget * 0.1;

    // A chain with no density signal probes blind, so it only gets a bounded
    // slice of the pool.
    let cold_chain_budget = minimum_admission_budget;

    // Furthest-behind first by fetch-frontier progress. Stable, as
    // `Array.toSorted` is.
    let mut prioritized: Vec<usize> = (0..chains.len()).collect();
    prioritized.sort_by(|a, b| {
        views[*a]
            .frontier_progress
            .total_cmp(&views[*b].frontier_progress)
    });

    // Alignment anchor: the first known-height chain in priority order.
    let alignment = if is_realtime {
        None
    } else {
        prioritized
            .iter()
            .find(|index| views[**index].known_height != 0)
            .map(|index| (*index, views[*index].frontier_progress))
    };

    // Indexed like `chains`.
    let mut actions: Vec<Option<Action>> = (0..chains.len()).map(|_| None).collect();
    for index in prioritized {
        let TickChain {
            chain,
            fetch_state,
            facts,
        } = &mut chains[index];
        let view = &views[index];
        actions[index] = if view.known_height == 0 {
            // No height yet: there's nothing to size a query against, only
            // height tracking to start.
            Some(waiting_for_new_block(fetch_state))
        } else if remaining < minimum_admission_budget {
            // More than 90% of the target pool is ready or reserved: a batch
            // completion or a landing response schedules the next tick.
            None
        } else {
            let is_cold = view.effective_density.is_none();
            let chain_target_items = if is_cold {
                remaining.min(cold_chain_budget)
            } else {
                remaining
            } + view.pending_budget;
            // 20% margin past the anchor's line, so chains tracking the anchor
            // closely don't flap in and out of the clamp.
            let max_target_block = match alignment {
                Some((anchor_index, progress)) if anchor_index != index => {
                    Some(block_at_progress(fetch_state, progress + ALIGNMENT_MARGIN))
                }
                _ => None,
            };
            match next_query(
                fetch_state,
                facts,
                chain_target_items,
                max_target_block,
                view.effective_density,
            ) {
                NextQuery::WaitingForNewBlock => Some(waiting_for_new_block(fetch_state)),
                // A chain below its head can emit no query when its budget went
                // to more-behind chains or the alignment clamped its range to
                // nothing: keep it polling for new blocks.
                NextQuery::NothingToQuery => idle_or_wait_action(fetch_state, view),
                NextQuery::Ready(queries) => {
                    let consumed: f64 = queries.iter().map(|query| query.items_est as f64).sum();
                    let mut partitions = Map::new();
                    for query in &queries {
                        let mut started = Map::new();
                        started.insert("fromBlock".into(), json!(query.from_block));
                        if let Some(to_block) = query.to_block {
                            started.insert("targetBlock".into(), json!(to_block));
                        }
                        started.insert("targetEvents".into(), json!(query.items_est));
                        partitions.insert(query.partition_id.to_string(), Value::Object(started));
                    }
                    chain.logger.log(
                        Level::TRACE,
                        "Started querying",
                        &json!({ "partitions": partitions }),
                    );
                    // Marked in flight, the queries hold their size of the
                    // shared budget until each response lands.
                    fetch_state.start_fetching_queries(&queries)?;
                    remaining = 0f64.max(remaining - consumed);
                    Some(Action::Ready(queries))
                }
            }
        };
    }

    Ok(actions
        .into_iter()
        .enumerate()
        .filter_map(|(index, action)| action.map(|action| (index, action)))
        .collect())
}
