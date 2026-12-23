//! A chain's fetch planning: which block ranges each partition queries next,
//! how responses advance the partitions, and how registrations, rollbacks and
//! client-side address filtering reshape them.

use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

use indexmap::IndexSet;

use super::optimized_partitions::{self, OptimizedPartitions, TOO_FAR_BLOCK_RANGE};
use crate::address_store::{
    AddressRegistration, AddressSet, AddressStore, MakeSetOptions, RegistrationVerdict,
    RolledBackAddress,
};
use crate::chain_buffer::ChainBuffer;

/// The JS `x | 0` a ReScript `Float.toInt` compiles to: truncation, wrapped
/// into the int32 range, with NaN and the infinities reading 0.
#[expect(
    clippy::cast_possible_truncation,
    reason = "wrapped into the int32 range first"
)]
pub(crate) fn float_to_int(value: f64) -> i64 {
    if !value.is_finite() {
        return 0;
    }
    let modulo = value.trunc().rem_euclid(4_294_967_296.0);
    let wrapped = if modulo >= 2_147_483_648.0 {
        modulo - 4_294_967_296.0
    } else {
        modulo
    };
    wrapped as i64
}

/// ReScript's `Js.Math.ceil_int`: `Math.ceil`, clamped to the int32 range.
#[expect(
    clippy::cast_possible_truncation,
    reason = "clamped to the int32 range first"
)]
fn ceil_int(value: f64) -> i64 {
    if value > f64::from(i32::MAX) {
        i64::from(i32::MAX)
    } else if value < f64::from(i32::MIN) {
        i64::from(i32::MIN)
    } else {
        value.ceil() as i64
    }
}

/// JS `Math.round`: the nearest integer, a tie going towards +∞.
fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

