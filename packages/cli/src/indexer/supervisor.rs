//! A run split across processes: which chains each worker drives, and with
//! how much of the run's connection budget.

use super::config::IndexerConfig;
use super::host::PlannedWorker;
use crate::storage::types::Sequence;

/// Every worker needs enough connections to read and write without
/// serializing on a single one, so the budget buys workers two at a time.
const MIN_CONNECTIONS_PER_WORKER: u32 = 2;

/// Most processes a run is split into, however much budget it is given. A
/// worker is a whole Node process with its own heap, handler modules and
/// source clients, and however many of them a run has, they share one
/// machine. Past this a raised budget widens the workers' pools rather than
/// adding workers.
const MAX_WORKERS: u32 = 4;

/// How to spend a connection budget on the chains a run indexes. `None` keeps
/// the run in one process.
///
/// Chains are dealt in config order and the direction reverses each pass, so
/// the first chains lead different workers and the worker that took the first
/// picks up the last. How much work a chain has is the contracts' to decide,
/// so config order is the only ranking the run can be given: listing chains
/// busiest-first in config.yaml is what balances the layout.
pub(crate) fn plan(chain_ids: &[i64], max_connections: u32) -> Option<Vec<PlannedWorker>> {
    let worker_count = u32::try_from(chain_ids.len())
        .unwrap_or(u32::MAX)
        .min(max_connections / MIN_CONNECTIONS_PER_WORKER)
        .min(MAX_WORKERS);
    if worker_count < 2 {
        return None;
    }
    // The remainder is handed out one connection at a time rather than left
    // unspent, so a budget with slack widens the earliest workers' pools.
    let even_share = max_connections / worker_count;
    let remainder = max_connections % worker_count;
    let worker_of_deal = |deal_index: u32| {
        let position = deal_index % worker_count;
        let is_reverse_pass = (deal_index / worker_count) % 2 == 1;
        if is_reverse_pass {
            worker_count - 1 - position
        } else {
            position
        }
    };
    Some(
        (0..worker_count)
            .map(|worker_index| PlannedWorker {
                chain_ids: (0..)
                    .zip(chain_ids)
                    .filter(|&(deal_index, _)| worker_of_deal(deal_index) == worker_index)
                    .map(|(_, &chain_id)| chain_id)
                    .collect(),
                max_connections: even_share + u32::from(worker_index < remainder),
            })
            .collect(),
    )
}

