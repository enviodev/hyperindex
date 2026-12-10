//! The indexer's fetching across chains: one shared pool of buffered items,
//! handed out as queries each tick (`check_and_fetch`), and each chain's
//! queries and new-block waits run against its sources (`fetch_chain`).
//!
//! What a response sets off outside fetching (processing, a contractRegister
//! run, a rollback) is told to JavaScript as a [`FetchEvent`].

use std::sync::{Arc, Mutex, MutexGuard};

use serde_json::{json, Map, Value};

use super::chain::{ChainFetch, TickView};
use super::fetch_state::{NextQuery, Query};
use super::source_manager::{Action, BlockRangeFetchResponse, Fatal};
use crate::clock::Task;
use crate::js_number::u64_to_js;
use crate::logger::Level;

/// How far past the alignment anchor's frontier progress a follower may
/// fetch, as a fraction of its own alignable range.
const ALIGNMENT_MARGIN: f64 = 0.2;

/// What fetching tells the rest of the indexer.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum FetchEvent {
    /// Ready items may have arrived, or a wait ended.
    ScheduleProcessing,
    /// A response brought blocks holding an event a contractRegister runs on.
    ScheduleContractRegister { chain_id: u64 },
    /// The chains' metadata (fetched block, first event) moved.
    StageMetadata,
    /// A response's hash differs from the stored one at `block_number`. With
    /// `rollback`, fetching has already paused and dropped every in-flight
    /// query, and the indexer is to roll back.
    ReorgDetected {
        chain_id: u64,
        block_number: i64,
        rollback: bool,
    },
    /// A failure nothing can retry, already logged: the indexer stops with
    /// `cause`, what a source threw, when there is one.
    Failed {
        message: String,
        cause: Option<String>,
    },
}

pub(crate) type Notify = Box<dyn Fn(FetchEvent) + Send + Sync>;

/// Where a chain's queries and waits run: one at a time, as the loop did in
/// ReScript (see `js_thread`).
pub(crate) type Spawn = Box<dyn Fn(Task) + Send + Sync>;

/// The run's state, kept once for the whole indexer: fetching decides on it,
/// and processing reads it through the accessors and changes it through the
/// setters.
#[derive(Clone, Copy, Debug)]
struct Run {
    /// A response or new-block wait carrying an older epoch than this is
    /// discarded.
    epoch: u64,
    /// Set once on a fatal error or a stop: every loop stops at it.
    stopped: bool,
    /// From when a reorg is detected until its rollback is executed: fetching
    /// plans nothing and processing runs no batch.
    resolving_reorg: bool,
    /// Every chain has caught up and the indexes they owe are committed.
    is_realtime: bool,
}

pub(crate) struct Fetcher {
    /// By chain id, ascending: the order ReScript iterated its chain dict in.
    chains: Vec<Arc<ChainFetch>>,
    /// Indexer-wide fetch buffer pool (item count), shared across all chains.
    target_buffer_size: f64,
    exit_after_first_event_block: bool,
    run: Mutex<Run>,
    spawn: Spawn,
    notify: Notify,
}

impl Fetcher {
    pub(crate) fn new(
        mut chains: Vec<Arc<ChainFetch>>,
        target_buffer_size: f64,
        exit_after_first_event_block: bool,
        is_realtime: bool,
        spawn: Spawn,
        notify: Notify,
    ) -> Arc<Fetcher> {
        chains.sort_by_key(|chain| chain.config.chain_id);
        Arc::new(Fetcher {
            chains,
            target_buffer_size,
            exit_after_first_event_block,
            run: Mutex::new(Run {
                epoch: 0,
                stopped: false,
                resolving_reorg: false,
                is_realtime,
            }),
            spawn,
            notify,
        })
    }