fn min_opt(a: Option<i64>, b: Option<i64>) -> Option<i64> {
    match (a, b) {
        (Some(a), Some(b)) => Some(if a < b { a } else { b }),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

/// Both ascending and unique; so is the result.
fn merge_sorted_unique(a: &[i64], b: &[i64]) -> Vec<i64> {
    let mut merged = Vec::with_capacity(a.len() + b.len());
    let (mut i, mut j) = (0, 0);
    while i < a.len() || j < b.len() {
        let next = match (a.get(i), b.get(j)) {
            (Some(&x), Some(&y)) if x < y => {
                i += 1;
                x
            }
            (Some(&x), Some(&y)) if x > y => {
                j += 1;
                y
            }
            (Some(&x), Some(_)) => {
                i += 1;
                j += 1;
                x
            }
            (Some(&x), None) => {
                i += 1;
                x
            }
            (None, Some(&y)) => {
                j += 1;
                y
            }
            (None, None) => unreachable!("the loop condition holds one of them"),
        };
        merged.push(next);
    }
    merged
}

/// What fetch state reads off an event registration. The registration itself
/// stays with its caller, which resolves it by `index`: its chain-scoped
/// position, the one sources and built items name it by.
#[derive(Clone)]
pub(crate) struct EventRegistration {
    pub index: u32,
    pub contract_name: String,
    // Whether the event's logs are fetched by the contract's addresses.
    pub depends_on_addresses: bool,
    pub start_block: Option<i64>,
    // The last block the handler takes, inclusive.
    pub end_block: Option<i64>,
}

/// What fetch state reads off a block handler registration.
#[derive(Clone)]
pub(crate) struct BlockRegistration {
    pub index: u32,
    pub start_block: Option<i64>,
    // The last block the handler runs on, inclusive.
    pub end_block: Option<i64>,
    // Whether the handler reads block fields, which a source has to fetch. One
    // that reads only the number is generated locally and never reaches one.
    pub is_fetched: bool,
}

/// What fetch state reads off a transaction handler registration.
#[derive(Clone)]
pub(crate) struct TransactionRegistration {
    pub index: u32,
}

/// What a partition fetches, one list per table a source can query: event
/// registrations select logs, block registrations select blocks, transaction
/// registrations select transactions. Not all of them empty.
pub(crate) struct Selection {
    pub(crate) on_event_registrations: Vec<EventRegistration>,
    // Only the registrations that select block fields: a block handler reading
    // just the number is generated locally and never reaches a source.
    pub(crate) on_block_registrations: Vec<BlockRegistration>,
    pub(crate) on_transaction_registrations: Vec<TransactionRegistration>,
    // Contract names this query fetches address-free even though their
    // registrations depend on addresses. The source passes these to the client so
    // their log selections carry no server-side address filter; the client then
    // gates each item against the chain's address store instead of the
    // partition's set. Absent for normal partitions.
    pub(crate) client_filtered_contracts: Option<Vec<String>>,
    // The earliest block any of these registrations can produce an item at.
    // Derived once here, by `make_selection`, because `get_next_query` reads it for
    // every partition on every tick and a chain can hold hundreds of them.
    //
    // Absent when a registration is unrestricted and so can fire from the chain
    // start, which is also the only case where nothing can be skipped, so absent
    // and "block 0" are the same answer here. Build selections through
    // `make_selection` rather than as literals, or this goes stale.
    pub(crate) start_block: Option<i64>,
    // Whether any of these registrations has an end block. Without one a
    // partition never runs out of blocks, and nothing else looks for ends.
    pub(crate) has_end_blocks: bool,
}

/// What a partition has left to ask for from some block on.
pub(crate) struct RemainingBlocks {
    /// The first block one of its registrations can produce an item at.
    pub(crate) first_block: i64,
    /// The nearest end among its registrations that haven't ended: a query
    /// stops there, for the next one to leave the ended ones out.
    pub(crate) next_end_block: Option<i64>,
}

impl Selection {
    /// What is left of the selection from `from_block` on for a partition
    /// asking by `addresses`. None once every registration it asks for ended.
    /// A partition shares its selection with others, so a registration of a
    /// contract it has no address of doesn't count.
    pub(crate) fn remaining_blocks(
        &self,
        addresses: &AddressSet,
        from_block: i64,
    ) -> Option<RemainingBlocks> {
        if !self.has_end_blocks {
            return Some(RemainingBlocks {
                first_block: self
                    .start_block
                    .map_or(from_block, |start| start.max(from_block)),
                next_end_block: None,
            });
        }
        let contract_names = addresses.contract_names();
        let is_asked_for = |reg: &&EventRegistration| {
            !reg.depends_on_addresses
                || contract_names.contains(&reg.contract_name)
                || self
                    .client_filtered_contracts
                    .as_ref()
                    .is_some_and(|names| names.contains(&reg.contract_name))
        };
        self.on_event_registrations
            .iter()
            .filter(is_asked_for)
            .map(|reg| (reg.start_block, reg.end_block))
            .chain(
                self.on_block_registrations
                    .iter()
                    .map(|reg| (reg.start_block, reg.end_block)),
            )
            .chain(
                self.on_transaction_registrations
                    .iter()
                    .map(|_| (None, None)),
            )
            .filter(|(_, end_block)| end_block.is_none_or(|end| end >= from_block))
            .map(|(start_block, end_block)| RemainingBlocks {
                first_block: start_block.map_or(from_block, |start| start.max(from_block)),
                next_end_block: end_block,
            })
            .reduce(|a, b| RemainingBlocks {
                first_block: a.first_block.min(b.first_block),
                next_end_block: min_opt(a.next_end_block, b.next_end_block),
            })
    }
}

/// The earliest block any of the registrations can produce an item at, or `None`
/// when one of them is unrestricted. Nothing below it is worth querying.
fn derive_selection_start_block(start_blocks: &[Option<i64>]) -> Option<i64> {
    let mut earliest = None;
    let mut idx = 0;
    let mut unrestricted = start_blocks.is_empty();
    while !unrestricted && idx < start_blocks.len() {
        match start_blocks[idx] {
            None => unrestricted = true,
            Some(start_block) => match earliest {
                Some(current) if current <= start_block => {}
                _ => earliest = Some(start_block),
            },
        }
        idx += 1;
    }
    if unrestricted { None } else { earliest }
}

pub(crate) fn make_selection(
    on_event_registrations: Vec<EventRegistration>,
    on_block_registrations: Vec<BlockRegistration>,
    on_transaction_registrations: Vec<TransactionRegistration>,
    client_filtered_contracts: Option<Vec<String>>,
) -> Selection {
    let start_blocks: Vec<Option<i64>> = on_event_registrations
        .iter()
        .map(|reg| reg.start_block)
        .chain(on_block_registrations.iter().map(|reg| reg.start_block))
        .collect();
    Selection {
        start_block: derive_selection_start_block(&start_blocks),
        has_end_blocks: on_event_registrations
            .iter()
            .map(|reg| reg.end_block)
            .chain(on_block_registrations.iter().map(|reg| reg.end_block))
            .any(|end_block| end_block.is_some()),
        on_event_registrations,
        on_block_registrations,
        on_transaction_registrations,
        client_filtered_contracts,
    }
}

/// Moves a partition past the blocks that hold nothing for it. Called on every
/// change of its frontier, addresses or selection.
///
/// Its frontier never sits below the block before its selection can next match:
/// the blocks below hold nothing for it, so they count as fetched the same way
/// the blocks before an address's start block do. The chain's buffer frontier
/// is its lowest partition frontier, so a partition left at the
/// chain start would hold every other partition's events back as unprocessable
/// and keep the chain's query target, sized from that frontier, short of
/// anything worth asking for. A start block the chain has not reached yet leaves
/// the partition waiting there, like an address partition does, rather than
/// scanning empty ranges up to it; `buffer_block_number` caps the chain's
/// frontier at the head meanwhile.
///
/// Once every registration it asks for has ended, the partition `has_ended`:
/// it queries nothing more and holds no one back. It stays for a rollback to
/// below an end, which it resumes from.
pub(crate) fn skip_blocks_with_nothing_to_fetch(p: &mut Partition) {
    match p
        .selection
        .remaining_blocks(&p.addresses, p.latest_fetched_block + 1)
    {
        Some(remaining) => {
            p.has_ended = false;
            // Responses already claim the blocks past the frontier otherwise.
            if p.mut_pending_queries.is_empty() {
                p.latest_fetched_block = p.latest_fetched_block.max(remaining.first_block - 1);
            }
        }
        None => {
            p.has_ended = !is_fetching(p);
            if p.has_ended {
                p.mut_pending_queries.clear();
            }
        }
    }
}

#[derive(Clone)]
pub(crate) struct PendingQuery {
    pub(crate) from_block: i64,
    // None for an open-ended query, and for one ending past the head it was sent
    // at: nothing can count on such an end being reached any time soon.
    pub(crate) to_block: Option<i64>,
    pub(crate) is_chunk: bool,
    // Estimated items this in-flight query will return, carried from the query so
    // the shared buffer budget can account for what's already being fetched.
    pub(crate) items_est: i64,
    // Stores latest_fetched_block when query completes. Only needed to persist
    // timestamp while earlier queries are still pending before updating
    // the partition's latest_fetched_block.
    pub(crate) fetched_block: Option<i64>,
}

/// What a partition is for, which decides how it is merged, folded and rolled
/// back. Any of them can carry a `merge_block`, past which it is done.
#[derive(Clone, PartialEq, Eq)]
pub(crate) enum PartitionRole {
    /// Asks for its own addresses only. Ones of the same dynamic contract
    /// merge as they catch up to each other; `addresses` then holds only that
    /// contract's addresses.
    ByAddress { dynamic_contract: Option<String> },
    /// Asks address-free for the wildcard events and the client-filtered
    /// contracts. Without a `merge_block` it is the chain's one open-ended
    /// partition, which near the head also asks by address for the contracts
    /// config.yaml lists; with one it re-reads a range of its past for
    /// contracts that joined it since.
    ChainWide,
    /// Asks for addresses registered in blocks the open-ended ChainWide
    /// partition had already fetched without them, every contract of one
    /// registration batch together, up to the last block that partition could
    /// have missed them on.
    RegistrationCatchUp,
    /// Reads blocks or transactions at a pace of its own, apart from the log
    /// partitions: RPC pays a request per block. Never merged or folded.
    BlocksOrTransactions,
}

/// A state that holds a queue of events and data regarding what to fetch next
/// for specific contract events with a given contract address.
/// When partitions for the same events are caught up to each other
/// the are getting merged until the max_addr_in_partition is reached.
/// A partition's id: the chain's partition counter when it was made. Ids only
/// grow, so ordering by id orders partitions by when they were made.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct PartitionId(pub(crate) u32);

impl PartitionId {
    pub(crate) fn from_index(index: i64) -> PartitionId {
        PartitionId(u32::try_from(index).unwrap_or(u32::MAX))
    }

    /// The next id off `counter`, which it advances.
    pub(crate) fn take_next(counter: &mut i64) -> PartitionId {
        let id = PartitionId::from_index(*counter);
        *counter += 1;
        id
    }
}

impl std::fmt::Display for PartitionId {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(formatter)
    }
}

/// A string in logs and to JavaScript, as the id has always been.
impl serde::Serialize for PartitionId {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

#[derive(Clone)]
pub(crate) struct Partition {
    pub(crate) id: PartitionId,
    pub(crate) role: PartitionRole,
    // The block number of the latest fetched query
    // which added all its events to the queue
    pub(crate) latest_fetched_block: i64,
    // Kept by `skip_blocks_with_nothing_to_fetch`.
    pub(crate) has_ended: bool,
    pub(crate) selection: Arc<Selection>,
    // The partition's slice of the chain's address index. Ordered by
    // (effective_start_block, address) inside the store, so a partition layout is
    // a pure function of which addresses it holds, not of the order they arrived in.
    pub(crate) addresses: AddressSet,
    pub(crate) merge_block: Option<i64>,
    // Mutated in place: start_fetching_queries inserts, handle_query_response
    // marks fetched and consumes. Invariant: any path that invalidates the fetch
    // frontier (reorg/rollback) must go through reset_pending_queries, otherwise
    // stale in-flight bookkeeping leaks into the restored state.
    pub(crate) mut_pending_queries: Vec<PendingQuery>,
    // The last two ranges that measured how many blocks the source could return.
    // Both must be non-zero before the minimum is trusted for chunk sizing.
    pub(crate) source_range_capacity: i64,
    pub(crate) prev_source_range_capacity: i64,
    // Smoothed items/block observed in responses, independent from the source's
    // range capacity. None distinguishes a new partition from a real zero-density
    // observation.
    pub(crate) event_density: Option<f64>,
    // Tracks the latest_fetched_block of the most recent response
    // that updated source_range_capacity. Prevents degradation of the chunking
    // heuristic when parallel query responses arrive out of order.
    pub(crate) latest_source_range_capacity_update_block: i64,
}

#[derive(Clone)]
pub(crate) struct Query {
    pub(crate) partition_id: PartitionId,
    pub(crate) from_block: i64,
    pub(crate) to_block: Option<i64>,
    pub(crate) is_chunk: bool,
    // Density × the query's block range for a known-density partition, the
    // query's budget share for a probe, and a page for a probe on a chain where
    // no density is known yet. This is the unit the chain's per-tick
    // budget is reserved/consumed in and that sizes every query.
    pub(crate) items_est: i64,
    pub(crate) selection: Arc<Selection>,
    pub(crate) addresses: AddressSet,
}

fn with_addresses(p: &Partition, addresses: AddressSet) -> Partition {
    Partition {
        addresses,
        ..p.clone()
    }
}

/// items_est for a query over [from_block, to_block] at the given event density
/// (items/block). to_block None is the open-ended tail, capped at
/// chain_target_block: the soft per-tick horizon the owning chain wants to reach
/// (see `get_next_query`).
fn density_items_estimate(
    density: f64,
    from_block: i64,
    to_block: Option<i64>,
    chain_target_block: i64,
) -> i64 {
    1.max(float_to_int(
        ((to_block.unwrap_or(chain_target_block) - from_block + 1) as f64 * density).ceil(),
    ))
}

/// Calculate the chunk range from the last two source-capacity observations.
pub(crate) fn get_min_history_range(p: &Partition) -> Option<i64> {
    match (p.source_range_capacity, p.prev_source_range_capacity) {
        (0, _) | (_, 0) => None,
        (a, b) => Some(if a < b { a } else { b }),
    }
}

/// Density has its own initialization signal and is useful independently from
/// source-capacity history.
pub(crate) fn get_trusted_density(p: &Partition) -> Option<f64> {
    p.event_density
}

/// A response is still owed for this partition, so it owns range nothing else
/// accounts for: removing it would let the frontier advance over blocks the
/// response can still deliver items from, and orphan the response itself.
/// Narrower than a non-empty queue on purpose: a settled query parked behind a
/// gap is data already in hand, and waiting on it would wedge a partition that
/// no longer queries.
pub(crate) fn is_fetching(p: &Partition) -> bool {
    p.mut_pending_queries
        .iter()
        .any(|pq| pq.fetched_block.is_none())
}

pub(crate) fn get_min_query_range<'a>(partitions: impl IntoIterator<Item = &'a Partition>) -> i64 {
    let mut min = 0;
    for p in partitions {
        let a = p.source_range_capacity;
        let b = p.prev_source_range_capacity;
        if a > 0 && (min == 0 || a < min) {
            min = a;
        }
        if b > 0 && (min == 0 || b < min) {
            min = b;
        }
    }
    min
}

#[derive(Clone)]
pub(crate) struct FetchState {
    pub(crate) optimized_partitions: OptimizedPartitions,
    pub(crate) start_block: i64,
    pub(crate) end_block: Option<i64>,
    pub(crate) normal_selection: Arc<Selection>,
    // How much blocks behind the head we should query
    // Needed to query before entering reorg threshold
    pub(crate) block_lag: i64,
    pub(crate) block_throttle: i64,
    // The block handlers that read no block field, which need no fetching: the
    // buffer generates their items from the schedule. Those selecting fields
    // are fetched through a partition's selection.
    pub(crate) on_block_registrations: Vec<BlockRegistration>,
    pub(crate) known_height: i64,
    pub(crate) first_event_block: Option<i64>,
    // A contract's addresses leave the server-side filter past this many
    // registered addresses: the contract is fetched by the ChainWide partition
    // and gated against the address store on our side, for the rest of the run.
    // None never switches on count alone.
    pub(crate) client_filter_address_threshold: Option<i64>,
    // Set once every partition came near the head, for the rest of the run: one
    // query per new block, of a shape that stays the same while contracts keep
    // being registered. Every dynamic contract is client-filtered, and the
    // ChainWide partition also asks by address for the contracts config.yaml
    // lists (see `enter_head_fetching`).
    pub(crate) is_head_fetching: bool,
    // Blocks holding an event a contractRegister runs on that hasn't run yet,
    // ascending and unique. A registration at one of them can make rows of that
    // block and later ones match, so nothing at or above the lowest is ready.
    pub(crate) contract_register_backlog: Vec<i64>,
    // While a contractRegister run is in flight, the backlog blocks responses
    // have brought registering events for since it started: those go back to
    // the backlog even if the run covered them, since it didn't read the new
    // events.
    contract_register_run: Option<HashSet<i64>>,
}

/// What fetch state has to tell an operator. It decides nothing from these; the
/// chain that owns it turns them into log lines.
pub(crate) enum Notice {
    SwitchedToClientSideFiltering {
        contract_name: String,
        address_count: i64,
        threshold: i64,
    },
    SkippedInvalidAddress {
        contract_name: String,
        contract_address: String,
    },
    // A stored address (from the config or a resume) the address store refused
    // because the contract already has it.
    SkippedStoredDuplicate {
        contract_name: String,
        contract_address: String,
        registered_from_block: i64,
        requested_from_block: i64,
    },
}

/// The client-filtered set once `contract_names` are judged: every dynamic one
/// while fetching at the head, else those past the address threshold. A copy,
/// so the caller decides when the switch takes effect.
fn switch_to_client_side_filtering(
    client_filtered_contracts: &IndexSet<String>,
    contract_names: &[String],
    address_threshold: Option<i64>,
    is_head_fetching: bool,
    dynamic_contracts: &IndexSet<String>,
    address_store: &AddressStore,
    on_notice: &mut dyn FnMut(Notice),
) -> IndexSet<String> {
    let mut switched = client_filtered_contracts.clone();
    for contract_name in contract_names {
        if !switched.contains(contract_name) {
            if is_head_fetching && dynamic_contracts.contains(contract_name) {
                switched.insert(contract_name.clone());
            } else if let Some(threshold) = address_threshold {
                let address_count = address_store.contract_count(contract_name.clone());
                if address_count > threshold {
                    switched.insert(contract_name.clone());
                    on_notice(Notice::SwitchedToClientSideFiltering {
                        contract_name: contract_name.clone(),
                        address_count,
                        threshold,
                    });
                }
            }
        }
    }
    switched
}

/// The block a partition will have fetched to once everything on its pending
/// queue lands, not the block it has fetched to now. A backfill has to reach it
/// rather than the frontier: a query whose page was built before this batch's
/// addresses reached the address store carries no events for them, yet it still
/// advances the frontier over its range on arrival, and nothing else would ever
/// refetch it. An in-flight open-ended query has no to_block of its own; it can't
/// return past the chain's known height, so that bounds it.
fn claimed_fetched_block(p: &Partition, known_height: i64) -> i64 {
    p.mut_pending_queries
        .iter()
        .fold(p.latest_fetched_block, |max, q| {
            max.max(match q.fetched_block {
                Some(block_number) => block_number,
                None => q.to_block.unwrap_or(known_height),
            })
        })
}

/// Fold partitions into the open-ended ChainWide partition without tearing
/// down established state. Two kinds of contracts are folded:
/// - Client-filtered ones (past the address threshold, or every dynamic one at
///   the head), which ChainWide asks for address-free.
/// - At the head, the contracts config.yaml lists, which ChainWide asks for by
///   their addresses in the same query, up to max_addr_in_partition of them.
///
/// How each partition goes:
/// - The open-ended ChainWide partition keeps its id, frontier, in-flight
///   queries and learned density. Only when what it asks for changes does it
///   take a fresh id, so responses built from the old selection can't advance
///   the frontier past ranges the new one wasn't fetched for. The old
///   generation is retired beside it, keeping the queue those responses belong
///   to.
/// - Partitions of client-filtered contracts absorbed below ChainWide's claimed
///   block (single-contract dynamic partitions and config partitions all of
///   whose contracts are client-filtered, plus any prior bounded ChainWide)
///   become one bounded ChainWide partition covering [their min frontier, that
///   claimed block]: get_next_query caps its queries at merge_block and
///   handle_query_response deletes it on arrival. The overlap it re-delivers is
///   deduped when the buffer merges it, and the re-fetch doubles as history for
///   freshly registered addresses: events dropped before the address was
///   registered now pass the address gate.
/// - A partition mixing client-filtered and server-side contracts stays,
///   stripped of the client-filtered contracts' addresses: ChainWide covers
///   those logs, so fetching them server-side too would only produce
///   duplicates. Its frontier bounds the backfill from below so the stripped
///   contracts lose no range.
/// - A folded config partition behind ChainWide's frontier keeps asking by its
///   addresses up to that frontier, then goes; ChainWide asks for them from
///   there on.
/// - RegistrationCatchUp partitions stay: each is the correctness barrier for
///   its addresses until it catches up, and OptimizedPartitions::make bounds it.
///
/// ChainWide's registrations are the address-free ones it and the absorbed
/// partitions had, plus `normal_selection`'s for the client-filtered contracts
/// and for the contracts it asks by address, so coverage never depends on which
/// partitions happened to be absorbed (a stripped contract may have no
/// absorbable partition at all).
///
/// A partition whose registrations have all ended lost no range by being folded,
/// however far back it stopped, so its frontier starts no backfill. Nor does an
/// ended ChainWide partition resume from its own: it takes up the ranges of what
/// folds into it.
fn fold_into_chain_wide(
    partitions: Vec<Partition>,
    client_filtered_contracts: &IndexSet<String>,
    is_head_fetching: bool,
    normal_selection: &Selection,
    max_addr_in_partition: i64,
    next_partition_index: &mut i64,
    address_store: &AddressStore,
    // Frontiers of the addresses that were never given a server-side partition
    // because their contract is already client-filtered. They stand in for the
    // partitions that would otherwise have been created only to be absorbed here.
    client_filtered_frontiers: &[i64],
    known_height: i64,
) -> Vec<Partition> {
    if client_filtered_contracts.is_empty() && !is_head_fetching {
        return partitions;
    }
    let mut partitions = partitions;
    for p in &mut partitions {
        skip_blocks_with_nothing_to_fetch(p);
    }
    let mut kept: Vec<Partition> = Vec::new();
    let mut standing: Option<&Partition> = None;
    let mut backfills: Vec<&Partition> = Vec::new();
    let mut absorbed_partitions: Vec<&Partition> = Vec::new();
    let mut stripped_frontiers: Vec<i64> = Vec::new();
    let mut foldable_config_partitions: Vec<Partition> = Vec::new();

    // Retire a partition in place of removing it: same id and selection, same
    // pending queue, capped at its own frontier so it issues nothing more. It
    // holds the frontier down and owns its in-flight response until that lands,
    // then handle_query_response drops it.
    let retire = |p: &Partition| Partition {
        merge_block: Some(p.latest_fetched_block),
        ..p.clone()
    };

    let keep_or_fold =
        |p: Partition, kept: &mut Vec<Partition>, foldable: &mut Vec<Partition>| match p {
            Partition {
                role:
                    PartitionRole::ByAddress {
                        dynamic_contract: None,
                    },
                merge_block: None,
                ..
            } if is_head_fetching => foldable.push(p),
            _ => kept.push(p),
        };

    for p in &partitions {
        match (&p.role, p.merge_block) {
            // At its merge block a partition asks for nothing more and only
            // awaits the responses in flight: what it covered was folded when it
            // got there.
            (_, Some(merge_block)) if p.latest_fetched_block >= merge_block => {
                kept.push(p.clone());
            }
            (PartitionRole::BlocksOrTransactions | PartitionRole::RegistrationCatchUp, _) => {
                kept.push(p.clone());
            }
            (PartitionRole::ChainWide, None) if standing.is_none() => standing = Some(p),
            (PartitionRole::ChainWide, Some(_)) => {
                backfills.push(p);

                // The backfill this call builds covers its remaining range from
                // the same min frontier, so it is superseded, but not before the
                // response it is waiting on lands.
                if is_fetching(p) {
                    kept.push(retire(p));
                }
            }
            (PartitionRole::ChainWide, None) => {
                absorbed_partitions.push(p);
                if is_fetching(p) {
                    kept.push(retire(p));
                }
            }
            (PartitionRole::ByAddress { .. }, _) => {
                let contract_names = p.addresses.contract_names();
                let server_side_names: Vec<String> = contract_names
                    .iter()
                    .filter(|c| !client_filtered_contracts.contains(*c))
                    .cloned()
                    .collect();
                if server_side_names.len() == contract_names.len() {
                    keep_or_fold(p.clone(), &mut kept, &mut foldable_config_partitions);
                } else if server_side_names.is_empty() {
                    absorbed_partitions.push(p);
                    if is_fetching(p) {
                        kept.push(retire(p));
                    }
                } else {
                    if !p.has_ended {
                        stripped_frontiers.push(p.latest_fetched_block);
                    }
                    keep_or_fold(
                        with_addresses(p, p.addresses.filter_by_contracts(server_side_names)),
                        &mut kept,
                        &mut foldable_config_partitions,
                    );
                }
            }
        }
    }

    let mut min_frontier: Option<i64> = None;
    let mut consider_frontier = |b: i64| match min_frontier {
        Some(m) if m <= b => {}
        _ => min_frontier = Some(b),
    };
    absorbed_partitions
        .iter()
        .filter(|p| !p.has_ended)
        .for_each(|p| consider_frontier(p.latest_fetched_block));
    backfills
        .iter()
        .for_each(|p| consider_frontier(p.latest_fetched_block));
    stripped_frontiers
        .iter()
        .for_each(|&b| consider_frontier(b));
    client_filtered_frontiers
        .iter()
        .for_each(|&b| consider_frontier(b));

    let furthest_ended = |partitions: &mut dyn Iterator<Item = &Partition>| {
        partitions
            .filter(|p| p.has_ended)
            .map(|p| p.latest_fetched_block)
            .max()
    };
    let resumed_standing = standing.filter(|p| p.has_ended).map(|ended| Partition {
        latest_fetched_block: foldable_config_partitions
            .iter()
            .filter(|p| !p.has_ended)
            .map(|p| p.latest_fetched_block)
            .chain(min_frontier)
            .min()
            .or_else(|| furthest_ended(&mut partitions.iter()))
            .map_or(ended.latest_fetched_block, |frontier| {
                frontier.max(ended.latest_fetched_block)
            }),
        ..ended.clone()
    });
    let standing = resumed_standing.as_ref().or(standing);

    // Where the open-ended ChainWide partition asks from after this call: its
    // own frontier, or the min frontier it is created at. Absorbed partitions
    // that all ended still need it, for a rollback to resume.
    let created_frontier =
        min_frontier.or_else(|| furthest_ended(&mut absorbed_partitions.iter().copied()));
    let chain_wide_frontier = match standing {
        Some(standing) => Some(standing.latest_fetched_block),
        None => created_frontier,
    };

    // The addresses ChainWide asks by: its own, less the contracts now
    // client-filtered, plus the config partitions folded in whole while they
    // fit under max_addr_in_partition.
    let own_addresses = match standing {
        Some(standing) => standing.addresses.clone(),
        None => address_store.empty_set(),
    };
    let kept_own_addresses = own_addresses.filter_by_contracts(
        own_addresses
            .contract_names()
            .into_iter()
            .filter(|c| !client_filtered_contracts.contains(c))
            .collect(),
    );
    let mut chain_wide_addresses = kept_own_addresses.clone();
    let mut folded_config_partition = false;
    for p in foldable_config_partitions {
        match chain_wide_frontier {
            Some(frontier)
                if chain_wide_addresses.size() + p.addresses.size() <= max_addr_in_partition =>
            {
                chain_wide_addresses = chain_wide_addresses.merge(&p.addresses);
                folded_config_partition = true;
                if p.latest_fetched_block < frontier {
                    kept.push(Partition {
                        merge_block: Some(frontier),
                        ..p
                    });
                } else if is_fetching(&p) {
                    kept.push(retire(&p));
                }
            }
            _ => kept.push(p),
        }
    }

    // Merging dedupes, so a config partition recreated with addresses ChainWide
    // already asks for (after a rollback) changes nothing.
    let selection_changed = match standing {
        Some(standing) => {
            standing
                .selection
                .client_filtered_contracts
                .as_ref()
                .map_or(0, Vec::len)
                != client_filtered_contracts.len()
                || kept_own_addresses.size() != own_addresses.size()
                || chain_wide_addresses.size() != kept_own_addresses.size()
        }
        None => true,
    };

    if absorbed_partitions.is_empty()
        && stripped_frontiers.is_empty()
        && client_filtered_frontiers.is_empty()
        && !folded_config_partition
        && !selection_changed
    {
        // Nothing to fold in and nothing ChainWide asks for changed: leave it
        // (and any in-progress backfill) untouched.
        return partitions;
    }

    // Keyed like the JS dict it ports, whose integer keys iterate ascending.
    let mut reg_by_index: BTreeMap<u32, EventRegistration> = BTreeMap::new();
    let mut add_regs = |regs: &mut dyn Iterator<Item = &EventRegistration>| {
        for reg in regs {
            reg_by_index.insert(reg.index, reg.clone());
        }
    };
    let address_free = |p: &Partition| {
        p.selection
            .on_event_registrations
            .iter()
            .filter(|reg| !reg.depends_on_addresses)
            .cloned()
            .collect::<Vec<_>>()
    };
    if let Some(standing) = standing {
        add_regs(&mut address_free(standing).iter());
    }
    for p in &absorbed_partitions {
        if p.role == PartitionRole::ChainWide {
            add_regs(&mut address_free(p).iter());
        }
    }
    let by_address_contracts = chain_wide_addresses.contract_names();
    add_regs(
        &mut normal_selection
            .on_event_registrations
            .iter()
            .filter(|reg| {
                client_filtered_contracts.contains(&reg.contract_name)
                    || by_address_contracts.contains(&reg.contract_name)
            }),
    );
    let client_filtered_list = (!client_filtered_contracts.is_empty()).then(|| {
        client_filtered_contracts
            .iter()
            .cloned()
            .collect::<Vec<_>>()
    });
    let new_selection = Arc::new(make_selection(
        reg_by_index.into_values().collect(),
        Vec::new(),
        Vec::new(),
        client_filtered_list,
    ));

    match (standing, created_frontier) {
        // Nothing to fold into: no ChainWide partition, and none to create.
        (None, None) => kept,
        (None, Some(created_frontier)) => {
            // First switch: no standing partition to preserve, so create it at
            // the min frontier directly: the whole range above is unfetched for
            // the client-filtered side anyway.
            let min_range = get_min_query_range(absorbed_partitions.iter().copied());
            let id = PartitionId::take_next(next_partition_index);
            kept.push(Partition {
                id,
                role: PartitionRole::ChainWide,
                latest_fetched_block: created_frontier,
                has_ended: false,
                selection: new_selection,
                addresses: chain_wide_addresses,
                merge_block: None,
                mut_pending_queries: Vec::new(),
                source_range_capacity: min_range,
                prev_source_range_capacity: min_range,
                event_density: None,
                latest_source_range_capacity_update_block: 0,
            });
            kept
        }
        (Some(standing), _) => {
            let standing_out = if selection_changed {
                let id = PartitionId::take_next(next_partition_index);

                // A response built from the old selection must not advance the
                // new one's frontier over ranges the newly-switched contract
                // wasn't fetched for, so the continuing partition takes a fresh
                // id and an empty queue. The old generation is retired beside it
                // rather than dropped: it keeps the queue those responses belong
                // to.
                if is_fetching(standing) {
                    kept.push(retire(standing));
                }
                Partition {
                    id,
                    selection: new_selection.clone(),
                    addresses: chain_wide_addresses,
                    mut_pending_queries: Vec::new(),
                    ..standing.clone()
                }
            } else {
                standing.clone()
            };
            // Read off standing_out, not standing: a selection change orphans the
            // in-flight queries (fresh id, empty queue), so there the frontier is
            // all the partition will ever claim.
            let catch_up_to_block = claimed_fetched_block(&standing_out, known_height);
            kept.push(standing_out);
            match min_frontier {
                Some(min_frontier) if min_frontier < catch_up_to_block => {
                    let id = PartitionId::take_next(next_partition_index);
                    kept.push(Partition {
                        id,
                        role: PartitionRole::ChainWide,
                        latest_fetched_block: min_frontier,
                        has_ended: false,
                        // Only what the absorbed partitions lost: the contracts
                        // ChainWide asks for by address were never fetched by
                        // them.
                        selection: Arc::new(make_selection(
                            new_selection
                                .on_event_registrations
                                .iter()
                                .filter(|reg| {
                                    !reg.depends_on_addresses
                                        || client_filtered_contracts.contains(&reg.contract_name)
                                })
                                .cloned()
                                .collect(),
                            Vec::new(),
                            Vec::new(),
                            new_selection.client_filtered_contracts.clone(),
                        )),
                        addresses: address_store.empty_set(),
                        merge_block: Some(catch_up_to_block),
                        mut_pending_queries: Vec::new(),
                        // Same query shape as the standing partition, so inherit
                        // its learned range and density instead of probing from
                        // scratch.
                        source_range_capacity: standing.source_range_capacity,
                        prev_source_range_capacity: standing.prev_source_range_capacity,
                        event_density: standing.event_density,
                        latest_source_range_capacity_update_block: 0,
                    });
                }
                // An absorbed frontier at/above the claimed block needs no
                // backfill: nothing has fetched past there yet, so the standing
                // partition still covers it going forward.
                _ => {}
            }
            kept
        }
    }
}

/// Creates partitions from indexing addresses with two phases:
/// Phase 1: Create per-contract-name partitions (smart grouping by start_block)
/// Phase 2: Merge non-dynamic partitions together to reduce unnecessary concurrency
/// Returns OptimizedPartitions directly.
/// (Dynamic partitions are merged by OptimizedPartitions::make automatically)
fn create_partitions(
    // One set per contract, holding the addresses that still need a partition:
    // a batch's fresh registrations, or the survivors of a rolled-back partition.
    registering_sets_by_contract: Vec<(String, AddressSet)>,
    address_store: &AddressStore,
    dynamic_contracts: IndexSet<String>,
    client_filtered_contracts: IndexSet<String>,
    is_head_fetching: bool,
    normal_selection: &Arc<Selection>,
    max_addr_in_partition: i64,
    next_partition_index: i64,
    existing_partitions: Vec<Partition>,
    // Floor for latest_fetched_block: the progress block on startup, else -1, so an
    // address registered at block 0 is fetched from block 0.
    progress_block_number: i64,
    known_height: i64,
) -> OptimizedPartitions {
    let mut next_partition_index = next_partition_index;

    // ── Phase 1: Create per-contract-name partitions ──
    let mut dynamic_partitions: Vec<Partition> = Vec::new();
    let mut non_dynamic_partitions: Vec<Partition> = Vec::new();
    let mut client_filtered_frontiers: Vec<i64> = Vec::new();

    // Contracts the ChainWide partition already fetches. Their new addresses
    // need a partition of their own: ChainWide passed the blocks they were
    // registered at without them in the store.
    let anchored_contracts = optimized_partitions::anchored_contracts(&existing_partitions);

    for (contract_name, contract_set) in &registering_sets_by_contract {
        let is_anchored = anchored_contracts.contains(contract_name);
        // A catch-up partition must go through the merge logic like a dynamic
        // one: that's what merges one batch's catch-ups across contracts, bounds
        // them against ChainWide and removes them once they catch up.
        let role = if is_anchored {
            PartitionRole::RegistrationCatchUp
        } else if dynamic_contracts.contains(contract_name) {
            PartitionRole::ByAddress {
                dynamic_contract: Some(contract_name.clone()),
            }
        } else {
            PartitionRole::ByAddress {
                dynamic_contract: None,
            }
        };
        let partitions = match role {
            PartitionRole::ByAddress {
                dynamic_contract: None,
            } => &mut non_dynamic_partitions,
            PartitionRole::ByAddress { .. }
            | PartitionRole::ChainWide
            | PartitionRole::RegistrationCatchUp
            | PartitionRole::BlocksOrTransactions => &mut dynamic_partitions,
        };

        // A set is ordered by effective_start_block, so its start-block groups are
        // ascending and each group's addresses are a contiguous slice.
        let groups = contract_set.start_block_groups();

        if client_filtered_contracts.contains(contract_name) && !is_anchored {
            // The contract is switching to client-side filtering in this very call, so
            // the fold below takes everything it has into the ChainWide partition
            // anyway. Chunking these addresses by max_addr_in_partition would only
            // build partitions for it to absorb - hundreds of them for a contract big
            // enough to be client-filtered in the first place. All the fold needs is
            // the earliest block the addresses aren't covered from, which is the
            // first group's since groups are ascending.
            if let Some(group) = groups.first() {
                client_filtered_frontiers.push((group.start_block - 1).max(progress_block_number));
            }
        } else {
            let mut offset = 0;
            let mut group_idx = 0;
            while group_idx < groups.len() {
                let start_block = groups[group_idx].start_block;
                // Addresses with different start blocks within range share a partition;
                // events before each address's effective_start_block are dropped by the
                // source's address gate.
                let mut count = 0;
                let mut next_idx = group_idx;
                let mut joining = true;
                while joining && next_idx < groups.len() {
                    let group = &groups[next_idx];
                    if group.start_block - start_block < TOO_FAR_BLOCK_RANGE {
                        count += group.count;
                        next_idx += 1;
                    } else {
                        joining = false;
                    }
                }

                let latest_fetched_block = (start_block - 1).max(progress_block_number);
                let mut remaining = count;
                let mut chunk_offset = offset;
                while remaining > 0 {
                    let take = remaining.min(max_addr_in_partition);
                    let p_addresses = contract_set.slice(chunk_offset, Some(take));
                    partitions.push(Partition {
                        id: PartitionId::take_next(&mut next_partition_index),
                        role: role.clone(),
                        latest_fetched_block,
                        has_ended: false,
                        selection: normal_selection.clone(),
                        addresses: p_addresses,
                        merge_block: None,
                        mut_pending_queries: Vec::new(),
                        source_range_capacity: 0,
                        prev_source_range_capacity: 0,
                        event_density: None,
                        latest_source_range_capacity_update_block: 0,
                    });
                    chunk_offset += take;
                    remaining -= take;
                }

                offset += count;
                group_idx = next_idx;
            }
        }
    }

    // ── Phase 2: Merge non-dynamic partitions ──
    let mut merged_non_dynamic: Vec<Partition> = Vec::new();

    if !non_dynamic_partitions.is_empty() {
        // Sort non-dynamic partitions by latest_fetched_block ascending
        non_dynamic_partitions.sort_by(optimized_partitions::asc_sort_fn);

        let mut non_dynamic = non_dynamic_partitions.into_iter();
        let mut current_p = non_dynamic.next().expect("checked non-empty above");

        for next_p in non_dynamic {
            let current_p_block = current_p.latest_fetched_block;
            let next_p_block = next_p.latest_fetched_block;

            let total_count = current_p.addresses.size() + next_p.addresses.size();

            if total_count > max_addr_in_partition {
                // Exceeds address limit - don't merge, keep partitions separate
                merged_non_dynamic.push(current_p);
                current_p = next_p;
            } else {
                let merged_addresses = next_p.addresses.merge(&current_p.addresses);

                let is_too_far = current_p_block + TOO_FAR_BLOCK_RANGE < next_p_block;

                if is_too_far {
                    // Too far: merge_block on current, merge addresses into next
                    merged_non_dynamic.push(Partition {
                        merge_block: if current_p_block < next_p_block {
                            Some(next_p_block)
                        } else {
                            None
                        },
                        ..current_p
                    });
                    current_p = Partition {
                        addresses: merged_addresses,
                        ..next_p
                    };
                } else {
                    // Close: push next's addresses into current
                    current_p = Partition {
                        addresses: merged_addresses,
                        ..current_p
                    };
                }
            }
        }

        merged_non_dynamic.push(current_p);
    }

    let mut all_partitions = existing_partitions;
    all_partitions.extend(merged_non_dynamic);
    all_partitions.extend(dynamic_partitions);

    // Final step: concat existing partitions with phase 1+2 result, fold what
    // belongs to the ChainWide partition into it, and optimize.
    let all_partitions = fold_into_chain_wide(
        all_partitions,
        &client_filtered_contracts,
        is_head_fetching,
        normal_selection,
        max_addr_in_partition,
        &mut next_partition_index,
        address_store,
        &client_filtered_frontiers,
        known_height,
    );
    OptimizedPartitions::make(
        all_partitions,
        max_addr_in_partition,
        next_partition_index,
        dynamic_contracts,
        client_filtered_contracts,
    )
}

pub(crate) enum NextQuery {
    WaitingForNewBlock,
    NothingToQuery,
    Ready(Vec<Query>),
}

/// Most parallel in-flight chunk queries a single partition may have at once.
/// Only queries still being fetched count: a fetched chunk parked behind a gap
/// doesn't hold a slot, so a slow query at the queue head can't starve the
/// partition's pipeline.
const MAX_IN_FLIGHT_CHUNKS_PER_PARTITION: i64 = 12;

/// Most parallel in-flight queries a single chain may have at once, across all
/// its partitions. Bounds source load on chains with many partitions, where the
/// per-partition cap alone would admit thousands of concurrent queries.
pub(crate) const MAX_CHAIN_CONCURRENCY: i64 = 100;

/// The items one response can bring back, which a probe reserves on a chain
/// with no density yet.
const PAGE_ITEMS: i64 = 5000;

/// Chunk spans grow by this factor over the smallest recently observed source
/// range, so the pipeline keeps probing for more capacity instead of locking in
/// the first measurement.
const CHUNK_RANGE_GROWTH_FACTOR: f64 = 1.8;

/// Push one density-priced query and return its items_est, the density estimate
/// that sizes the query and the chain's budget reservation.
fn push_density_priced_query(
    queries: &mut Vec<Query>,
    partition_id: PartitionId,
    from_block: i64,
    to_block: Option<i64>,
    is_chunk: bool,
    density: f64,
    chain_target_block: i64,
    selection: &Arc<Selection>,
    addresses: &AddressSet,
) -> i64 {
    let items_est = density_items_estimate(density, from_block, to_block, chain_target_block);
    queries.push(Query {
        partition_id,
        from_block,
        to_block,
        selection: selection.clone(),
        is_chunk,
        items_est,
        addresses: addresses.clone(),
    });
    items_est
}

/// Generates candidate queries for a gap range (a hole left between
/// completed/pending chunks, e.g. from an out-of-order partial response). Gaps
/// carry the range's low from_block, so the acceptance pass takes them before
/// forward progress. Chunks only on a trusted POSITIVE density; a positive
/// density without capacity history prices a single query. Zero or unknown
/// density falls back to the "available density": the partition's equal-divide
/// budget spread over its remaining range this tick. That fallback should be
/// unreachable (a gap implies pipelined chunks, which imply a positive observed
/// density), but if chunking preconditions ever change it must not price by a
/// zero density: that would reserve nothing for a gap that may be dense.
fn push_gap_fill_queries(
    queries: &mut Vec<Query>,
    range_from_block: i64,
    range_end_block: Option<i64>,
    head_block_number: i64,
    chain_target_block: i64,
    maybe_chunk_range: Option<i64>,
    max_chunks: i64,
    partition: &Partition,
    partition_budget: f64,
    selection: &Arc<Selection>,
    addresses: &AddressSet,
) {
    // Gaps past the chain's target block wait: they regenerate from the
    // pending-walk each tick and fill once the target reaches them. The lagged
    // head is the fetchable ceiling: blocks past known_height - block_lag can't
    // be queried yet.
    if range_from_block <= head_block_number.min(chain_target_block) && max_chunks > 0 {
        match range_end_block {
            Some(end_block) if range_from_block > end_block => {}
            _ => {
                let max_block = range_end_block.unwrap_or(chain_target_block);
                let partition_id = partition.id;
                let push_single_query = |queries: &mut Vec<Query>, density, is_chunk| {
                    push_density_priced_query(
                        queries,
                        partition_id,
                        range_from_block,
                        range_end_block,
                        is_chunk,
                        density,
                        chain_target_block,
                        selection,
                        addresses,
                    );
                };
                match (get_trusted_density(partition), maybe_chunk_range) {
                    (Some(density), Some(chunk_range)) if density > 0. => {
                        let chunk_size = ceil_int(chunk_range as f64 * CHUNK_RANGE_GROWTH_FACTOR);
                        if range_from_block + chunk_size * 2 - 1 <= max_block {
                            let mut chunk_from_block = range_from_block;
                            let mut chunk_idx = 0;
                            while chunk_idx < max_chunks
                                && chunk_from_block + chunk_size - 1 <= max_block
                            {
                                let chunk_to_block = chunk_from_block + chunk_size - 1;
                                push_density_priced_query(
                                    queries,
                                    partition_id,
                                    chunk_from_block,
                                    Some(chunk_to_block),
                                    true,
                                    density,
                                    chain_target_block,
                                    selection,
                                    addresses,
                                );
                                chunk_from_block = chunk_to_block + 1;
                                chunk_idx += 1;
                            }
                        } else {
                            // Not enough room for 2 chunks, fall back to a single query
                            push_single_query(queries, density, range_end_block.is_some());
                        }
                    }
                    (Some(density), None) if density > 0. => {
                        push_single_query(queries, density, false)
                    }
                    _ => {
                        let remaining_range = 1.max(chain_target_block - range_from_block + 1);
                        push_single_query(
                            queries,
                            partition_budget / remaining_range as f64,
                            false,
                        );
                    }
                }
            }
        }
    }
}

/// Per-partition state carried from the gap-fill/cursor walk to candidate
/// generation.
struct PartitionFillState<'a> {
    p: &'a Partition,
    cursor: i64,
    // Chunks already generated for this partition during gap-fill: used with
    // in_flight_count against MAX_IN_FLIGHT_CHUNKS_PER_PARTITION.
    chunks_used_this_call: i64,
    // Still-being-fetched pending queries before this call: fixed for the call.
    // A fetched chunk parked behind a gap doesn't hold a pipeline slot.
    in_flight_count: i64,
    query_end_block: Option<i64>,
    maybe_chunk_range: Option<i64>,
}

