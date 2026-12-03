//! One chain's fetching: its fetch state, its sources, the budget its
//! in-flight queries hold, and what a response changes. The fetch half of
//! `ChainState.res` and `ChainFetching.res`, ported as they were. The chain's
//! processing half stays in ReScript and tells this one the few facts
//! fetching reads from it (`ProcessingFacts`).

use std::collections::HashSet;
use std::sync::{Arc, Mutex, MutexGuard};

use serde_json::json;

use super::fetch_state::{
    float_to_int, make_selection, EventRegistration, FetchState, NextQuery, Query, Selection,
};
use super::source_manager::{BlockRangeFetchResponse, SourceManager};
use crate::address_store::AddressStore;
use crate::chain_buffer::{ChainBuffer, MergedPage};
use crate::js_number::u64_to_js;
use crate::logger::{BoundLogger, Level};
use crate::sources::source::ItemsQuery;

/// How far past the frontier a chain with no density signal targets while it
/// takes its first measurements.
const COLD_TARGET_RANGE: i64 = 20_000;

/// A chain as one fetch tick sees it.
pub(crate) struct TickView {
    /// Items ready to process, counted over the buffer.
    pub ready_count: i64,
    /// None while the chain is cold: no density signal yet.
    pub effective_density: Option<f64>,
    /// The fetch frontier as a fraction of the alignable range: what the
    /// cross-chain waterfall aligns other chains against. Based on blocks
    /// actually fetched, so it holds up while queries are in flight.
    pub frontier_progress: f64,
    pub known_height: i64,
}

/// What processing tells fetching. Set by ReScript wherever the chain's
/// processing state changes them.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct ProcessingFacts {
    /// Where builds read from: the last block a batch has taken.
    pub processing_block_number: i64,
    /// Chain-wide events/block, smoothed per batch. None until the chain has
    /// processed at least one event.
    pub chain_density: Option<f64>,
    /// One-way: past it, everything the chain writes can still be rolled back.
    pub is_in_reorg_threshold: bool,
}

/// The per-chain counters behind the block-range metrics.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct FetchCounters {
    pub block_range_fetch_seconds: f64,
    pub block_range_fetch_count: f64,
    pub block_range_fetched_events: f64,
    pub block_range_fetched_blocks: f64,
}

struct State {
    facts: ProcessingFacts,
    /// Running sum of in-flight queries' items_est, kept here so the scheduler
    /// doesn't re-sum pending queries on every tick. Incremented when queries
    /// are dispatched, decremented as their responses land.
    pending_budget: f64,
    /// While a contractRegister run is in flight, the backlog blocks responses
    /// have brought registering events for since it started: those go back to
    /// the backlog even if the run covered them, since it didn't read the new
    /// events.
    contract_register_run: Option<HashSet<i64>>,
    counters: FetchCounters,
}

/// What a chain's config says about fetching it.
pub(crate) struct ChainFetchConfig {
    pub chain_id: u64,
    /// The configured lag, which entering the reorg threshold leaves in place
    /// of the pre-threshold one.
    pub block_lag: i64,
    pub should_rollback_on_reorg: bool,
    pub max_reorg_depth: i64,
    /// Whether any of its registrations runs a contractRegister, which is
    /// when going address-free near the head is worth a line.
    pub has_contract_register: bool,
    /// How close to the head the frontier counts as ready to enter the reorg
    /// threshold.
    pub reorg_threshold_ready_tolerance: i64,
}

pub(crate) struct ChainFetch {
    pub(crate) config: ChainFetchConfig,
    pub(crate) logger: BoundLogger,
    fetch_state: Mutex<FetchState>,
    pub(crate) chain_buffer: ChainBuffer,
    pub(crate) address_store: AddressStore,
    pub(crate) source_manager: Arc<SourceManager>,
    state: Mutex<State>,
}

/// A reorg a response showed: the block whose stored hash differs from the
/// one received.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DetectedReorg {
    pub block_number: i64,
    pub stored_hash: String,
    pub received_hash: String,
}

/// What a response merged.
pub(crate) struct MergeResult {
    pub reorg: Option<DetectedReorg>,
    pub rows_kept: i64,
    pub registering_block_numbers: Vec<i64>,
}

