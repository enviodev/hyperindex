//! A chain's partitions, kept sorted by frontier and merged where their
//! dynamic contracts let them catch up to each other.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};

use indexmap::{IndexMap, IndexSet};

use super::fetch_state::{
    floor_at_selection_start, get_min_history_range, get_min_query_range, get_trusted_density,
    is_fetching, Partition, PendingQuery, Query,
};

/// Random number from my head
/// Not super critical if it's too big or too small
/// We optimize for fastest data which we get in any case.
/// If the value is off, it'll only result in
/// quering the same block range multiple times
pub(crate) const TOO_FAR_BLOCK_RANGE: i64 = 20_000;

#[derive(Clone)]
pub(crate) struct OptimizedPartitions {
    pub(crate) ids_in_asc_order: Vec<String>,
    // Iterated in the order of the JS dict this ports: integer-like ids
    // ascending, then any other id in insertion order (see `entities`).
    entities: IndexMap<String, Partition>,
    pub(crate) max_addr_in_partition: i64,
    // Used for the incremental partition id. Can't use the partitions length,
    // since partitions might be deleted on merge or cleaned up
    pub(crate) next_partition_index: i64,
    // Tracks all contract names that have been dynamically added.
    // Never reset - used to determine when to split existing partitions.
    pub(crate) dynamic_contracts: IndexSet<String>,
    // Contract names switched to client-side address filtering once their
    // registered address count crossed the server-side threshold. Sticky for
    // the run: their addresses live only in the index, their events are fetched
    // by the single address-free partition, and new dynamic addresses get a
    // bounded backfill up to its frontier instead of a standing partition.
    pub(crate) client_filtered_contracts: IndexSet<String>,
}

/// The array index a JS object key names, which object key order puts first,
/// ascending.
fn array_index(key: &str) -> Option<u32> {
    let index: u32 = key.parse().ok()?;
    (index != u32::MAX && index.to_string() == key).then_some(index)
}

pub(crate) fn asc_sort_fn(a: &Partition, b: &Partition) -> Ordering {
    a.latest_fetched_block.cmp(&b.latest_fetched_block)
}

/// Contracts a standing address-free partition already fetches client-side.
/// Addresses registered for them after that partition passed get a normal
/// address-bound partition which dies once it catches up (see make), instead
/// of being folded into the address-free one.
pub(crate) fn anchored_contracts(partitions: &[Partition]) -> IndexSet<String> {
    let mut set = IndexSet::new();
    for p in partitions {
        if let (None, Some(contract_names)) =
            (p.merge_block, &p.selection.client_filtered_contracts)
        {
            for name in contract_names {
                set.insert(name.clone());
            }
        }
    }
    set
}

/// The furthest block an address-free partition's already-dispatched queries
/// can deliver without the addresses registered from now on. A settled query
/// claims only what it actually fetched (the rest of its range is re-queried
/// later, by then against the updated address store) while an in-flight
/// bounded query claims its whole to_block. An in-flight unbounded query has no
/// ceiling at all, so nothing is safe to stop a catch-up partition at yet.
fn get_anchor_safe_block(p: &Partition) -> Option<i64> {
    let mut safe = Some(p.latest_fetched_block);
    for pq in &p.mut_pending_queries {
        match (safe, pq) {
            (None, _) => {}
            (
                Some(current),
                PendingQuery {
                    fetched_block: Some(block_number),
                    ..
                },
            ) => {
                if *block_number > current {
                    safe = Some(*block_number);
                }
            }
            (
                Some(current),
                PendingQuery {
                    to_block: Some(to_block),
                    ..
                },
            ) => {
                if *to_block > current {
                    safe = Some(*to_block);
                }
            }
            (Some(_), _) => safe = None,
        }
    }
    safe
}