/// Gap-fill: walk one partition's pending queries, generating a candidate for
/// any hole (e.g. from an out-of-order partial chunk response). Returns the
/// partition's post-gap fill state (its cursor for forward work) or None when
/// the partition is blocked on an unresolved single-shot query, or on the
/// queries before a stretch of blocks that holds nothing for it.
fn walk_partition_pending<'a>(
    p: &'a Partition,
    in_flight_count: i64,
    candidates: &mut Vec<Query>,
    head_block_number: i64,
    chain_target_block: i64,
    partition_budget: f64,
    // The hard end of the partition's queries, whatever its registrations.
    partition_end_block: Option<i64>,
) -> Option<PartitionFillState<'a>> {
    let next_end_block = |from_block| {
        p.selection
            .remaining_blocks(&p.addresses, from_block)
            .and_then(|remaining| remaining.next_end_block)
    };
    let maybe_chunk_range = get_min_history_range(p);
    let pending_count = p.mut_pending_queries.len();

    let mut cursor = p.latest_fetched_block + 1;
    let mut can_continue = true;
    let mut chunks_used_this_call = 0;
    let mut pq_idx = 0;
    while pq_idx < pending_count && can_continue {
        let pq = &p.mut_pending_queries[pq_idx];

        if pq.from_block > cursor {
            let before_len = candidates.len();
            push_gap_fill_queries(
                candidates,
                cursor,
                min_opt(
                    Some(pq.from_block - 1),
                    min_opt(partition_end_block, next_end_block(cursor)),
                ),
                head_block_number,
                chain_target_block,
                maybe_chunk_range,
                MAX_IN_FLIGHT_CHUNKS_PER_PARTITION - in_flight_count - chunks_used_this_call,
                p,
                partition_budget,
                &p.selection,
                &p.addresses,
            );
            chunks_used_this_call +=
                i64::try_from(candidates.len() - before_len).unwrap_or(i64::MAX);
        }
        match pq {
            PendingQuery {
                is_chunk: true,
                to_block: Some(to_block),
                fetched_block: Some(block_number),
                ..
            } if block_number < to_block => cursor = block_number + 1,
            PendingQuery {
                is_chunk: true,
                to_block: Some(to_block),
                ..
            } => cursor = to_block + 1,
            _ => can_continue = false,
        }
        pq_idx += 1;
    }

    if !can_continue {
        return None;
    }
    let remaining = p.selection.remaining_blocks(&p.addresses, cursor)?;
    // Once the queries before the gap land, the partition's frontier moves past
    // it (`skip_blocks_with_nothing_to_fetch`).
    if remaining.first_block > cursor {
        return None;
    }
    Some(PartitionFillState {
        p,
        cursor,
        chunks_used_this_call,
        in_flight_count,
        query_end_block: min_opt(partition_end_block, remaining.next_end_block),
        maybe_chunk_range,
    })
}