    fn run(&self) -> MutexGuard<'_, Run> {
        self.run.lock().unwrap()
    }

    pub(crate) fn is_realtime(&self) -> bool {
        self.run().is_realtime
    }

    pub(crate) fn is_stopped(&self) -> bool {
        self.run().stopped
    }

    pub(crate) fn is_resolving_reorg(&self) -> bool {
        self.run().resolving_reorg
    }

    pub(crate) fn enter_realtime(&self) {
        self.run().is_realtime = true;
    }

    /// Resumes fetching paused at a reorg's detection.
    pub(crate) fn end_reorg(&self) {
        self.run().resolving_reorg = false;
    }

    /// Stops the run, and the chains' sources with it: their height streams
    /// close, and nothing more is asked of them. Whether this call stopped
    /// it, so only the first failure is reported.
    pub(crate) fn stop(&self) -> bool {
        let was_running = !std::mem::replace(&mut self.run().stopped, true);
        if was_running {
            for chain in &self.chains {
                chain.source_manager.stop();
            }
        }
        was_running
    }

    /// Invalidate in-flight fetches and waiters, dropping the pending queries
    /// with them: a response carrying the old epoch is discarded before it can
    /// retire its query, and a partition that still holds one never asks for
    /// another range.
    pub(crate) fn invalidate_inflight(&self) {
        self.run().epoch += 1;
        for chain in &self.chains {
            chain.reset_pending_queries();
        }
    }

    /// A fetch response or new-block waiter is stale once the indexer stopped
    /// or the epoch moved on since the work was scheduled.
    fn is_stale(&self, state_id: u64) -> bool {
        let run = self.run();
        run.stopped || state_id != run.epoch
    }

    /// The single fatal-error path: stops the run before reporting, and only
    /// the first error is reported.
    fn error_exit(&self, message: String, cause: Option<String>) {
        if self.stop() {
            (self.notify)(FetchEvent::Failed { message, cause });
        }
    }

    /// In-flight estimated items across every chain.
    fn total_reserved_size(&self) -> f64 {
        self.chains.iter().map(|chain| chain.pending_budget()).sum()
    }

    /// Kicks a fetch tick. Plans nothing while a reorg is resolving: a query
    /// planned then is never sent, and the rollback would find it in flight.
    pub(crate) fn schedule_fetch(self: &Arc<Self>) {
        let state_id = {
            let run = self.run();
            if run.stopped || run.resolving_reorg {
                return;
            }
            run.epoch
        };
        for (chain, action) in self.check_and_fetch() {
            let fetcher = self.clone();
            (self.spawn)(Box::pin(async move {
                fetcher.fetch_chain(chain, action, state_id).await;
            }));
        }
    }

    /// Action for a chain that was handed budget but emitted no query. A chain
    /// is genuinely idle, and correctly left undispatched, when it is caught up
    /// to its head/end block, still draining in-flight queries, or holding
    /// ready items that batch processing will drain and re-schedule from. Any
    /// other chain must keep polling for new blocks instead of going silent.
    fn idle_or_wait_action(chain: &ChainFetch, view: &TickView) -> Action<Query> {
        if chain.is_fetching_at_head() || chain.pending_budget() > 0. || view.ready_count > 0 {
            Action::NothingToQuery
        } else {
            Action::WaitingForNewBlock
        }
    }

    /// A fetch tick across the whole indexer from one shared pool of about
    /// `target_buffer_size` ready events, as a waterfall: visit chains
    /// furthest-behind first, hand each the budget remaining at that point
    /// (plus its own already-reserved share), let it turn that into queries
    /// sized against its own target block, then subtract what it actually used
    /// before moving to the next chain. Starting a new query requires at least
    /// 10% of the target pool to be free. Every other chain is additionally
    /// capped at the lowest-frontier-progress chain's progress mapped onto its
    /// own range, until the whole indexer has caught up.
    fn check_and_fetch(&self) -> Vec<(Arc<ChainFetch>, Action<Query>)> {
        let target_budget = self.target_buffer_size;
        let views: Vec<TickView> = self.chains.iter().map(|chain| chain.tick_view()).collect();
        // Ready-to-process items across every chain: the live draw against
        // `target_buffer_size`.
        let total_ready_count: f64 = views.iter().map(|view| view.ready_count as f64).sum();
        let mut remaining =
            0f64.max(target_budget - total_ready_count - self.total_reserved_size());

        // New fetch work is admitted in units of 10% of the target pool.
        let minimum_admission_budget = target_budget * 0.1;

        // A chain with no density signal probes blind, so it only gets a
        // bounded slice of the pool.
        let cold_chain_budget = minimum_admission_budget;

        // Furthest-behind first by fetch-frontier progress. Stable, as
        // `Array.toSorted` is.
        let mut prioritized: Vec<usize> = (0..self.chains.len()).collect();
        prioritized.sort_by(|a, b| {
            views[*a]
                .frontier_progress
                .total_cmp(&views[*b].frontier_progress)
        });

        // Alignment anchor: the first known-height chain in priority order.
        let alignment = if self.run().is_realtime {
            None
        } else {
            prioritized
                .iter()
                .find(|index| views[**index].known_height != 0)
                .map(|index| {
                    (
                        self.chains[*index].config.chain_id,
                        views[*index].frontier_progress,
                    )
                })
        };

        // Indexed like `self.chains`.
        let mut actions: Vec<Option<Action<Query>>> =
            (0..self.chains.len()).map(|_| None).collect();
        for index in prioritized {
            let chain = &self.chains[index];
            let view = &views[index];
            let chain_id = chain.config.chain_id;
            let action = if view.known_height == 0 {
                // No height yet: there's nothing to size a query against, only
                // height tracking to start.
                Action::WaitingForNewBlock
            } else if remaining < minimum_admission_budget {
                // More than 90% of the target pool is ready or reserved: a
                // batch completion or a landing response schedules the next
                // tick.
                Action::NothingToQuery
            } else {
                let is_cold = view.effective_density.is_none();
                let chain_target_items = if is_cold {
                    remaining.min(cold_chain_budget)
                } else {
                    remaining
                } + chain.pending_budget();
                // 20% margin past the anchor's line, so chains tracking the
                // anchor closely don't flap in and out of the clamp.
                let max_target_block = match alignment {
                    Some((anchor_chain_id, progress)) if anchor_chain_id != chain_id => {
                        Some(chain.block_at_progress(progress + ALIGNMENT_MARGIN))
                    }
                    _ => None,
                };
                match chain.get_next_query(
                    chain_target_items,
                    max_target_block,
                    view.effective_density,
                ) {
                    NextQuery::WaitingForNewBlock => Action::WaitingForNewBlock,
                    // A chain below its head can emit no query when its budget
                    // went to more-behind chains or the alignment clamped its
                    // range to nothing: keep it polling for new blocks.
                    NextQuery::NothingToQuery => Self::idle_or_wait_action(chain, view),
                    NextQuery::Ready(queries) => {
                        let consumed: f64 =
                            queries.iter().map(|query| query.items_est as f64).sum();
                        let mut partitions = Map::new();
                        for query in &queries {
                            let mut started = Map::new();
                            started.insert("fromBlock".into(), json!(query.from_block));
                            if let Some(to_block) = query.to_block {
                                started.insert("targetBlock".into(), json!(to_block));
                            }
                            started.insert("targetEvents".into(), json!(query.items_est));
                            partitions
                                .insert(query.partition_id.to_string(), Value::Object(started));
                        }
                        chain.logger.log(
                            Level::TRACE,
                            "Started querying",
                            &json!({ "partitions": partitions }),
                        );
                        // Mark the queries in flight and reserve their size
                        // against the shared budget; released as each response
                        // lands.
                        if let Err(message) = chain.start_fetching_queries(&queries) {
                            self.error_exit(message, None);
                            return Vec::new();
                        }
                        remaining = 0f64.max(remaining - consumed);
                        Action::Ready(queries)
                    }
                }
            };
            actions[index] = Some(action);
        }

        self.chains
            .iter()
            .zip(actions)
            .filter_map(|(chain, action)| match action {
                Some(Action::NothingToQuery) | None => None,
                Some(action) => Some((chain.clone(), action)),
            })
            .collect()
    }

    /// Runs a chain's action against its sources.
    async fn fetch_chain(
        self: Arc<Self>,
        chain: Arc<ChainFetch>,
        action: Action<Query>,
        state_id: u64,
    ) {
        // A reorg or a stop since this was planned moved the epoch on.
        if self.is_stale(state_id) {
            return;
        }
        let is_realtime = self.run().is_realtime;
        let known_height = chain.known_height();
        let reduced_polling = !is_realtime && known_height > 0;
        chain
            .source_manager
            .dispatch(
                action,
                u64::try_from(known_height).unwrap_or(0),
                state_id,
                |query: Query| {
                    let fetcher = self.clone();
                    let chain = chain.clone();
                    async move {
                        fetcher
                            .execute_query(chain, query, is_realtime, state_id)
                            .await
                    }
                },
                |known_height| {
                    let source_manager = chain.source_manager.clone();
                    async move {
                        source_manager
                            .wait_for_new_block(known_height, is_realtime, reduced_polling)
                            .await
                    }
                },
                |known_height| {
                    self.finish_waiting_for_new_block(&chain, u64_to_js(known_height), state_id)
                },
            )
            .await;
    }

    async fn execute_query(
        self: &Arc<Self>,
        chain: Arc<ChainFetch>,
        query: Query,
        is_realtime: bool,
        state_id: u64,
    ) {
        let known_height = chain.known_height();
        let reorgable_from = chain.reorgable_from(is_realtime);
        let result = chain
            .source_manager
            .execute_query(
                u64::try_from(query.from_block).unwrap_or(0),
                query
                    .to_block
                    .map(|to_block| u64::try_from(to_block).unwrap_or(0)),
                query.partition_id,
                &query.addresses,
                |to_block, retry| {
                    chain.items_query(
                        &query,
                        to_block.map(u64_to_js),
                        retry,
                        reorgable_from,
                        known_height,
                    )
                },
                u64::try_from(known_height).unwrap_or(0),
                is_realtime,
                || self.is_stale(state_id),
            )
            .await;
        match result {
            Ok(Some(response)) => {
                if let Err(message) = self.on_query_response(&chain, response, &query, state_id) {
                    self.error_exit(message, None);
                }
            }
            Ok(None) => {}
            Err(Fatal { message, cause }) => self.error_exit(message, cause),
        }
    }

    fn finish_waiting_for_new_block(
        self: &Arc<Self>,
        chain: &ChainFetch,
        known_height: i64,
        state_id: u64,
    ) {
        if self.is_stale(state_id) {
            return;
        }
        match chain.stored_height(known_height) {
            Ok(known_height) => chain.update_known_height(known_height),
            Err(message) => {
                self.error_exit(message, None);
                return;
            }
        }
        self.schedule_fetch();
        (self.notify)(FetchEvent::ScheduleProcessing);
    }

    fn on_query_response(
        self: &Arc<Self>,
        chain: &ChainFetch,
        response: BlockRangeFetchResponse,
        query: &Query,
        state_id: u64,
    ) -> Result<(), String> {
        if self.is_stale(state_id) {
            return Ok(());
        }
        // Before anything reads the response: its reorg threshold is measured
        // from this height.
        let known_height = chain.stored_height(u64_to_js(response.known_height))?;
        let first_event_block_number = if self.exit_after_first_event_block {
            response.page.first_row_block_number()
        } else {
            None
        };
        let latest_fetched_block_number = u64_to_js(response.latest_fetched_block_number);
        let merged = chain.merge_page(&response);
        let rows_kept = i64::from(merged.rows_kept);

        chain.record_block_range_fetch(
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
                // Paused and invalidated before ReScript hears of it: nothing
                // fetched for the chain state about to be rolled back may land
                // in between.
                self.run().resolving_reorg = true;
                self.invalidate_inflight();
            }
            (self.notify)(FetchEvent::ReorgDetected {
                chain_id: chain.config.chain_id,
                block_number: reorg.block_number,
                rollback,
            });
            if rollback {
                return Ok(());
            }
        }

        chain.handle_query_result(
            query,
            rows_kept,
            &merged.registering_block_numbers,
            latest_fetched_block_number,
            known_height,
        )?;
        if let Some(block_number) = first_event_block_number {
            chain.set_end_block_to_first_event(block_number);
        }
        (self.notify)(FetchEvent::StageMetadata);
        self.schedule_fetch();
        if !merged.registering_block_numbers.is_empty() {
            (self.notify)(FetchEvent::ScheduleContractRegister {
                chain_id: chain.config.chain_id,
            });
        }
        (self.notify)(FetchEvent::ScheduleProcessing);
        Ok(())
    }
}