/// Merges two partitions at a given potential_merge_block.
/// Returns partitions where the last element is the continuing partition
/// and all preceding elements are completed (have merge_block set).
/// Handles address overflow splitting inline.
fn merge_partitions_at_block(
    p1: Partition,
    p2: Partition,
    potential_merge_block: i64,
    contract_name: &str,
    max_addr_in_partition: i64,
    next_partition_index: &mut i64,
) -> Vec<Partition> {
    let combined_addresses = p1.addresses.merge(&p2.addresses);

    let p1_below = p1.latest_fetched_block < potential_merge_block;
    let p2_below = p2.latest_fetched_block < potential_merge_block;

    // Build the continuing partition (at potential_merge_block with combined addresses),
    // collecting completed partitions (with merge_block) along the way
    let mut completed = Vec::new();
    let continuing_base = match (p1_below, p2_below) {
        (false, false) => p1,
        (false, true) => {
            completed.push(Partition {
                merge_block: Some(potential_merge_block),
                ..p2
            });
            p1
        }
        (true, false) => {
            completed.push(Partition {
                merge_block: Some(potential_merge_block),
                ..p1
            });
            p2
        }
        (true, true) => {
            let new_id = next_partition_index.to_string();
            *next_partition_index += 1;
            let min_range = get_min_query_range([&p1, &p2]);
            // The merged partition indexes both parents' addresses, so its expected
            // event rate is the sum of their densities. If neither parent has a
            // trusted density, the merged partition probes for a fresh signal
            // instead of treating zero as an observed density.
            let inherited_density = match (get_trusted_density(&p1), get_trusted_density(&p2)) {
                (Some(p1_density), Some(p2_density)) => Some(p1_density + p2_density),
                (Some(density), None) | (None, Some(density)) => Some(density),
                (None, None) => None,
            };
            let merged = Partition {
                id: new_id,
                dynamic_contract: Some(contract_name.to_string()),
                selection: p1.selection.clone(),
                latest_fetched_block: potential_merge_block,
                merge_block: None,
                addresses: p1.addresses.clone(), // replaced below
                mut_pending_queries: Vec::new(),
                source_range_capacity: min_range,
                prev_source_range_capacity: min_range,
                event_density: inherited_density,
                latest_source_range_capacity_update_block: 0,
            };
            completed.push(Partition {
                merge_block: Some(potential_merge_block),
                ..p1
            });
            completed.push(Partition {
                merge_block: Some(potential_merge_block),
                ..p2
            });
            merged
        }
    };

    // Apply address split on the continuing partition
    if combined_addresses.size() > max_addr_in_partition {
        completed.push(Partition {
            addresses: combined_addresses.slice(0, Some(max_addr_in_partition)),
            ..continuing_base.clone()
        });
        let rest_id = next_partition_index.to_string();
        *next_partition_index += 1;
        completed.push(Partition {
            addresses: combined_addresses.slice(max_addr_in_partition, None),
            id: rest_id,
            mut_pending_queries: Vec::new(),
            ..continuing_base
        });
        completed
    } else {
        completed.push(Partition {
            addresses: combined_addresses,
            ..continuing_base
        });
        completed
    }
}

/// Helper to process fetched queries from the front of the queue
/// Removes consecutive fetched queries and returns the last fetched_block.
/// Stops if the next query's from_block is not contiguous with the current
/// latest_fetched_block (gap from a partial chunk fetch).
fn consume_fetched_queries(
    mut_pending_queries: &mut Vec<PendingQuery>,
    initial_latest_fetched_block: i64,
) -> i64 {
    let mut latest_fetched_block = initial_latest_fetched_block;

    let mut consumed_count = 0;
    while let Some(PendingQuery {
        fetched_block: Some(fetched_block),
        from_block,
        ..
    }) = mut_pending_queries.get(consumed_count)
    {
        if *from_block > latest_fetched_block + 1 {
            break;
        }
        latest_fetched_block = *fetched_block;
        consumed_count += 1;
    }
    if consumed_count > 0 {
        mut_pending_queries.drain(0..consumed_count);
    }

    latest_fetched_block
}

fn get_pending_query_or_throw(p: &Partition, from_block: i64) -> Result<usize, String> {
    p.mut_pending_queries
        .iter()
        .position(|pq| pq.from_block == from_block)
        .ok_or_else(|| {
            format!(
                "Pending query not found for partition {} fromBlock {from_block}",
                p.id
            )
        })
}