/// Forward work: generate each in-range partition's candidates: strict chunks
/// when both source-capacity history and density are known, or an open-ended
/// budget probe otherwise. No budget check here; the acceptance pass decides
/// which candidates make the cut.
///
/// Chunks require a POSITIVE trusted density: density 0 prices every chunk at
/// ~nothing, so an open-ended probe (full server scan range in one response)
/// beats a pipeline of hard-bounded chunks that crawl CHUNK_RANGE_GROWTH_FACTOR×
/// per two responses.
fn push_forward_candidates(
    candidates: &mut Vec<Query>,
    // May be truncated to the chain's free concurrency slots: a pure generation
    // bound, see get_next_query.
    in_range_states: &[PartitionFillState<'_>],
    // The full in-range partition count, pre-truncation. Probe sizing divides by
    // this so each probe's items_est stays the honest per-partition share for
    // budget control: sizing by the (fewer) admittable queries would let every
    // accepted probe over-fetch its share.
    in_range_count: i64,
    chain_target_block: i64,
    fresh_budget: f64,
    chain_density: Option<f64>,
) {
    // Even share of the fresh budget across the partitions actually fetching
    // this tick (not every partition, so budget isn't stranded on ones below
    // the head, waiting, or already done). The fallback when there's no range to
    // the target.
    let probe_share = if in_range_count == 0 {
        0.
    } else {
        fresh_budget / in_range_count as f64
    };
    // Items/block the budget implies over the range those partitions cover this
    // tick: from the furthest-behind in-range cursor to the target. A probe
    // covering less of that range (its partition sits further ahead) gets
    // proportionally fewer items; one starting at the frontier gets the full
    // even share.
    let frontier_cursor = in_range_states.iter().fold(chain_target_block, |min, fs| {
        if fs.cursor < min { fs.cursor } else { min }
    });
    let range_to_target = chain_target_block - frontier_cursor + 1;
    let range_target_density = if in_range_count > 0 && range_to_target > 0 {
        fresh_budget / range_to_target as f64
    } else {
        0.
    };

    for fs in in_range_states {
        let p = fs.p;
        let max_block = fs.query_end_block.unwrap_or(chain_target_block);
        match (fs.maybe_chunk_range, get_trusted_density(p)) {
            (Some(min_history_range), Some(density)) if density > 0. => {
                let chunk_size = ceil_int(min_history_range as f64 * CHUNK_RANGE_GROWTH_FACTOR);
                let max_chunks_remaining = MAX_IN_FLIGHT_CHUNKS_PER_PARTITION
                    - fs.in_flight_count
                    - fs.chunks_used_this_call;
                // No chunk starts past chain_target_block; an emitted chunk still keeps
                // its full span (chunk_to_block may exceed the target: only
                // end_block/merge_block are hard bounds).
                let chunk_start_ceiling = max_block.min(chain_target_block);
                let mut created = 0;
                let mut chunk_from_block = fs.cursor;
                // Stop once this partition alone has generated more than the whole fresh
                // budget: the acceptance pass can hand a single partition at most the
                // budget plus one overshoot query, so further chunks could never be
                // accepted. Bounds generation (and the candidate sort) when the budget
                // is small relative to the pipeline cap.
                let mut generated_items = 0.;
                while created < max_chunks_remaining
                    && chunk_from_block <= chunk_start_ceiling
                    && generated_items <= fresh_budget
                {
                    let chunk_to_block = (chunk_from_block + chunk_size - 1).min(max_block);
                    let items_est = push_density_priced_query(
                        candidates,
                        p.id,
                        chunk_from_block,
                        Some(chunk_to_block),
                        true,
                        density,
                        chain_target_block,
                        &p.selection,
                        &p.addresses,
                    );
                    generated_items += items_est as f64;
                    chunk_from_block = chunk_to_block + 1;
                    created += 1;
                }
            }
            _ => {
                // A probe asks for no row limit, so where nothing is known yet, neither
                // its own density nor the chain's, it may come back a full page however
                // small its share: it reserves a page. Otherwise it is sized by the
                // events its range to the target is expected to hold:
                // range_target_density × (chain_target_block − from_block + 1), split
                // across the partitions fetching this tick, even before its own first
                // response: after a restart every partition is unknown again while the
                // chain's budget is sized from its density, and pages would let one
                // probe out per round trip. With no range to the target it falls back
                // to an even share of the fresh budget, so caught-up partitions still
                // probe.
                // A page past the fresh budget reserves no more than the budget: it is
                // admitted alone either way, and charging the rest would hold every
                // other chain out of the shared pool until it answers.
                let items_est = match (p.event_density, chain_density) {
                    (None, None) => PAGE_ITEMS.min(1.max(float_to_int(fresh_budget.ceil()))),
                    _ if range_to_target > 0 => 1.max(float_to_int(js_round(
                        range_target_density * (chain_target_block - fs.cursor + 1) as f64
                            / in_range_count as f64,
                    ))),
                    _ => 1.max(float_to_int(js_round(probe_share))),
                };
                candidates.push(Query {
                    partition_id: p.id,
                    from_block: fs.cursor,
                    to_block: fs.query_end_block,
                    is_chunk: false,
                    selection: p.selection.clone(),
                    items_est,
                    addresses: p.addresses.clone(),
                });
            }
        }
    }
}

/// Acceptance: merge fresh candidates (Some) with the in-flight reservations
/// (None) and walk them in from_block order, starting from the full
/// chain_target_items. A reservation just draws down the budget (its query is
/// already sent) while a candidate draws down the budget and is emitted.
/// Because a gap-fill's from_block precedes the in-flight query it unblocks,
/// it claims budget ahead of that reservation, so the buffer never deadlocks
/// waiting on a hole it can't fund. The candidate that tips the budget
/// negative is still emitted (a single overshoot); everything after it waits
/// for a tick with more budget. Accepted queries route back to their
/// partition bucket, so the output stays in ids_in_asc_order with each
/// partition's queries in from_block order.
fn accept_candidates(
    candidates: Vec<Query>,
    reservations: &[(i64, i64)],
    chain_target_items: f64,
    partition_index_by_id: &[(PartitionId, usize)],
    queries_by_partition_index: &mut [Vec<Query>],
) {
    let mut acceptance_stream: Vec<(i64, i64, Option<Query>)> =
        Vec::with_capacity(candidates.len() + reservations.len());
    for query in candidates {
        acceptance_stream.push((query.from_block, query.items_est, Some(query)));
    }
    for &(from_block, items_est) in reservations {
        acceptance_stream.push((from_block, items_est, None));
    }
    // Sort by from_block; on a tie charge the in-flight reservation (None) before
    // a fresh candidate (Some), so a same-block candidate can't overshoot the
    // target buffer. Only a strictly-earlier candidate (a gap-fill, whose
    // from_block precedes the query it unblocks) borrows ahead of a reservation.
    acceptance_stream.sort_by(|(a_from, _, a_query), (b_from, _, b_query)| {
        if a_from != b_from {
            a_from.cmp(b_from)
        } else {
            match (a_query, b_query) {
                (None, Some(_)) => std::cmp::Ordering::Less,
                (Some(_), None) => std::cmp::Ordering::Greater,
                (None, None) | (Some(_), Some(_)) => std::cmp::Ordering::Equal,
            }
        }
    });
    let mut remaining_budget = chain_target_items;
    // In-flight queries count against the chain's concurrency cap alongside the
    // ones accepted this tick; once the cap is reached no later candidate can be
    // accepted (they're only later in from_block order), so the walk stops.
    let mut used_concurrency = i64::try_from(reservations.len()).unwrap_or(i64::MAX);
    for (_, items_est, maybe_query) in acceptance_stream {
        if !(remaining_budget > 0. && used_concurrency < MAX_CHAIN_CONCURRENCY) {
            break;
        }
        if let Some(query) = maybe_query {
            let position = partition_index_by_id
                .binary_search_by_key(&query.partition_id, |&(id, _)| id)
                .expect("a candidate comes from a partition of this tick");
            queries_by_partition_index[partition_index_by_id[position].1].push(query);
            used_concurrency += 1;
        }
        remaining_budget -= items_est as f64;
    }
}

/// How many blocks behind the head still count as at the head, whatever the
/// chain's block time: the chain fetches block by block there, and an
/// address-free query must never reach back into a range a partition is still
/// backfilling.
pub(crate) const HEAD_FETCHING_DISTANCE: i64 = 200;

/// The registrations and settings a chain's fetch state starts from.
pub(crate) struct MakeParams {
    pub(crate) start_block: i64,
    pub(crate) end_block: Option<i64>,
    pub(crate) on_event_registrations: Vec<EventRegistration>,
    pub(crate) max_addr_in_partition: i64,
    pub(crate) chain_id: u64,
    pub(crate) known_height: i64,
    pub(crate) progress_block_number: i64,
    pub(crate) on_block_registrations: Vec<BlockRegistration>,
    pub(crate) on_transaction_registrations: Vec<TransactionRegistration>,
    pub(crate) block_lag: i64,
    pub(crate) block_throttle: i64,
    pub(crate) first_event_block: Option<i64>,
    pub(crate) client_filter_address_threshold: Option<i64>,
}

/// The stored address rows a chain starts with, columnar, as `AddressStore`
/// seeds them.
pub(crate) struct SeedRows<'a> {
    pub(crate) addresses: &'a [u8],
    pub(crate) lengths: &'a [u32],
    pub(crate) contract_ids: &'a [u32],
    pub(crate) registration_blocks: &'a [i64],
}