/// Whether this run splits, and how. A schema that shares entities across
/// chains can't be split: workers each advance their own checkpoint sequence,
/// which only holds while no entity has rows another chain can reach. A run
/// that is already one chain's process doesn't split again: whoever started
/// it owns the layout.
pub(crate) fn plan_for_run(config: &IndexerConfig) -> Option<Vec<PlannedWorker>> {
    if config.startup.isolated || config.schema.sequence != Sequence::PerChain {
        return None;
    }
    let chain_ids: Vec<i64> = config.startup.chains.iter().map(|chain| chain.id).collect();
    plan(&chain_ids, config.env.db.max_connections)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::indexer::config::{CommandFields, tests::config_of};

    fn chains(count: i64) -> Vec<i64> {
        (1..=count).collect()
    }

    fn layout(workers: Option<Vec<PlannedWorker>>) -> Option<Vec<(Vec<i64>, u32)>> {
        workers.map(|workers| {
            workers
                .into_iter()
                .map(|worker| (worker.chain_ids, worker.max_connections))
                .collect()
        })
    }

    #[test]
    fn splits_only_when_the_budget_affords_two_workers_and_spends_all_of_it() {
        assert_eq!(
            [
                // The default budget is what one process uses today, so
                // nothing splits.
                plan(&chains(4), 2),
                plan(&chains(4), 3),
                plan(&chains(4), 4),
                // More budget than chains: the surplus widens every worker's
                // pool instead of going unused.
                plan(&chains(4), 10),
                plan(&chains(3), 12),
                // A single chain has nothing to split against, whatever the
                // budget.
                plan(&chains(1), 100),
            ]
            .map(layout),
            [
                None,
                None,
                Some(vec![(vec![1, 4], 2), (vec![2, 3], 2)]),
                Some(vec![(vec![1], 3), (vec![2], 3), (vec![3], 2), (vec![4], 2)]),
                Some(vec![(vec![1], 4), (vec![2], 4), (vec![3], 4)]),
                None,
            ]
        );
    }

    // A worker is a whole Node process: its own heap, its own copy of the
    // handler modules, its own source clients. A budget that would buy more of
    // them than this spends the surplus widening their pools instead.
    #[test]
    fn never_spends_a_budget_on_more_than_four_processes() {
        let budgets = |max_connections| {
            plan(&chains(10), max_connections).map(|workers| {
                workers
                    .into_iter()
                    .map(|worker| worker.max_connections)
                    .collect::<Vec<_>>()
            })
        };
        assert_eq!(
            // Ten chains and the connections for ten workers: four, with the
            // budget spread across them; the remainder still goes to the
            // earliest workers; below the ceiling nothing changes.
            [budgets(20), budgets(22), budgets(6)],
            [
                Some(vec![5, 5, 5, 5]),
                Some(vec![6, 6, 5, 5]),
                Some(vec![2, 2, 2])
            ]
        );
    }

    #[test]
    fn deals_chains_in_config_order_reversing_direction_each_pass() {
        let assignment = |chain_ids: &[i64], max_connections| {
            plan(chain_ids, max_connections).map(|workers| {
                workers
                    .into_iter()
                    .map(|worker| worker.chain_ids)
                    .collect::<Vec<_>>()
            })
        };
        assert_eq!(
            [
                // The first two lead different workers; the worker that took
                // the first picks up the last. Config order is the ranking,
                // not the chain ids.
                assignment(&[8453, 56, 42161, 1], 4),
                // Three workers take the first three, then fold back.
                assignment(&[1, 56, 137, 8453, 42161, 10], 6),
                // An odd count leaves the fold short: the last chain lands
                // mid-pass.
                assignment(&[1, 56, 137, 8453, 42161], 4),
            ],
            [
                Some(vec![vec![8453, 1], vec![56, 42161]]),
                Some(vec![vec![1, 10], vec![56, 42161], vec![137, 8453]]),
                Some(vec![vec![1, 8453, 42161], vec![56, 137]]),
            ]
        );
    }

    const PER_CHAIN: &str = "
type Counter {
  id: ID!
  count: BigInt!
}
";

    const CROSS_CHAIN: &str = "
type Counter {
  id: ID!
  count: BigInt!
}
type GlobalCounter @crossChain {
  id: ID!
  count: BigInt!
}
";

    fn config_yaml(chain_ids: &[i64]) -> String {
        let chains = chain_ids
            .iter()
            .map(|chain_id| {
                format!(
                    "  - id: {chain_id}
    start_block: 0
    contracts:
      - name: Counters
        address: \"0x1111111111111111111111111111111111111111\"
"
                )
            })
            .collect::<Vec<_>>()
            .join("");
        format!(
            "
name: supervised-run
disable_default_cross_chain: true
contracts:
  - name: Counters
    events:
      - event: Bumped(uint256 amount)
chains:
{chains}"
        )
    }

    fn run_layout(
        chain_ids: &[i64],
        schema: &str,
        max_connections: u32,
        isolated_chains: Option<Vec<i64>>,
    ) -> Option<Vec<Vec<i64>>> {
        let mut config = config_of(
            &config_yaml(chain_ids),
            schema,
            CommandFields {
                isolated_chains,
                ..CommandFields::default()
            },
        );
        let mut env = (*config.env).clone();
        env.db.max_connections = max_connections;
        config.env = std::sync::Arc::new(env);
        plan_for_run(&config)
            .map(|workers| workers.into_iter().map(|worker| worker.chain_ids).collect())
    }

    #[test]
    fn splits_a_per_chain_schema_and_leaves_everything_else_in_one_process() {
        assert_eq!(
            [
                run_layout(&[1, 137], PER_CHAIN, 4, None),
                // An entity shared across chains can't be split: workers would
                // each advance their own checkpoint over rows the others reach.
                run_layout(&[1, 137], CROSS_CHAIN, 4, None),
                // The budget one process uses today buys nothing to split with.
                run_layout(&[1, 137], PER_CHAIN, 2, None),
                // Already one chain's process: whoever started it owns the
                // layout.
                run_layout(&[1, 137], PER_CHAIN, 100, Some(vec![1])),
            ],
            [Some(vec![vec![1], vec![137]]), None, None, None]
        );
    }

    // https://github.com/enviodev/hyperindex/issues/1837
    #[test]
    fn deals_chains_in_the_order_config_yaml_lists_them_not_by_chain_id() {
        assert_eq!(
            run_layout(
                &[
                    42220, 1868, 57073, 34443, 1135, 130, 252, 1750, 5330, 1923, 4663, 5042
                ],
                PER_CHAIN,
                10,
                None
            ),
            Some(vec![
                vec![42220, 1750, 5330],
                vec![1868, 252, 1923],
                vec![57073, 130, 4663],
                vec![34443, 1135, 5042],
            ])
        );
    }

    #[test]
    fn keeps_a_run_in_one_process_until_the_budget_is_raised() {
        let config = config_of(
            &config_yaml(&[1, 56, 137, 8453]),
            PER_CHAIN,
            CommandFields::default(),
        );
        // Splitting a run costs connections the operator didn't ask to spend,
        // so the budget they didn't set is the one a single process has
        // always used.
        assert_eq!(plan_for_run(&config), None);
    }
}