impl OptimizedPartitions {
    /// Optimizes partitions by finding opportunities to merge partitions that
    /// are behind other partitions with same/superset of contract names.
    ///
    /// Only partitions with dynamic_contract set are eligible for optimization.
    /// This way we don't have optimization overhead when partitions are stable.
    pub(crate) fn make(
        partitions: Vec<Partition>,
        max_addr_in_partition: i64,
        next_partition_index: i64,
        dynamic_contracts: IndexSet<String>,
        client_filtered_contracts: IndexSet<String>,
    ) -> OptimizedPartitions {
        let partitions: Vec<Partition> = partitions
            .into_iter()
            .map(|mut p| {
                p.latest_fetched_block =
                    floor_at_selection_start(p.latest_fetched_block, &p.selection);
                p
            })
            .collect();
        let mut new_partitions: Vec<Partition> = Vec::new();
        // Contract names in insertion order, each with its partitions keyed by
        // merge block ascending: the iteration order of the nested JS dicts this
        // ports, whose block keys are integer-like (-1 included, moved first).
        let mut merging_partitions: IndexMap<String, BTreeMap<i64, Partition>> = IndexMap::new();
        let mut next_partition_index = next_partition_index;

        // Where a catch-up partition for a client-filtered contract may stop, keyed
        // by contract name. A contract absent from the map while present in
        // anchored_contracts_set has an unbounded query in flight on its address-free
        // partition: its catch-up can't be bounded yet, and a later call will bound it.
        let mut anchor_safe_blocks: HashMap<String, i64> = HashMap::new();
        let mut anchored_contracts_set: IndexSet<String> = IndexSet::new();
        if !client_filtered_contracts.is_empty() {
            for p in &partitions {
                if let (None, Some(contract_names)) =
                    (p.merge_block, &p.selection.client_filtered_contracts)
                {
                    let safe_block = get_anchor_safe_block(p);
                    for name in contract_names {
                        anchored_contracts_set.insert(name.clone());
                        if let Some(safe_block) = safe_block {
                            anchor_safe_blocks.insert(name.clone(), safe_block);
                        }
                    }
                }
            }
        }

        for p in partitions {
            match &p {
                // For now don't merge partitions with merge_block,
                // assuming they are already merged,
                // TODO: Although there might be cases with too far away merge_block,
                // which is worth merging.
                // A partition already at or past its merge block is done: normally
                // handle_query_response removes it when the response lands, but a rollback
                // can cap the merge block at the rolled-back frontier, leaving no
                // response to ever remove it on. A retired partition still awaiting a
                // response stays until it lands.
                Partition {
                    merge_block: Some(merge_block),
                    ..
                } => {
                    if p.latest_fetched_block < *merge_block || is_fetching(&p) {
                        new_partitions.push(p);
                    }
                }
                // Since it's not a dynamic contract partition,
                // there's no need for merge logic
                Partition {
                    dynamic_contract: None,
                    ..
                } => new_partitions.push(p),
                // Wildcard doesn't need merging
                _ if !p.selection.depends_on_addresses => new_partitions.push(p),
                Partition {
                    dynamic_contract: Some(contract_name),
                    ..
                } => {
                    let contract_name = contract_name.clone();
                    let p_addresses_count = p.addresses.count_for(contract_name.clone());
                    // Compute merge block: last pending query's to_block, or lfb if idle
                    let potential_merge_block = match p.mut_pending_queries.last() {
                        Some(PendingQuery {
                            is_chunk: true,
                            to_block: Some(to_block),
                            ..
                        }) => Some(*to_block),
                        Some(_) => None, // unbounded query -- can't merge
                        None => Some(p.latest_fetched_block),
                    };
                    match potential_merge_block {
                        None => new_partitions.push(p),
                        Some(potential_merge_block) => {
                            if p_addresses_count >= max_addr_in_partition {
                                new_partitions.push(p);
                            } else {
                                let partitions_by_merge_block =
                                    merging_partitions.entry(contract_name.clone()).or_default();
                                match partitions_by_merge_block.remove(&potential_merge_block) {
                                    Some(existing_partition) => {
                                        let mut result = merge_partitions_at_block(
                                            existing_partition,
                                            p,
                                            potential_merge_block,
                                            &contract_name,
                                            max_addr_in_partition,
                                            &mut next_partition_index,
                                        );
                                        let continuing =
                                            result.pop().expect("a merge continues a partition");
                                        new_partitions.extend(result);
                                        partitions_by_merge_block
                                            .insert(potential_merge_block, continuing);
                                    }
                                    None => {
                                        partitions_by_merge_block.insert(potential_merge_block, p);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        for (contract_name, partitions_by_merge_block) in merging_partitions {
            let mut asc_partitions = partitions_by_merge_block.into_iter();
            let (mut current_p_merge_block, mut current_p) = asc_partitions
                .next()
                .expect("a contract is only keyed with a partition under it");
            for (next_p_merge_block, next_p) in asc_partitions {
                let is_too_far = current_p_merge_block + TOO_FAR_BLOCK_RANGE < next_p_merge_block;
                if is_too_far {
                    new_partitions.push(current_p);
                    current_p = next_p;
                    current_p_merge_block = next_p_merge_block;
                } else {
                    let mut result = merge_partitions_at_block(
                        next_p,
                        current_p,
                        next_p_merge_block,
                        &contract_name,
                        max_addr_in_partition,
                        &mut next_partition_index,
                    );
                    current_p = result.pop().expect("a merge continues a partition");
                    new_partitions.extend(result);
                    current_p_merge_block = next_p_merge_block;
                }
            }

            new_partitions.push(current_p);
        }

        // A dynamic partition for a contract the address-free partition already
        // fetches is a catch-up for addresses registered after that partition
        // passed them. It merges by disappearing once it reaches the last block
        // that partition's dispatched queries could have missed them on: its
        // addresses are in the chain's store, so there is nothing to hand over.
        let mut final_partitions = if anchored_contracts_set.is_empty() {
            new_partitions
        } else {
            let mut anchored = Vec::new();
            for p in new_partitions {
                match &p {
                    Partition {
                        dynamic_contract: Some(contract_name),
                        merge_block: None,
                        ..
                    } if anchored_contracts_set.contains(contract_name) => {
                        match anchor_safe_blocks.get(contract_name) {
                            None => anchored.push(p),
                            Some(&anchor_safe_block) => {
                                if p.latest_fetched_block < anchor_safe_block {
                                    anchored.push(Partition {
                                        merge_block: Some(anchor_safe_block),
                                        ..p
                                    });
                                } else if is_fetching(&p) {
                                    // Caught up, but a response is still owed: keep it until that
                                    // lands rather than dropping the range it owns.
                                    anchored.push(Partition {
                                        merge_block: Some(p.latest_fetched_block),
                                        ..p
                                    });
                                }
                            }
                        }
                    }
                    _ => anchored.push(p),
                }
            }
            anchored
        };

        // Sort partitions by latest_fetched_block ascending
        final_partitions.sort_by(asc_sort_fn);

        let mut ids_in_asc_order = Vec::with_capacity(final_partitions.len());
        let mut entities = IndexMap::with_capacity(final_partitions.len());
        for p in final_partitions {
            ids_in_asc_order.push(p.id.clone());
            entities.insert(p.id.clone(), p);
        }

        OptimizedPartitions {
            ids_in_asc_order,
            entities,
            max_addr_in_partition,
            next_partition_index,
            dynamic_contracts,
            client_filtered_contracts,
        }
    }

    pub(crate) fn count(&self) -> usize {
        self.ids_in_asc_order.len()
    }

    pub(crate) fn get_or_throw_mut(
        &mut self,
        partition_id: &str,
    ) -> Result<&mut Partition, String> {
        self.entities
            .get_mut(partition_id)
            .ok_or_else(|| format!("Unexpected case: Couldn't find partition {partition_id}"))
    }

    /// A partition `ids_in_asc_order` names, which `entities` always holds.
    pub(crate) fn get_unsafe(&self, partition_id: &str) -> &Partition {
        &self.entities[partition_id]
    }

    /// Every partition, in the order the JS dict this ports iterates its values:
    /// integer-like ids ascending, then the rest in insertion order. Merging and
    /// rollback walk partitions in it, so it decides their outcome.
    pub(crate) fn entities(&self) -> impl Iterator<Item = &Partition> {
        let mut indexed: Vec<(u32, &Partition)> = Vec::with_capacity(self.entities.len());
        let mut rest: Vec<&Partition> = Vec::new();
        for (id, p) in &self.entities {
            match array_index(id) {
                Some(index) => indexed.push((index, p)),
                None => rest.push(p),
            }
        }
        indexed.sort_by_key(|(index, _)| *index);
        indexed.into_iter().map(|(_, p)| p).chain(rest)
    }

    pub(crate) fn values_to_array(&self) -> Vec<Partition> {
        self.entities().cloned().collect()
    }

    pub(crate) fn for_each_mut(&mut self, f: impl FnMut(&mut Partition)) {
        self.entities.values_mut().for_each(f);
    }

    // Every path that stops a partition from fetching keeps it until its last
    // response lands, so a response always has a partition to advance. A rollback
    // does delete partitions mid-run, but it bumps the indexer epoch and
    // ChainFetching drops older responses before they reach here.
    pub(crate) fn handle_query_response(
        &mut self,
        query: &Query,
        known_height: i64,
        items_count: i64,
        latest_fetched_block: i64,
    ) -> Result<(), String> {
        let p = self.get_or_throw_mut(&query.partition_id)?;

        // Mark query as fetched
        let pending_query_idx = get_pending_query_or_throw(p, query.from_block)?;
        p.mut_pending_queries[pending_query_idx].fetched_block = Some(latest_fetched_block);

        let block_range = latest_fetched_block - query.from_block + 1;
        // Update density for every response, independently from whether this range
        // is valid evidence of source capacity. A cap hit is still useful density
        // evidence because it reports items returned across the scanned range.
        let observed_event_density = items_count as f64 / block_range as f64;
        // Seed from the first observation, then smooth every later observation
        // with a 1:1 moving average. Keeping initialization explicit is important:
        // zero is valid density evidence and must participate in the next blend.
        let updated_event_density = match p.event_density {
            None => Some(observed_event_density),
            Some(event_density) => Some((event_density + observed_event_density) / 2.),
        };

        // Skip updating source capacity if a later response already updated it.
        // Prevents degradation of the chunking heuristic when parallel query
        // responses arrive out of order (e.g. earlier query with smaller range
        // arriving after a later query with bigger range).
        let should_update_source_range_capacity = latest_fetched_block
            > p.latest_source_range_capacity_update_block
            && match query.to_block {
                // Don't update source capacity when very close to the head.
                None => latest_fetched_block < known_height - 10,
                Some(query_to_block) => {
                    if latest_fetched_block < query_to_block {
                        // No query sends a row limit, so only the source truncates one.
                        true
                    } else {
                        // A full response updates only when the query's intended range
                        // covers at least the partition's current chunk range, meaning it
                        // was a capacity-based split chunk, not a small gap-fill whose
                        // to_block is an artificial boundary.
                        match get_min_history_range(p) {
                            None => false, // Chunking not active yet, don't update
                            Some(min_history_range) => {
                                query_to_block - query.from_block + 1 >= min_history_range
                            }
                        }
                    }
                }
            };
        let updated_source_range_capacity = if should_update_source_range_capacity {
            block_range
        } else {
            p.source_range_capacity
        };
        let updated_prev_source_range_capacity = if should_update_source_range_capacity {
            p.source_range_capacity
        } else {
            p.prev_source_range_capacity
        };

        // Process fetched queries from front of queue for main partition
        let updated_latest_fetched_block =
            consume_fetched_queries(&mut p.mut_pending_queries, p.latest_fetched_block);

        // Check if partition reached its merge_block and should be removed. A
        // retired partition can hold several queries at once, so it goes only when
        // the last of them has landed.
        let partition_reached_merge_block = match p.merge_block {
            Some(merge_block) => updated_latest_fetched_block >= merge_block,
            None => false,
        } && !is_fetching(p);

        if partition_reached_merge_block {
            self.entities.shift_remove(&query.partition_id);

            // Re-optimize to maintain sorted order and apply optimizations
            *self = Self::make(
                self.values_to_array(),
                self.max_addr_in_partition,
                self.next_partition_index,
                std::mem::take(&mut self.dynamic_contracts),
                std::mem::take(&mut self.client_filtered_contracts),
            );
        } else {
            p.latest_fetched_block = updated_latest_fetched_block;
            p.source_range_capacity = updated_source_range_capacity;
            p.prev_source_range_capacity = updated_prev_source_range_capacity;
            p.event_density = updated_event_density;
            if should_update_source_range_capacity {
                p.latest_source_range_capacity_update_block = latest_fetched_block;
            }
            let partition_id = p.id.clone();

            if self.dynamic_contracts.is_empty() {
                // Fast path: merging only ever applies to dynamic-contract partitions,
                // so with none registered a full make() would just re-sort. The updated
                // partition's frontier only advances (consume_fetched_queries never moves
                // it back), so restoring ids_in_asc_order is a single rightward walk of
                // its id, and usually a no-op.
                let ids = &self.ids_in_asc_order;
                let count = ids.len();
                let idx = ids
                    .iter()
                    .position(|id| *id == partition_id)
                    .ok_or_else(|| {
                        format!("Unexpected case: Couldn't find partition {partition_id}")
                    })?;
                let entities = &self.entities;
                let is_after = |jdx: usize| {
                    jdx < count
                        && entities[ids[jdx].as_str()].latest_fetched_block
                            < updated_latest_fetched_block
                };
                if is_after(idx + 1) {
                    let mut reordered = ids.clone();
                    let mut jdx = idx;
                    while is_after(jdx + 1) {
                        reordered[jdx] = ids[jdx + 1].clone();
                        jdx += 1;
                    }
                    reordered[jdx] = partition_id;
                    self.ids_in_asc_order = reordered;
                }
            } else {
                // Re-optimize to check for merge opportunities and maintain sorted order
                *self = Self::make(
                    self.values_to_array(),
                    self.max_addr_in_partition,
                    self.next_partition_index,
                    std::mem::take(&mut self.dynamic_contracts),
                    std::mem::take(&mut self.client_filtered_contracts),
                );
            }
        }
        Ok(())
    }

    pub(crate) fn get_latest_fully_fetched_block(&self) -> Option<i64> {
        self.ids_in_asc_order
            .first()
            .map(|id| self.entities[id.as_str()].latest_fetched_block)
    }
}