impl FetchState {
    /// Instantiates a fetch state with partitions for initial addresses
    pub(crate) fn make(
        params: MakeParams,
        address_store: &AddressStore,
        address_rows: SeedRows<'_>,
        on_notice: &mut dyn FnMut(Notice),
    ) -> Result<FetchState, String> {
        let MakeParams {
            start_block,
            end_block,
            on_event_registrations,
            max_addr_in_partition,
            chain_id,
            known_height,
            progress_block_number,
            on_block_registrations,
            on_transaction_registrations,
            block_lag,
            block_throttle,
            first_event_block,
            client_filter_address_threshold,
        } = params;
        let latest_fetched_block = progress_block_number;

        let mut not_depending_on_addresses = Vec::new();
        let mut normal_registrations = Vec::new();
        let mut contract_names_with_normal_events: IndexSet<String> = IndexSet::new();

        for reg in &on_event_registrations {
            if reg.depends_on_addresses {
                normal_registrations.push(reg.clone());
                contract_names_with_normal_events.insert(reg.contract_name.clone());
            } else {
                not_depending_on_addresses.push(reg.clone());
            }
        }

        let (fetched_on_block_registrations, on_block_registrations): (Vec<_>, Vec<_>) =
            on_block_registrations
                .into_iter()
                .partition(|reg| reg.is_fetched);

        let mut partitions: Vec<Partition> = Vec::new();
        let push_address_free_partition =
            |partitions: &mut Vec<Partition>, selection, role: PartitionRole| {
                partitions.push(Partition {
                    id: PartitionId::from_index(
                        i64::try_from(partitions.len()).unwrap_or(i64::MAX),
                    ),
                    role,
                    latest_fetched_block,
                    has_ended: false,
                    selection: Arc::new(selection),
                    addresses: address_store.empty_set(),
                    merge_block: None,
                    mut_pending_queries: Vec::new(),
                    source_range_capacity: 0,
                    prev_source_range_capacity: 0,
                    event_density: None,
                    latest_source_range_capacity_update_block: 0,
                });
            };

        if !not_depending_on_addresses.is_empty() {
            push_address_free_partition(
                &mut partitions,
                make_selection(not_depending_on_addresses, Vec::new(), Vec::new(), None),
                PartitionRole::ChainWide,
            );
        }

        // Apart from the wildcard events: a source reads blocks at a pace of its own
        // (RPC pays a request per block), which would hold the log pages to it.
        if !fetched_on_block_registrations.is_empty() {
            push_address_free_partition(
                &mut partitions,
                make_selection(Vec::new(), fetched_on_block_registrations, Vec::new(), None),
                PartitionRole::BlocksOrTransactions,
            );
        }

        // Apart from the others for the same reason: RPC reads every block of a
        // transaction page in full.
        if !on_transaction_registrations.is_empty() {
            push_address_free_partition(
                &mut partitions,
                make_selection(Vec::new(), Vec::new(), on_transaction_registrations, None),
                PartitionRole::BlocksOrTransactions,
            );
        }

        let normal_registrations_count = normal_registrations.len();
        let normal_selection = Arc::new(make_selection(
            normal_registrations,
            Vec::new(),
            Vec::new(),
            None,
        ));

        // Every address the chain indexes goes into the store, including ones whose
        // contract has no address-dependent events, so the address is still persisted
        // and a config that later adds events picks it up.
        //
        // These rows come from the config or from a resume, so they're already stored
        // and must never be drained back into a write. Only the rows the store
        // refuses come back: a resume seeds millions of them.
        let rejected_rows = address_store
            .seed_columns(
                address_rows.addresses,
                address_rows.lengths,
                address_rows.contract_ids,
                address_rows.registration_blocks,
            )
            .map_err(|error| error.reason.clone())?;
        for rejected in rejected_rows {
            on_notice(Notice::SkippedStoredDuplicate {
                contract_name: rejected.contract_name,
                contract_address: rejected.address,
                registered_from_block: rejected.existing_effective_start_block,
                requested_from_block: rejected.effective_start_block,
            });
        }

        let mut dynamic_contracts: IndexSet<String> = IndexSet::new();
        let mut registering_sets_by_contract: Vec<(String, AddressSet)> = Vec::new();

        // What each contract needs a partition for is read back off the store rather
        // than re-derived from the seeded columns: the store is what resolved the
        // rows, including the ones it refused.
        for contract_name in &contract_names_with_normal_events {
            if address_store.contract_count(contract_name.clone()) > 0 {
                registering_sets_by_contract.push((
                    contract_name.clone(),
                    address_store.make_set(contract_name.clone(), None),
                ));
            }
        }
        for contract_name in address_store.dynamic_contract_names() {
            if contract_names_with_normal_events.contains(&contract_name) {
                dynamic_contracts.insert(contract_name);
            }
        }

        // Switch at creation whatever the threshold already covers: a config
        // contract with a large static address list, or a dynamic contract restored
        // from a large persisted set.
        let registering_contract_names: Vec<String> = registering_sets_by_contract
            .iter()
            .map(|(contract_name, _)| contract_name.clone())
            .collect();
        let client_filtered_contracts = switch_to_client_side_filtering(
            &IndexSet::new(),
            &registering_contract_names,
            client_filter_address_threshold,
            false,
            &dynamic_contracts,
            address_store,
            // A start re-derives the switch from the addresses it begins with
            // and reports nothing: for stored addresses the switch was
            // reported in the run that registered them.
            &mut |_| {},
        );

        let next_partition_index = i64::try_from(partitions.len()).unwrap_or(i64::MAX);
        let optimized_partitions = create_partitions(
            registering_sets_by_contract,
            address_store,
            dynamic_contracts,
            client_filtered_contracts,
            false,
            &normal_selection,
            max_addr_in_partition,
            next_partition_index,
            // wildcard partition(s) if any
            partitions,
            progress_block_number,
            known_height,
        );

        if optimized_partitions.count() == 0 && on_block_registrations.is_empty() {
            return Err(format!(
                "Invalid configuration: Nothing to fetch on chain {chain_id}. addresses={}, \
                 onEventRegistrations={}, normalRegistrations={normal_registrations_count}. \
                 Make sure that you provided at least one contract address to index, or have \
                 events with Wildcard mode enabled, or have onBlock or onTransaction handlers.",
                address_rows.contract_ids.len(),
                on_event_registrations.len(),
            ));
        }

        Ok(FetchState {
            optimized_partitions,
            start_block,
            end_block,
            normal_selection,
            block_lag,
            block_throttle,
            on_block_registrations,
            known_height,
            first_event_block,
            client_filter_address_threshold,
            is_head_fetching: false,
            contract_register_backlog: Vec::new(),
            contract_register_run: None,
        })
    }