impl ChainFetch {
    pub(crate) fn new(
        config: ChainFetchConfig,
        logger: BoundLogger,
        fetch_state: FetchState,
        chain_buffer: ChainBuffer,
        address_store: AddressStore,
        source_manager: Arc<SourceManager>,
        facts: ProcessingFacts,
    ) -> ChainFetch {
        ChainFetch {
            config,
            logger,
            fetch_state: Mutex::new(fetch_state),
            chain_buffer,
            address_store,
            source_manager,
            state: Mutex::new(State {
                facts,
                pending_budget: 0.,
                contract_register_run: None,
                counters: FetchCounters::default(),
            }),
        }
    }

    pub(crate) fn fetch_state(&self) -> MutexGuard<'_, FetchState> {
        self.fetch_state.lock().unwrap()
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap()
    }

    pub(crate) fn set_facts(&self, update: impl FnOnce(&mut ProcessingFacts)) {
        update(&mut self.state().facts);
    }

    pub(crate) fn facts(&self) -> ProcessingFacts {
        self.state().facts
    }

    pub(crate) fn counters(&self) -> FetchCounters {
        self.state().counters
    }

    pub(crate) fn pending_budget(&self) -> f64 {
        self.state().pending_budget
    }

    pub(crate) fn known_height(&self) -> i64 {
        self.fetch_state().known_height
    }

    pub(crate) fn buffer_ready_count(&self) -> i64 {
        let processing_block_number = self.facts().processing_block_number;
        self.fetch_state()
            .buffer_ready_count(&self.chain_buffer, processing_block_number)
    }

    pub(crate) fn record_block_range_fetch(
        &self,
        total_time_elapsed: f64,
        num_events: i64,
        block_range_size: i64,
    ) {
        let counters = &mut self.state().counters;
        counters.block_range_fetch_seconds += total_time_elapsed;
        counters.block_range_fetch_count += 1.;
        counters.block_range_fetched_events += num_events as f64;
        counters.block_range_fetched_blocks += block_range_size as f64;
    }

    /// Mark queries as in flight and reserve their estimated size against the
    /// shared buffer budget in one step, so the counter stays in sync with the
    /// pending queries it tracks.
    pub(crate) fn start_fetching_queries(&self, queries: &[Query]) -> Result<(), String> {
        self.fetch_state().start_fetching_queries(queries)?;
        self.state().pending_budget += queries
            .iter()
            .map(|query| query.items_est as f64)
            .sum::<f64>();
        Ok(())
    }

    /// Drop every in-flight query and release their reservations together,
    /// keeping the pending budget coupled to the pending queries it tracks.
    pub(crate) fn reset_pending_queries(&self) {
        self.fetch_state().reset_pending_queries();
        self.state().pending_budget = 0.;
    }

    /// The last block this chain can fetch right now: the lagged head, or the
    /// end block when it's below that head. Matching `is_fetching_at_head`'s
    /// definition of the head is what lets a chain parked at its lagged head
    /// read 100% progress instead of looking behind against blocks it can't
    /// fetch.
    fn fetch_ceiling(fetch_state: &FetchState) -> i64 {
        let head = 0.max(fetch_state.known_height - fetch_state.block_lag);
        match fetch_state.end_block {
            Some(end_block) => end_block.min(head),
            None => head,
        }
    }

    /// Events/block over the ready part of the buffer: a live signal that
    /// reacts to what fetching just found, unlike the processing EMA which only
    /// moves as batches commit.
    fn ready_buffer_density(
        fetch_state: &FetchState,
        facts: &ProcessingFacts,
        ready_count: i64,
    ) -> Option<f64> {
        let span = fetch_state.buffer_block_number() - facts.processing_block_number;
        (ready_count > 0 && span > 0).then(|| ready_count as f64 / span as f64)
    }

    /// Density used for query sizing: the higher of the processing EMA and the
    /// ready-buffer density, so a stale-low EMA can't undersize queries while
    /// the buffer proves the range is dense. None means the chain is cold: no
    /// density signal at all.
    fn effective_density(
        fetch_state: &FetchState,
        facts: &ProcessingFacts,
        ready_count: i64,
    ) -> Option<f64> {
        match (
            facts.chain_density,
            Self::ready_buffer_density(fetch_state, facts, ready_count),
        ) {
            (Some(ema), Some(buffer)) => Some(ema.max(buffer)),
            (Some(density), None) | (None, Some(density)) => Some(density),
            (None, None) => None,
        }
    }

    /// What a fetch tick reads of the chain, read once per tick under one lock:
    /// nothing in a tick changes it but this chain's own queries starting,
    /// which moves none of it.
    pub(crate) fn tick_view(&self) -> TickView {
        let facts = self.facts();
        let fetch_state = self.fetch_state();
        let ready_count =
            fetch_state.buffer_ready_count(&self.chain_buffer, facts.processing_block_number);
        TickView {
            ready_count,
            effective_density: Self::effective_density(&fetch_state, &facts, ready_count),
            frontier_progress: Self::progress_at_block(
                &fetch_state,
                fetch_state.buffer_block_number(),
            ),
            known_height: fetch_state.known_height,
        }
    }

    /// This chain's share of the indexer-wide buffer budget turned into a soft
    /// target block: via density, or frontier + COLD_TARGET_RANGE when there's
    /// no density signal yet.
    fn target_block(
        fetch_state: &FetchState,
        effective_density: Option<f64>,
        chain_target_items: f64,
    ) -> i64 {
        let fetch_ceiling = Self::fetch_ceiling(fetch_state);
        let buffer_block_number = fetch_state.buffer_block_number();
        match effective_density {
            // Decided by comparison so no unbounded value is ever converted to
            // int: at low densities chain_target_items / density exceeds the int
            // range. The division only runs when its result is provably below
            // the ceiling-bounded range.
            Some(density) if density > 0. => {
                if density * (fetch_ceiling - buffer_block_number) as f64 <= chain_target_items {
                    fetch_ceiling
                } else {
                    buffer_block_number + float_to_int((chain_target_items / density).ceil())
                }
            }
            _ => (buffer_block_number + COLD_TARGET_RANGE).min(fetch_ceiling),
        }
    }

    /// Block range that cross-chain progress alignment maps fractions over:
    /// from the chain's start block to the last block it can fetch right now.
    /// The lower bound is deliberately static: anchoring it at the first event
    /// block would make two chains sitting at the same block read different
    /// progress fractions depending on whether each has discovered its first
    /// event yet.
    fn progress_range(fetch_state: &FetchState) -> (i64, i64) {
        (fetch_state.start_block, Self::fetch_ceiling(fetch_state))
    }

    /// A degenerate range (chain already at or past its last block) maps to 1
    /// so it never constrains the other chains. Clamped at 0 for the initial -1
    /// fetch frontier, the only possible block number below the range's lower
    /// bound.
    fn progress_at_block(fetch_state: &FetchState, block_number: i64) -> f64 {
        let (lower, upper) = Self::progress_range(fetch_state);
        if upper <= lower {
            1.
        } else {
            0f64.max(1f64.min((block_number - lower) as f64 / (upper - lower) as f64))
        }
    }

    pub(crate) fn block_at_progress(&self, progress: f64) -> i64 {
        let (lower, upper) = Self::progress_range(&self.fetch_state());
        lower + float_to_int((progress * (upper - lower) as f64).ceil())
    }

    pub(crate) fn is_fetching_at_head(&self) -> bool {
        self.fetch_state().is_fetching_at_head()
    }

    /// Propose queries sized against this chain's target block, with
    /// `chain_target_items` set to whatever budget remains at that point and
    /// `max_target_block` set to the most-behind chain's progress mapped onto
    /// this chain, and `effective_density` the tick's reading.
    pub(crate) fn get_next_query(
        &self,
        chain_target_items: f64,
        max_target_block: Option<i64>,
        effective_density: Option<f64>,
    ) -> NextQuery {
        let facts = self.facts();
        let pending_budget = self.pending_budget();
        let fetch_state = self.fetch_state();
        let chain_target_block =
            Self::target_block(&fetch_state, effective_density, chain_target_items);
        let chain_target_block = match max_target_block {
            Some(max_target_block) => chain_target_block.min(max_target_block),
            None => chain_target_block,
        };
        // When the target block is clamped (head/endBlock/cross-chain
        // alignment) a known-density chain can't use the whole handed budget:
        // cap the fresh part at what the clamped range actually costs
        // (in-flight reservations stay on top), so the waterfall's leftover
        // flows to the next chain in the same tick instead of being held by an
        // oversized probe.
        let chain_target_items = match effective_density {
            Some(density) if density > 0. => {
                let range_cost =
                    density * (chain_target_block - fetch_state.buffer_block_number()) as f64;
                chain_target_items.min(range_cost.ceil() + pending_budget)
            }
            // No density signal: the cross-chain waterfall already clamped the
            // handed budget to the cold-chain cap, so it's used as-is.
            _ => chain_target_items,
        };
        fetch_state.get_next_query(
            facts.processing_block_number,
            chain_target_block,
            chain_target_items,
            effective_density,
        )
    }

    /// The first block a query can find still reorgable, the same window reorg
    /// detection compares. Before the threshold, fetching stops below it; a
    /// chain that never rolls back never enters the threshold, so realtime
    /// opens it too, where reorgs are still detected and reported.
    pub(crate) fn reorgable_from(&self, is_realtime: bool) -> Option<i64> {
        (self.facts().is_in_reorg_threshold || is_realtime)
            .then(|| 0.max(self.known_height() - self.config.max_reorg_depth))
    }

    /// Once every partition has come close enough, the chain fetches at the
    /// head for the rest of the run (see `FetchState::enter_head_fetching`).
    /// Judged only when the chain learns a newer head.
    fn enter_head_fetching_near_head(&self) {
        let mut fetch_state = self.fetch_state();
        if !fetch_state.is_head_fetching && fetch_state.is_within_head_fetching_distance() {
            fetch_state.enter_head_fetching(&self.address_store);
            if self.config.has_contract_register {
                let contract_names: Vec<String> = fetch_state
                    .optimized_partitions
                    .dynamic_contracts
                    .iter()
                    .cloned()
                    .collect();
                self.logger.log(
                    Level::TRACE,
                    "Near the head: each new block is fetched in one query for the rest of the \
                     run. Dynamic contracts are fetched without their addresses and filtered on \
                     our side.",
                    &json!({ "contractNames": contract_names }),
                );
            }
        }
    }

    pub(crate) fn handle_query_result(
        &self,
        query: &Query,
        items_count: i64,
        registering_block_numbers: &[i64],
        latest_fetched_block: i64,
        known_height: i64,
    ) -> Result<(), String> {
        if let Some(readded) = &mut self.state().contract_register_run {
            readded.extend(registering_block_numbers.iter().copied());
        }
        // A source returns the blocks of the handlers its query selects, not
        // their runs, so the runs are counted here: the density the next
        // queries are priced by includes them.
        let block_handler_runs = if query.selection.on_block_registrations.is_empty() {
            0
        } else {
            i64::from(
                self.chain_buffer.count_block_handler_runs_in_block_range(
                    query.from_block,
                    latest_fetched_block,
                    query
                        .selection
                        .on_block_registrations
                        .iter()
                        .map(|registration| registration.index)
                        .collect(),
                ),
            )
        };
        let knows_newer_head = {
            let mut fetch_state = self.fetch_state();
            let previous_known_height = fetch_state.known_height;
            fetch_state.handle_query_result(
                query,
                latest_fetched_block,
                items_count + block_handler_runs,
                registering_block_numbers,
            )?;
            fetch_state.update_known_height(known_height);
            fetch_state.known_height > previous_known_height
        };
        // The query is no longer in flight, so release its reservation.
        {
            let mut state = self.state();
            state.pending_budget = 0f64.max(state.pending_budget - query.items_est as f64);
        }
        if knows_newer_head {
            self.enter_head_fetching_near_head();
        }
        Ok(())
    }

    pub(crate) fn is_registering_contracts(&self) -> bool {
        self.state().contract_register_run.is_some()
    }

    /// Starts a contractRegister run, returning the backlog it reads.
    pub(crate) fn begin_contract_register_run(&self) -> Vec<i64> {
        self.state().contract_register_run = Some(HashSet::new());
        self.fetch_state().contract_register_backlog.clone()
    }

    pub(crate) fn end_contract_register_run(&self) {
        self.state().contract_register_run = None;
    }

    /// The backlog blocks a run covered that no response re-added while it
    /// ran.
    pub(crate) fn covered_by_run(&self, built_block_numbers: &[i64]) -> Vec<i64> {
        let state = self.state();
        built_block_numbers
            .iter()
            .copied()
            .filter(|block| {
                !state
                    .contract_register_run
                    .as_ref()
                    .is_some_and(|readded| readded.contains(block))
            })
            .collect()
    }

    /// The response's page joins the buffer, its block hashes checked against
    /// the stored ones on the way: those of blocks inside the reorg threshold
    /// are compared. On a mismatch with rollback enabled nothing of the page
    /// merges (the stored hashes stay for the rollback comparison); in
    /// detect-only mode the page still merges, so the overwritten hash doesn't
    /// re-report on every response.
    pub(crate) fn merge_page(&self, response: &BlockRangeFetchResponse) -> MergeResult {
        let MergedPage {
            mismatch,
            rows_kept,
            registering_block_numbers,
        } = self.chain_buffer.merge_page(
            &response.page,
            0.max(u64_to_js(response.known_height) - self.config.max_reorg_depth),
            !self.config.should_rollback_on_reorg,
        );
        MergeResult {
            reorg: mismatch.map(|mismatch| DetectedReorg {
                block_number: mismatch.block_number,
                stored_hash: mismatch.stored_hash,
                received_hash: mismatch.received_hash,
            }),
            rows_kept: i64::from(rows_kept),
            registering_block_numbers,
        }
    }

    /// A chain waiting at its head enters head fetching before querying the new
    /// block.
    pub(crate) fn update_known_height(&self, known_height: i64) {
        self.fetch_state().update_known_height(known_height);
        self.enter_head_fetching_near_head();
    }

    /// In auto-exit mode, pin the end block to the earliest observed event
    /// block.
    pub(crate) fn set_end_block_to_first_event(&self, block_number: i64) {
        let mut fetch_state = self.fetch_state();
        match fetch_state.end_block {
            Some(current_end_block) if block_number >= current_end_block => {}
            _ => fetch_state.end_block = Some(block_number),
        }
    }

    /// The request a source receives for `query`, ending at `to_block`.
    pub(crate) fn items_query(
        &self,
        query: &Query,
        to_block: Option<i64>,
        retry: u32,
        reorgable_from: Option<i64>,
        known_height: i64,
    ) -> ItemsQuery {
        let selection = narrow_selection_to_range(&query.selection, to_block);
        ItemsQuery {
            from_block: block_u32(query.from_block),
            to_block: to_block.map(block_u32),
            partition_id: query.partition_id.clone(),
            on_event_registration_indexes: selection
                .on_event_registrations
                .iter()
                .map(|registration| registration.index)
                .collect(),
            on_block_registration_indexes: selection
                .on_block_registrations
                .iter()
                .map(|registration| registration.index)
                .collect(),
            on_transaction_registration_indexes: selection
                .on_transaction_registrations
                .iter()
                .map(|registration| registration.index)
                .collect(),
            client_filtered_contracts: selection.client_filtered_contracts.clone(),
            retry,
            reorgable_from: reorgable_from.map(block_u32),
            known_height: block_u32(known_height),
            is_head_fetching: self.fetch_state().is_head_fetching,
        }
    }
}