    /// The latest block whose items are all in the buffer: the lowest partition
    /// frontier, capped at the head, and below the lowest block whose
    /// contractRegister hasn't run. The head cap matters because a partition can sit
    /// past it, on a response that reported a block the chain hadn't heard of yet or
    /// on a start block the chain hasn't reached. With no partition that has anything
    /// left to fetch, every further item is a block handler's run, generated without
    /// fetching: no query's range holds it to the end block and the lagged head, so
    /// both are applied here. Before any height is known the chain has nothing before
    /// its start block to hand out.
    pub(crate) fn buffer_block_number(&self) -> i64 {
        let head_cap = if self.known_height > 0 {
            self.known_height
        } else {
            self.start_block - 1
        };
        match self.latest_fetched_and_registered_block() {
            Some(block) => head_cap.min(block),
            None => head_cap.min(self.fetch_ceiling()).max(self.start_block - 1),
        }
    }

    /// The last block this chain can fetch right now: the lagged head, or the end
    /// block when it's below that head. Matching `is_fetching_at_head`'s
    /// definition of the head is what lets a chain parked at its lagged head read
    /// 100% progress instead of looking behind against blocks it can't fetch.
    /// Negative while the chain is shorter than its lag: not even block 0 is ready.
    pub(crate) fn fetch_ceiling(&self) -> i64 {
        let lagged_head = self.known_height - self.block_lag;
        match self.end_block {
            Some(end_block) => end_block.min(lagged_head),
            None => lagged_head,
        }
    }

    /// The lowest frontier of a partition that hasn't ended, kept below the lowest
    /// block whose contractRegister hasn't run: a contract registered there has no
    /// partition yet, and is fetched from that block. None with neither.
    fn latest_fetched_and_registered_block(&self) -> Option<i64> {
        self.optimized_partitions
            .get_latest_fully_fetched_block()
            .into_iter()
            .chain(
                self.contract_register_backlog
                    .first()
                    .map(|lowest_backlog_block| lowest_backlog_block - 1),
            )
            .min()
    }

    /// The furthest any partition has fetched.
    pub(crate) fn highest_fetched_block(&self) -> i64 {
        self.optimized_partitions
            .entities()
            .fold(-1, |highest, partition| {
                highest.max(partition.latest_fetched_block)
            })
    }

    /// Items ready to build: the buffered rows and the block handler runs from the
    /// block after the processing position up to the ready frontier.
    pub(crate) fn buffer_ready_count(
        &self,
        buffer: &ChainBuffer,
        processing_block_number: i64,
    ) -> i64 {
        i64::from(
            buffer.count_items_in_block_range(
                processing_block_number + 1,
                self.buffer_block_number(),
            ),
        )
    }

    pub(crate) fn register_dynamic_contracts(
        &mut self,
        address_store: &AddressStore,
        on_notice: &mut dyn FnMut(Notice),
        // How far an in-flight open-ended query may end up claiming: an unbounded
        // query can reach past the height known when it was dispatched. At least
        // the known height.
        claim_ceiling: i64,
        // Registrations collected from contractRegister calls, in any order. May
        // contain duplicates: the store keeps each address's earliest registration.
        registrations: Vec<AddressRegistration>,
    ) -> Result<(), String> {
        if self.normal_selection.on_event_registrations.is_empty() {
            // Can the normal_selection be empty?
            return Err(
                "Invalid configuration. No events to fetch for the dynamic contract registration."
                    .to_string(),
            );
        }

        // Ids are handed out in registration order, so a cursor taken now selects
        // exactly what this batch adds.
        let id_cursor = address_store.next_id();
        // The store resolves each address against both what it already holds and the
        // batch's own earlier entries. An earlier registration replaces a later one
        // under a fresh id, above the cursor, so it gets a partition from its own
        // block like any addition. The store also decides which additions this chain
        // fetches for, since it's what holds the contract list.
        let named: Vec<(String, String)> = registrations
            .iter()
            .map(|registration| {
                (
                    registration.contract_name.clone(),
                    registration.address.clone(),
                )
            })
            .collect();
        let verdicts = address_store
            .register_batch(registrations)
            .map_err(|error| error.reason.clone())?;

        let mut registering_contract_names: Vec<String> = Vec::new();
        for (verdict, (contract_name, address)) in verdicts.into_iter().zip(named) {
            match verdict {
                RegistrationVerdict::Added { fetchable } => {
                    if fetchable && !registering_contract_names.contains(&contract_name) {
                        registering_contract_names.push(contract_name);
                    }
                    // Not fetchable: nothing on this chain is fetched by address for the
                    // contract, so there's no partition to build. The address is still stored
                    // and persisted, so a config that later adds address-dependent events picks
                    // it up on restart.
                }
                RegistrationVerdict::Duplicate => {}
                RegistrationVerdict::Invalid => {
                    // An invalid address is simply absent from every partition, so without a
                    // notice the user sees a contract that never indexes and nothing saying why.
                    on_notice(Notice::SkippedInvalidAddress {
                        contract_name,
                        contract_address: address,
                    });
                }
            }
        }

        // Nothing to fetch: everything was rejected, or registered for contracts
        // this chain has no address-dependent events for.
        if registering_contract_names.is_empty() {
            return Ok(());
        }

        let mut new_partitions: Vec<Partition> = Vec::new();
        let mut dynamic_contracts = self.optimized_partitions.dynamic_contracts.clone();
        let mut mut_existing_partitions = self.optimized_partitions.values_to_array();

        for contract_name in &registering_contract_names {
            // When a new contract name is added as a dynamic contract for the first time (not in dynamic_contracts set):
            // Walks through existing ByAddress partitions that have addresses for this contract name
            // - If partition has ONLY this contract's addresses -> marks it dynamic
            // - If partition has this contract's addresses AND other contracts -> splits them
            // For the sake of merging simplicity we want to make sure that
            // partition has addresses of only one contract
            if !dynamic_contracts.contains(contract_name) {
                dynamic_contracts.insert(contract_name.clone());

                for p in mut_existing_partitions.iter_mut() {
                    if p.addresses.count_for(contract_name.clone()) == 0 {
                        // Skip partitions which don't have our contract
                        continue;
                    }
                    // Also filter out partitions which are 100% not mergable. The
                    // ChainWide partition at the head drops the contract's addresses
                    // itself, once the contract is client-filtered.
                    if matches!(p.role, PartitionRole::ByAddress { .. }) && p.merge_block.is_none()
                    {
                        let all_partition_contract_names = p.addresses.contract_names();
                        if all_partition_contract_names.len() == 1 {
                            p.role = PartitionRole::ByAddress {
                                dynamic_contract: Some(contract_name.clone()),
                            };
                        } else {
                            let is_fetching = !p.mut_pending_queries.is_empty();
                            if is_fetching {
                                // The partition won't be split and won't be marked dynamic
                                // This won't allow to optimize the partitions to the potential max
                                // Not super critical - at least we won't have a burden of
                                // splitting a fetching partition and then handing the response
                            } else {
                                let new_partition_id = PartitionId::from_index(
                                    self.optimized_partitions.next_partition_index
                                        + i64::try_from(new_partitions.len()).unwrap_or(i64::MAX),
                                );

                                let rest_names: Vec<String> = all_partition_contract_names
                                    .into_iter()
                                    .filter(|name| name != contract_name)
                                    .collect();
                                let split_addresses =
                                    p.addresses.filter_by_contracts(vec![contract_name.clone()]);
                                p.addresses = p.addresses.filter_by_contracts(rest_names);

                                new_partitions.push(Partition {
                                    id: new_partition_id,
                                    role: PartitionRole::ByAddress {
                                        dynamic_contract: Some(contract_name.clone()),
                                    },
                                    latest_fetched_block: p.latest_fetched_block,
                                    has_ended: false,
                                    selection: self.normal_selection.clone(),
                                    addresses: split_addresses,
                                    merge_block: None,
                                    // Must be a fresh queue: sharing p's (empty) queue
                                    // lets both split halves push and consume in one
                                    // queue, so one half can consume the other's
                                    // fetched range and skip it for its own addresses.
                                    mut_pending_queries: Vec::new(),
                                    source_range_capacity: p.source_range_capacity,
                                    prev_source_range_capacity: p.prev_source_range_capacity,
                                    event_density: p.event_density,
                                    latest_source_range_capacity_update_block: p
                                        .latest_source_range_capacity_update_block,
                                });
                            }
                        }
                    }
                }
            }
        }

        // The fold in create_partitions takes a switched contract's partitions
        // into the ChainWide partition.
        let dynamic_contract_names: Vec<String> = dynamic_contracts.iter().cloned().collect();
        let client_filtered_contracts = switch_to_client_side_filtering(
            &self.optimized_partitions.client_filtered_contracts,
            &dynamic_contract_names,
            self.client_filter_address_threshold,
            self.is_head_fetching,
            &dynamic_contracts,
            address_store,
            on_notice,
        );

        // Only this batch's additions need partitions; everything already
        // registered has one.
        let registering_sets_by_contract: Vec<(String, AddressSet)> = registering_contract_names
            .iter()
            .map(|contract_name| {
                (
                    contract_name.clone(),
                    address_store.make_set(
                        contract_name.clone(),
                        Some(MakeSetOptions {
                            min_id: Some(id_cursor),
                            ..MakeSetOptions::default()
                        }),
                    ),
                )
            })
            .collect();

        let next_partition_index = self.optimized_partitions.next_partition_index
            + i64::try_from(new_partitions.len()).unwrap_or(i64::MAX);
        mut_existing_partitions.extend(new_partitions);
        self.optimized_partitions = create_partitions(
            registering_sets_by_contract,
            address_store,
            dynamic_contracts,
            client_filtered_contracts,
            self.is_head_fetching,
            &self.normal_selection,
            self.optimized_partitions.max_addr_in_partition,
            next_partition_index,
            mut_existing_partitions,
            -1,
            claim_ceiling,
        );
        Ok(())
    }

    /// From now on the chain asks about each new block in one query: every
    /// dynamic contract, the ones registered from now on included, is fetched
    /// address-free and filtered on our side, and the contracts config.yaml
    /// lists are asked for by address in the same ChainWide query. Their
    /// partitions fold into it through the same fold the address threshold
    /// uses.
    pub(crate) fn enter_head_fetching(&mut self, address_store: &AddressStore) {
        if self.is_head_fetching {
            return;
        }
        self.is_head_fetching = true;
        let OptimizedPartitions {
            dynamic_contracts,
            client_filtered_contracts,
            max_addr_in_partition,
            next_partition_index,
            ..
        } = &self.optimized_partitions;
        let switched: IndexSet<String> = client_filtered_contracts
            .iter()
            .chain(dynamic_contracts.iter())
            .cloned()
            .collect();
        self.optimized_partitions = create_partitions(
            Vec::new(),
            address_store,
            dynamic_contracts.clone(),
            switched,
            true,
            &self.normal_selection,
            *max_addr_in_partition,
            *next_partition_index,
            self.optimized_partitions.values_to_array(),
            -1,
            self.known_height,
        );
    }

    /// Updates the fetch state with a response for a given query.
    /// Errs if the partition with given query cannot be found (unexpected)
    pub(crate) fn handle_query_result(
        &mut self,
        query: &Query,
        latest_fetched_block: i64,
        // Rows the response added to the buffer.
        items_count: i64,
        // Blocks of the response holding an event a contractRegister runs on.
        registering_block_numbers: &[i64],
    ) -> Result<(), String> {
        self.optimized_partitions.handle_query_response(
            query,
            self.known_height,
            items_count,
            latest_fetched_block,
        )?;
        if !registering_block_numbers.is_empty() {
            self.contract_register_backlog =
                merge_sorted_unique(&self.contract_register_backlog, registering_block_numbers);
            if let Some(readded) = &mut self.contract_register_run {
                readded.extend(registering_block_numbers.iter().copied());
            }
        }
        Ok(())
    }

    /// The blocks a contractRegister run covered leave the backlog.
    pub(crate) fn pop_contract_register_backlog(&mut self, blocks: &[i64]) {
        self.contract_register_backlog
            .retain(|block| !blocks.contains(block));
    }

    pub(crate) fn is_registering_contracts(&self) -> bool {
        self.contract_register_run.is_some()
    }

    /// Starts a contractRegister run, returning the backlog it reads.
    pub(crate) fn begin_contract_register_run(&mut self) -> Vec<i64> {
        self.contract_register_run = Some(HashSet::new());
        self.contract_register_backlog.clone()
    }

    /// Ends the run, returning the blocks a response re-added to the backlog
    /// while it ran: the run read them before those events arrived, so they
    /// stay in the backlog for another run.
    pub(crate) fn end_contract_register_run(&mut self) -> HashSet<i64> {
        self.contract_register_run.take().unwrap_or_default()
    }

    /// In auto-exit mode, pins the end block to the earliest observed event
    /// block.
    pub(crate) fn set_end_block_to_first_event(&mut self, block_number: i64) {
        match self.end_block {
            Some(current_end_block) if block_number >= current_end_block => {}
            _ => self.end_block = Some(block_number),
        }
    }

    pub(crate) fn start_fetching_queries(&mut self, queries: &[Query]) -> Result<(), String> {
        for q in queries {
            let p = self.optimized_partitions.get_or_throw_mut(q.partition_id)?;

            let pq = PendingQuery {
                from_block: q.from_block,
                to_block: q.to_block.filter(|to_block| *to_block <= self.known_height),
                is_chunk: q.is_chunk,
                items_est: q.items_est,
                fetched_block: None,
            };

            // Insert in sorted order by from_block to maintain queue invariant.
            // Gap-fill queries may have lower from_block than existing pending queries.
            match p
                .mut_pending_queries
                .iter()
                .position(|pending| pending.from_block > q.from_block)
            {
                Some(idx) => p.mut_pending_queries.insert(idx, pq),
                None => p.mut_pending_queries.push(pq),
            }
        }
        Ok(())
    }

    /// A throttled chain lets `block_throttle - 1` new blocks build up before it
    /// fetches them, so a frontier that far behind the lagged head is waiting, not
    /// behind. An end block the head has reached is fetched without waiting.
    fn blocks_behind_head_allowed_by_throttle(&self) -> i64 {
        match self.end_block {
            Some(end_block) if self.known_height - self.block_lag >= end_block => 0,
            _ => 0.max(self.block_throttle - 1),
        }
    }

    /// The highest block the chain fetches up to right now: the lagged head, less the
    /// blocks a throttled chain lets build up first.
    fn head_fetch_target(&self) -> i64 {
        self.known_height - self.block_lag - self.blocks_behind_head_allowed_by_throttle()
    }

    /// Candidate queries are sized against chain_target_block, the soft querying
    /// horizon the owning chain wants to reach this tick, derived by `fetching::chain::next_query`
    /// from its share of the indexer-wide buffer budget and its chain-level event
    /// density. chain_target_block is never used as a hard query end, only to (a)
    /// select which partitions are "in range" this tick and (b) size an open-ended
    /// query with no other ceiling: the true hard bounds stay
    /// end_block/merge_block/the lagged head.
    ///
    /// The tick's budget is chain_target_items minus what's already in flight. A
    /// non-positive budget only resolves the wait action and generates no query
    /// candidates. With a positive budget, every candidate query (gap-fill holes,
    /// plus each in-range partition's chunks or open-ended probe toward the target)
    /// is generated with no budget check, then the candidates are sorted by
    /// from_block and accepted in that order while the budget stays positive. The
    /// query that tips it negative is still accepted (a single overshoot);
    /// everything after it waits for a tick with more budget.
    /// Sorting by from_block spends the budget on the earliest blocks across all
    /// partitions first, so no partition is starved by generation order and the
    /// frontier advances evenly. In-flight reservations release as responses land,
    /// so acceptance redistributes across ticks.
    ///
    /// A partition with source-capacity history and a positive density generates
    /// density-sized chunks toward the target. Any other partition (no signal, no
    /// capacity history, or a density-0 estimate) generates one open-ended probe.
    /// It reserves the events its range to the target is expected to hold
    /// (range_target_density × (chain_target_block − from_block + 1) / in_range_count)
    /// unless neither it nor the chain has a density yet: then it reserves a page,
    /// so a fresh chain's budget admits as many probes as it holds pages.
    pub(crate) fn get_next_query(
        &self,
        // Where processing has read up to, which says whether the block handlers
        // the buffer generates without fetching have blocks left before the head.
        processing_block_number: i64,
        chain_target_block: i64,
        chain_target_items: f64,
        // Items/block across the whole chain, when the chain has measured it.
        chain_density: Option<f64>,
    ) -> NextQuery {
        let optimized_partitions = &self.optimized_partitions;
        let block_lag = self.block_lag;
        let end_block = self.end_block;
        let head_block_number = self.known_height - block_lag;
        if head_block_number <= 0 {
            return NextQuery::WaitingForNewBlock;
        }
        let caught_up_block_number =
            head_block_number - self.blocks_behind_head_allowed_by_throttle();
        let is_on_block_behind_the_head = !self.on_block_registrations.is_empty()
            && processing_block_number < caught_up_block_number;
        let mut should_wait_for_new_block = match end_block {
            Some(end_block) => head_block_number < end_block,
            None => true,
        } && !is_on_block_behind_the_head;

        let partitions_count = optimized_partitions.ids_in_asc_order.len();

        // Single scan over every partition, regardless of this tick's budget:
        // waiting-for-new-block bookkeeping, in-flight accounting, and the
        // id → index lookup the acceptance pass uses.
        //
        // In-flight means fetched_block === None, as in `in_flight_items_est`: a
        // query whose response already landed holds no reservation even while it
        // lingers in mut_pending_queries behind an unfilled gap, so counting it would
        // understate the budget and hold a concurrency slot it no longer uses.
        let mut in_flight_counts: Vec<i64> = Vec::with_capacity(partitions_count);
        // (from_block, items_est) of each still-in-flight query. The acceptance pass
        // merges these into the candidate stream and draws them down in from_block
        // order, so a gap-fill sitting before an in-flight query claims budget ahead
        // of it and the buffer unblocks without waiting for that query to return.
        let mut reservations: Vec<(i64, i64)> = Vec::new();
        // In-flight items_est summed over the reservations. Sizes fresh forward
        // work below.
        let mut chain_reserved = 0.;
        // Position of each partition in ids_in_asc_order, sorted by id, so an
        // accepted query routes back to its bucket and the output stays in
        // ids_in_asc_order.
        let mut partition_index_by_id: Vec<(PartitionId, usize)> =
            Vec::with_capacity(partitions_count);
        for idx in 0..partitions_count {
            let partition_id = optimized_partitions.ids_in_asc_order[idx];
            let p = optimized_partitions.get_unsafe(partition_id);
            partition_index_by_id.push((partition_id, idx));
            let mut in_flight_count = 0;
            for pq in &p.mut_pending_queries {
                if pq.fetched_block.is_none() {
                    in_flight_count += 1;
                    chain_reserved += pq.items_est as f64;
                    reservations.push((pq.from_block, pq.items_est));
                }
            }
            in_flight_counts.push(in_flight_count);
            if !p.mut_pending_queries.is_empty()
                || (!p.has_ended && p.latest_fetched_block < caught_up_block_number)
            {
                // Even if there are some partitions waiting for the new block
                // We still want to wait for all partitions reaching the head
                // because they might update known_height in their response
                // Also, there are cases when some partitions fetching at 50% of the chain
                // and we don't want to poll the head for a few small partitions
                should_wait_for_new_block = false;
            }
        }

        // Fresh queries the acceptance pass can still admit this tick.
        let available_concurrency =
            MAX_CHAIN_CONCURRENCY - i64::try_from(reservations.len()).unwrap_or(i64::MAX);

        // A zero budget is an admission check: preserve the wait-state scan above,
        // but make every query-generation pass below empty. Caught-up chains also
        // skip those passes because their action is already known. Same when the
        // chain is at its concurrency cap: no candidate could be accepted.
        let partitions_count = if chain_target_items <= 0.
            || should_wait_for_new_block
            || available_concurrency <= 0
        {
            0
        } else {
            partitions_count
        };

        // One bucket per partition, in ids_in_asc_order order: gap-fill and the
        // budget pass both push into a partition's own bucket, so flattening at
        // the end (see below) reproduces ids_in_asc_order without a sort.
        let mut queries_by_partition_index: Vec<Vec<Query>> =
            (0..partitions_count).map(|_| Vec::new()).collect();

        let partition_end_block = |p: &Partition| {
            let end_block = min_opt(end_block, p.merge_block);
            match block_lag {
                0 => end_block,
                // Force head block as an end_block when block_lag is set
                // because otherwise HyperSync might return bigger range
                _ => min_opt(Some(head_block_number), end_block),
            }
        };

        // Every candidate query for this tick (gap-fill holes plus each in-range
        // partition's chunks/probe toward the target) generated with no budget
        // check, then merged with the in-flight reservations, sorted by from_block,
        // and accepted while the budget lasts (accept_candidates). Selecting by
        // from_block spends the budget on the earliest blocks across all partitions
        // first, so no partition is starved by iteration order and the frontier
        // advances evenly.
        let mut candidates: Vec<Query> = Vec::new();

        // Each partition's equal-divide share of the tick's budget, used to price
        // unknown-density gap probes.
        let partition_budget = if partitions_count == 0 {
            0.
        } else {
            chain_target_items / partitions_count as f64
        };

        let mut fill_states: Vec<PartitionFillState<'_>> = Vec::new();
        for (idx, &in_flight_count) in in_flight_counts.iter().enumerate().take(partitions_count) {
            let p = optimized_partitions.get_unsafe(optimized_partitions.ids_in_asc_order[idx]);
            if let Some(fill_state) = walk_partition_pending(
                p,
                in_flight_count,
                &mut candidates,
                head_block_number,
                chain_target_block,
                partition_budget,
                partition_end_block(p),
            ) {
                fill_states.push(fill_state);
            }
        }

        // Budget for fresh forward work: chain_target_items minus what's still in
        // flight. Sizes probes and bounds chunk generation; the acceptance pass
        // does the final budgeting against the full chain_target_items.
        let fresh_budget = {
            let budget = chain_target_items - chain_reserved;
            if 0. > budget { 0. } else { budget }
        };

        let is_in_range = |fs: &PartitionFillState<'_>| {
            fs.cursor <= chain_target_block
                && match fs.query_end_block {
                    Some(eb) => fs.cursor <= eb,
                    None => true,
                }
                && fs.in_flight_count + fs.chunks_used_this_call
                    < MAX_IN_FLIGHT_CHUNKS_PER_PARTITION
        };