fn block_u32(block: i64) -> u32 {
    u32::try_from(block.max(0)).unwrap_or(u32::MAX)
}

/// The selection a query over [from_block, to_block] actually needs: a
/// registration whose own start block sits past the range can't produce an
/// item there, so leaving it out keeps the source from asking the server for
/// its logs at all.
///
/// Returns the selection as-is when nothing is dropped (the common case), and
/// for an open-ended query, which may reach any block and so can exclude
/// nothing. Also when every registration would be dropped: a partition's
/// cursor stays at or above its earliest start block, so a query below all of
/// them shouldn't exist, and an empty selection is one no source can build.
pub(crate) fn narrow_selection_to_range(
    selection: &Arc<Selection>,
    to_block: Option<i64>,
) -> Arc<Selection> {
    let Some(to_block) = to_block else {
        return selection.clone();
    };
    let is_in_range = |registration: &&EventRegistration| {
        registration
            .start_block
            .is_none_or(|start| start <= to_block)
    };
    // Counted first, so the common case clones no registration.
    let in_range_count = selection
        .on_event_registrations
        .iter()
        .filter(is_in_range)
        .count();
    if in_range_count == 0 || in_range_count == selection.on_event_registrations.len() {
        return selection.clone();
    }
    let in_range: Vec<_> = selection
        .on_event_registrations
        .iter()
        .filter(is_in_range)
        .cloned()
        .collect();
    Arc::new(make_selection(
        in_range,
        selection.on_block_registrations.clone(),
        selection.on_transaction_registrations.clone(),
        selection.client_filtered_contracts.clone(),
    ))
}