        let mut in_range_states: Vec<PartitionFillState<'_>> =
            fill_states.into_iter().filter(is_in_range).collect();
        let in_range_count = i64::try_from(in_range_states.len()).unwrap_or(i64::MAX);
        // The acceptance pass admits at most available_concurrency fresh queries, in
        // from_block order, and every kept partition contributes a candidate at its
        // own cursor, so a partition past the first available_concurrency in cursor
        // order could only offer candidates behind at least that many earlier ones,
        // which the concurrency cap stops the walk from ever reaching. Dropping
        // those partitions up front skips pointless candidate generation. A pure
        // generation bound: sizing still divides by the full in_range_count, so each
        // probe keeps its honest per-partition share of the budget.
        if in_range_count > available_concurrency {
            in_range_states.sort_by_key(|fs| fs.cursor);
            in_range_states.truncate(usize::try_from(available_concurrency).unwrap_or(0));
        }

        push_forward_candidates(
            &mut candidates,
            &in_range_states,
            in_range_count,
            chain_target_block,
            fresh_budget,
            chain_density,
        );

        partition_index_by_id.sort_unstable();
        accept_candidates(
            candidates,
            &reservations,
            chain_target_items,
            &partition_index_by_id,
            &mut queries_by_partition_index,
        );

        let queries: Vec<Query> = queries_by_partition_index.into_iter().flatten().collect();

        if queries.is_empty() {
            if should_wait_for_new_block {
                NextQuery::WaitingForNewBlock
            } else {
                NextQuery::NothingToQuery
            }
        } else {
            NextQuery::Ready(queries)
        }
    }

    pub(crate) fn has_ready_item(
        &self,
        buffer: &ChainBuffer,
        processing_block_number: i64,
    ) -> bool {
        self.buffer_ready_count(buffer, processing_block_number) > 0
    }

    pub(crate) fn partitions_count(&self) -> usize {
        self.optimized_partitions.count()
    }

    /// The items the queries still owed a response are estimated to bring:
    /// their share of the shared buffer budget.
    pub(crate) fn in_flight_items_est(&self) -> f64 {
        self.optimized_partitions
            .entities()
            .flat_map(|p| &p.mut_pending_queries)
            .filter(|pq| pq.fetched_block.is_none())
            .map(|pq| pq.items_est as f64)
            .sum()
    }

    /// Rolls back fetch state to the given valid block.
    /// Prunes the store first, then rebuilds partitions from it: an address survives iff
    /// `filter_by_registration_block` keeps it, so the partitions and the rows the caller
    /// goes on to delete can't disagree about which registrations died.
    /// Always recreates optimized partitions to avoid duplicate addresses:
    /// - Wildcard: only rollback latest_fetched_block
    /// - Non-wildcard with lfb <= target: keep, adjust pending queries and merge_block
    /// - Non-wildcard with lfb > target: delete, track addresses for recreation
    ///
    /// Returns the registrations the prune dropped, for the storage that deletes
    /// their rows.
    pub(crate) fn rollback(
        &mut self,
        rolled_back_address_store: &AddressStore,
        target_block_number: i64,
    ) -> Result<Vec<RolledBackAddress>, String> {
        let rolled_back_addresses = rolled_back_address_store.rollback(target_block_number);
        let mut kept_partitions: Vec<Partition> = Vec::new();
        let mut next_kept_id = 0i64;
        let mut registering_sets_by_contract: Vec<(String, AddressSet)> = Vec::new();
        let mut collect_for_recreation = |set: AddressSet| {
            for contract_name in set.contract_names() {
                let contract_set = set.filter_by_contracts(vec![contract_name.clone()]);
                match registering_sets_by_contract
                    .iter_mut()
                    .find(|(name, _)| *name == contract_name)
                {
                    Some((_, existing)) => *existing = existing.merge(&contract_set),
                    None => registering_sets_by_contract.push((contract_name, contract_set)),
                }
            }
        };

        for p in self.optimized_partitions.entities() {
            if matches!(
                p.role,
                PartitionRole::ChainWide | PartitionRole::BlocksOrTransactions
            ) {
                // Not tied to registered addresses: rollback latest_fetched_block and
                // adjust pending queries. A ChainWide partition at the head asks by
                // address only for the contracts config.yaml lists, which no rollback
                // removes.
                let id = PartitionId::take_next(&mut next_kept_id);
                kept_partitions.push(Partition {
                    id,
                    latest_fetched_block: if p.latest_fetched_block > target_block_number {
                        target_block_number
                    } else {
                        p.latest_fetched_block
                    },
                    // Everything above the target is refetched by whichever partition this
                    // one was catching up to, so there is nothing left to catch up on past
                    // it. create_partitions drops the partition outright when the capped
                    // block is already reached.
                    merge_block: match p.merge_block {
                        Some(merge_block) if merge_block > target_block_number => {
                            Some(target_block_number)
                        }
                        other => other,
                    },
                    mut_pending_queries: rollback_pending_queries(
                        &p.mut_pending_queries,
                        target_block_number,
                    )?,
                    ..p.clone()
                });
            } else if p.latest_fetched_block > target_block_number {
                // Non-wildcard with lfb > target: delete, collect addresses for recreation
                collect_for_recreation(
                    p.addresses
                        .filter_by_registration_block(target_block_number),
                );
            } else {
                // Non-wildcard with lfb <= target: keep, adjust pending queries and merge_block

                // Cap merge_block at target
                let merge_block = match p.merge_block {
                    Some(merge_block) if merge_block > target_block_number => {
                        Some(target_block_number)
                    }
                    other => other,
                };

                // Drop addresses pruned from the store
                let rollbacked_addresses = p
                    .addresses
                    .filter_by_registration_block(target_block_number);

                if rollbacked_addresses.size() != 0 {
                    let id = PartitionId::take_next(&mut next_kept_id);
                    kept_partitions.push(Partition {
                        addresses: rollbacked_addresses,
                        id,
                        mut_pending_queries: rollback_pending_queries(
                            &p.mut_pending_queries,
                            target_block_number,
                        )?,
                        merge_block,
                        ..p.clone()
                    });
                }
            }
        }

        let optimized_partitions = create_partitions(
            registering_sets_by_contract,
            rolled_back_address_store,
            self.optimized_partitions.dynamic_contracts.clone(),
            self.optimized_partitions.client_filtered_contracts.clone(),
            self.is_head_fetching,
            &self.normal_selection,
            self.optimized_partitions.max_addr_in_partition,
            next_kept_id,
            kept_partitions,
            target_block_number,
            self.known_height,
        );

        self.optimized_partitions = optimized_partitions;
        self.contract_register_backlog
            .retain(|&block| block <= target_block_number);
        Ok(rolled_back_addresses)
    }

    /// Reset pending queries by removing in-flight queries (ones without fetched_block).
    /// Completed queries (with fetched_block) are kept so rollback can handle them.
    /// Since we can continue fetching partitions with holes, this works correctly.
    /// A retired partition was kept only for the response now dropped, so the
    /// partitions are rebuilt the way a landing response rebuilds them, which
    /// drops it: a chain the rollback leaves untouched is not rebuilt otherwise.
    pub(crate) fn reset_pending_queries(&mut self) {
        let optimized_partitions = &self.optimized_partitions;
        let partitions = optimized_partitions
            .ids_in_asc_order
            .iter()
            .map(|partition_id| {
                let mut partition = optimized_partitions.get_unsafe(*partition_id).clone();
                partition
                    .mut_pending_queries
                    .retain(|pq| pq.fetched_block.is_some());
                partition
            })
            .collect();
        self.optimized_partitions = OptimizedPartitions::make(
            partitions,
            optimized_partitions.max_addr_in_partition,
            optimized_partitions.next_partition_index,
            optimized_partitions.dynamic_contracts.clone(),
            optimized_partitions.client_filtered_contracts.clone(),
        );
    }

    /// Returns a boolean indicating whether the fetch state is actively indexing
    /// used for comparing event queues in the chain manager
    pub(crate) fn is_actively_indexing(
        &self,
        buffer: &ChainBuffer,
        processing_block_number: i64,
    ) -> bool {
        match self.end_block {
            Some(end_block) => {
                let is_past_endblock = self.buffer_block_number() >= end_block;
                if is_past_endblock {
                    !self.contract_register_backlog.is_empty()
                        || buffer.count_items_in_block_range(processing_block_number + 1, end_block)
                            > 0
                } else {
                    true
                }
            }
            None => true,
        }
    }

    /// True once the fetch frontier has reached the (lagged) head or end_block,
    /// regardless of whether the buffer has been consumed yet. Unlike
    /// is_ready_to_enter_reorg_threshold, fetched-but-unprocessed items still count.
    pub(crate) fn is_fetching_at_head(&self) -> bool {
        let buffer_block_number = self.buffer_block_number();
        self.known_height != 0
            && match self.end_block {
                Some(end_block) if buffer_block_number >= end_block => true,
                _ => buffer_block_number >= self.head_fetch_target(),
            }
    }

    /// Every partition, and every block contractRegister has still to run on, is
    /// within `HEAD_FETCHING_DISTANCE` of the fetch target. A chain with no head to
    /// follow never is: no known height yet, or an end block it stops at before the
    /// head.
    pub(crate) fn is_within_head_fetching_distance(&self) -> bool {
        self.known_height != 0
            && match self.end_block {
                Some(end_block) => end_block > self.known_height - self.block_lag,
                None => true,
            }
            && match self.latest_fetched_and_registered_block() {
                Some(block) => self.head_fetch_target() - block <= HEAD_FETCHING_DISTANCE,
                None => true,
            }
    }

    /// Frontier at (or within `tolerance` of) the lagged head with no processable
    /// items left: the moment the chain can cross into the reorg threshold.
    /// `tolerance` absorbs the head advancing between a chain catching up and this
    /// check, so it applies only when the (moving) head is the target: a finite
    /// end_block at or below the lagged head is an exact target and is reached without
    /// tolerance. Uses buffer_ready_count, not an empty buffer: items stuck above the
    /// frontier behind a lagging partition's gap are reorg-safe (all <= head -
    /// block_lag) and must not defer entry, or a many-partition chain never enters.
    pub(crate) fn is_ready_to_enter_reorg_threshold(
        &self,
        tolerance: i64,
        buffer: &ChainBuffer,
        processing_block_number: i64,
    ) -> bool {
        let buffer_block_number = self.buffer_block_number();
        let lagged_head = self.known_height - self.block_lag;
        self.known_height != 0
            && match self.end_block {
                Some(end_block) if end_block <= lagged_head => buffer_block_number >= end_block,
                _ => buffer_block_number >= lagged_head - tolerance,
            }
            && self.contract_register_backlog.is_empty()
            && self.buffer_ready_count(buffer, processing_block_number) == 0
    }

    /// Lower progress percentage = further behind = higher priority. Progress is
    /// relative to the head this chain can actually fetch, so a chain at its lagged
    /// head does not look behind relative to unavailable blocks. Shared by the batch
    /// ordering and the cross-chain fetch priority.
    pub(crate) fn get_progress_percentage(
        &self,
        buffer: &ChainBuffer,
        processing_block_number: i64,
    ) -> f64 {
        match self.first_event_block {
            None => 0.,
            Some(first_event_block) => {
                let total_range = self.known_height - self.block_lag - first_event_block;
                if total_range <= 0 {
                    0.
                } else {
                    let progress =
                        match buffer.get_block_number_of_row_at(processing_block_number + 1, 0) {
                            Some(block_number) => block_number - first_event_block,
                            None => self.buffer_block_number() - first_event_block,
                        };
                    progress as f64 / total_range as f64
                }
            }
        }
    }

    pub(crate) fn update_known_height(&mut self, known_height: i64) {
        if known_height > self.known_height {
            self.known_height = known_height;
        }
    }
}

fn rollback_pending_queries(
    mut_pending_queries: &[PendingQuery],
    target_block_number: i64,
) -> Result<Vec<PendingQuery>, String> {
    // - Remove queries where from_block > target
    // - Cap fetched_block at target where fetched_block > target
    let mut adjusted = Vec::new();
    for pq in mut_pending_queries {
        if pq.from_block <= target_block_number {
            match pq.fetched_block {
                Some(block_number) if block_number > target_block_number => {
                    adjusted.push(PendingQuery {
                        fetched_block: Some(target_block_number),
                        ..pq.clone()
                    });
                }
                Some(_) => adjusted.push(pq.clone()),
                None => {
                    return Err(
                        "Internal error: Must not have a fetching query during rollback"
                            .to_string(),
                    );
                }
            }
        }
    }
    Ok(adjusted)
}
